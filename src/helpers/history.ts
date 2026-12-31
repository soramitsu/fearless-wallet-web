import { parseEther } from 'ethers';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type {
  HistoryElement,
  GiantsquidHistoryItem,
  SubqueryHistory,
  HistoryServiceType,
  NetworkName,
  SoraHistoryElement,
  TonEvent,
} from '@/interfaces';
import type { History } from '@/stores/networks/types';
import { FPNumber } from '@/sora/number';
import { TransactionType } from '@/interfaces';
import { firstCharToUp, isSameString, isSora, isTonNetwork } from '@/helpers';
import { findAssetGroup } from '@/helpers/currencies';
import { evmBalanceChange, evmQuantity } from '@/history/evmHistory';
import { getCanonicalAssetId } from '@/portfolio/assetIdentity';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export enum TransferType {
  Outgoing = 'outgoing',
  Incoming = 'incoming',
}

function getType(historyElement: HistoryElement, networkName?: NetworkName): TransactionType {
  if (isSora(networkName ?? '')) return TransactionType.sora;

  if (isTonNetwork(networkName ?? '')) return TransactionType.ton;

  if (historyElement.transfer) return TransactionType.transfer;
  if (historyElement.reward) return TransactionType.reward;

  return TransactionType.extrinsic;
}

// SubQuery puts the outcome on the extrinsic. An explicit null still means pending.
export function getHistorySuccess({ success, extrinsic }: HistoryElement) {
  return success === undefined ? extrinsic?.success : success;
}

function soraTransferParties(element: SoraHistoryElement) {
  return {
    from: element.data?.from ?? element.dataFrom,
    to: element.data?.to ?? element.dataTo,
  };
}

function getSignTransfer(historyElement: HistoryElement, address: string, networkName: NetworkName) {
  const type = getType(historyElement, networkName);

  if (type === TransactionType.sora) {
    const element = historyElement as unknown as SoraHistoryElement;

    if (element.method === 'transfer') {
      const { from, to } = soraTransferParties(element);
      const owner = element.address || address;
      if (owner && to === owner && from !== owner) return '+';
    }
    return element.method === 'rewarded' ? '+' : '-';
  }

  if (type === TransactionType.ton) {
    const element = historyElement as unknown as TonEvent;

    // HistoryService groups TON swaps by the received jetton, even when this wallet initiated the swap.
    if (element.method === 'swap') return '+';
    return element.isOutEvent ? '-' : '+';
  }

  if (type === TransactionType.transfer) {
    const { transfer } = historyElement;
    const from = transfer?.from ?? '';

    return from.toLowerCase() !== address.toLowerCase() ? '+' : '-';
  }

  return '';
}

function getTypeFormatted(historyElement: HistoryElement, address: string, networkName: NetworkName) {
  const type = getType(historyElement, networkName);

  if (type === TransactionType.ton) {
    const element = historyElement as unknown as TonEvent;

    if (element.method === 'swap') return element.method;
    return element.isOutEvent ? TransferType.Outgoing : TransferType.Incoming;
  }

  if (type === TransactionType.sora) {
    const element = historyElement as unknown as SoraHistoryElement;

    return element.module;
  }

  const signTransfer = getSignTransfer(historyElement, address, networkName);

  if (type === TransactionType.transfer) {
    return signTransfer === '+' ? TransferType.Incoming : TransferType.Outgoing;
  }

  return firstCharToUp(type);
}

function getHumanFeeValue(value: string, networkName: NetworkName) {
  const network: NetworkJson = useNetworksStore().getNetwork(networkName);
  const asset = network.assets.find((asset) => asset.isUtility) ?? network.assets.find((asset) => asset.isNative);
  const precision =
    asset?.precision ??
    useAccountsStore()
      .balances.flatMap(({ balances }) => balances)
      .find(({ id, name, isUtility }) => {
        if (asset) return id === asset.id && (!name || isSameString(name, networkName));

        return isUtility && isSameString(name, networkName);
      })?.precision;

  // Rendering a raw fee as whole tokens can overstate it by many orders of magnitude.
  if (precision == null) return null;
  const scaled = FPNumber.fromCodecValue(value, precision);
  const provider = network.externalApi?.history?.type;
  return provider === 'blockscout' || provider === 'vicscan' ? scaled.value.toNumber() : scaled.toNumber();
}

