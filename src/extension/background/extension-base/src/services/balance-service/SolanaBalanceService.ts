import { APIItemState } from '@extension-base/api/types/networks';
import { BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS } from '@extension-base/services/balance-service/publishTiming';
import {
  type SolanaIndexerClient,
  type SolanaNativeBalance,
  type SolanaTokenBalance,
  type SolanaTokenMetadata,
} from '@extension-base/services/solana-indexer-service';
import { createSolanaPortfolioRpc } from '@extension-base/services/solana-rpc-service';
import { getSolanaNetworkKind, getSolanaRpcUrls } from '@extension-base/api/solana/transfer';
import { reconcileSuccessfulDynamicScan } from './reconcileSuccessfulScan';
import { createSolanaRpcBalanceClient } from './solanaRpcBalances';
import type State from '@extension-base/background/handlers/State';
import type { ResponseBalanceRequest, TokenGroup } from '@extension-base/background/types/types';
import type { BalanceItem } from '@extension-base/api/evm/types';
import type { FetchBalancePayload } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type { UniversalWalletFunds } from '@/util/universalWalletPassphrase';
import { isSameString } from '@/helpers';
import { withRequestTimeout } from '@/util/endpointFailover';
import { deriveAssociatedTokenAddress, SPL_TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS } from '@/util/solanaAddress';

type SolanaBalanceClient = Pick<SolanaIndexerClient, 'getBalances'> &
  Partial<Pick<SolanaIndexerClient, 'getTokenMetadataBatch' | 'verifyServiceInfo'>> & {
    // Reads token accounts by address (solanaRpcBalances.ts). Null where an account is closed or not a token account.
    getTokenAccounts?: (addresses: string[]) => Promise<Array<SolanaTokenBalance | null>>;
  };
type SolanaTokenMetadataByMint = Record<string, SolanaTokenMetadata | undefined>;

const SOLANA_FALLBACK_NETWORK = 'Solana';
const SOLANA_FALLBACK_ASSET_ID = 'SOL';
const SOLANA_FALLBACK_ICON = 'solana';
// The cold mainnet path can take over six seconds to verify both token programs.
// A positive native balance still returns immediately, and expiry never means empty.
const SOLANA_FUNDS_PROBE_TIMEOUT_MS = 12_000;
// SPL and Token-2022 amounts are u64. A mint's supply is one too, so no total of a mint's accounts can be larger.
const U64_MAX = (1n << 64n) - 1n;

export default class SolanaBalanceService {
  private serviceInfoVerified = false;

  /**
   * Without an injected client, balances come from the network's own JSON-RPC
   * nodes with failover (mainnet or devnet as the network says), never from the
   * si.soramitsu.io indexer.
   */
  constructor(
    private readonly state: State,
    private readonly injectedClient?: SolanaBalanceClient
  ) {}

  private clientFor(network: NetworkJson): SolanaBalanceClient {
    return (
      this.injectedClient ??
      createSolanaRpcBalanceClient(
        createSolanaPortfolioRpc({ network: getSolanaNetworkKind(network), rpcUrls: getSolanaRpcUrls(network) })
      )
    );
  }

