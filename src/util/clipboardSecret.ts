// A recovery phrase or private key copied to the clipboard must not stay there: other apps read the clipboard, and
// clipboard history or Universal Clipboard can keep or sync it. The copy is cleared after a minute, when its screen
// closes, and, if the wallet closed or reloaded before that, the next time the wallet opens. Only a SHA-256 of the
// copied text is remembered, in memory-only extension session storage or, on the web, in the tab's sessionStorage; the
// clipboard is cleared only while it still holds that text.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export const SECRET_CLIPBOARD_MARKER = 'fearless:copied-secret-sha256';
export const SECRET_CLIPBOARD_LIFETIME_MS = 60_000;

let timer: ReturnType<typeof setTimeout> | undefined;
// SHA-256s of what this page copied and has not yet seen cleared. A failed marker write must not hide a newer copy
// behind an older marker.
const copiedHere = new Set<string>();
// Bumped synchronously by every copy. A cleanup that sees it change leaves the clipboard and markers to that copy.
let generation = 0;
let retryArmed = false;

// Synchronous, so nothing else runs between reading the clipboard and deciding to empty it.
function digest(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

// Where the latest copy's SHA-256 waits for the clear. The extension uses memory-only extension session storage. The
// web wallet has none, and its page reloads, on every lock for one, which loses page memory: it uses the tab's
// sessionStorage, which a reload keeps and closing the tab drops.
interface MarkerStore {
  get(): Promise<unknown>;
  set(marker: string): Promise<void>;
  remove(): Promise<void>;
}

function markerStore(): MarkerStore | undefined {
  const session = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.session;

  if (session) {
    return {
      get: async () => (await session.get(SECRET_CLIPBOARD_MARKER))?.[SECRET_CLIPBOARD_MARKER],
      set: async (marker) => { await session.set({ [SECRET_CLIPBOARD_MARKER]: marker }); },
      remove: async () => { await session.remove(SECRET_CLIPBOARD_MARKER); },
    };
  }
  const tab = tabStorage();

  if (!tab) return undefined;
  return {
    get: async () => tab.getItem(SECRET_CLIPBOARD_MARKER) ?? undefined,
    set: async (marker) => { tab.setItem(SECRET_CLIPBOARD_MARKER, marker); },
    remove: async () => { tab.removeItem(SECRET_CLIPBOARD_MARKER); },
  };
}

function tabStorage(): Storage | undefined {
  try {
    // Reading the property itself throws where the browser blocks storage.
    return (globalThis as { sessionStorage?: Storage }).sessionStorage;
  } catch {
    return undefined;
  }
}

// Reading the clipboard needs a focused page. A cleanup that could not finish tries again when the page is
// focused, so a copy does not outlive its minute just because the wallet was in the background then.
function retryWhenFocused(): void {
  if (retryArmed || typeof window === 'undefined' || !window.addEventListener) return;
  retryArmed = true;
  window.addEventListener('focus', () => {
    retryArmed = false;
    void clearCopiedSecret();
  }, { once: true });
}

/** Copies `secret` and arranges for the clipboard to be cleared again. */
export async function copySecretToClipboard(secret: string): Promise<void> {
  if (!secret || !navigator.clipboard?.writeText) return;
  // The marker exists before the text reaches the clipboard, so no cleanup can find the text untracked.
  const marker = digest(secret);
  const copy = ++generation;

  copiedHere.add(marker);
  await navigator.clipboard.writeText(secret);
  // A later copy owns the stored marker and the timer.
  if (copy !== generation) return;
  try {
    await markerStore()?.set(marker);
  } catch {
    // Without a stored marker the copy is still cleared by the timer and when the screen closes.
  }
  if (copy !== generation) return;
  clearTimeout(timer);
  timer = setTimeout(() => void clearCopiedSecret(), SECRET_CLIPBOARD_LIFETIME_MS);
}

/**
 * Empties the clipboard if it still holds a secret this wallet copied. Reading the clipboard needs a focused wallet
 * page (and the extension's clipboardRead permission); when that fails the marker stays and the clear runs again when
 * the page is next focused. Anything the user copied since is left alone, and so is a copy that starts meanwhile.
 */
export async function clearCopiedSecret(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;

  const start = generation;
  const expected = new Set(copiedHere);

  try {
    const stored = await markerStore()?.get();

    if (typeof stored === 'string') expected.add(stored);
  } catch {
    // This page's own markers still apply.
  }
  if (!expected.size || !navigator.clipboard?.readText) return;

  let current: string;

  try {
    current = await navigator.clipboard.readText();
  } catch {
    retryWhenFocused();
    return;
  }
  // A copy that started while the clipboard was read keeps its text; its own timer clears it.
  if (generation !== start) return;
  if (current && expected.has(digest(current))) {
    try {
      await navigator.clipboard.writeText('');
    } catch {
      retryWhenFocused();
      return;
    }
  }
  // Only the markers this clear decided on are retired; a copy made during the write keeps its own.
  if (generation !== start) return;
  expected.forEach((marker) => copiedHere.delete(marker));
  try {
    await markerStore()?.remove();
  } catch {
    // The next attempt finds the clipboard no longer holding the secret and removes the marker then.
  }
}
