// A copied recovery phrase or key leaves the clipboard again; anything copied since stays.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SECRET_CLIPBOARD_LIFETIME_MS,
  SECRET_CLIPBOARD_MARKER,
  clearCopiedSecret,
  copySecretToClipboard,
} from '@/util/clipboardSecret';

const PHRASE = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk';
// A public test key only.
const KEY = '0x' + '42'.repeat(32);
let clipboard = '';
let readable = true;
const session = new Map<string, unknown>();

beforeEach(() => {
  clipboard = '';
  readable = true;
  session.clear();
  vi.useFakeTimers();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: vi.fn(async (text: string) => { clipboard = text; }),
    readText: vi.fn(async () => { if (!readable) throw new Error('Document is not focused'); return clipboard; }),
  } });
  (globalThis as { chrome?: unknown }).chrome = { storage: { session: {
    get: async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {}),
    set: async (items: Record<string, unknown>) => { Object.entries(items).forEach(([key, value]) => session.set(key, value)); },
    remove: async (key: string) => { session.delete(key); },
  } } };
});
afterEach(async () => {
  // Leave no tracked copy or armed retry for the next case.
  readable = true;
  clipboard = '';
  await clearCopiedSecret();
  window.dispatchEvent(new Event('focus'));
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('secret clipboard', () => {
  it('clears the copied phrase after a minute, keeping only its SHA-256', async () => {
    await copySecretToClipboard(PHRASE);
    expect(clipboard).toBe(PHRASE);
    expect(String(session.get(SECRET_CLIPBOARD_MARKER))).toMatch(/^[0-9a-f]{64}$/u);
    expect(JSON.stringify([...session])).not.toContain('bottom');
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS - 1);
    expect(clipboard).toBe(PHRASE);
    await vi.advanceTimersByTimeAsync(1);
    // The clear hashes the clipboard with WebCrypto, which settles outside the fake clock.
    await vi.waitFor(() => expect(clipboard).toBe(''));
    expect(session.has(SECRET_CLIPBOARD_MARKER)).toBe(false);
  });

  it('leaves what the user copied since', async () => {
    await copySecretToClipboard(PHRASE);
    clipboard = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
    await clearCopiedSecret();
    expect(clipboard).toBe('5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty');
    expect(session.has(SECRET_CLIPBOARD_MARKER)).toBe(false);
  });

  it('tries again when the wallet next opens if the clipboard could not be read', async () => {
    await copySecretToClipboard(PHRASE);
    readable = false;
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    expect(clipboard).toBe(PHRASE);
    expect(session.has(SECRET_CLIPBOARD_MARKER)).toBe(true);
    readable = true;
    await clearCopiedSecret();
    expect(clipboard).toBe('');
  });

  it('tries again when the page is focused if the clipboard could not be read when the minute ended', async () => {
    await copySecretToClipboard(PHRASE);
    readable = false;
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    expect(clipboard).toBe(PHRASE);
    readable = true;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(clipboard).toBe(''));
  });

  it('leaves a wallet copy made while an earlier clear reads the clipboard, and clears it after its own minute', async () => {
    await copySecretToClipboard(PHRASE);
    let release!: () => void;
    const read = vi.mocked(navigator.clipboard.readText);
    read.mockImplementationOnce(async () => {
      const value = clipboard;
      await new Promise<void>((resolve) => { release = resolve; });
      return value;
    });
    const clearing = clearCopiedSecret();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await copySecretToClipboard(KEY);
    release();
    await clearing;
    expect(clipboard).toBe(KEY);
    expect(session.get(SECRET_CLIPBOARD_MARKER)).toBeTypeOf('string');
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    await vi.waitFor(() => expect(clipboard).toBe(''));
  });

  it('clears the last copy when an earlier copy finishes after it', async () => {
    let finishFirst!: () => void;
    const write = vi.mocked(navigator.clipboard.writeText);
    write.mockImplementationOnce(async (text: string) => {
      clipboard = text;
      await new Promise<void>((resolve) => { finishFirst = resolve; });
    });
    const first = copySecretToClipboard(PHRASE);
    await copySecretToClipboard(KEY);
    finishFirst();
    await first;
    expect(clipboard).toBe(KEY);
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    await vi.waitFor(() => expect(clipboard).toBe(''));
  });

  it('clears a copy whose marker could not be saved over an older one', async () => {
    await copySecretToClipboard(PHRASE);
    const chrome = (globalThis as { chrome: { storage: { session: { set: unknown } } } }).chrome;
    chrome.storage.session.set = async () => { throw new Error('quota'); };
    await copySecretToClipboard(KEY);
    await clearCopiedSecret();
    expect(clipboard).toBe('');
  });

  it('still clears an earlier copy after a minute when a later copy started meanwhile could not be written', async () => {
    vi.mocked(navigator.clipboard.writeText).mockImplementation(async (text: string) => {
      if (text === KEY) throw new Error('Document is not focused');
      clipboard = text;
    });
    await Promise.all([copySecretToClipboard(PHRASE), copySecretToClipboard(KEY).catch(() => undefined)]);
    expect(clipboard).toBe(PHRASE);
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    await vi.waitFor(() => expect(clipboard).toBe(''));
  });

  it('clears a copy when the wallet next opens even if its page closed as the text reached the clipboard', async () => {
    // The popup closes as the write lands: the closing page's later storage requests never arrive.
    let closed = false;
    const chrome = (globalThis as { chrome: { storage: { session: { set: (items: Record<string, unknown>) => Promise<void> } } } }).chrome;
    const set = chrome.storage.session.set;
    chrome.storage.session.set = async (items) => { if (!closed) await set(items); };
    vi.mocked(navigator.clipboard.writeText).mockImplementationOnce(async (text: string) => { clipboard = text; closed = true; });
    await copySecretToClipboard(PHRASE);
    expect(clipboard).toBe(PHRASE);
    vi.resetModules();
    const reopened = await import('@/util/clipboardSecret');

    closed = false;
    await reopened.clearCopiedSecret();
    expect(clipboard).toBe('');
    expect(session.has(SECRET_CLIPBOARD_MARKER)).toBe(false);
  });

  it('tracks a copy even when WebCrypto is unavailable', async () => {
    vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('unavailable'));
    await copySecretToClipboard(PHRASE).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    await vi.waitFor(() => expect(clipboard).toBe(''));
  });
});

