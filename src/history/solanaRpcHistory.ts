import { createClusterBoundSolanaRpcClient, type SolanaRpcNetwork } from '@extension-base/services/solana-rpc-service';
import type { HistoryElement } from '@/interfaces';
import {
  deriveAssociatedTokenAddress,
  SPL_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
} from '@/util/solanaAddress';

// The public devnet node serves ten transaction details per short rate-limit window.
const RECENT_SIGNATURES = 10;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lamports(value: unknown): bigint {
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid_solana_history_lamports');
  return BigInt(value);
}

type SignatureSource = { slot: number; addresses: Set<string> };
type TokenScope = { mint: string; program: string; decimals: number; addresses: string[] };

function tokenTotal(rows: unknown, owner: string, token: TokenScope, keyCount: number): bigint {
  if (!Array.isArray(rows)) throw new Error('invalid_solana_history_token_balances');
  const indices = new Set<number>();
  let sum = 0n;
  for (const row of rows) {
    if (!record(row) || typeof row.mint !== 'string') throw new Error('invalid_solana_history_token_balance');
    if (row.mint !== token.mint) continue;
    const index = row.accountIndex;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= keyCount ||
        indices.has(index) || (row.programId !== undefined && row.programId !== token.program)) {
      throw new Error('invalid_solana_history_token_balance');
    }
    indices.add(index);
    // Historical RPC records can omit owner. It is unsafe to infer the owner from the other side: authorities can change.
    if (typeof row.owner !== 'string') throw new Error('solana_history_owner_unavailable');
    if (row.owner !== owner) continue;
    if (!record(row.uiTokenAmount) || row.uiTokenAmount.decimals !== token.decimals) {
      throw new Error('invalid_solana_history_token_decimals');
    }
    const amount = row.uiTokenAmount.amount;
    if (typeof amount !== 'string' || !/^\d+$/.test(amount)) throw new Error('invalid_solana_history_token_amount');
    sum += BigInt(amount);
  }
  return sum;
}

function movement(
  tx: unknown, signature: string, source: SignatureSource, owner: string, token?: TokenScope
): HistoryElement | null {
  if (!record(tx) || tx.slot !== source.slot || !record(tx.meta) || !record(tx.transaction) || !record(tx.transaction.message) ||
    !Array.isArray(tx.transaction.signatures) || tx.transaction.signatures[0] !== signature ||
    !Array.isArray(tx.transaction.message.accountKeys) || !('err' in tx.meta) || typeof tx.blockTime !== 'number' || !Number.isSafeInteger(tx.blockTime)) {
    throw new Error('invalid_solana_history_transaction');
  }
  const keys = tx.transaction.message.accountKeys;
  const pubkeys = new Set(keys.map((key) => key?.pubkey));
  if ([...source.addresses].some((address) => !pubkeys.has(address))) throw new Error('solana_history_address_mismatch');
  const { meta } = tx;
  let change: bigint;
  if (token) {
    change = tokenTotal(meta.postTokenBalances, owner, token, keys.length) -
      tokenTotal(meta.preTokenBalances, owner, token, keys.length);
  } else {
    const index = tx.transaction.message.accountKeys.findIndex((key) => key?.pubkey === owner);
    if (index < 0 || !Array.isArray(meta.postBalances) || !Array.isArray(meta.preBalances)) {
      throw new Error('invalid_solana_history_balance');
    }
    change = lamports(meta.postBalances[index]) - lamports(meta.preBalances[index]);
  }
  if (change === 0n) return null;
  return {
    id: signature, address: owner, blockHash: signature, extrinsicHash: signature,
    timestamp: tx.blockTime.toString(), success: meta.err === null,
    transfer: {
      amount: (change < 0n ? -change : change).toString(), fee: lamports(meta.fee).toString(),
      from: change < 0n ? owner : '', to: change > 0n ? owner : '',
    },
  };
}

type HistoryRpc = ReturnType<typeof createClusterBoundSolanaRpcClient>;

function parsedInfo(data: unknown, type: string) {
  if (!record(data) || !record(data.parsed) || data.parsed.type !== type || !record(data.parsed.info)) {
    throw new Error('invalid_solana_history_account');
  }
  return data.parsed.info;
}

