import { TransferErrorCode } from '@extension-base/background/types/types';
import { forgetOnceShown, type Shown } from '@extension-base/utils/onceShown';
import type { BasicTxResponse } from '@extension-base/background/types/types';

/** Passes a send's outcome to the page that asked for it, and answers whether it was shown there. */
export type ReportTransfer = (response: BasicTxResponse) => Shown;

/** What the Send screen is told when an earlier send, of this hash, stopped a new one before it was signed. */
export const previousSendResponse = (
  { message, transactionHash }: { message: string; transactionHash: string },
  code = TransferErrorCode.TRANSFER_ERROR
): BasicTxResponse => ({ status: false, outcome: 'unknown', transactionHash, errors: [{ code, message }] });

/** A send stopped, with nothing signed, by an earlier one of the account: `message` is the code, the hash that one's. */
export class PreviousSendError extends Error {
  constructor(code: string, readonly transactionHash?: string) {
    super(code);
    this.name = 'PreviousSendError';
  }
}

const PREVIOUS_SEND = /^(?:evm|solana|ton)_previous_send_(?:cancelled|confirmed|pending|processed|unverified)$/u;

/**
 * What the approval window is told when an earlier send stopped a website's before it was signed, or undefined for any
 * other error. The website's request stays, so that the user can approve it again.
 */
export function stoppedByPreviousSend(error: unknown): BasicTxResponse | undefined {
  if (!(error instanceof Error) || !PREVIOUS_SEND.test(error.message)) return undefined;
  const { message, transactionHash } = error as PreviousSendError;

  // No hash: another send of the account is under way, or its records cannot be read.
  return typeof transactionHash === 'string' ? previousSendResponse({ message, transactionHash })
    : { status: false, errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message }] };
}

/**
 * Stops a send because an earlier one of the account went through without the user knowing. The record of the earlier
 * send goes only once a page has shown this report: a page closed meanwhile costs one more stop, never a second
 * payment without a word.
 */
export async function stopForPreviousSend(
  code: 'bitcoin_previous_send_confirmed' | 'solana_previous_send_confirmed' | 'solana_previous_send_unverified' |
    'iroha_previous_send_confirmed' | 'iroha_previous_send_unverified',
  report: ReportTransfer | undefined,
  forget: () => Promise<void>,
  transactionHash?: string
): Promise<never> {
  const shown = report?.({
    status: false,
    // The page then shows the hash as one to look up, not as that of a failed transfer.
    ...(code === 'iroha_previous_send_unverified' ? { outcome: 'unknown' as const } : {}),
    ...(transactionHash === undefined ? {} : { transactionHash }),
    errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: code }],
  });

  await forgetOnceShown(shown, forget);

  throw new PreviousSendError(code, transactionHash);
}