  /** Whether the address holds SOL or tokens now (the Universal Wallet password checks). Read-only: nothing is
   * cached, and a failed, slow or partial read (token accounts unread) is `unknown`. */
  async probeAddressFunds(address: string): Promise<UniversalWalletFunds> {
    const network = [
      ...(this.state.networkService.activeNetworkByEcosystem.solana ?? []),
      ...Object.values(this.state.networkService.networkMap),
    ].find((candidate) => {
      try {
        return candidate?.ecosystem === 'solana' && getSolanaNetworkKind(candidate) === 'mainnet';
      } catch {
        return false;
      }
    });

    if (!network) return 'unknown';

    try {
      return await withRequestTimeout(
        async (signal): Promise<UniversalWalletFunds> => {
          let balances;
          let reader: SolanaBalanceClient;
          if (this.injectedClient) {
            await this.ensureServiceInfoVerified(this.injectedClient);
            reader = this.injectedClient;
            balances = await this.injectedClient.getBalances(address);
          } else {
            const rpc = createSolanaPortfolioRpc({
              network: 'mainnet', rpcUrls: getSolanaRpcUrls(network),
              fetchFn: (url, init) => {
                signal.throwIfAborted();
                return fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
              },
            });
            const lamports = await rpc.getBalance(address);
            if (lamports > 0) return 'funded';
            const rpcReader = createSolanaRpcBalanceClient(rpc);
            reader = rpcReader;
            balances = await rpcReader.getBalances(address, lamports);
          }
          const { native, tokens, tokensUnavailable } = balances;
          if (BigInt(native.lamports) > 0n || tokens.some(({ amount }) => amount !== '0')) return 'funded';
          return tokensUnavailable ? 'unknown' : await this.confirmEmpty(reader, address, network);
        },
        SOLANA_FUNDS_PROBE_TIMEOUT_MS,
        () => new Error('solana_funds_probe_timeout')
      );
    } catch {
      console.warn('Solana funds probe failed');

      return 'unknown';
    }
  }

  async fetchBalance({
    address,
    solanaAddress,
    networks = [],
  }: FetchBalancePayload & { solanaAddress?: string }): Promise<ResponseBalanceRequest[]> {
    const wallet = solanaAddress ?? address;

    if (!wallet) return [];

    const network = this.getSolanaNetwork(networks);

    if (!network) return [];

    try {
      const client = this.clientFor(network);

      await this.ensureServiceInfoVerified(client);

      const { native, tokens, tokensUnavailable } = await client.getBalances(wallet);
      const aggregatedTokens = this.aggregateTokenBalances(tokens);
      const metadataByMint = await this.getTokenMetadataByMint(client, aggregatedTokens);
      const unconfirmed = tokensUnavailable
        ? new Set<string>()
        : await this.unconfirmedOmissions(client, wallet, address, network, new Set(aggregatedTokens.map(({ mint }) => mint)));
      const nativeBalance = {
        balance: native.uiAmountString,
        network: network.name,
        assetId: this.getNativeAsset(network).id,
      };

      if (tokensUnavailable) {
        // SOL loaded but no service listed the token accounts. Those the wallet already knows are read on their own.
        // Every other token shown last stays, marked as not updated: an unread list never zeroes a token, and the
        // network is not a complete scan.
        this.setNativeBalance(address, network, native, APIItemState.READY, 'limited');
        const read = await this.readKnownTokens(client, wallet, address, network);
        const readMetadata = await this.getTokenMetadataByMint(client, read);
        read.forEach((token) => this.setTokenBalance(address, network, token, readMetadata[token.mint], 'limited'));
        const updated = new Set(read.map(({ mint }) => mint));

        return [
          nativeBalance,
          ...read.map(({ mint, uiAmountString }) => ({ balance: uiAmountString, network: network.name, assetId: mint })),
          ...this.markCachedBalancesErrored(address, network, ({ id, isNative }) => !isNative && !updated.has(id)),
        ];
      }

      this.setNativeBalance(address, network, native, APIItemState.READY);
      aggregatedTokens.forEach((token) => this.setTokenBalance(address, network, token, metadataByMint[token.mint]));
      reconcileSuccessfulDynamicScan(this.state, {
        address,
        network: network.name,
        observedAssetIds: aggregatedTokens.map(({ mint }) => mint),
        includes: ({ id, isNative, isUtility, type }) => type === 'solana' && !isNative && !isUtility && !unconfirmed.has(id),
      });
      // A left-out token whose absence was not confirmed keeps its last amount, marked as not updated.
      const kept = unconfirmed.size ? this.markCachedBalancesErrored(address, network, ({ id }) => unconfirmed.has(id)) : [];

      return [
        nativeBalance,
        ...aggregatedTokens.map(({ mint, uiAmountString }) => ({
          balance: uiAmountString,
          network: network.name,
          assetId: mint,
        })),
        ...kept,
      ];
    } catch {
      const cachedBalances = this.markCachedBalancesErrored(address, network);

      if (cachedBalances.length) {
        console.warn('Failed to fetch Solana balance, keeping cached balances');

        return cachedBalances;
      }

      this.setNativeBalance(address, network, undefined, APIItemState.ERROR);

      console.warn('Failed to fetch Solana balance');

      return [];
    }
  }

