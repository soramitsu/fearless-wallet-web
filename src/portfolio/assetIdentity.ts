import { APIItemState } from '@extension-base/api/types/networks';
import type { BalanceItem, NetworkScanState } from '@extension-base/api/evm/types';
import type { NetworkJson } from '@extension-base/types';
import type { AccountJson, TokenGroup } from '@extension-base/background/types/types';
import type { AssetPreferenceSource } from '@/portfolio/legacyPreferences305';
import { FPNumber } from '@/sora/number';
import { createAssetKey, type AssetKeyParts } from '@/portfolio/assetKey';
import { createZeroDefaultRule, isTestnetNetwork } from '@/portfolio/zeroRule';
import { isUntrustedAsset, type UntrustedAssetCheck } from '@/portfolio/untrustedAssets';
import { WalletEcosystem } from '@/interfaces';
import { mobileChainMatches } from '@/helpers/mobileChain';

export { createAssetKey, type AssetKeyParts };

export type AssetPreference = 'auto' | 'shown' | 'hidden';
export type AssetMetadataTrust = 'verified' | 'unverified' | 'missing';
export type AssetMetadataSource = 'registry' | 'chain' | 'indexer' | 'tokenList';
export type PriceTrust = 'canonicalAsset' | 'curatedGroup' | 'unavailable';
export type NetworkScanCoverage = 'complete' | 'catalogOnly' | 'limited';
export type PortfolioMode = 'view' | 'manage';

export interface PortfolioAsset {
  key: string;
  keyParts: AssetKeyParts;
  groupId: string;
  networkName: string;
  networkIcon: string;
  assetId: string;
  name: string;
  symbol: string;
  icon: string;
  /** The total balance (free + reserved): what the wallet holds, including staked and locked funds. */
  balanceText: string;
  /** The part of the balance that can be sent now; shown as a secondary line when it differs. */
  transferableText: string;
  hasBalance: boolean;
  fiatValue: string | null;
  hasPrice: boolean;
  unitPrice: string | null;
  priceChangePercent: string | null;
  priceTrust: PriceTrust;
  trust: AssetMetadataTrust;
  source: AssetMetadataSource;
  preference: AssetPreference;
  preferenceSource: AssetPreferenceSource;
  hidden: boolean;
  isNative: boolean;
  isUtility: boolean;
  isTestnet: boolean;
  isReady: boolean;
  /** No provider answered and no balance was ever loaded: the row says so and is never shown or counted as zero. */
  balanceUnavailable?: boolean;
  /** The last update failed; any amount shown is the last one a provider confirmed. */
  balanceFailed?: boolean;
  timestamp?: number;
}

export interface PortfolioNetworkSection {
  key: string;
  name: string;
  icon: string;
  ecosystem: string;
  chainId: string;
  address: string;
  /** Fiat of the displayed, non-hidden, non-testnet rows, so subtotals add up to the header total. */
  subtotal: string;
  hasPricedAssets: boolean;
  isTestnet: boolean;
  latestTimestamp?: number;
  lastAttempt?: number;
  stale: boolean;
  error?: string;
  coverage: NetworkScanCoverage;
  assets: PortfolioAsset[];
  detectedAssets: PortfolioAsset[];
}

export interface PortfolioSectionsInput {
  groups: TokenGroup[];
  networks: NetworkJson[];
  prices: Record<string, number>;
  priceChanges?: Record<string, number>;
  preferences: Record<string, AssetPreference>;
  addressForNetwork: (network: NetworkJson) => string;
  scanStates?: Record<string, NetworkScanState>;
  surfaceDiscoveredAssets?: boolean;
  /** Search includes verified zero and hidden assets without changing saved preferences. */
  search?: string;
  isSelectedNetwork?: (network: NetworkJson) => boolean;
  /** `view` applies the visibility rules; `manage` lists every verified asset, zero and hidden ones included. */
  mode?: PortfolioMode;
  /** View filter: drop zero-balance rows. Never written to preferences, so a later deposit shows up. */
  hideZero?: boolean;
  /** View filter: keep hidden rows, flagged `hidden`, instead of dropping them. */
  showHidden?: boolean;
  /** Show testnet networks; their value is never counted either way. */
  showTestnets?: boolean;
  /** The one zero rule for Auto rows. Defaults to the shared list plus the wallet's favourite networks. */
  isDefaultVisibleAtZero?: (network: NetworkJson, asset: PortfolioAsset) => boolean;
  /** Networks the wallet holds an account for. A funded verified asset is shown even outside this scope. */
  walletScope?: (network: NetworkJson) => boolean;
  /** A strict network filter (the Popular, Favourites or single-network selection). */
  networkFilter?: (network: NetworkJson) => boolean;
  isTestnet?: (network: NetworkJson) => boolean;
  /** Registry assets whose registry price is not trusted. Defaults to the shared `untrustedAssets` list. */
  isUntrusted?: UntrustedAssetCheck;
  preferenceSource?: (key: string) => AssetPreferenceSource;
}

