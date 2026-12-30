import { validateTokenGroups, filterDiscoveredTokens } from '@extension-base/services/solana-rpc-service/tokenDiscovery';
import type { SolanaParsedAccount, SolanaRpcClient, SolanaTokenAccountEntry } from '@extension-base/services/solana-rpc-service';
import type {
  SolanaTokenBalance,
  SolanaTokenMetadata,
  SolanaTokenMetadataBatchResponse,
  SolanaTokenTransferFeeConfig,
  SolanaTokenTransferHook,
  SolanaWalletBalancesResponse,
} from '@extension-base/services/solana-indexer-service';

const SPL_TOKEN_PROGRAM_ADDRESS = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM_ADDRESS = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const LAMPORTS_PER_SOL = 1_000_000_000n;

type SolanaRpcBalanceSource = Pick<SolanaRpcClient, 'getBalance' | 'getMultipleAccounts' | 'getTokenAccountsByOwner'>;

type ParsedInfo = Record<string, unknown>;

const record = (value: unknown): ParsedInfo =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as ParsedInfo) : {};

const optionalString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const parsedInfo = (account: SolanaParsedAccount): { info: ParsedInfo; type?: string } => {
  const parsed = record(record(account.data).parsed);

  return { info: record(parsed.info), type: typeof parsed.type === 'string' ? parsed.type : undefined };
};

const formatLamports = (lamports: bigint): string => {
  const fraction = (lamports % LAMPORTS_PER_SOL).toString().padStart(9, '0').replace(/0+$/u, '');

  return fraction ? `${lamports / LAMPORTS_PER_SOL}.${fraction}` : (lamports / LAMPORTS_PER_SOL).toString();
};

const toTokenBalance = (pubkey: string, account: SolanaParsedAccount, programId: string): SolanaTokenBalance | null => {
  const { info, type } = parsedInfo(account);
  const tokenAmount = record(info.tokenAmount);

  if (type !== 'account' || typeof info.mint !== 'string' || typeof tokenAmount.amount !== 'string') return null;
  if (!/^\d+$/u.test(tokenAmount.amount) || !Number.isInteger(tokenAmount.decimals)) return null;

  return {
    accountAddress: pubkey,
    amount: tokenAmount.amount,
    decimals: tokenAmount.decimals as number,
    delegatedAmount: optionalString(record(info.delegatedAmount).amount),
    isNative: info.isNative === true,
    mint: info.mint,
    owner: typeof info.owner === 'string' ? info.owner : '',
    program: programId === TOKEN_2022_PROGRAM_ADDRESS ? 'token-2022' : 'spl-token',
    programId,
    rentExemptReserve: optionalString(record(info.rentExemptReserve).amount),
    state: optionalString(info.state),
    type: 'token',
    uiAmountString: typeof tokenAmount.uiAmountString === 'string' ? tokenAmount.uiAmountString : tokenAmount.amount,
  };
};

const extensionState = (extensions: unknown[], name: string): ParsedInfo | null => {
  const found = extensions.map(record).find(({ extension }) => extension === name);

  return found ? record(found.state) : null;
};

const toTokenMetadata = (mint: string, account: SolanaParsedAccount | null, syncedAt: number): SolanaTokenMetadata => {
  const empty: SolanaTokenMetadata = {
    decimals: null,
    exists: false,
    extensions: [],
    freezeAuthority: null,
    isInitialized: null,
    mint,
    mintAuthority: null,
    name: null,
    program: 'unknown',
    programId: null,
    supply: null,
    symbol: null,
    syncedAt,
    transferFeeConfig: null,
    transferHook: null,
    uiSupplyString: null,
    uri: null,
  };

  if (!account) return empty;

  const { info, type } = parsedInfo(account);
  const program =
    account.owner === SPL_TOKEN_PROGRAM_ADDRESS ? 'spl-token' : account.owner === TOKEN_2022_PROGRAM_ADDRESS ? 'token-2022' : 'unknown';

  if (type !== 'mint' || program === 'unknown') return { ...empty, exists: true, programId: account.owner };

  const extensions = Array.isArray(info.extensions) ? info.extensions : [];
  const metadata = extensionState(extensions, 'tokenMetadata');
  const transferFee = extensionState(extensions, 'transferFeeConfig');
  const transferHook = extensionState(extensions, 'transferHook');

  return {
    ...empty,
    decimals: Number.isInteger(info.decimals) ? (info.decimals as number) : null,
    exists: true,
    extensions: extensions
      .map((entry) => record(entry).extension)
      .filter((name): name is string => typeof name === 'string'),
    freezeAuthority: optionalString(info.freezeAuthority),
    isInitialized: typeof info.isInitialized === 'boolean' ? info.isInitialized : null,
    mintAuthority: optionalString(info.mintAuthority),
    name: optionalString(metadata?.name),
    program,
    programId: account.owner,
    supply: optionalString(info.supply),
    symbol: optionalString(metadata?.symbol),
    transferFeeConfig: transferFee ? (transferFee as unknown as SolanaTokenTransferFeeConfig) : null,
    transferHook: transferHook ? (transferHook as unknown as SolanaTokenTransferHook) : null,
    uri: optionalString(metadata?.uri),
  };
};

