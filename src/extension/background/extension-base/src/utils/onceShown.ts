/**
 * An outcome that a page has and may not show for a long time, or ever: `onScreen` settles once that page says that it
 * is on screen. Not a bare promise, which an async function that returned it would wait for.
 */
export interface UntilShown {
  readonly onScreen: Promise<void>;
}

/**
 * Whether the outcome of a send was shown to anybody. False: nobody is there. Anything else but `UntilShown`: no page
 * to wait for, as for a TON Connect or SORA operation.
 */
export type Shown = boolean | void | UntilShown;

/**
 * Forgets a send once its outcome was shown. A page can show it much later, for example in a tab nobody looks at, so
 * this does not wait for one: until then the send's record stays, and the next send says what became of it.
 */
export async function forgetOnceShown(shown: Shown, forget: () => Promise<unknown>): Promise<void> {
  if (typeof shown === 'object') {
    void shown.onScreen.then(forget).catch(() => console.warn('Unable to forget a send whose outcome was shown'));
  } else if (shown !== false) await forget();
}