/**
 * The id of a balance row within its network: the registry `assets[].id`, or the mint or jetton master of a
 * detected token. Rows, preferences, routes and the balance cache are keyed by it. A Substrate `currencyId` is not
 * an identity: it is unique only together with the asset type (Acala tDOT and GLMR, Karura RMRK and taiKSM, and
 * Bifrost vKSM and vsKSM share one).
 */
export function getPortfolioAssetId(balance: Pick<BalanceItem, 'id' | 'solanaTokenMint'>): string {
  return balance.solanaTokenMint ?? balance.id;
}

/**
 * The on-chain id (`currencyId` when the registry has one). The reviewed cross-chain routes are keyed by it, and
 * links written before rows were keyed by the registry id may still carry it. It can name two assets of one network.
 */
export function getCanonicalAssetId(balance: BalanceItem): string {
  return (
    balance.solanaTokenMint ??
    balance.currencyId ??
    balance.id
  );
}

/**
 * The key parts of a balance's row: its network's ecosystem (the relay chain of a network that names none), chain id
 * and asset id.
 */
function balanceKeyParts(network: NetworkJson, balance: BalanceItem, group?: Pick<TokenGroup, 'relayChain'>): AssetKeyParts {
  return {
    ecosystem: String(network.ecosystem ?? balance.relayChain ?? group?.relayChain ?? 'unknown').toLowerCase(),
    chainId: String(network.chainId || network.name),
    assetId: getPortfolioAssetId(balance),
  };
}

/** The price the portfolio trusts for one asset, as its row carries it (`PortfolioAsset`). */
export interface AssetPriceDecision {
  priceTrust: PriceTrust;
  /** The price of one unit; `null` when no price is bound to this exact asset, or the bound price is unknown or 0. */
  unitPrice: string | null;
  /** The 24 h change of that price, in percent, when known. */
  priceChangePercent: string | null;
}

/** A unit quote belongs to a whole token group only when all its networks agree. */
export function sharedAssetPrice(quotes: readonly (AssetPriceDecision | undefined)[]) {
  const [first] = quotes;

  if (!first?.unitPrice || quotes.some((quote) => quote?.unitPrice !== first.unitPrice)) return null;

  return {
    unitPrice: first.unitPrice,
    priceChangePercent: quotes.every((quote) => quote?.priceChangePercent === first.priceChangePercent)
      ? first.priceChangePercent
      : null,
  };
}

interface AssetPriceInput {
  network: NetworkJson;
  testnet: boolean;
  balance: BalanceItem;
  assetId: string;
  key: string;
  registryAsset: NetworkJson['assets'][number] | undefined;
  prices: Record<string, number>;
  priceChanges: Record<string, number>;
  isUntrusted: UntrustedAssetCheck;
}

function decideAssetPrice({
  network,
  testnet,
  balance,
  assetId,
  key,
  registryAsset,
  prices,
  priceChanges,
  isUntrusted,
}: AssetPriceInput): AssetPriceDecision {
  // A price contributes to fiat totals only when it is bound to this exact
  // canonical asset. Legacy group/symbol price ids are intentionally ignored.
  // An asset on the shared untrusted list has no price, whatever the registry or an indexer says.
  // Some test coins still carry the price id of their mainnet counterpart in the registry.
  const untrusted = testnet || isUntrusted(network, registryAsset?.id ?? assetId);
  const hasRegistryPriceBinding = !untrusted && Boolean(registryAsset?.priceId);
  const hasExplicitAssetKeyPriceBinding =
    !untrusted &&
    balance.assetMetadataTrust === 'verified' &&
    Boolean(balance.priceId) &&
    balance.priceAssetKey === key;
  const priceTrust: PriceTrust = hasRegistryPriceBinding || hasExplicitAssetKeyPriceBinding
    ? 'canonicalAsset'
    : 'unavailable';
  const priceId = hasRegistryPriceBinding ? registryAsset?.priceId : hasExplicitAssetKeyPriceBinding ? balance.priceId : undefined;
  const trustedPrice = priceTrust !== 'unavailable' && priceId ? prices[priceId] : undefined;
  const unitPrice = Number.isFinite(trustedPrice) && Number(trustedPrice) > 0 ? String(trustedPrice) : null;
  const priceChange = priceTrust !== 'unavailable' && priceId ? priceChanges[priceId] : undefined;
  const priceChangePercent = priceChange !== undefined && Number.isFinite(priceChange) && priceChange > -100 ? String(priceChange) : null;

  return { priceTrust, unitPrice, priceChangePercent };
}

export interface BalancePriceInput {
  network: NetworkJson;
  balance: BalanceItem;
  /** The balance's token group, whose relay chain names the ecosystem of a network that has none. */
  group?: Pick<TokenGroup, 'relayChain'>;
  prices: Record<string, number>;
  priceChanges?: Record<string, number>;
  /** Defaults to the shared `untrustedAssets` list, as in `buildPortfolioSections`. */
  isUntrusted?: UntrustedAssetCheck;
}

