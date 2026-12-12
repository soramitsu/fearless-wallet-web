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
} from '@extension-base/background/types/types';
import type { SoraFees } from '@/interfaces';
import { BackgroundDisconnectedError, sendMessage, sendMessageWithProgress } from '@/extension/messaging/index';
import { SoraSubmissionUnknownError, soraSubmissionUnknownResponse } from '@/sora/submission';

export function checkTransfer(request: RequestCheckTransfer): Promise<ResponseCheckTransfer> {
  return sendMessage('pri(accounts.checkTransfer)', request);
}

export function makeTransfer(
  request: RequestTransfer,
  callback: (data: BasicTxResponse) => void
): Promise<BasicTxResponse> {
  return sendMessage('pri(accounts.makeTransfer)', request, callback);
}

export function checkCrossChain(request: RequestCheckCrossChain): Promise<ResponseCheckCrossChain> {
  return sendMessage('pri(accounts.checkCrossChain)', request);
}

export function makeCrossChain(
  request: RequestCrossChain,
  callback: (data: BasicTxResponse) => void
): Promise<BasicTxResponse> {
  return sendMessage('pri(accounts.makeCrossChain)', request, callback);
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
