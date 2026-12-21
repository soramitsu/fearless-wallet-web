import { sendMessage } from '@/extension/messaging/index';

// The request that each answer of the background belongs to.
const requests = new WeakMap<object, string>();

export function rememberAnswer(answer: unknown, id: string): void {
  if (typeof answer === 'object' && answer !== null) requests.set(answer, id);
}

/** Settles when the page is visible: at once, or when the user comes back to a hidden tab or window. */
export const pageVisible = () =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', check);
      resolve();
    };

    document.addEventListener('visibilitychange', check);
    check();
  });

/**
 * Tells the background that the outcome of a send, an EVM cancel or a SORA operation, exactly as it answered it, is on
 * screen. Until then it keeps the send's record, so that the account's next send says what became of it. A message that
 * is lost only makes it say so once more.
 */
export async function outcomeShown(answer: object): Promise<void> {
  const id = requests.get(answer);

  if (id === undefined) return;
  requests.delete(answer);
  await sendMessage('pri(accounts.outcomeShown)', id).catch(() => undefined);
}
