import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { signAndSendExtrinsic } from '@extension-base/api/substrate/shared/signAndSendExtrinsic';
import { assertNoUnresolvedSubstrateSend } from '@extension-base/api/substrate/shared/sendsInDoubt';
import { getAssetOptions, getPrecisionValue } from '@extension-base/api/substrate';
import { DOTSAMA_API_TIMEOUT } from '@extension-base/const/intervals';
import type { ReportTransfer } from '@extension-base/api/previousSend';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { Extrinsic, ExtrinsicTransferProps } from '@extension-base/api/substrate/types';
import type State from '@extension-base/background/handlers/State';
import type { NetworkName } from '@/interfaces';
import { FPNumber } from '@/sora/number';
import { getUtilityProps } from '@/extension/background/extension-base/src/background/handlers/utils';
import { isSameString } from '@/helpers';
import { withTimeout } from '@/util/endpointFailover';

export function createExtrinsicTransfer(props: ExtrinsicTransferProps, state: State): Extrinsic {
  const { amount, tokenBalance, to, networkKey, assetId } = props;
  const networkKeyLCase = networkKey.toLowerCase();

  const api = state.getSubstrateApiMap[networkKeyLCase].api;

  if (!api) return null;

  const { precision, type, id } = tokenBalance.balances.find(({ id, name }) =>
    isSameString(name, networkKey) && (assetId === undefined || id === assetId)
  )!;
  const ormlOptions = getAssetOptions(id, state.networkService.assetsMap);
  const precisionAmount = getPrecisionValue(amount, precision) as string;

  try {
    switch (type) {
      case 'normal':
        if (api.tx.balances.transfer) return api.tx.balances.transfer(to, precisionAmount);

        if (api.tx.balances.transferAllowDeath) return api.tx.balances.transferAllowDeath(to, precisionAmount);

        return api.tx.balances.transferKeepAlive(to, precisionAmount);

      case 'ormlChain':
        return api.tx.tokens.transfer(to, ormlOptions, precisionAmount);

      case 'equilibrium':
        return api.tx.eqBalances.transfer(ormlOptions, to, precisionAmount);

      case 'soraAsset':
      case 'assets':
        return api.tx.assets.transfer(ormlOptions, to, precisionAmount);

      default:
        return api.tx.currencies.transfer(to, ormlOptions, precisionAmount);
    }
  } catch {
    console.info('Unable to create extrinsic');

    return null;
  }
}

const feeUnavailable = () => new Error('transfer_fee_unavailable');

// Only the read can outlive this deadline. Signing starts after a successful quote of this very extrinsic.
async function pricedTransfer(props: ExtrinsicTransferProps, sender: string, state: State) {
  const read = async () => {
    const { networkKey } = props;
    const apiProps = state.getSubstrateApiMap[networkKey.toLowerCase()];
    const api = apiProps?.api;
    if (!api) throw feeUnavailable();
    await (api.isReadyOrError ?? api.isReady);

    const extrinsic = createExtrinsicTransfer(props, state);
    if (!extrinsic) throw feeUnavailable();

    const { precision } = getUtilityProps(networkKey, state);
    const paymentInfo = await extrinsic.paymentInfo(sender);
    const units = paymentInfo?.partialFee?.toString();
    if (!Number.isInteger(precision) || !units || !/^\d+$/u.test(units)) throw feeUnavailable();
    if (state.getSubstrateApiMap[networkKey.toLowerCase()]?.api !== api) throw feeUnavailable();

    return { apiProps, extrinsic, fee: FPNumber.fromCodecValue(units, precision) };
  };

  return withTimeout(read(), DOTSAMA_API_TIMEOUT, feeUnavailable).catch(() => { throw feeUnavailable(); });
}

export async function estimateFee(
  networkKey: string,
  to: string,
  amount: string | undefined,
  tokenBalance: TokenGroup,
  state: State,
  sender: string,
  assetId?: string
): Promise<string> {
  const { fee } = await pricedTransfer({ amount, tokenBalance, to, networkKey, assetId }, sender, state);
  return fee.toString();
}

export interface MakeTransferParams {
  networkKey: NetworkName;
  approvedMaxFee: string;
  to: string;
  from: string;
  amount: string;
  assetId: string;
  callback?: ReportTransfer;
  isMobile: boolean;
  state: State;
  /** Opens the signing key. Called only after the fee was checked against the approved one. */
  unlockKey?: () => void;
}

export async function makeTransfer({
  from,
  networkKey,
  to,
  assetId,
  amount,
  approvedMaxFee,
  callback,
  isMobile,
  state,
  unlockKey,
}: MakeTransferParams): Promise<void> {
  const finalGuard = captureWalletResetGuard(state);
  if (typeof approvedMaxFee !== 'string' || !/^\d+(?:\.\d+)?$/u.test(approvedMaxFee)) {
    throw new Error('transfer_fee_approval_required');
  }

  const chainId = state.networkService.getNetworkJson(networkKey)?.chainId;
  // No key opens while an earlier send from this account on this network, by any route, may still be included.
  // signAndSendExtrinsic checks again before it signs, one send at a time.
  await assertNoUnresolvedSubstrateSend(from, chainId, state.getSubstrateApiMap[networkKey.toLowerCase()]?.api, networkKey, callback);
  finalGuard();

  const address = state.keyringService.getSubstrateAddress(from);
  const tokenBalance = state.balanceService.getTokenBalance(address, assetId, undefined, networkKey);
  const { apiProps, extrinsic, fee } = await pricedTransfer({ amount, tokenBalance, to, networkKey, assetId }, address, state);
  finalGuard();
  if (fee.gt(approvedMaxFee)) throw new Error('transfer_fee_changed');
  unlockKey?.();
  finalGuard();

  await signAndSendExtrinsic(
    {
      isMobile,
      apiProps,
      // Signing refuses a node whose genesis is not this network's.
      chainId,
      network: networkKey,
      callback,
      extrinsic,
      address: from,
      finalGuard,
    },
    state
  );
}