  /**
   * An empty listing is checked against the accounts where the owner is known or expected to hold tokens before the
   * address is reported empty: some nodes leave holdings out of the listing, and an empty address can be switched
   * away from. Funded if one of them holds a token for this owner; unknown if they cannot be read.
   */
  private async confirmEmpty(client: SolanaBalanceClient, owner: string, network: NetworkJson): Promise<UniversalWalletFunds> {
    const accounts = this.knownTokenAccounts(owner, network);
    if (!accounts.length) return 'empty';
    if (!client.getTokenAccounts) return 'unknown';
    const tokens = await client.getTokenAccounts(accounts);

    return tokens.some((token) => !!token && token.owner === owner && token.amount !== '0') ? 'funded' : 'empty';
  }

  /**
   * The registry tokens and the tokens held before, read from their own accounts while no service lists the owner's
   * accounts. Only a found amount counts: an empty or closed account does not show that the token is held nowhere else.
   */
  private async readKnownTokens(
    client: SolanaBalanceClient,
    owner: string,
    address: string,
    network: NetworkJson
  ): Promise<SolanaTokenBalance[]> {
    try {
      const accounts = this.knownTokenAccounts(owner, network, address);
      const tokens = accounts.length ? await client.getTokenAccounts?.(accounts) : undefined;

      return this.aggregateTokenBalances(
        (tokens ?? []).filter((token): token is SolanaTokenBalance => !!token && token.owner === owner && token.amount !== '0')
      );
    } catch {
      console.warn('Known Solana token accounts unavailable');

      return [];
    }
  }

  /**
   * The owner's associated accounts for the network's registry tokens, and the accounts the balance cache recorded
   * for tokens of the wallets that use this Solana address. Other wallets' accounts are left out of the read.
   */
  private knownTokenAccounts(owner: string, network: NetworkJson, address = owner): string[] {
    const keys = new Set([owner, address]);
    for (const account of this.state.keyringService?.getAllMainAccounts?.() ?? []) {
      const publicAccounts = account.meta.universalWallet?.publicAccounts ?? [];
      if (publicAccounts.some(({ ecosystem, address }) => ecosystem === 'solana' && address === owner)) keys.add(account.address);
    }
    const registry = network.assets
      .filter(({ isNative, isUtility, type }) => type === 'solana' && !isNative && !isUtility)
      .map(({ id, currencyId }) => ({ id: currencyId ?? id }) as BalanceItem);
    const cached = [...keys]
      .flatMap((key) => this.state.balanceService.balanceMap[key] ?? [])
      .flatMap(({ balances }) => balances)
      .filter((item) => item.type === 'solana' && !item.isNative && !item.isUtility && isSameString(item.name, network.name));

    return [...new Set([...registry, ...cached].flatMap((item) => this.tokenAccountCandidates(owner, item)))];
  }

