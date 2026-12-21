import { previousSendResponse } from '@extension-base/api/previousSend';
import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { sendExtrinsic } from '@extension-base/api/substrate/shared/sendExtrinsic';
import { signExtrinsic } from '@extension-base/api/substrate/shared/signExtrinsic';
import {
  sendsInDoubtLedger,
  substrateSendOrigin,
  substrateSendRoute,
} from '@extension-base/api/substrate/shared/sendsInDoubt';
import { BasicTxErrorCode } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import type { ApiProps, BasicTxResponse, PrepareExternalRequest } from '@extension-base/background/types/types';

import type { SubmittableExtrinsic } from '@polkadot/api/types';
import type { HandleBasicTx } from '@extension-base/api/evm/transfer';
import {
  assertNoUnresolvedSend,
  sendOriginKey,
  settlesSendRecord,
  signedSendRecord,
  type CrossChainSendLedger,
  type CrossChainSendResolutionApi,
  type SignedSendExtrinsic,
} from '@/cross-chain/sendLedger';

interface SignAndSendExtrinsicProps extends Partial<PrepareExternalRequest> {
  extrinsic: Nullable<SubmittableExtrinsic<'promise'>>;
  callback?: HandleBasicTx;
  txState?: BasicTxResponse;
  address: string;
  apiProps: ApiProps;
  chainId: string;
  /** The network's name: a cross-chain send from it is recorded under it, and holds this send back too. */
  network?: string;
  isMobile: boolean;
  finalGuard?: () => void;
}

/**
 * Signs and sends one extrinsic from `address` on the network `chainId`. A send whose outcome stays unknown can still
 * be included, and a new send would be signed with the next nonce, so both could land. Each send is therefore recorded
 * after signing and before it leaves the wallet, and kept until the chain settles it; while it may still be included,
 * the next send from this account on this network, by any route, is refused before anything is signed (see
 * sendLedger.ts).
 */
export const signAndSendExtrinsic = async (
  {
    address,
    apiProps,
    callback,
    chainId,
    network,
    extrinsic,
    txState = {},
    isMobile,
    finalGuard,
  }: SignAndSendExtrinsicProps,
  state: State,
  ledger: CrossChainSendLedger = sendsInDoubtLedger
) => {
  const resetGuard = captureWalletResetGuard(state);
  const assertCurrent = () => { resetGuard(); finalGuard?.(); };
  if (!extrinsic) {
    txState.status = false;

    callback?.(txState);

    return;
  }

  const route = substrateSendRoute(address, chainId);
  const origin = substrateSendOrigin(address, chainId, network);
  const chain = apiProps.api as unknown as CrossChainSendResolutionApi;
  const release = ledger.beginSend(sendOriginKey(origin), 'substrate_send_in_progress');

  try {
    // Under the claim, so that no other send from this account on this network is recorded between this check and the
    // record below.
    await assertNoUnresolvedSend(ledger, origin, chain, 'substrate_previous_send_unresolved',
      (error) => callback?.(previousSendResponse(error)));

    await signExtrinsic(
      {
        address,
        apiProps,
        chainId,
        extrinsic,
        isMobile,
        finalGuard: assertCurrent,
      },
      state
    );

    // Written before the extrinsic leaves the wallet; without it the send does not happen.
    const record = await signedSendRecord(
      route,
      extrinsic as unknown as SignedSendExtrinsic,
      chain,
      'substrate_send_record_unavailable'
    );
    await ledger.record(record);
    const forget = () => ledger.clear(route.address, route.routeId, record.hash);

    try {
      assertCurrent();
    } catch (error) {
      // It never left the wallet, so its record would only hold back the next send until it expires.
      await forget().catch(() => undefined);
      throw error;
    }

    try {
      await sendExtrinsic({
        apiProps,
        callback,
        extrinsic,
        txState,
        // Only an outcome that settles the extrinsic removes its record. An unknown one keeps it.
        onOutcome: async (outcome) => {
          if (settlesSendRecord(outcome)) await forget();
        },
      });
    } catch (e) {
      console.error('Unable to send the extrinsic');

      if ((e as Error).message.includes('Invalid Transaction: Inability to pay some fees , e.g. account balance too low'))
        txState.errors = [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: (e as Error).message }];
      else txState.errors = [{ code: BasicTxErrorCode.INVALID_PARAM, message: (e as Error).message }];

      txState.status = false;

      callback?.(txState);
    }
  } finally {
    release();
  }
};
