import { APIItemState } from '@extension-base/api/types/networks';
import type { NetworkName, BuyProvider } from '@/interfaces';
import type { NetworkJson } from '@extension-base/types';
import type { BalanceItem } from '@extension-base/api/evm/types';
import type { BasePriceJson, TokenGroup } from '@extension-base/background/types/types';
import { FPNumber } from '@/sora/number';
import { getNativeAssetName } from '@/extension/background/extension-base/src/background/handlers/utils';
import { SORA_NETWORK_NAME, SORA_UTILITY_ASSET } from '@/consts/sora';
import { ALL_NETWORKS } from '@/consts/networks';
import { RAMP_API_KEY, MOONPAY_API_KEY } from '@/consts/global';
import { BASE_URLS_PREFIX } from '@/consts/urls';
import { isSameString, isSora } from '@/helpers';
import { moonPayBuyAvailability } from '@/helpers/buyProviders';
import { getSummaryTransferableBalance, isNetworkGroup } from '@/helpers/common';
import { matchesNetworkSelection } from '@/helpers/networkSelection';
import { formatDecimalString } from '@/helpers/numbers';
import { getBalancePrice, getCanonicalAssetId, holdingBalance } from '@/portfolio/assetIdentity';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export function getTransferableBalanceInNetwork(token: TokenGroup, network: string) {
  return token.balances?.find(({ name }) => name.toLowerCase() === network.toLowerCase())?.transferable ?? '0';
}

function defaultSortingCurrencies(currencies: TokenGroup[], { tokenPriceMap }: BasePriceJson, network: NetworkName) {
  const relayChains = [];
  const networks = useNetworksStore().networks;
  const address = useAccountsStore().selectedWallet.address;

  const currenciesThatReady = currencies.filter(({ balances }) =>
    balances.some(({ state }) => state === APIItemState.READY)
  );

  const currenciesPending = currencies.filter(({ balances }) =>
    balances.every(({ state }) => state === APIItemState.PENDING)
  );

  const currenciesWithError = currencies.filter(({ balances }) =>
    balances.every(({ state }) => state === APIItemState.ERROR)
  );

  const currenciesWithAssetsAndWithFiatBalance = currenciesThatReady.filter(
    ({ balances, priceId }) => balances.some(({ total }) => total !== '0') && tokenPriceMap[priceId ?? ''] !== 0
  );

  const currenciesWithAssetsAndWithoutFiatBalance = currenciesThatReady.filter(
    ({ balances, priceId }) => balances.some(({ total }) => total !== '0') && tokenPriceMap[priceId ?? ''] === 0
  );

  const currenciesWithoutAssets = currenciesThatReady.filter(({ balances }) =>
    balances.every(({ total }) => total === '0')
  );

  const dotIndex = currenciesWithoutAssets.findIndex(({ symbol }) => symbol === 'dot');

  if (dotIndex !== -1) {
    const dot = currenciesWithoutAssets.splice(dotIndex, 1)[0];

    relayChains.push(dot);
  }

  const ksmIndex = currenciesWithoutAssets.findIndex(({ symbol }) => symbol === 'ksm');

  if (ksmIndex !== -1) {
    const ksm = currenciesWithoutAssets.splice(ksmIndex, 1)[0];

    relayChains.push(ksm);
  }

  currenciesWithAssetsAndWithFiatBalance.sort((currency1, currency2) => {
    const totalFiatBalanceOne = +getSummaryTransferableBalance(currency1, network, networks, address);
    const totalFiatBalanceTwo = +getSummaryTransferableBalance(currency2, network, networks, address);

    const tokenPriceOne = tokenPriceMap[currency1.priceId ?? ''] ?? 0;
    const tokenPriceTwo = tokenPriceMap[currency2.priceId ?? ''] ?? 0;

    return totalFiatBalanceTwo * tokenPriceTwo - totalFiatBalanceOne * tokenPriceOne;
  });

  currenciesWithAssetsAndWithoutFiatBalance.sort((currency1, currency2) => {
    const totalFiatBalanceOne = +getSummaryTransferableBalance(currency1, network, networks, address);
    const totalFiatBalanceTwo = +getSummaryTransferableBalance(currency2, network, networks, address);

    return totalFiatBalanceTwo - totalFiatBalanceOne;
  });

  currenciesWithoutAssets.sort(({ symbol: symbol1 }, { symbol: symbol2 }) => symbol1.localeCompare(symbol2));

  return [
    ...currenciesWithAssetsAndWithFiatBalance,
    ...currenciesWithAssetsAndWithoutFiatBalance,
    ...relayChains,
    ...currenciesWithoutAssets,
    ...currenciesPending,
    ...currenciesWithError,
  ];
}