/**
 * The price the portfolio trusts for one balance: the decision behind its row's `unitPrice`, `hasPrice` and
 * `priceTrust`, for a screen that shows one asset and must say what the wallet's list says. An unverified token (a
 * TON jetton, an SPL token, an ERC-20 token found through the token lists), an asset on the untrusted list and a
 * registry asset without a price have none, whatever price id their token group carries.
 */
export function getBalancePrice({
  network,
  balance,
  group,
  prices,
  priceChanges = {},
  isUntrusted = isUntrustedAsset,
}: BalancePriceInput): AssetPriceDecision {
  const keyParts = balanceKeyParts(network, balance, group);

  return decideAssetPrice({
    network,
    testnet: isTestnetNetwork(network),
    balance,
    assetId: keyParts.assetId,
    key: createAssetKey(keyParts),
    registryAsset: findRegistryAsset(network, balance),
    prices,
    priceChanges,
    isUntrusted,
  });
}

export function findRegistryAsset(network: NetworkJson, balance: BalanceItem): NetworkJson['assets'][number] | undefined {
  const ecosystem = String(network.ecosystem ?? balance.relayChain ?? '').toLowerCase();
  const normalizeId = (value: unknown): string => {
    const id = String(value ?? '').trim();
    return ecosystem === 'evm' || ecosystem === 'ethereum' || ecosystem.includes('ethereum') ? id.toLowerCase() : id;
  };
  const rowId = normalizeId(getPortfolioAssetId(balance));
  const exact = network.assets.find((asset) => normalizeId(asset.id) === rowId);
  if (exact) return exact;

  // A token that only carries its on-chain id (an SPL mint, an Iroha asset) names its registry asset by it. Only an
  // unambiguous match counts, so a shared `currencyId` never resolves to the other asset.
  const ids = [balance.solanaTokenMint, balance.currencyId, balance.id]
    .filter((item): item is string => Boolean(item))
    .map(normalizeId);
  const candidates = network.assets.filter((asset) =>
    [asset.id, asset.currencyId]
      .filter((item): item is string => Boolean(item))
      .some((candidate) => ids.includes(normalizeId(candidate)))
  );

  return candidates.length === 1 ? candidates[0] : undefined;
}

function metadataSource(ecosystem: string, verified: boolean): AssetMetadataSource {
  if (verified) return 'registry';
  if (ecosystem === 'ton') return 'chain';
  return 'indexer';
}

function scanCoverage(ecosystem: string, network: NetworkJson, balance: BalanceItem): NetworkScanCoverage {
  if (balance.scanCoverage) return balance.scanCoverage;
  if (ecosystem === 'ton') return 'complete';
  if (ecosystem === 'solana') return /test|dev/i.test(`${network.name} ${network.chainId}`) ? 'limited' : 'complete';
  if (ecosystem === 'bitcoin') {
    const discovery = balance as BalanceItem & { bitcoinAddresses?: unknown[] };
    return discovery.bitcoinAddresses?.length ? 'complete' : 'limited';
  }
  if (ecosystem === 'iroha') return 'complete';
  return 'catalogOnly';
}

const coverageRank: Record<NetworkScanCoverage, number> = { complete: 2, catalogOnly: 1, limited: 0 };

const searchText = ({ symbol, name }: Pick<PortfolioAsset, 'symbol' | 'name'>): string => `${symbol} ${name}`.toLowerCase();

// From the start of a word, so "dot" finds DOT but not every token on Polkadot Asset Hub.
const namesNetwork = ({ name }: NetworkJson, query: string): boolean => ` ${name.toLowerCase()}`.includes(` ${query}`);

/** Best first: the exact symbol, a symbol prefix, a word of the name, any part of either, then its network only. */
function searchRank(asset: Pick<PortfolioAsset, 'symbol' | 'name'>, query: string): number {
  const symbol = asset.symbol.toLowerCase();

  if (symbol === query) return 0;
  if (symbol.startsWith(query)) return 1;
  if (asset.name.toLowerCase().split(/\s+/u).some((word) => word.startsWith(query))) return 2;
  if (searchText(asset).includes(query)) return 3;
  return 4;
}

const isHeld = ({ balanceText }: PortfolioAsset): boolean => new FPNumber(balanceText).isGreaterThan(FPNumber.ZERO);

function compareByValue(left: PortfolioAsset, right: PortfolioAsset): number {
  if (left.fiatValue !== null || right.fiatValue !== null) {
    const leftValue = new FPNumber(left.fiatValue ?? '-1');
    const rightValue = new FPNumber(right.fiatValue ?? '-1');
    if (!leftValue.eq(rightValue)) return rightValue.gt(leftValue) ? 1 : -1;
  }
  return left.symbol.localeCompare(right.symbol) || left.key.localeCompare(right.key);
}