  /**
   * The tokens the wallet held that a successful owner listing left out, and whose absence is not confirmed: one of
   * their accounts still holds them for this owner, or their accounts could not be read again. Some nodes answer the
   * owner listing with an incomplete list, so a listing alone must not turn a held token into 0.
   */
  private async unconfirmedOmissions(
    client: SolanaBalanceClient,
    owner: string,
    address: string,
    network: NetworkJson,
    observed: Set<string>
  ): Promise<Set<string>> {
    const omitted = (this.state.balanceService.balanceMap[address] ?? [])
      .flatMap(({ balances }) => balances)
      .filter((item) => item.type === 'solana' && !item.isNative && !item.isUtility && isSameString(item.name, network.name) &&
        !observed.has(item.id) && /[1-9]/u.test(item.total ?? ''));
    if (!omitted.length) return new Set();

    const candidates = new Map(omitted.map((item) => [item.id, this.tokenAccountCandidates(owner, item)]));
    const accounts = [...new Set([...candidates.values()].flat())];
    let reread: Map<string, SolanaTokenBalance | null> | undefined;
    if (accounts.length && client.getTokenAccounts) {
      try {
        const tokens = await client.getTokenAccounts(accounts);
        reread = new Map(accounts.map((account, index) => [account, tokens[index] ?? null]));
      } catch {
        console.warn('Solana token accounts could not be read again');
      }
    }

    return new Set(omitted.filter((item) => {
      const own = candidates.get(item.id) ?? [];
      // No account to read again, so nothing confirms the omission: keep the last amount, marked as not updated.
      if (!own.length) return true;
      if (!reread) return true;
      const mint = item.solanaTokenMint ?? item.id;

      return own.some((account) => {
        const token = reread!.get(account);
        return !!token && token.mint === mint && token.owner === owner && token.amount !== '0';
      });
    }).map(({ id }) => id));
  }

  /** Where the owner can hold a token: its last known accounts and its associated accounts. */
  private tokenAccountCandidates(owner: string, item: BalanceItem): string[] {
    const known = item.solanaTokenAccountAddresses ?? (item.solanaTokenAccountAddress ? [item.solanaTokenAccountAddress] : []);
    const programs = item.solanaTokenProgramId ? [item.solanaTokenProgramId] : [SPL_TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS];
    const associated = programs.flatMap((tokenProgramId) => {
      try {
        return [deriveAssociatedTokenAddress({ mint: item.solanaTokenMint ?? item.id, owner, tokenProgramId })];
      } catch {
        return [];
      }
    });

    return [...new Set([...known, ...associated])];
  }

  private async ensureServiceInfoVerified(client: SolanaBalanceClient): Promise<void> {
    if (this.serviceInfoVerified || !client.verifyServiceInfo) return;

    await client.verifyServiceInfo();
    this.serviceInfoVerified = true;
  }

  private getSolanaNetwork(networks: string[]): NetworkJson | undefined {
    const activeSolanaNetworks = this.state.networkService.activeNetworkByEcosystem.solana;

    if (networks.length) {
      return (
        activeSolanaNetworks.find(({ name }) => networks.some((network) => isSameString(network, name))) ??
        Object.values(this.state.networkService.networkMap).find(
          (candidate) =>
            candidate.ecosystem === 'solana' &&
            networks.some((network) => [candidate.name, candidate.chainId].some((id) => isSameString(network, id)))
        )
      );
    }

    return activeSolanaNetworks[0] ?? this.state.networkService.networkMap[SOLANA_FALLBACK_NETWORK];
  }

  private getNativeAsset(network: NetworkJson): { id: string; icon: string; precision: number; symbol: string; priceId?: string } {
    const asset = network.assets.find(({ isUtility, isNative, symbol }) => isUtility || isNative || symbol === 'SOL');

    return {
      id: asset?.id ?? SOLANA_FALLBACK_ASSET_ID,
      icon: asset?.icon ?? SOLANA_FALLBACK_ICON,
      precision: asset?.precision ?? 9,
      symbol: asset?.symbol ?? 'SOL',
      priceId: asset?.priceId,
    };
  }