function getProviderUrl(name: BuyProvider, asset: string, address: string, trustedCountryCode: string | null) {
  if (name === 'moonpay' && moonPayBuyAvailability(asset, trustedCountryCode) === 'restricted') return null;

  const { MOONPAY, RAMP } = BASE_URLS_PREFIX;

  const provider = {
    // MoonPay ignores a `walletAddress` that comes without a server-made signature, so the link leaves it out and
    // MoonPay asks for the address. BuyPopup copies it for the user first.
    moonpay: `${MOONPAY}/?apiKey=${MOONPAY_API_KEY}&currencyCode=${asset.toLowerCase()}&showWalletAddressForm=true`,
    ramp: `${RAMP}/?swapAsset=${asset.toUpperCase()}&userAddress=${address}&hostApiKey=${RAMP_API_KEY}`,
  };

  return provider[name];
}

function getCurrencyOptions(tokenGroup: TokenGroup[]) {
  return tokenGroup.map(({ groupId, symbol: _symbol, icon, relayChain, tokenName }) => {
    const assetUpper = _symbol.toUpperCase();
    const filteredOptions = tokenGroup.filter(({ symbol }) => symbol === _symbol);
    const label = filteredOptions.length > 1 ? `${assetUpper} (${relayChain.toUpperCase()})` : assetUpper;

    return {
      name: getNativeAssetName(label).toUpperCase(),
      value: groupId,
      subName: tokenName,
      icon,
    };
  });
}

// Unit separator: it cannot occur in registry asset ids or network names.
const TRANSFER_ASSET_OPTION_SEPARATOR = '\u001f';

type TransferAssetOption = {
  name: string;
  value: string;
  subName: string;
  icon: string;
};

type TransferAssetOptionsParams = {
  prices?: Record<string, number>;
  isNetworkAvailable?: (network: NetworkJson) => boolean;
};

function getTransferAssetOptionValue(assetId: string, network: string) {
  return `${assetId}${TRANSFER_ASSET_OPTION_SEPARATOR}${network}`;
}

function parseTransferAssetOptionValue(value: string) {
  const index = value.indexOf(TRANSFER_ASSET_OPTION_SEPARATOR);

  if (index === -1) return { assetId: value, network: '' };

  return { assetId: value.slice(0, index), network: value.slice(index + 1) };
}