function compareSectionsByValue(left: PortfolioNetworkSection, right: PortfolioNetworkSection): number {
  if (left.hasPricedAssets !== right.hasPricedAssets) return left.hasPricedAssets ? -1 : 1;
  if (left.hasPricedAssets && right.hasPricedAssets && left.subtotal !== right.subtotal) {
    return new FPNumber(right.subtotal).gt(new FPNumber(left.subtotal)) ? 1 : -1;
  }
  return left.name.localeCompare(right.name);
}

function decimalAmount(value: unknown): string {
  try {
    const amount = new FPNumber(String(value ?? '0').trim());
    return amount.isFinity() && amount.isGteZero() ? amount.toString() : '0';
  } catch {
    return '0';
  }
}

/** A failed balance with nothing loaded before it. Its amount is unknown, which `holdingBalance` would turn into 0. */
function isBalanceUnavailable(balance: BalanceItem): boolean {
  return (
    balance.state === APIItemState.ERROR &&
    [balance.total, balance.free, balance.transferable].every((value) => value === undefined || value === null)
  );
}

/**
 * What the wallet holds on this row: the total balance (free + reserved on Substrate, where staked and locked funds
 * live inside free or reserved). Every other ecosystem reports `total === transferable`.
 */
export function holdingBalance(balance: BalanceItem): string {
  return decimalAmount(balance.total ?? balance.free ?? balance.transferable ?? '0');
}

function transferableBalance(balance: BalanceItem): string {
  return decimalAmount(balance.transferable ?? balance.total ?? balance.free ?? '0');
}

function assetDisplayName(
  group: TokenGroup,
  balance: BalanceItem,
  registryAsset?: NetworkJson['assets'][number]
): string {
  const registryName = registryAsset?.name?.trim();
  if (registryName) return registryName;
  const value = group.tokenName?.trim();
  if (value) return value;
  return balance.symbol || group.symbol || '';
}

const ecosystemOf = (network: NetworkJson): string => String(network.ecosystem ?? 'unknown').toLowerCase();
const isEvmEcosystem = (ecosystem: string): boolean => ecosystem === 'evm' || ecosystem.includes('ethereum');

/** Whether a row adds its fiat to subtotals and to the header total. */
const countsTowardsTotal = (asset: PortfolioAsset): boolean =>
  !asset.hidden && !asset.isTestnet && asset.trust === 'verified' && asset.hasBalance && asset.fiatValue !== null;

function withSubtotal(section: PortfolioNetworkSection): PortfolioNetworkSection {
  const counted = section.assets.filter(countsTowardsTotal);

  return {
    ...section,
    subtotal: counted.reduce((sum, asset) => sum.add(new FPNumber(asset.fiatValue!)), FPNumber.ZERO).toString(),
    hasPricedAssets: counted.length > 0,
  };
}

/** Whether `next` replaces `current` as the one row of their shared key: loaded first, then funded, then newer. */
const supersedesRow = (next: PortfolioAsset, current: PortfolioAsset): boolean => {
  if (next.isReady !== current.isReady) return next.isReady;
  if (next.hasBalance !== current.hasBalance) return next.hasBalance;

  return (next.timestamp ?? 0) > (current.timestamp ?? 0);
};

const compareAssets = (left: PortfolioAsset, right: PortfolioAsset): number => {
  if (left.hasBalance !== right.hasBalance) return left.hasBalance ? -1 : 1;
  if (left.fiatValue !== null || right.fiatValue !== null) {
    const leftValue = new FPNumber(left.fiatValue ?? '-1');
    const rightValue = new FPNumber(right.fiatValue ?? '-1');
    if (!leftValue.eq(rightValue)) return rightValue.gt(leftValue) ? 1 : -1;
  }
  return left.symbol.localeCompare(right.symbol) || left.key.localeCompare(right.key);
};