  private setNativeBalance(
    address: string,
    network: NetworkJson,
    native: SolanaNativeBalance | undefined,
    state: APIItemState,
    scanCoverage: BalanceItem['scanCoverage'] = /test|dev/i.test(`${network.name} ${network.chainId}`) ? 'limited' : 'complete'
  ): void {
    const { id, icon, precision, symbol, priceId } = this.getNativeAsset(network);
    // A failed read with nothing loaded before has no amount and no load time: the balance is unknown, not 0.
    const balance = native?.uiAmountString;
    const tokenGroup = this.getOrCreateTokenGroup(address, network, id, icon, symbol, symbol, priceId);
    const balanceItem: BalanceItem = {
      address,
      icon: network.icon || icon,
      id,
      isNative: true,
      isUtility: true,
      mainNetwork: network.name,
      name: network.name,
      precision,
      relayChain: 'solana',
      reserved: '0',
      frozen: '0',
      locked: '0',
      free: balance,
      total: balance,
      transferable: balance,
      state,
      symbol,
      type: 'solana',
      timestamp: native ? Date.now() : undefined,
      assetMetadataTrust: 'verified',
      assetMetadataSource: 'registry',
      priceId,
      scanCoverage,
    };
    const existingIndex = tokenGroup.balances.findIndex(({ name }) => isSameString(name, network.name));

    if (existingIndex === -1) tokenGroup.balances.push(balanceItem);
    else tokenGroup.balances[existingIndex] = { ...tokenGroup.balances[existingIndex], ...balanceItem };

    this.state.balanceService.updateBalanceStore(network.name, balanceItem, address);
    this.state.timeoutService.lazyNext('setSolanaBalanceItem', () => this.state.balanceService.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
  }

  private markCachedBalancesErrored(
    address: string,
    network: NetworkJson,
    includes: (balance: BalanceItem) => boolean = () => true
  ): ResponseBalanceRequest[] {
    const groups = this.state.balanceService.balanceMap[address] ?? [];
    const balances: ResponseBalanceRequest[] = [];

    groups
      .filter(({ relayChain }) => isSameString(relayChain, 'solana'))
      .forEach((group) => {
        const balanceIndex = group.balances.findIndex(
          (balance) => isSameString(balance.name, network.name) && balance.timestamp !== undefined && includes(balance)
        );

      if (balanceIndex < 0) return;

      const existing = group.balances[balanceIndex];
      const balanceItem = {
        ...existing,
        state: APIItemState.ERROR,
        timestamp: existing.timestamp,
      };

      group.balances[balanceIndex] = balanceItem;
      balances.push({ assetId: balanceItem.id, balance: balanceItem.total, network: network.name });
      this.state.balanceService.updateBalanceStore(network.name, balanceItem, address);
    });

    if (balances.length) {
      this.state.timeoutService.lazyNext('setSolanaBalanceItem', () => this.state.balanceService.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
    }

    return balances;
  }

  private async getTokenMetadataByMint(
    client: SolanaBalanceClient,
    tokens: SolanaTokenBalance[]
  ): Promise<SolanaTokenMetadataByMint> {
    if (!tokens.length || !client.getTokenMetadataBatch) return {};

    const mints = [...new Set(tokens.map(({ mint }) => mint))].slice(0, 100);

    try {
      const { tokens: metadata } = await client.getTokenMetadataBatch(mints);

      return metadata.reduce<SolanaTokenMetadataByMint>((result, item) => {
        result[item.mint] = item;
        return result;
      }, {});
    } catch {
      console.warn('Failed to fetch Solana token metadata');

      return {};
    }
  }

  /**
   * Solana wallets can own more than one token account for the same mint. The
   * portfolio identity is the mint, so expose one exact, arbitrary-precision
   * balance while retaining every source account for transfer capability
   * checks. A mint changing decimals or token program is malformed indexer
   * data and must not be silently collapsed into the same AssetKey. A total
   * beyond u64 is malformed too. Tokens in frozen accounts are still held but
   * cannot be sent, so they are counted apart (`frozenAmount`).
   */
  private aggregateTokenBalances(tokens: SolanaTokenBalance[]): SolanaTokenBalance[] {
    const aggregates = new Map<
      string,
      {
        token: SolanaTokenBalance;
        amount: bigint;
        frozenAmount: bigint;
        sourceAmount: bigint;
        accounts: { address: string; amount: bigint }[];
      }
    >();

    const seen = new Set<string>();
    tokens.forEach((token) => {
      if (seen.has(token.accountAddress)) throw new Error('duplicate_solana_token_account');
      seen.add(token.accountAddress);
      if (!/^\d+$/.test(token.amount)) throw new Error(`invalid_solana_token_amount:${token.mint}`);

      const amount = BigInt(token.amount);
      if (amount > U64_MAX) throw new Error(`invalid_solana_token_amount:${token.mint}`);
      const frozenAmount = token.state === 'frozen' ? amount : 0n;
      const existing = aggregates.get(token.mint);

      if (!existing) {
        aggregates.set(token.mint, {
          token: { ...token },
          amount,
          frozenAmount,
          sourceAmount: amount,
          accounts: [{ address: token.accountAddress, amount }],
        });
        return;
      }

      if (
        existing.token.decimals !== token.decimals ||
        existing.token.program !== token.program ||
        existing.token.programId !== token.programId
      ) {
        throw new Error(`inconsistent_solana_token_identity:${token.mint}`);
      }

      existing.amount += amount;
      existing.frozenAmount += frozenAmount;
      if (existing.amount > U64_MAX) throw new Error(`invalid_solana_token_amount:${token.mint}`);
      existing.accounts.push({ address: token.accountAddress, amount });

      // Keep the primary account for older consumers of the balance record.
      if (amount > existing.sourceAmount) {
        existing.token = { ...token };
        existing.sourceAmount = amount;
      }
    });

    return [...aggregates.values()].map(({ token, amount, frozenAmount, sourceAmount, accounts }) => ({
      ...token,
      amount: amount.toString(),
      frozenAmount: frozenAmount.toString(),
      uiAmountString: this.formatRawTokenAmount(amount, token.decimals),
      // Read the largest candidates first if there are more than one RPC batch can hold.
      accountAddresses: accounts
        .sort((a, b) => a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1)
        .map(({ address }) => address),
      sourceAmount: sourceAmount.toString(),
    })) as Array<SolanaTokenBalance & { accountAddresses: string[]; frozenAmount: string; sourceAmount: string }>;
  }

  private formatRawTokenAmount(amount: bigint, decimals: number): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
      throw new Error('invalid_solana_token_decimals');
    }

    if (decimals === 0) return amount.toString();

    const padded = amount.toString().padStart(decimals + 1, '0');
    const whole = padded.slice(0, -decimals);
    const fraction = padded.slice(-decimals).replace(/0+$/, '');

    return fraction ? `${whole}.${fraction}` : whole;
  }

