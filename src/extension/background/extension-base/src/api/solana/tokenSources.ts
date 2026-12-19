import type { SolanaParsedAccount, SolanaRpcClient } from '@extension-base/services/solana-rpc-service';
import type { SolanaTokenPlan } from '@extension-base/background/types/types';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@/util/solanaAddress';

// Sixteen TransferChecked instructions still fit a legacy packet with both
// compute-budget instructions, one payer and one associated-account creation.
export const MAX_TOKEN_SOURCES = 16;
// One confirmed getMultipleAccounts response, including the mint.
const MAX_SOURCE_READS = 99;
const MAX_U64 = 0xffffffffffffffffn;
export const SOLANA_TOKEN_ACCOUNT_BYTES = 165;
// Token-2022 associated accounts add one account type byte and an empty ImmutableOwner TLV.
export const TOKEN_2022_ASSOCIATED_BYTES = 170;

export type TokenDebit = { address: string; amount: bigint };

export type SolanaTokenTransferMetadata = {
  decimals: number;
  mint: string;
  sourceTokenAccount: string;
  sourceTokenAccounts: string[];
  tokenProgramId: string;
};

type ParsedTokenData = {
  parsed?: {
    info?: {
      decimals?: number;
      extensions?: unknown;
      isInitialized?: boolean;
      mint?: string;
      owner?: string;
      state?: string;
      tokenAmount?: { decimals?: number; amount?: string };
    };
    type?: string;
  };
};

export function parseTokenAccount(account: SolanaParsedAccount) {
  const parsed = (account.data as ParsedTokenData | undefined)?.parsed;
  const info = parsed?.info;
  if (parsed?.type !== 'account' || !info) return null;
  if (typeof info.mint !== 'string' || typeof info.owner !== 'string' || typeof info.state !== 'string') return null;

  return { ...info, mint: info.mint, owner: info.owner, state: info.state };
}

// Unknown TLVs, hooks and transfer taxes cannot be treated as plain checked transfers.
export function supportedTokenAccountLayout(account: SolanaParsedAccount, decimals: number): boolean {
  const info = parseTokenAccount(account);
  if (!info || info.tokenAmount?.decimals !== decimals) return false;
  const extensions = info.extensions ?? [];
  if (!Array.isArray(extensions)) return false;
  if (account.space === SOLANA_TOKEN_ACCOUNT_BYTES) return extensions.length === 0;

  return account.owner === TOKEN_2022_PROGRAM_ADDRESS && account.space === TOKEN_2022_ASSOCIATED_BYTES &&
    extensions.length === 1 && extensions[0]?.extension === 'immutableOwner';
}

export async function readTokenSources(
  client: Pick<SolanaRpcClient, 'getMultipleAccounts'>,
  token: SolanaTokenTransferMetadata,
  owner: string
) {
  const addresses = token.sourceTokenAccounts.slice(0, MAX_SOURCE_READS);
  const [mint, ...accounts] = await client.getMultipleAccounts([token.mint, ...addresses], 'confirmed');
  const parsed = (mint?.data as ParsedTokenData | undefined)?.parsed;
  const extensions = parsed?.info?.extensions ?? [];
  if (!mint || mint.executable || mint.owner !== token.tokenProgramId || mint.space !== 82 ||
      parsed?.type !== 'mint' || parsed.info?.isInitialized !== true || parsed.info.decimals !== token.decimals ||
      !Array.isArray(extensions) || extensions.length !== 0 || accounts.length !== addresses.length) {
    throw new Error('unsupported_solana_asset');
  }

  const available: TokenDebit[] = [];
  let total = 0n;
  for (const [index, source] of accounts.entries()) {
    // A closed or frozen account contributes nothing. Never use cached amounts
    // or another owner's balance to fill a shortfall.
    if (source === null) continue;
    const account = parseTokenAccount(source);
    const amount = account?.tokenAmount?.amount;
    if (source.executable || source.owner !== token.tokenProgramId || !supportedTokenAccountLayout(source, token.decimals) ||
        !account || account.mint !== token.mint || account.owner !== owner ||
        typeof amount !== 'string' || !/^\d{1,20}$/u.test(amount) || BigInt(amount) > MAX_U64) {
      throw new Error('unsupported_solana_asset');
    }
    if (account.state === 'frozen') continue;
    if (account.state !== 'initialized') throw new Error('unsupported_solana_asset');
    const units = BigInt(amount);
    if (units > 0n) available.push({ address: addresses[index], amount: units });
    total += units;
  }
  if (total > MAX_U64) throw new Error('unsupported_solana_asset');
  if (!available.length) throw new Error('solana_insufficient_token_balance');

  // Minimize instructions and fees. Keep ties stable across indexer order and locales.
  available.sort((a, b) => {
    if (a.amount !== b.amount) return a.amount > b.amount ? -1 : 1;
    return a.address === b.address ? 0 : a.address < b.address ? -1 : 1;
  });
  const sources = available.slice(0, MAX_TOKEN_SOURCES);
  return {
    sources,
    maximum: sources.reduce((sum, source) => sum + source.amount, 0n),
    limited: token.sourceTokenAccounts.length > MAX_SOURCE_READS || available.length > MAX_TOKEN_SOURCES,
  };
}

export function allocateTokenDebits(sources: TokenDebit[], amount: bigint): TokenDebit[] {
  const debits: TokenDebit[] = [];
  let remaining = amount;
  for (const source of sources) {
    const debit = source.amount < remaining ? source.amount : remaining;
    debits.push({ address: source.address, amount: debit });
    remaining -= debit;
    if (!remaining) break;
  }
  if (remaining !== 0n || amount <= 0n) throw new Error('solana_insufficient_token_balance');
  return debits;
}

// Only the fresh plan drives instructions. The review is a comparison, never a source of account addresses.
export function assertTokenPlan(reviewed: SolanaTokenPlan | undefined, actual: SolanaTokenPlan | undefined) {
  // Legacy callers never had permission to combine multiple accounts.
  if (reviewed === undefined && (!actual || actual.debits.length === 1)) return;
  if (!reviewed || !actual || reviewed.owner !== actual.owner || reviewed.mint !== actual.mint ||
      reviewed.program !== actual.program || reviewed.decimals !== actual.decimals || reviewed.recipient !== actual.recipient ||
      reviewed.destination !== actual.destination || reviewed.destinationOwner !== actual.destinationOwner ||
      !Array.isArray(reviewed.debits) || reviewed.debits.length !== actual.debits.length ||
      actual.debits.some(({ address, amount }, index) =>
        reviewed.debits[index]?.address !== address || reviewed.debits[index].amount !== amount
      )) throw new Error('solana_token_plan_changed');
}