export function buildPortfolioSections({
  groups,
  networks,
  prices,
  priceChanges = {},
  preferences,
  addressForNetwork,
  scanStates = {},
  surfaceDiscoveredAssets = true,
  search = '',
  isSelectedNetwork = () => false,
  mode = 'view',
  hideZero = false,
  showHidden = false,
  showTestnets = false,
  isDefaultVisibleAtZero,
  walletScope = () => true,
  networkFilter = () => true,
  isTestnet = (network) => isTestnetNetwork(network),
  isUntrusted = isUntrustedAsset,
  preferenceSource = (key) => (preferences[key] && preferences[key] !== 'auto' ? 'explicit' : 'auto'),
}: PortfolioSectionsInput): PortfolioNetworkSection[] {
  const networkByName = new Map(networks.map((network) => [network.name.toLowerCase(), network]));
  const sections = new Map<string, PortfolioNetworkSection>();
  const query = mode === 'manage' ? '' : search.trim().toLowerCase();
  const placedRows = new Map<string, { asset: PortfolioAsset; rows: PortfolioAsset[] }>();
  // One row per key. The background keeps one balance per (network, asset); should a second one appear (a
  // placeholder beside the loaded balance), the loaded, funded, newer one is the row, and nothing is counted twice.
  const placeRow = (rows: PortfolioAsset[], asset: PortfolioAsset): void => {
    const placed = placedRows.get(asset.key);

    if (!placed) {
      rows.push(asset);
      placedRows.set(asset.key, { asset, rows });
      return;
    }
    if (!supersedesRow(asset, placed.asset)) return;

    placed.rows.splice(placed.rows.indexOf(placed.asset), 1);
    rows.push(asset);
    placedRows.set(asset.key, { asset, rows });
  };
  let zeroRule: ((network: NetworkJson, asset: PortfolioAsset) => boolean) | undefined = isDefaultVisibleAtZero;
  const showsAtZero = (network: NetworkJson, asset: PortfolioAsset): boolean => {
    if (!zeroRule) {
      const rule = createZeroDefaultRule({
        networks,
        isTestnet,
        isFavourite: (candidate) => Boolean(candidate.favorite?.includes(addressForNetwork(candidate))),
      });
      zeroRule = (candidate, candidateAsset) => rule(candidate, candidateAsset.key);
    }

    return zeroRule(network, asset);
  };

  groups.forEach((group) => {
    group.balances.forEach((balance) => {
      const network = networkByName.get(balance.name.toLowerCase());
      if (!network || !networkFilter(network)) return;

      const testnet = isTestnet(network);
      if (testnet && !showTestnets) return;

      const keyParts = balanceKeyParts(network, balance, group);
      const { ecosystem, chainId, assetId } = keyParts;
      const key = createAssetKey(keyParts);
      const registryAsset = findRegistryAsset(network, balance);
      const verified = balance.assetMetadataTrust === 'verified' || Boolean(registryAsset);
      const trust: AssetMetadataTrust = balance.assetMetadataTrust ?? (verified ? 'verified' : assetId ? 'unverified' : 'missing');
      const balanceText = holdingBalance(balance);
      const amount = new FPNumber(balanceText);
      const hasBalance = amount.isGreaterThan(FPNumber.ZERO);
      // Never hide money behind a scope heuristic: a funded verified asset stays visible and counted.
      if (!walletScope(network) && !(hasBalance && trust === 'verified')) return;

      const preference = preferences[key] ?? 'auto';
      const hidden = preference === 'hidden';
      const { priceTrust, unitPrice, priceChangePercent } = decideAssetPrice({
        network,
        testnet,
        balance,
        assetId,
        key,
        registryAsset,
        prices,
        priceChanges,
        isUntrusted,
      });
      const fiatValue = unitPrice === null ? null : amount.mul(new FPNumber(unitPrice)).toString();
      const asset: PortfolioAsset = {
        key,
        keyParts,
        groupId: group.groupId,
        networkName: network.name,
        networkIcon: network.icon,
        assetId,
        name: assetDisplayName(group, balance, registryAsset),
        symbol: (registryAsset?.symbol || balance.symbol || group.symbol || '').toUpperCase(),
        icon: registryAsset?.icon || group.icon,
        balanceText,
        transferableText: transferableBalance(balance),
        hasBalance,
        fiatValue,
        hasPrice: unitPrice !== null,
        unitPrice,
        priceChangePercent,
        priceTrust,
        trust,
        source: balance.assetMetadataSource ?? metadataSource(ecosystem, verified),
        preference,
        preferenceSource: preferenceSource(key),
        hidden,
        isNative: Boolean(balance.isNative),
        isUtility: Boolean(balance.isUtility),
        isTestnet: testnet,
        isReady: balance.state === APIItemState.READY,
        balanceUnavailable: isBalanceUnavailable(balance),
        balanceFailed: balance.state === APIItemState.ERROR,
        timestamp: balance.timestamp,
      };
      const sectionKey = `${ecosystem}:${chainId}`;
      const explicitScan = scanStates[network.name];
      const section = sections.get(sectionKey) ?? {
        key: sectionKey,
        name: network.name,
        icon: network.icon,
        ecosystem,
        chainId,
        address: addressForNetwork(network),
        subtotal: '0',
        hasPricedAssets: false,
        isTestnet: testnet,
        latestTimestamp: explicitScan?.lastSuccess,
        lastAttempt: explicitScan?.lastAttempt,
        stale: explicitScan?.stale ?? false,
        error: explicitScan?.error,
        coverage: explicitScan?.coverage ?? scanCoverage(ecosystem, network, balance),
        assets: [],
        detectedAssets: [],
      };

      if (!explicitScan && balance.timestamp && (!section.latestTimestamp || balance.timestamp > section.latestTimestamp)) {
        section.latestTimestamp = balance.timestamp;
      }
      const assetCoverage = scanCoverage(ecosystem, network, balance);
      if (!explicitScan && coverageRank[assetCoverage] < coverageRank[section.coverage]) section.coverage = assetCoverage;

      const networkMatches = Boolean(query) && namesNetwork(network, query);
      const answersSearch = !query || networkMatches || searchText(asset).includes(query);
      if (!answersSearch) return;

      if (query && trust === 'verified') {
        const listsZero = Boolean(section.address) && (networkMatches || isSelectedNetwork(network) || !testnet);
        if (hasBalance || asset.balanceUnavailable || listsZero) placeRow(section.assets, asset);
      } else if (mode === 'manage') {
        // Every verified asset, every holding, and every asset with an explicit choice, so any hide can be undone.
        if (trust === 'verified' || hasBalance || preference !== 'auto') placeRow(section.assets, asset);
      } else if (hidden) {
        if (showHidden && (trust === 'verified' || hasBalance)) placeRow(section.assets, asset);
      } else if (trust === 'verified') {
        const showsZero = preference === 'shown' || showsAtZero(network, asset);
        if (hasBalance || asset.balanceUnavailable || (!hideZero && showsZero)) placeRow(section.assets, asset);
      } else if (hasBalance) {
        if (preference === 'shown') placeRow(section.assets, asset);
        else if (surfaceDiscoveredAssets) placeRow(section.detectedAssets, asset);
      }

      sections.set(sectionKey, section);
    });
  });

  // Search results: holdings first, by value; then the closest matches, on popular networks first.
  const compareSearchAssets = (left: PortfolioAsset, right: PortfolioAsset): number => {
    if (isHeld(left) !== isHeld(right)) return isHeld(left) ? -1 : 1;
    if (isHeld(left)) return compareByValue(left, right);
    return (
      searchRank(left, query) - searchRank(right, query) ||
      Number(right.isNative) - Number(left.isNative) ||
      left.symbol.localeCompare(right.symbol) ||
      left.key.localeCompare(right.key)
    );
  };
  const holds = (section: PortfolioNetworkSection): boolean =>
    section.assets.some(isHeld) || section.detectedAssets.some(isHeld);
  const bestRank = (section: PortfolioNetworkSection): number =>
    Math.min(...section.assets.map((asset) => searchRank(asset, query)));
  const networkRank = (section: PortfolioNetworkSection): number => {
    const rank = networkByName.get(section.name.toLowerCase())?.rank;
    return Number.isFinite(rank) ? Number(rank) : Number.POSITIVE_INFINITY;
  };
  const compareSearchSections = (left: PortfolioNetworkSection, right: PortfolioNetworkSection): number => {
    if (holds(left) !== holds(right)) return holds(left) ? -1 : 1;
    if (holds(left)) return compareSectionsByValue(left, right);
    return (
      bestRank(left) - bestRank(right) ||
      // Two unranked networks give NaN, which falls through to the name.
      networkRank(left) - networkRank(right) ||
      left.name.localeCompare(right.name)
    );
  };

  return [...sections.values()]
    .filter((section) => section.assets.length > 0 || section.detectedAssets.length > 0)
    .map((section) =>
      withSubtotal({
        ...section,
        assets: [...section.assets].sort(query ? compareSearchAssets : compareAssets),
        detectedAssets: [...section.detectedAssets].sort((left, right) => left.symbol.localeCompare(right.symbol)),
      })
    )
    .sort(query ? compareSearchSections : compareSectionsByValue);
}

