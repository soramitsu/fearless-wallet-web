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
import { firstCharToUp, isSora, isTonNetwork } from '@/helpers';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export enum TransferType {
  Outgoing = 'outgoing',
  Incoming = 'incoming',
}

function getType(historyElement: HistoryElement, networkName?: NetworkName): TransactionType {
  if (isSora(networkName ?? '')) return TransactionType.sora;

  if (isTonNetwork(networkName ?? '')) return TransactionType.ton;

  const { transfer } = historyElement;

  if (transfer) return TransactionType.transfer;

  return TransactionType.reward;
}

function getSignTransfer(historyElement: HistoryElement, address: string, networkName: NetworkName) {
  const type = getType(historyElement, networkName);

  if (type === TransactionType.sora) {
    const element = historyElement as unknown as SoraHistoryElement;

    return element.method === 'rewarded' ? '+' : '-';
  }

  if (type === TransactionType.ton) {
    const element = historyElement as unknown as TonEvent;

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

  // reward
  return firstCharToUp(type);
}

function getHumanFeeValue(value: string, networkName: NetworkName) {
  const accountsStore = useAccountsStore();
  const networksStore = useNetworksStore();
  const tokenBalances = accountsStore.balances;
  const network: NetworkJson = networksStore.getNetwork(networkName);
  const asset = network.assets.find((asset) => asset.isUtility);
  if (network.externalApi?.history?.type === 'iroha') {
    const precision =
      asset?.precision ??
      tokenBalances.flatMap(({ balances }) => balances).find(({ id, name, isUtility }) =>
        name === networkName && (asset ? id === asset.id : isUtility)
      )?.precision;

    return precision == null ? null : FPNumber.fromCodecValue(value, precision).toNumber();
  }
  const token = tokenBalances.find(({ symbol }) => symbol === asset?.symbol);
  const balance = token?.balances.find(({ id }) => id === asset?.id);
  const precision = balance?.precision ?? 0;

  return FPNumber.fromCodecValue(value, precision).toNumber();
}

function getHumanValue(value: string | number, assetId: string, networkName: NetworkName) {
  const accountsStore = useAccountsStore();
  const tokenBalances = accountsStore.balances;
  const { balances } = tokenBalances.find(({ groupId }) => groupId === assetId)!;
  const { precision } = balances.find(({ name }) => name.toLowerCase() === networkName.toLowerCase())!;

  return +FPNumber.fromCodecValue(value, precision);
}

function getHumanTransferFee(historyElement: HistoryElement, networkName: NetworkName) {
  const networksStore = useNetworksStore();
  const network: NetworkJson = networksStore.getNetwork(networkName);
  const historyType = network.externalApi?.history?.type;
  const type = getType(historyElement, networkName);

  if (type === TransactionType.sora) {
    const element = historyElement as unknown as SoraHistoryElement;
    const { networkFee } = element;

    return getHumanFeeValue(networkFee, networkName);
  }

  if (type === TransactionType.ton) {
    const element = historyElement as unknown as TonEvent;
    const { networkFee } = element;

    // A fee the provider did not report is unknown, not zero.
    if (networkFee === undefined || networkFee === null) return null;

    return getHumanFeeValue(networkFee, networkName);
  }

  const { transfer } = historyElement;

  if (type === TransactionType.transfer) {
    const { fee } = transfer!;

    if (fee === null) return null;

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
  _withFee = false
) {
  const networksStore = useNetworksStore();
  const network: NetworkJson = networksStore.getNetwork(networkName);
  const historyType = network.externalApi?.history?.type;
  const signTransfer = getSignTransfer(historyElement, address, networkName);
  const type = getType(historyElement, networkName);
  const withFee = _withFee && signTransfer === '-';

  if (historyType === 'oklink') {
    const amount = historyElement.transfer?.amount ?? 0;
    const fee = historyElement.transfer?.fee ?? 0;

    if (withFee) return { signTransfer, value: +amount + +fee };

    return { signTransfer, value: +amount };
  }

  if (type === TransactionType.sora) {
    const element = historyElement as unknown as SoraHistoryElement;

    const dataValue =
      element.data?.value ?? element.data?.amount ?? element.data?.baseAssetAmount ?? element.data?.maxAdditional ?? 0;

    const targetValue = +(element.data?.targetAssetAmount ?? 0);

    // fee в индексере с учетом decimals
    const fee = getHumanTransferFee(historyElement, networkName) ?? 0;

    const result = withFee && element.method !== 'rewarded' ? +dataValue + fee : +dataValue;

    return { signTransfer, value: result, targetValue };
  }

  if (type === TransactionType.ton) {
    const element = historyElement as unknown as TonEvent;
    const amount = element.amount ?? element.amountIn ?? 0;

    const value = getHumanValue(amount, assetId, networkName);

    return { signTransfer, value: value };
  }

  const { transfer, reward } = historyElement;

  if (type === TransactionType.transfer && transfer) {
    const value = getHumanValue(transfer.amount, assetId, networkName);
    const fee = getHumanTransferFee(historyElement, networkName) ?? 0;

    // Internal XOR transfers only debit the fee. Keep the movement amount in the detail view.
    if (withFee && historyType === 'iroha' && transfer.from === address && transfer.to === address) {
      return { signTransfer, value: getHumanTransferFee(historyElement, networkName) };
    }

    const result = withFee ? value + fee : value;

    return { signTransfer, value: result };
  }

  if (type === TransactionType.reward && reward) {
    const value = getHumanValue(reward.amount, assetId, networkName);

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
        transfer: {
          amount,
          from: from.id,
          to: to.id,
          fee: '0',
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