async function readTokenGroups(rpc: SolanaRpcBalanceSource, wallet: string): Promise<SolanaTokenAccountEntry[][]> {
  // Some nodes throttle parallel owner requests. If either lookup needs
  // discovery, use the complete inventory from that request for both programs.
  // Keep this local to the scan so concurrent refreshes cannot share results.
  let inventory: SolanaTokenAccountEntry[] | undefined;
  const capture = (entries: SolanaTokenAccountEntry[]) => { inventory = entries; };
  const spl = await rpc.getTokenAccountsByOwner(wallet, SPL_TOKEN_PROGRAM_ADDRESS, 'confirmed', capture);
  const newer = inventory ? [] : await rpc.getTokenAccountsByOwner(wallet, TOKEN_2022_PROGRAM_ADDRESS, 'confirmed', capture);
  if (inventory) {
    return [filterDiscoveredTokens(inventory, SPL_TOKEN_PROGRAM_ADDRESS), filterDiscoveredTokens(inventory, TOKEN_2022_PROGRAM_ADDRESS)];
  }
  const groups = [spl, newer];
  validateTokenGroups(wallet, groups);
  return groups;
}

/**
 * Wallet balances read straight from Solana JSON-RPC (native SOL plus SPL Token
 * and Token-2022 accounts), in the same shape the indexer used, so balances
 * never depend on the si.soramitsu.io indexer. Empty token accounts are left
 * out. Classic SPL tokens get their names from the registry; Token-2022 mints
 * may carry their own name and symbol.
 *
 * The SOL balance does not wait on the token accounts: some public nodes serve
 * `getBalance` but refuse `getTokenAccountsByOwner`, and SOL is still worth
 * showing. Unread token accounts are reported as such, never as "no tokens".
 */
export function createSolanaRpcBalanceClient(rpc: SolanaRpcBalanceSource) {
  return {
    async getBalances(wallet: string, nativeLamports?: number): Promise<SolanaWalletBalancesResponse> {
      const [lamports, tokenAccounts] = await Promise.all([
        nativeLamports ?? rpc.getBalance(wallet),
        readTokenGroups(rpc, wallet).catch(() => {
          console.warn('Solana token accounts unavailable');

          return undefined;
        }),
      ]);
      const [splAccounts, token2022Accounts] = tokenAccounts ?? [[], []];
      const tokens = [
        ...splAccounts.map(({ account, pubkey }) => toTokenBalance(pubkey, account, SPL_TOKEN_PROGRAM_ADDRESS)),
        ...token2022Accounts.map(({ account, pubkey }) => toTokenBalance(pubkey, account, TOKEN_2022_PROGRAM_ADDRESS)),
      ].filter((token): token is SolanaTokenBalance => token !== null && token.amount !== '0');

      return {
        native: {
          decimals: 9,
          lamports: lamports.toString(),
          mint: 'SOL',
          type: 'native',
          uiAmountString: formatLamports(BigInt(lamports)),
        },
        syncedAt: Date.now(),
        tokens,
        total: tokens.length + 1,
        wallet,
        ...(tokenAccounts ? {} : { tokensUnavailable: true }),
      };
    },

    /**
     * Reads the given token accounts directly, not through the owner listing, to check what a listing left out. Null
     * where an account is closed or is not a token account. Same batch size as the mint reads below.
     */
    async getTokenAccounts(addresses: string[]): Promise<Array<SolanaTokenBalance | null>> {
      const accounts: Array<SolanaParsedAccount | null> = [];
      for (let start = 0; start < addresses.length; start += 10) {
        accounts.push(...await rpc.getMultipleAccounts(addresses.slice(start, start + 10)));
      }
      if (accounts.length !== addresses.length) throw new Error('solana_token_accounts_unavailable');

      return addresses.map((address, index) => {
        const account = accounts[index];
        if (!account || (account.owner !== SPL_TOKEN_PROGRAM_ADDRESS && account.owner !== TOKEN_2022_PROGRAM_ADDRESS)) return null;

        return toTokenBalance(address, account, account.owner);
      });
    },

    async getTokenMetadataBatch(mints: string[]): Promise<SolanaTokenMetadataBatchResponse> {
      const syncedAt = Date.now();
      // Mainnet PublicNode rejects larger requests. Preserve request order across batches.
      const accounts: Array<SolanaParsedAccount | null> = [];
      for (let start = 0; start < mints.length; start += 10) {
        accounts.push(...await rpc.getMultipleAccounts(mints.slice(start, start + 10)));
      }

      return {
        syncedAt,
        tokens: mints.map((mint, index) => toTokenMetadata(mint, accounts[index], syncedAt)),
        total: mints.length,
      };
    },
  };
}