/** Keeps the rows a predicate accepts, recomputes subtotals, and drops sections left without rows. */
export function filterSectionAssets(
  sections: PortfolioNetworkSection[],
  keep: (asset: PortfolioAsset, section: PortfolioNetworkSection) => boolean
): PortfolioNetworkSection[] {
  return sections
    .map((section) =>
      withSubtotal({
        ...section,
        assets: section.assets.filter((asset) => keep(asset, section)),
        detectedAssets: section.detectedAssets.filter((asset) => keep(asset, section)),
      })
    )
    .filter((section) => section.assets.length > 0 || section.detectedAssets.length > 0);
}

/**
 * Search over the built sections: a network-name match keeps the whole network, otherwise only rows whose symbol or
 * name match remain, and a network with no matching row is dropped (no empty headers).
 */
export function filterSectionsBySearch(sections: PortfolioNetworkSection[], query: string | undefined): PortfolioNetworkSection[] {
  const search = query?.trim().toLowerCase() ?? '';
  if (!search) return sections;

  return filterSectionAssets(
    sections,
    (asset, section) =>
      section.name.toLowerCase().includes(search) || `${asset.symbol} ${asset.name}`.toLowerCase().includes(search)
  );
}

// A balance nobody could load is not a zero balance: its network stays with the funded ones, saying it failed.
const sectionHasBalance = (section: PortfolioNetworkSection): boolean =>
  [...section.assets, ...section.detectedAssets].some(({ hasBalance, balanceUnavailable }) => hasBalance || balanceUnavailable);