describe('secret clipboard on the web wallet', () => {
  // The web wallet has no extension session storage; its page reloads, on every lock for one.
  const reload = async () => {
    vi.resetModules();
    return import('@/util/clipboardSecret');
  };
  const tabEntries = () => Array.from({ length: window.sessionStorage.length }, (_, index) => {
    const key = window.sessionStorage.key(index) ?? '';

    return `${key}=${window.sessionStorage.getItem(key) ?? ''}`;
  });

  beforeEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    window.sessionStorage.clear();
  });
  afterEach(() => {
    window.sessionStorage.clear();
  });

  it('clears a phrase copied before a reload when the wallet opens again, keeping only its SHA-256 in the tab', async () => {
    await copySecretToClipboard(PHRASE);
    expect(window.sessionStorage.getItem(SECRET_CLIPBOARD_MARKER)).toMatch(/^[0-9a-f]{64}$/u);
    expect(tabEntries().join('\n')).not.toContain('bottom');
    const reloaded = await reload();

    await reloaded.clearCopiedSecret();
    expect(clipboard).toBe('');
    expect(window.sessionStorage.getItem(SECRET_CLIPBOARD_MARKER)).toBeNull();
  });

  it('leaves what the user copied before the reload', async () => {
    await copySecretToClipboard(KEY);
    clipboard = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
    const reloaded = await reload();

    await reloaded.clearCopiedSecret();
    expect(clipboard).toBe('5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty');
    expect(window.sessionStorage.getItem(SECRET_CLIPBOARD_MARKER)).toBeNull();
  });

  it('still clears the copy after a minute when the tab refuses storage', async () => {
    vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => { throw new Error('SecurityError'); });
    await copySecretToClipboard(PHRASE);
    expect(clipboard).toBe(PHRASE);
    await vi.advanceTimersByTimeAsync(SECRET_CLIPBOARD_LIFETIME_MS);
    await vi.waitFor(() => expect(clipboard).toBe(''));
  });
});