function getHistoryBalance(assetId: string, networkName: NetworkName) {
  const groups = useAccountsStore().balances as unknown as TokenGroup[];
  const group = findAssetGroup(groups, assetId, networkName);
  const balances = group?.balances.filter(({ name }) => isSameString(name, networkName));

  return (
    balances?.find(({ id }) => id === assetId) ??
    balances?.find((balance) => getCanonicalAssetId(balance) === assetId) ??
    balances?.[0]
  );
}

function getHumanTransferFee(historyElement: HistoryElement, networkName: NetworkName) {
  const networksStore = useNetworksStore();
  const network: NetworkJson = networksStore.getNetwork(networkName);
  const historyType = network.externalApi?.history?.type;
  const type = getType(historyElement, networkName);

  if (type === TransactionType.sora || type === TransactionType.ton) {
    const element = historyElement as unknown as SoraHistoryElement | TonEvent;
    const { networkFee } = element;

    // A fee the provider did not report is unknown, not zero.
    if (networkFee === undefined || networkFee === null) return null;

    return getHumanFeeValue(networkFee, networkName);
  }

  const { transfer } = historyElement;

  if (type === TransactionType.transfer) {
    const { fee } = transfer!;

    if (fee == null) return null;

    if (historyType === 'oklink' || historyType === 'etherscan') return +fee;

    return getHumanFeeValue(fee, networkName);
  }

  return 0;
}

function getHistoryValue(
  historyElement: HistoryElement,
  assetId: string,
  networkName: NetworkName,
  address: string,
  showBalanceChange = false
) {
  const networksStore = useNetworksStore();
  const network: NetworkJson = networksStore.getNetwork(networkName);
  const historyType = network.externalApi?.history?.type;
  const signTransfer = getSignTransfer(historyElement, address, networkName);
  const type = getType(historyElement, networkName);
  const withFee = showBalanceChange && signTransfer === '-';

  if (type === TransactionType.sora) {
    const element = historyElement as unknown as SoraHistoryElement;

    const dataValue =
      element.data?.value ?? element.data?.amount ?? element.data?.baseAssetAmount ?? element.data?.maxAdditional ?? 0;

    const targetValue = +(element.data?.targetAssetAmount ?? 0);

    // SORA charges network fees in XOR, including for transfers and swaps of other tokens.
    const utility = network.assets.find((asset) => asset.isUtility);
    const isUtility = utility?.id === assetId || utility?.currencyId === assetId ||
      getHistoryBalance(assetId, networkName)?.isUtility;
    const fee = withFee && isUtility ? getHumanTransferFee(historyElement, networkName) : 0;
    if (showBalanceChange && element.method === 'transfer') {
      const { from, to } = soraTransferParties(element);
      if (element.execution?.success === false || (from && from === to)) {
        return { signTransfer: fee ? '-' : '', value: fee, targetValue };
      }
    }

    return { signTransfer, value: +dataValue + (fee ?? 0), targetValue };
  }

  // A call without a transfer or reward has no reported token amount.
  if (type === TransactionType.extrinsic) return { signTransfer: '', value: null };
  const balance = getHistoryBalance(assetId, networkName);
  if (balance?.precision == null) return { signTransfer: '', value: null };

  if (type === TransactionType.ton) {
    const element = historyElement as unknown as TonEvent;
    const swap = element.method === 'swap';
    if ((swap || showBalanceChange) && element.success === false) return { signTransfer: '', value: 0 };
    if (showBalanceChange && !swap && element.from && element.from === element.to) {
      return { signTransfer: '', value: 0 };
    }
    const amount = swap ? element.amountOut : element.amount;
    if (amount == null || !/^\d+$/u.test(amount)) return { signTransfer: '', value: null };

    return { signTransfer, value: +FPNumber.fromCodecValue(amount, balance.precision) };
  }

  const { transfer, reward } = historyElement;

  if (type === TransactionType.transfer && transfer) {
    if (showBalanceChange && (historyType === 'etherscan' || historyType === 'blockscout' || historyType === 'vicscan')) {
      const outgoing = isSameString(transfer.from, address);
      const incoming = isSameString(transfer.to, address);
      const native = Boolean(balance.isUtility || balance.isNative);
      try {
        const fee = !outgoing || !native || transfer.fee == null
          ? null
          : historyType === 'etherscan' ? parseEther(transfer.fee) : evmQuantity(transfer.fee);
        if (fee !== null && fee < 0n) return { signTransfer: '', value: null };
        const delta = evmBalanceChange(
          outgoing, incoming, native, historyElement.success ?? null, evmQuantity(transfer.amount), fee
        );
        if (delta === null) return { signTransfer: '', value: null };
        const sign = delta < 0n ? '-' : delta > 0n ? '+' : '';
        const magnitude = delta < 0n ? -delta : delta;
        return { signTransfer: sign, value: +FPNumber.fromCodecValue(magnitude, balance.precision) };
      } catch {
        return { signTransfer: '', value: null };
      }
    }
    const value =
      historyType === 'oklink' ? +transfer.amount : +FPNumber.fromCodecValue(transfer.amount, balance.precision);
    // SOL history already reports the net balance change. Token amounts and gas use different units.
    const includeFee =
      withFee && network.ecosystem !== 'solana' && historyType !== 'solana' && (balance.isUtility || balance.isNative);
    const fee = includeFee ? getHumanTransferFee(historyElement, networkName) : 0;

    // Indexers retain the requested amount after a failed call. Only the sender's native
    // fee changes the balance on a failure or self-transfer. Details still show the request.
    const substrate = historyType === 'subquery' || historyType === 'subsquid' || historyType === 'giantsquid';
    const evm = network.ecosystem === 'ethereum' || network.ecosystem === 'ethereumBased';
    if (showBalanceChange && (substrate || evm)) {
      const success = getHistorySuccess(historyElement);
      if (success === null) return { signTransfer: '', value: null };
      const self = withFee && (evm ? isSameString(transfer.to, address) : transfer.to === address);
      if (success === false || self) return { signTransfer: fee ? '-' : '', value: fee };
    }

    // Internal XOR transfers only debit the fee. Keep the movement amount in the detail view.
    if (withFee && historyType === 'iroha' && transfer.from === address && transfer.to === address) {
      return { signTransfer, value: getHumanTransferFee(historyElement, networkName) };
    }

    return { signTransfer, value: value + (fee ?? 0) };
  }

  if (type === TransactionType.reward && reward) {
    const value = +FPNumber.fromCodecValue(reward.amount, balance.precision);

    return { signTransfer: '+', value };
  }

  return { signTransfer: '', value: 0 };
}