  private setTokenBalance(
    address: string,
    network: NetworkJson,
    token: SolanaTokenBalance,
    metadata: SolanaTokenMetadata | undefined,
    scanCoverage: BalanceItem['scanCoverage'] = /test|dev/i.test(`${network.name} ${network.chainId}`) ? 'limited' : 'complete'
  ): void {
    const aggregatedToken = token as SolanaTokenBalance & { accountAddresses?: string[]; frozenAmount?: string; sourceAmount?: string };
    const registryAsset = network.assets.find(({ id, currencyId }) => id === token.mint || currencyId === token.mint);
    const symbol = registryAsset?.symbol ?? this.getTokenSymbol(token, metadata);
    const tokenName = registryAsset?.name ?? this.getTokenName(token, metadata);
    const icon = registryAsset?.icon ?? network.icon ?? SOLANA_FALLBACK_ICON;
    const tokenGroup = this.getOrCreateTokenGroup(
      address,
      network,
      token.mint,
      icon,
      symbol,
      tokenName,
      registryAsset?.priceId
    );
    const balance = token.uiAmountString;
    // Tokens in a frozen account belong to the wallet but cannot be sent: held, not transferable.
    const frozenUnits = BigInt(aggregatedToken.frozenAmount ?? '0');
    const frozen = frozenUnits ? this.formatRawTokenAmount(frozenUnits, token.decimals) : '0';
    const transferable = frozenUnits ? this.formatRawTokenAmount(BigInt(token.amount) - frozenUnits, token.decimals) : balance;
    const balanceItem: BalanceItem = {
      address,
      icon,
      id: token.mint,
      isNative: false,
      isUtility: false,
      mainNetwork: network.name,
      name: network.name,
      precision: token.decimals,
      relayChain: 'solana',
      reserved: '0',
      frozen,
      locked: '0',
      free: balance,
      total: balance,
      transferable,
      state: APIItemState.READY,
      symbol,
      type: 'solana',
      timestamp: Date.now(),
      solanaTokenAccountAddress: token.accountAddress,
      solanaTokenAccountAddresses: aggregatedToken.accountAddresses ?? [token.accountAddress],
      solanaTokenSourceAmount: aggregatedToken.sourceAmount ?? token.amount,
      solanaTokenExtensions: metadata?.extensions ?? [],
      solanaTokenMint: token.mint,
      solanaTokenProgram: token.program,
      solanaTokenProgramId: token.programId,
      solanaTokenState: token.state,
      solanaTokenTransferFeeConfig: metadata?.transferFeeConfig ?? null,
      solanaTokenTransferHook: metadata?.transferHook ?? null,
      assetMetadataTrust: registryAsset ? 'verified' : 'unverified',
      assetMetadataSource: registryAsset ? 'registry' : 'indexer',
      priceId: registryAsset?.priceId,
      scanCoverage,
    };
    const existingIndex = tokenGroup.balances.findIndex(({ name }) => isSameString(name, network.name));

    if (existingIndex === -1) tokenGroup.balances.push(balanceItem);
    else tokenGroup.balances[existingIndex] = { ...tokenGroup.balances[existingIndex], ...balanceItem };

    this.state.balanceService.updateBalanceStore(network.name, balanceItem, address);
    this.state.timeoutService.lazyNext('setSolanaBalanceItem', () => this.state.balanceService.publishBalance(), BALANCE_PUBLISH_DELAY_MS, BALANCE_PUBLISH_MAX_WAIT_MS);
  }

