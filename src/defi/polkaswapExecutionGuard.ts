import { BasicTxErrorCode } from '@extension-base/background/types/types';
import type { BasicTxError, RequestSwap, TokenGroup } from '@extension-base/background/types/types';
import { FPNumber } from '@/sora/number';
import { XOR } from '@/sora/runtime';
import { SORA_NETWORK_NAME, SORA_XOR_ASSET_ID } from '@/consts/sora';

type RuntimeAccountAsset = {
  address: string;
  decimals: number;
  balance: { transferable: string };
};

// Parses at the asset's own precision. Flooring a balance only makes the check stricter. An amount to spend or a fee
// must be exact (`exact`): parsing every asset at 18 places floored the amount of an asset with more decimals, so the
// balance check covered fewer units than the reviewed amount.
const decimal = (value: unknown, precision = FPNumber.DEFAULT_PRECISION, exact = false): FPNumber | null => {
  try {
    const text = String(value ?? '');
    const amount = new FPNumber(text, precision);
    if (!amount.isFinity() || !amount.isGteZero()) return null;
    return exact && !amount.value.isEqualTo(text) ? null : amount;
  } catch {
    return null;
  }
};

const soraBalance = (groups: TokenGroup[], groupId: string) =>
  groups
    .find((group) => group.groupId === groupId)
    ?.balances.find(({ name }) => name.toLowerCase() === SORA_NETWORK_NAME);

export function validatePolkaswapExecution({
  balances,
  networkFee,
  request,
}: {
  balances: TokenGroup[];
  networkFee: string;
  request: RequestSwap;
}): BasicTxError | null {
  if (request.network.toLowerCase() !== SORA_NETWORK_NAME || request.assetAId === request.assetBId) {
    return { code: BasicTxErrorCode.INVALID_PARAM, message: 'Select two exact SORA assets.' };
  }

  const source = soraBalance(balances, request.assetAId);
  const destination = soraBalance(balances, request.assetBId);
  if (!source || !destination) {
    return { code: BasicTxErrorCode.INVALID_PARAM, message: 'The selected SORA asset is no longer available.' };
  }

  const sourceAmount = decimal(request.amountA, source.precision, true);
  const sourceAvailable = decimal(source.transferable, source.precision);
  const fee = decimal(networkFee, FPNumber.DEFAULT_PRECISION, true);
  if (!sourceAmount?.isGreaterThan(FPNumber.ZERO) || !sourceAvailable || !fee?.isGreaterThan(FPNumber.ZERO)) {
    return { code: BasicTxErrorCode.INVALID_PARAM, message: 'Refresh the SORA quote and current network fee.' };
  }

  const xor = balances
    .flatMap(({ balances: groupBalances }) => groupBalances)
    .find(
      ({ id, name }) =>
        id.toLowerCase() === SORA_XOR_ASSET_ID.toLowerCase() && name.toLowerCase() === SORA_NETWORK_NAME
    );
  const xorAvailable = decimal(xor?.transferable, xor?.precision);
  if (!xorAvailable || xorAvailable.lt(fee)) {
    return { code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'Add enough XOR to pay the current SORA network fee.' };
  }

  const sourceRequired = source.id.toLowerCase() === SORA_XOR_ASSET_ID.toLowerCase()
    ? sourceAmount.add(fee)
    : sourceAmount;
  if (sourceAvailable.lt(sourceRequired)) {
    return { code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'The selected SORA asset balance is insufficient.' };
  }

  return null;
}

export function validateAuthoritativePolkaswapExecution({
  source,
  destination,
  xor,
  sourceAddress,
  destinationAddress,
  sourceAmount,
  networkFee,
}: {
  source: RuntimeAccountAsset;
  destination: RuntimeAccountAsset;
  xor: RuntimeAccountAsset;
  sourceAddress: string;
  destinationAddress: string;
  sourceAmount: string;
  networkFee: string;
}): BasicTxError | null {
  if (
    !sourceAddress ||
    !destinationAddress ||
    sourceAddress.toLowerCase() === destinationAddress.toLowerCase() ||
    source.address.toLowerCase() !== sourceAddress.toLowerCase() ||
    destination.address.toLowerCase() !== destinationAddress.toLowerCase() ||
    xor.address.toLowerCase() !== XOR.toLowerCase()
  ) {
    return { code: BasicTxErrorCode.INVALID_PARAM, message: 'The selected SORA asset identity changed.' };
  }

  try {
    const amount = decimal(sourceAmount, source.decimals, true);
    const fee = decimal(networkFee, xor.decimals, true);
    const sourceAvailable = FPNumber.fromCodecValue(source.balance.transferable, source.decimals);
    const xorAvailable = FPNumber.fromCodecValue(xor.balance.transferable, xor.decimals);

    if (
      !amount?.isGreaterThan(FPNumber.ZERO) ||
      !fee?.isGreaterThan(FPNumber.ZERO) ||
      !sourceAvailable.isFinity() ||
      !sourceAvailable.isGteZero() ||
      !xorAvailable.isFinity() ||
      !xorAvailable.isGteZero()
    ) {
      return { code: BasicTxErrorCode.INVALID_PARAM, message: 'Refresh the SORA quote and current network fee.' };
    }
    if (xorAvailable.lt(fee)) {
      return { code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'Add enough XOR to pay the current SORA network fee.' };
    }

    const required = sourceAddress.toLowerCase() === XOR.toLowerCase()
      ? amount.add(fee)
      : amount;
    if (sourceAvailable.lt(required)) {
      return { code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'The selected SORA asset balance is insufficient.' };
    }

    return null;
  } catch {
    return { code: BasicTxErrorCode.INVALID_PARAM, message: 'Refresh the authoritative SORA balances.' };
  }
}