// temporary function, remove after complete transition to subsquid
function getFormattedHistory(history: History, serviceType: HistoryServiceType): SubqueryHistory {
  if (serviceType === 'giantsquid') {
    const nodes: HistoryElement[] = (history as GiantsquidHistoryItem[]).map(({ id, transfer }) => {
      const { amount, from, success, timestamp, to } = transfer;

      return {
        id,
        timestamp: (new Date(timestamp).getTime() / 1000).toString(),
        address: '',
        success,
        extrinsicHash: transfer.extrinsicHash,
        transfer: {
          amount,
          from: from.id,
          to: to.id,
          fee: null,
        },
      };
    });

    return { nodes, pageInfo: { endCursor: '', startCursor: '' }, timestamp: Date.now() };
  }

  if (serviceType === 'etherscan') {
    const nodes: HistoryElement[] = (history as HistoryElement[]).map((historyElement) => {
      return {
        ...historyElement,
        timestamp: (+historyElement.timestamp / 1000).toString(),
      };
    });

    return { nodes, pageInfo: { endCursor: '', startCursor: '' }, timestamp: Date.now() };
  }

  if (serviceType === 'ton' || serviceType === 'solana' || serviceType === 'bitcoin' || serviceType === 'iroha') {
    const nodes: HistoryElement[] = history as HistoryElement[];

    return { nodes, pageInfo: { endCursor: '', startCursor: '' }, timestamp: Date.now() };
  }

  if (serviceType === 'subsquid') {
    const nodes: HistoryElement[] = history as HistoryElement[];

    return { nodes, pageInfo: { endCursor: '', startCursor: '' }, timestamp: Date.now() };
  }

  if (serviceType === 'oklink' || serviceType === 'zeta' || serviceType === 'blockscout' || serviceType === 'vicscan') {
    return { nodes: history as HistoryElement[], pageInfo: { endCursor: '', startCursor: '' }, timestamp: Date.now() };
  }

  if (serviceType === 'sora' || serviceType === 'soraSubquery') {
    const nodes: HistoryElement[] = (history as SoraHistoryElement[]).map((historyElement) => {
      return {
        ...historyElement,
        success: historyElement.execution.success,
        timestamp: historyElement.timestamp.toString(),
      };
    });

    return { nodes, pageInfo: { endCursor: '', startCursor: '' }, timestamp: Date.now() };
  }

  return history as SubqueryHistory;
}

export { getEthereumExplorerApiKey } from '@/history/dataApiPolicy';

export {
  getType,
  getTypeFormatted,
  getHumanTransferFee,
  getHistoryValue,
  getHumanFeeValue,
  getSignTransfer,
  getFormattedHistory,
};