  private getOrCreateTokenGroup(
    address: string,
    network: NetworkJson,
    assetId: string,
    assetIcon: string,
    symbol: string,
    tokenName = symbol,
    priceId?: string
  ): TokenGroup {
    if (!this.state.balanceService.balanceMap[address]) this.state.balanceService.balanceMap[address] = [];

    // One group per asset and network: the registry placeholder (whose relay chain is the network name, "Solana")
    // or the group restored from the balance cache is reused, never doubled. Mainnet and devnet both call their
    // native asset SOL, so the network is part of the match.
    const existing = this.state.balanceService.balanceMap[address].find(
      ({ groupId, balances }) => groupId === assetId && balances.some(({ name }) => isSameString(name, network.name))
    );

    if (existing) {
      // Groups restored from the balance cache may carry an icon from an earlier release.
      existing.icon = assetIcon;
      existing.mainNetwork = network.name;
      existing.relayChain = 'solana';
      if (priceId) existing.priceId = priceId;
      return existing;
    }

    const tokenGroup: TokenGroup = {
      balances: [],
      groupId: assetId,
      icon: assetIcon,
      mainNetwork: network.name,
      priceId,
      providers: [],
      relayChain: 'solana',
      symbol,
      tokenName,
    };

    this.state.balanceService.balanceMap[address].push(tokenGroup);

    return tokenGroup;
  }

  private getTokenSymbol(token: SolanaTokenBalance, metadata: SolanaTokenMetadata | undefined): string {
    return metadata?.symbol?.trim() || this.shortenMint(token.mint);
  }

  private getTokenName(token: SolanaTokenBalance, metadata: SolanaTokenMetadata | undefined): string {
    return metadata?.name?.trim() || token.mint;
  }

  private shortenMint(mint: string): string {
    if (mint.length <= 12) return mint;

    return `${mint.slice(0, 4)}...${mint.slice(-4)}`;
  }
}
