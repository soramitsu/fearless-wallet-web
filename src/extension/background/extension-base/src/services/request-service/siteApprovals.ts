import type { UntilShown } from '@extension-base/utils/onceShown';

/**
 * Substrate and Solana signing requests whose approval the wallet is running. A Solana sign-and-send among them may
 * already be on the network, so closing the page that asked for it does not cancel it.
 */
export const siteApprovalsInProgress = new WeakSet<object>();

/** TON and Solana requests whose page closed while the wallet ran their approval: one that sends nothing ends them. */
export const sitePagesGone = new WeakSet<object>();

/**
 * Solana sign-and-send requests whose approval signed the transaction and is sending it. Locking or resetting the
 * wallet leaves them to that approval, which settles them with the signature or its own error.
 */
export const siteTransactionsBeingSent = new WeakSet<object>();

const answersAwaited = new WeakMap<object, () => void>();

/**
 * Settles once the website that asked for a payment has this answer, and can tell the user of it. The payment's record
 * stays until then: for a page that closed first, the account's next send says what became of it.
 */
export const untilSiteAnswered = (answer: object): UntilShown => ({
  onScreen: new Promise((resolve) => answersAwaited.set(answer, resolve)),
});

/** Called right before the answer goes to a page that is still open, or once the relay took it. */
export const siteAnswered = (answer: object): void => answersAwaited.get(answer)?.();