async function tokenScope(rpc: HistoryRpc, owner: string, mint: string): Promise<TokenScope> {
  // Some public nodes disable the optional owner index. Derive the ATA from the mint
  // even then, or when the account has since closed and no longer appears in inventory.
  const inventory = await rpc.getTokenAccountsByOwner(owner, { mint }).catch((error: unknown) => {
    if (error instanceof Error && /^(solana_rpc_(http_|timeout|unavailable|error))/u.test(error.message)) return [];
    throw error;
  });
  const mintAccount = inventory.length ? null : await rpc.getAccountInfo(mint);
  const program = inventory[0]?.account.owner ?? mintAccount?.owner;
  if (program !== SPL_TOKEN_PROGRAM_ADDRESS && program !== TOKEN_2022_PROGRAM_ADDRESS) {
    throw new Error('unsupported_solana_token_program');
  }
  const associated = deriveAssociatedTokenAddress({ mint, owner, tokenProgramId: program });
  const addresses = new Set([associated]);
  let decimals: unknown;
  for (const { pubkey, account } of inventory) {
    const info = parsedInfo(account.data, 'account');
    if (account.executable || account.owner !== program || info.owner !== owner || info.mint !== mint ||
        !record(info.tokenAmount) || (decimals !== undefined && decimals !== info.tokenAmount.decimals)) {
      throw new Error('invalid_solana_history_account');
    }
    decimals = info.tokenAmount.decimals;
    if (addresses.size < 4) addresses.add(pubkey);
  }
  if (!inventory.length) {
    const account = mintAccount;
    if (!account || account.executable || account.owner !== program) throw new Error('invalid_solana_history_mint');
    decimals = parsedInfo(account.data, 'mint').decimals;
  }
  if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error('invalid_solana_history_token_decimals');
  }
  return { mint, program, decimals, addresses: [...addresses] };
}

/** Recent confirmed activity from the same genesis-bound nodes as balance and send. For incoming SPL transfers
 * the recipient token account can be in the transaction without its owner, so its signatures are needed as well. */
export async function fetchSolanaRpcHistory(
  network: SolanaRpcNetwork, owner: string, mint?: string, rpcUrls?: string[]
): Promise<HistoryElement[]> {
  const rpc = createClusterBoundSolanaRpcClient({ network, rpcUrls, failover: { maxDelayMs: 12_000 } });
  const token = mint ? await tokenScope(rpc, owner, mint) : undefined;
  const signatures = new Map<string, SignatureSource>();
  for (const address of [owner, ...(token?.addresses ?? [])]) {
    for (const { signature, slot } of await rpc.getRecentSignatures(address, RECENT_SIGNATURES)) {
      const source = signatures.get(signature) ?? { slot, addresses: new Set<string>() };
      if (source.slot !== slot) throw new Error('solana_history_slot_mismatch');
      source.addresses.add(address);
      signatures.set(signature, source);
    }
  }
  const sorted = [...signatures].sort((a, b) => b[1].slot - a[1].slot);
  // Reserve half the detail budget for token accounts. A busy SOL wallet otherwise
  // displaces incoming payments where only the token account was indexed.
  const reserved = new Set(sorted.filter(([, source]) => token && [...source.addresses].some((key) => key !== owner))
    .slice(0, RECENT_SIGNATURES / 2).map(([id]) => id));
  let remaining = RECENT_SIGNATURES - reserved.size;
  const latest = sorted.filter(([id]) => reserved.has(id) || remaining-- > 0);
  const history: HistoryElement[] = [];
  let missing = false;
  // Public nodes throttle bursts of getTransaction. Only two requests run at once.
  for (let i = 0; i < latest.length; i += 2) {
    const entries = await Promise.all(latest.slice(i, i + 2).map(async ([signature, source]) => {
      try {
        return movement(await rpc.getHistoryTransaction(signature), signature, source, owner, token);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'solana_history_transaction_unavailable') throw error;
        missing = true;
        return null;
      }
    }));
    for (const entry of entries) if (entry) history.push(entry);
  }
  if (missing && !history.length) throw new Error('solana_history_transaction_unavailable');
  return history;
}
