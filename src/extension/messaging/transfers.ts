import type {
  ResponseCheckTransfer,
  BasicTxResponse,
  RequestTransfer,
  RequestCrossChain,
  RequestSwap,
  RequestCheckTransfer,
  RequestCheckCrossChain,
  ResponseCheckCrossChain,
  RequestCheckSwap,
  ResponseCheckSwap,
  ResponseMakeSwap,
  SwapProgress,
  RequestCheckScam,
  ResponseCheckScam,
  RequestEvmCancelPreviousSend,
  ResponseCheckEvmCancel,
} from '@extension-base/background/types/types';
import type { SwapReceiptRequest, SwapReceiptStatus } from '@extension-base/stores/SoraSwapJournal';
import type { SoraFees } from '@/interfaces';
import { BackgroundDisconnectedError, sendMessage, sendMessageWithProgress } from '@/extension/messaging/index';
import { SoraSubmissionUnknownError, soraSubmissionUnknownResponse } from '@/sora/submission';
import { lostTransferConfirmation } from '@/helpers/transferErrors';

// A transfer has one outcome. The worker normally posts it as a callback and then as the final
// reply. Keep whichever arrives first and release the handler on completion or disconnect.
async function transferResult(
  send: (receive: (response: BasicTxResponse) => void) => Promise<BasicTxResponse>,
  callback: (response: BasicTxResponse) => void
): Promise<BasicTxResponse> {
  let result: BasicTxResponse | undefined;
  const receive = (response: BasicTxResponse) => {
    if (!result) {
      result = response ?? lostTransferConfirmation();
      callback(result);
    }
    return result;
  };

  try {
    return receive(await send(receive));
  } catch (error) {
    if (result) return result;
    if (error instanceof BackgroundDisconnectedError) return receive(lostTransferConfirmation());
    throw error;
  }
}

export function checkTransfer(request: RequestCheckTransfer): Promise<ResponseCheckTransfer> {
  return sendMessage('pri(accounts.checkTransfer)', request);
}

export function makeTransfer(
  request: RequestTransfer,
  callback: (data: BasicTxResponse) => void
): Promise<BasicTxResponse> {
  return transferResult((receive) => sendMessageWithProgress('pri(accounts.makeTransfer)', request, receive), callback);
}

/** The most the cancel of the account's EVM send of unknown outcome on the network would cost. Signs nothing. */
export function checkEvmCancel(request: RequestEvmCancelPreviousSend): Promise<ResponseCheckEvmCancel> {
  return sendMessage('pri(accounts.checkEvmCancel)', request);
}

/** Cancels the account's EVM send of unknown outcome on the network, within the approved fee. */
export function makeEvmCancel(request: RequestEvmCancelPreviousSend): Promise<BasicTxResponse> {
  return sendMessage('pri(accounts.makeEvmCancel)', request);
}

export function checkCrossChain(request: RequestCheckCrossChain): Promise<ResponseCheckCrossChain> {
  return sendMessage('pri(accounts.checkCrossChain)', request);
}

export function makeCrossChain(
  request: RequestCrossChain,
  callback: (data: BasicTxResponse) => void
): Promise<BasicTxResponse> {
  return transferResult((receive) => sendMessageWithProgress('pri(accounts.makeCrossChain)', request, receive), callback);
}

export function swapReceiptStatus(request: SwapReceiptRequest): Promise<SwapReceiptStatus> {
  return sendMessage('pri(accounts.swapReceiptStatus)', request);
}

export function checkSwap(request: RequestCheckSwap): Promise<ResponseCheckSwap> {
  return sendMessage('pri(accounts.checkSwap)', request);
}

export async function makeSwap(request: RequestSwap, onProgress?: (stage: SwapProgress) => void): Promise<ResponseMakeSwap> {
  try {
    return await sendMessageWithProgress('pri(accounts.makeSwap)', request, (stage) => onProgress?.(stage));
  } catch (error) {
    // Losing the worker can also lose the final reply for a swap already on its way.
    if (error instanceof BackgroundDisconnectedError) return soraSubmissionUnknownResponse(new SoraSubmissionUnknownError());
    throw error;
  }
}

export function soraFeesSubscribe(callback: (value: SoraFees) => void): Promise<SoraFees> {
  return sendMessage('pri(accounts.soraFees.subscribe)', null, callback);
}

export function checkScamAddress(request: RequestCheckScam): Promise<ResponseCheckScam> {
  return sendMessage('pri(accounts.checkScamAddress)', request);
}