/** Networks that hold something (or whose balance could not be loaded) apart from networks that only hold zero rows. */
export function splitZeroSections(sections: PortfolioNetworkSection[]): {
  funded: PortfolioNetworkSection[];
  zeroOnly: PortfolioNetworkSection[];
} {
  return {
    funded: sections.filter(sectionHasBalance),
    zeroOnly: sections.filter((section) => !sectionHasBalance(section)),
  };
}

type ScopedAccount = Pick<AccountJson, 'chains' | 'universalWallet'>;
type ScopedWallet = {
  ethereumAddress?: string;
  bitcoinAddress?: string;
  solanaAddress?: string;
  irohaAddress?: string;
  walletEcosystem?: WalletEcosystem;
  isMobile?: boolean;
};

/** The account ecosystems a wallet holds (`substrate`, `evm`, `ton`, `bitcoin`, `solana`, `iroha`). */
export function walletAccountEcosystems(account: ScopedAccount | undefined, wallet: ScopedWallet): Set<string> {
  const ecosystems = new Set<string>();
  const publicAccounts = account?.universalWallet?.publicAccounts ?? [];

  if (!Array.isArray(publicAccounts) || publicAccounts.some((member) => !member || typeof member.ecosystem !== 'string')) return ecosystems;
  publicAccounts.forEach(({ ecosystem, address }) => {
    if (typeof address === 'string' && address.trim()) ecosystems.add(String(ecosystem));
  });
  if (!publicAccounts.length) {
    if (wallet.walletEcosystem && wallet.walletEcosystem !== WalletEcosystem.Substrate) ecosystems.add(wallet.walletEcosystem);
    else ecosystems.add(WalletEcosystem.Substrate);
  }
  if (wallet.ethereumAddress?.trim()) ecosystems.add(WalletEcosystem.Evm);
  if (wallet.bitcoinAddress?.trim()) ecosystems.add(WalletEcosystem.Bitcoin);
  if (wallet.solanaAddress?.trim()) ecosystems.add(WalletEcosystem.Solana);
  if (wallet.irohaAddress?.trim()) ecosystems.add(WalletEcosystem.Iroha);

  return ecosystems;
}

/**
 * The networks a wallet holds an account for: EVM networks need its EVM account, every other network an account of
 * the network's ecosystem, and a mobile-imported wallet only covers the chains it was imported with (the 3.0.5 rule).
 */
export function scopeNetworksToWallet(
  account: ScopedAccount | undefined,
  wallet: ScopedWallet
): (network: NetworkJson) => boolean {
  const ecosystems = walletAccountEcosystems(account, wallet);
  const mobileChains = wallet.isMobile ? account?.chains : undefined;

  return (network) => {
    if (mobileChains && !mobileChainMatches(network, mobileChains)) return false;

    const ecosystem = ecosystemOf(network);
    return ecosystems.has(isEvmEcosystem(ecosystem) ? WalletEcosystem.Evm : ecosystem);
  };
}

export interface PortfolioSummary {
  /** Fiat of every visible, priced, non-testnet holding: the header total. */
  total: string;
  changeAmount: string;
  changePercent: string;
  /** Funded verified assets the user hid; they are excluded from `total`. */
  hiddenCount: number;
  hiddenValue: string;
  hiddenFundedKeys: string[];
  /** Every hidden asset Manage lists for this wallet, funded or not (the "Hidden (N)" filter). */
  hiddenAssetCount: number;
  /** Hidden test-network assets, listed under "Hidden (N)" only while testnets are shown. */
  hiddenTestnetAssetCount: number;
  /** Funded verified test-network assets the user did not hide; never counted, labelled while testnets are off. */
  testnetFundedCount: number;
  /** Visible funded assets without a trusted price. */
  unpricedCount: number;
  /**
   * Visible, non-testnet assets whose balance no provider could load. `total` cannot include them, so it is then a
   * part of what the wallet holds, and the header says so instead of passing it off as the whole.
   */
  unavailableCount: number;
  /** A counted native holding sits on a network with nomination pools, whose stakes are outside free + reserved. */
  poolStakesExcluded: boolean;
  /**
   * Funded tokens the wallet found that are not on the verified list, not hidden and not added by the owner. They are
   * never counted; the list names how many there are so they can be reviewed (Manage assets, "Found, not verified").
   */
  unverifiedHeldCount: number;
}

export type PortfolioSummaryInput = Omit<
  PortfolioSectionsInput,
  'preferences' | 'mode' | 'hideZero' | 'showHidden' | 'showTestnets' | 'surfaceDiscoveredAssets' | 'isDefaultVisibleAtZero'
> & { preferences?: Record<string, AssetPreference> };

/** One network's part of the wallet: the network filter offers these first, largest first (`summarizePortfolio`). */
export interface PortfolioNetworkTotal {
  name: string;
  icon: string;
  /** Fiat of the holdings the total counts on this network. */
  value: string;
  /** Verified holdings with a balance here that are not hidden, priced or not. */
  fundedCount: number;
  isTestnet: boolean;
}

