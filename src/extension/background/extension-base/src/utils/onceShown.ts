/**
 * An outcome that a page has and may not show for a long time, or ever: `onScreen` settles once that page says that it
 * is on screen. Not a bare promise, which an async function that returned it would wait for.
 */
export interface UntilShown {
  readonly onScreen: Promise<void>;
}

/**
 * The user misses nothing when this record goes without a page: the send never left, failed or can no longer happen,
 * another record tells of it, or it was a website's, which has the answer.
 */
export const NOTHING_TO_TELL = 'nothing-to-tell' as const;

/** Who tells the user the outcome of a send. Undefined: nobody does, so its record has to stay. */
export type Shown = UntilShown | typeof NOTHING_TO_TELL | undefined;

/**
 * Forgets a send once its outcome was shown. A page can show it much later, for example in a tab nobody looks at, so
 * this does not wait for one: until then the send's record stays, and the next send says what became of it. A caller
 * that names no page keeps the record.
 */
export async function forgetOnceShown(shown: Shown, forget: () => Promise<unknown>): Promise<void> {
  if (shown === NOTHING_TO_TELL) await forget();
  // Tests and older callers can still answer something else; only a page that shows it counts.
  else if (typeof shown === 'object' && shown) {
    void shown.onScreen.then(forget).catch(() => console.warn('Unable to forget a send whose outcome was shown'));
  }
}