function toPositiveNumber(value: unknown) {
  const amount = Number(value ?? 0);

  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

// One option per (asset, network) balance. The same registry id can exist on several
// networks (DOT on Polkadot and Polkadot AssetHub, DAI on Arbitrum One and OP Mainnet),
// so the network is part of both the label and the value.
function getTransferAssetOptions(
  groups: TokenGroup[],
  getNetwork: (name: string) => NetworkJson | undefined,
  { prices = {}, isNetworkAvailable = () => true }: TransferAssetOptionsParams = {}
): TransferAssetOption[] {
  const values = new Set<string>();

  const entries = groups.flatMap((group) =>
    group.balances.flatMap((balance) => {
      const network = getNetwork(balance.name);

      if (!network || !isNetworkAvailable(network)) return [];

      const value = getTransferAssetOptionValue(balance.id, network.name);

      if (values.has(value)) return [];

      values.add(value);

      const symbol = getNativeAssetName(group.symbol || balance.symbol).toUpperCase();
      const total = toPositiveNumber(balance.total);
      const formattedTotal = formatDecimalString(balance.total ?? '0');

      return [
        {
          option: {
            name: `${symbol} · ${network.name}`,
            value,
            subName: group.tokenName ? `${group.tokenName} · ${formattedTotal}` : formattedTotal,
            icon: group.icon,
          },
          // Only orders the list; no fiat value is shown in the picker.
          fiat: total * toPositiveNumber(getBalancePrice({ network, balance, group, prices }).unitPrice),
          total,
          symbol,
          rank: network.rank ?? Number.POSITIVE_INFINITY,
          networkName: network.name,
        },
      ];
    })
  );

  entries.sort(
    (a, b) =>
      b.fiat - a.fiat ||
      Number(b.total > 0) - Number(a.total > 0) ||
      a.symbol.localeCompare(b.symbol) ||
      a.rank - b.rank ||
      a.networkName.localeCompare(b.networkName)
  );

  return entries.map(({ option }) => option);
}

// Network-scoped asset lookup: the asset id may be a registry id, a group id or a
// canonical id (AssetHub `currencyId`, Solana mint) from the portfolio. A registry id
// match on the network wins; only when no balance on the network matches does it fall
// back to the id-only match that older routes relied on.
function findTransferAssetGroup(groups: TokenGroup[] = [], assetId: string, network: string) {
  if (!assetId) return undefined;

  const findOnNetwork = (matches: (group: TokenGroup, balance: BalanceItem) => boolean) =>
    groups.find((group) =>
      group.balances.some((balance) => isSameString(balance.name, network) && matches(group, balance))
    );

  const networkGroup = network
    ? (findOnNetwork((_, balance) => isSameString(balance.id, assetId)) ??
      findOnNetwork(
        (group, balance) => isSameString(group.groupId, assetId) || isSameString(getCanonicalAssetId(balance), assetId)
      ))
    : undefined;

  return networkGroup ?? groups.find(({ balances }) => balances.some(({ id }) => isSameString(id, assetId)));
}

// The asset page's lookup: the group a route's asset id names, on the route's network when it carries one.
// A balance's registry id wins. A group id or an on-chain id (links from before rows were keyed by the registry
// id) only matches when no registry id does, because an on-chain id can name two assets of one network.
function findAssetGroup(groups: TokenGroup[] = [], assetId: string, network = '') {
  if (!assetId) return undefined;

  const find = (matches: (group: TokenGroup, balance: BalanceItem) => boolean) =>
    groups.find((group) =>
      group.balances.some((balance) => (!network || isSameString(balance.name, network)) && matches(group, balance))
    );

  return (
    find((_, balance) => balance.id === assetId) ??
    find((group, balance) => group.groupId === assetId || getCanonicalAssetId(balance) === assetId)
  );
}

function getUtilityAsset(balances: TokenGroup[], _network: NetworkName) {
  return balances.find(({ balances }) =>
    balances.some(({ name, isUtility }) => isSameString(name, _network) && isUtility)
  )!;
}

/**
 * The price the portfolio trusts (`getBalancePrice`) for the group's balance on this network that `matches`, by
 * default the first one there (the balance a send moves), or `null` when there is none. A token group's price id is
 * never lent to its balance, so a token without a trusted price has no fiat value rather than $0.
 */
export function getTransferAssetPrice(
  group: TokenGroup | undefined,
  network: NetworkJson | undefined,
  prices: Record<string, number>,
  matches: (balance: BalanceItem) => boolean = () => true
): number | null {
  const balance = network
    ? group?.balances?.find((item) => isSameString(item.name, network.name) && matches(item))
    : undefined;

  if (!network || !balance) return null;

  const { unitPrice } = getBalancePrice({ network, balance, group, prices });

  return unitPrice === null ? null : Number(unitPrice);
}

const getXORCurrency = (balances: TokenGroup[]) => {
  return balances.find(({ symbol }) => symbol === SORA_UTILITY_ASSET && isSora(SORA_NETWORK_NAME))!;
};

// A field the user has not filled in, or a fee still being quoted, counts as 0 here, as these checks were written to
// expect. FPNumber reads an empty string as NaN, which would show "Insufficient balance" for an empty form.
const enteredAmount = (value: string | number | null | undefined): string | number =>
  value === '' || value === null || value === undefined ? 0 : value;

function calcTransferableSendMinusFee(
  currency: TokenGroup | undefined,
  network: NetworkName,
  fee: string,
  checkED = false,
  destNetFee?: string
) {
  if (currency === undefined) return '0';

  const isCrossChain = destNetFee !== undefined;

  const currencyBalance = currency.balances.find(({ name }) => name.toLowerCase() === network.toLowerCase());

  // A group without a balance on this network has nothing to send there.
  if (currencyBalance === undefined) return '0';

  const precision = currencyBalance.precision;
  const transferable = currencyBalance.transferable ?? '0';

  const transferableFP = new FPNumber(enteredAmount(transferable), precision);
  const destNetFeeFP = new FPNumber(enteredAmount(destNetFee), precision);

  // ED берем с запасом + 10%
  const existentialDeposit = FPNumber.fromCodecValue(currencyBalance.existentialDeposit ?? '0', precision).mul(
    new FPNumber(1.1, precision)
  );

  // Для Utility ассета вычитаем origin fee, тк origin fee всегда списывается в Utility ассете
  // также проверяем existentialDeposit и дополнительно оставляем на балансе 10% от комисии
  if (currencyBalance.isUtility) {
    const amountSubFee = transferableFP.sub(new FPNumber(enteredAmount(fee), precision));
    const amountSubFeeSubDestFee = isCrossChain ? amountSubFee.sub(destNetFeeFP) : amountSubFee;
    const amountSubFeeSubDestFeeSubED = checkED
      ? amountSubFeeSubDestFee.sub(existentialDeposit)
      : amountSubFeeSubDestFee;

    return FPNumber.lt(amountSubFeeSubDestFeeSubED, FPNumber.ZERO) ? '0' : amountSubFeeSubDestFeeSubED.toString();
  }

  // вычитаем CrossChain комиссию и проверяем existentialDeposit для ORML ассета
  if (isCrossChain) {
    const amountSubDestFee = transferableFP.sub(destNetFeeFP);
    const amountSubDestFeeSubED = checkED ? amountSubDestFee.sub(existentialDeposit) : amountSubDestFee;

    return FPNumber.lt(amountSubDestFeeSubED, FPNumber.ZERO) ? '0' : amountSubDestFeeSubED.toString();
  }

  return transferable;
}

function isValidAmountAsset(
  currency: TokenGroup | undefined,
  network: NetworkName,
  fee: string,
  amount: string,
  checkED = false,
  destFee?: string
) {
  const maxSendFP = new FPNumber(calcTransferableSendMinusFee(currency, network, fee, checkED, destFee));

  // если sendAsset !== Utility, то: если количество токенов равно нулю, то транзакция невалидна
  // если  sendAsset === Utility, то: если количество токенов за вычетом комиссии равно нулю, то транзакция невалидна
  if (FPNumber.isEqualTo(maxSendFP, FPNumber.ZERO)) return false;

  // если syncedAmount меньше или равен максимальному количеству токенов, то транзакция валидна
  return FPNumber.lte(new FPNumber(enteredAmount(amount)), maxSendFP);
}

function filterBalanceItemsByNetwork(balance: BalanceItem, selectedNetwork: string) {
  const accountsStore = useAccountsStore();
  const networksStore = useNetworksStore();
  const network: NetworkJson = networksStore.getNetwork(balance.name);
  return matchesNetworkSelection(network, selectedNetwork, accountsStore.selectedWallet.address);
}

export function getSummaryTransferableBalanceFilteredByActiveNetworks(
  token: TokenGroup,
  network: string = ALL_NETWORKS
) {
  if (!isNetworkGroup(network)) return getTransferableBalanceInNetwork(token, network);

  const networksStore = useNetworksStore();
  const address = useAccountsStore().selectedWallet.address;

  return (
    token.balances?.reduce((sum, { state, name, transferable }) => {
      const entry: NetworkJson = networksStore.getNetwork(name);

      if (state === APIItemState.READY && entry?.active && transferable && matchesNetworkSelection(entry, network, address)) {
        sum += +transferable;
      }

      return sum;
    }, 0) ?? 0
  );
}

/** Groups total only loaded members. A single network can also show its last confirmed amount after a failed refresh. */
export function getAssetPageBalances(token: TokenGroup, network: string = ALL_NETWORKS) {
  const balances = token?.balances ?? [];
  if (!isNetworkGroup(network)) {
    const balance = balances.find(({ name }) => isSameString(name, network));
    const selected = balance ? [balance] : [];

    return { selected, counted: selected };
  }

  const networksStore = useNetworksStore();
  const address = useAccountsStore().selectedWallet.address;
  const selected = balances.filter(({ name }) => {
    const entry = networksStore.getNetwork(name);
    return entry?.active && matchesNetworkSelection(entry, network, address);
  });

  return { selected, counted: selected.filter(({ state }) => state === APIItemState.READY) };
}

/** Keep the header and the expanded breakdown on the same amounts, including fully locked holdings. */
export function getAssetBalanceTotals(balances: BalanceItem[]) {
  const sum = (read: (balance: BalanceItem) => string | undefined) =>
    balances.reduce((result, balance) => {
      const amount = new FPNumber(read(balance) ?? '0');
      return amount.isFinity() && amount.isGteZero() ? result.add(amount) : result;
    }, FPNumber.ZERO).toString();

  return {
    reserved: sum(({ reserved }) => reserved),
    frozen: sum(({ frozen }) => frozen),
    transferable: sum(({ transferable }) => transferable),
    totalLocked: sum(({ locked }) => locked),
    total: sum(holdingBalance),
  };
}

export {
  getCurrencyOptions,
  getTransferAssetOptions,
  getTransferAssetOptionValue,
  parseTransferAssetOptionValue,
  findTransferAssetGroup,
  findAssetGroup,
  getProviderUrl,
  defaultSortingCurrencies,
  getUtilityAsset,
  getXORCurrency,
  calcTransferableSendMinusFee,
  isValidAmountAsset,
  filterBalanceItemsByNetwork,
};