/**
 * The wallet-wide value: every verified holding with a balance, independent of the zero rule, Hide zero and the
 * display filters. Hidden assets go to `hiddenValue`, unpriced ones to `unpricedCount`, and testnets are never counted
 * (only how many hold funds, so the list can say they are not shown).
 */
export function buildPortfolioSummary(input: PortfolioSummaryInput): PortfolioSummary {
  return summarizePortfolio(input).summary;
}

const compareNetworkTotals = (left: PortfolioNetworkTotal, right: PortfolioNetworkTotal): number => {
  const leftValue = new FPNumber(left.value);
  const rightValue = new FPNumber(right.value);
  if (!leftValue.eq(rightValue)) return rightValue.gt(leftValue) ? 1 : -1;

  return right.fundedCount - left.fundedCount || left.name.localeCompare(right.name);
};

/** A price change is relative to the previous value. A fractional change of 1 means the price doubled. */
export function previousFiatValue(current: FPNumber, change: FPNumber): FPNumber {
  const denominator = FPNumber.ONE.add(change);
  return denominator.isGreaterThan(FPNumber.ZERO) ? current.div(denominator) : current;
}

/**
 * The summary and, from the same pass, each network the wallet holds something on with what it is worth: the list's
 * network filter offers those networks without building the portfolio a second time.
 */
export function summarizePortfolio(input: PortfolioSummaryInput): { summary: PortfolioSummary; networks: PortfolioNetworkTotal[] } {
  const networksByChainId = new Map(input.networks.map((network) => [String(network.chainId || network.name), network]));
  const sections = buildPortfolioSections({
    ...input,
    preferences: input.preferences ?? {},
    mode: 'manage',
    showTestnets: true,
    surfaceDiscoveredAssets: false,
  });
  let total = FPNumber.ZERO;
  let priorTotal = FPNumber.ZERO;
  let hiddenValue = FPNumber.ZERO;
  const hiddenFundedKeys: string[] = [];
  let unpricedCount = 0;
  let unavailableCount = 0;
  let hiddenAssetCount = 0;
  let hiddenTestnetAssetCount = 0;
  let testnetFundedCount = 0;
  let poolStakesExcluded = false;
  let unverifiedHeldCount = 0;

  const networks: PortfolioNetworkTotal[] = [];

  sections.forEach((section) => {
    let networkValue = FPNumber.ZERO;
    let fundedCount = 0;

    section.assets.forEach((asset) => {
      if (asset.isTestnet) {
        if (asset.hidden) hiddenTestnetAssetCount += 1;
        else if (asset.trust === 'verified' && asset.hasBalance) {
          testnetFundedCount += 1;
          fundedCount += 1;
        }
        return;
      }
      if (asset.hidden) hiddenAssetCount += 1;
      else if (asset.balanceUnavailable) unavailableCount += 1;
      else if (asset.trust !== 'verified' && asset.hasBalance && asset.preference !== 'shown') unverifiedHeldCount += 1;
      if (asset.trust !== 'verified' || !asset.hasBalance) return;

      if (asset.hidden) {
        hiddenFundedKeys.push(asset.key);
        if (asset.fiatValue !== null) hiddenValue = hiddenValue.add(new FPNumber(asset.fiatValue));
        return;
      }
      fundedCount += 1;
      if (asset.isNative || asset.isUtility) {
        poolStakesExcluded ||= Boolean(networksByChainId.get(section.chainId)?.options?.includes('poolStaking'));
      }
      if (asset.priceTrust === 'unavailable' || asset.fiatValue === null) {
        unpricedCount += 1;
        return;
      }

      const current = new FPNumber(asset.fiatValue);
      total = total.add(current);
      networkValue = networkValue.add(current);
      const change = new FPNumber(asset.priceChangePercent ?? '0').div(FPNumber.HUNDRED);
      priorTotal = priorTotal.add(previousFiatValue(current, change));
    });

    if (fundedCount > 0) {
      networks.push({
        name: section.name,
        icon: section.icon,
        value: networkValue.toString(),
        fundedCount,
        isTestnet: section.isTestnet,
      });
    }
  });

  const changeAmount = total.sub(priorTotal);
  const changePercent = priorTotal.isZero()
    ? FPNumber.ZERO
    : changeAmount.div(priorTotal).mul(FPNumber.HUNDRED);

  return {
    summary: {
      total: total.toString(),
      changeAmount: changeAmount.toString(),
      changePercent: changePercent.toString(),
      hiddenCount: hiddenFundedKeys.length,
      hiddenValue: hiddenValue.toString(),
      hiddenFundedKeys: hiddenFundedKeys.sort(),
      hiddenAssetCount,
      hiddenTestnetAssetCount,
      testnetFundedCount,
      unpricedCount,
      unavailableCount,
      poolStakesExcluded,
      unverifiedHeldCount,
    },
    networks: networks.sort(compareNetworkTotals),
  };
}
