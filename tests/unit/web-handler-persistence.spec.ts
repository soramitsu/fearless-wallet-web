import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ handle: vi.fn(), accountsFlush: vi.fn(), passwordFlush: vi.fn(), readOnly: false }));
vi.mock('@/consts/global', () => ({ IS_EXTENSION: false }));
vi.mock('@extension-base/stores/BaseWeb', () => ({ default: { flush: mocks.accountsFlush } }));
vi.mock('@extension-base/stores/KeyringStoreWeb', () => ({ default: {
  flush: mocks.passwordFlush, get readOnly() { return mocks.readOnly; },
  assertWritable: () => { if (mocks.readOnly) throw new Error('Wallet storage needs repair.'); },
} }));
vi.mock('@extension-base/background/handlers/Extension', () => ({ default: class { handle = mocks.handle; } }));
vi.mock('@extension-base/background/handlers/Tabs', () => ({ default: class { handle = mocks.handle; } }));
vi.mock('@extension-base/background/handlers/State', () => ({
  default: class { keyringLockService = { lockIfExpired: vi.fn() }; },
}));

import { handlers } from '@extension-base/background/handlers';
import { rememberWebClient } from '@extension-base/utils/webReplies';

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Request ids name the asking window's session (utils getId).
const ID = 'fw.window-a.1.pri(accounts.list)';
const postMessage = vi.fn();
rememberWebClient(ID, { id: 'window-a', postMessage });

describe('web handler persistence boundary', () => {
  const close = vi.fn();
  const request = { id: ID, message: 'pri(accounts.list)', request: undefined } as Parameters<typeof handlers>[0];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readOnly = false;
    mocks.handle.mockResolvedValue('completed');
    mocks.accountsFlush.mockResolvedValue(undefined);
    mocks.passwordFlush.mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['pri(keyring.changePassword)', 'pri(keyring.reset)', 'pri(accounts.create)', 'pri(accounts.deleted.restore)',
    'pri(accounts.makeTransfer)', 'pri(signing.approve)', 'pri(authorize.approve)'])(
    'denies %s before the handler while password storage needs repair', async (message) => {
      mocks.readOnly = true;
      await handlers({ ...request, message } as Parameters<typeof handlers>[0]);
      expect(mocks.handle).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: ID, error: 'Wallet storage needs repair.' });
    });

  it.each(['pri(accounts.subscribe)', 'pri(keyring.unlock)', 'pri(keyring.export.mnemonic)', 'pri(accounts.export.json)'])(
    'admits recovery request %s while password storage needs repair', async (message) => {
      mocks.readOnly = true;
      await handlers({ ...request, message } as Parameters<typeof handlers>[0]);
      expect(mocks.handle).toHaveBeenCalledOnce();
      expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: ID, response: 'completed' });
    });

  it('replies only after account and password storage have both settled', async () => {
    const accounts = deferred();
    const password = deferred();
    mocks.accountsFlush.mockReturnValue(accounts.promise);
    mocks.passwordFlush.mockReturnValue(password.promise);
    const pending = handlers(request);
    await vi.waitFor(() => expect(mocks.accountsFlush).toHaveBeenCalledOnce());
    accounts.resolve();
    await Promise.resolve();
    expect(postMessage).not.toHaveBeenCalled();
    password.resolve();
    await pending;
    expect(postMessage).toHaveBeenCalledWith({ id: ID, response: 'completed' });
  });

  it('waits for queued persistence even when the handler itself fails', async () => {
    const accounts = deferred();
    mocks.handle.mockRejectedValue(new Error('operation failed'));
    mocks.accountsFlush.mockReturnValue(accounts.promise);
    const pending = handlers(request);
    await vi.waitFor(() => expect(mocks.accountsFlush).toHaveBeenCalledOnce());
    expect(postMessage).not.toHaveBeenCalled();
    accounts.resolve();
    await pending;
    expect(postMessage).toHaveBeenCalledWith({ id: ID, error: 'operation failed' });
  });

  it('reports account persistence failure after the other store finishes, without a success response', async () => {
    const accounts = deferred();
    const password = deferred();
    mocks.accountsFlush.mockReturnValue(accounts.promise);
    mocks.passwordFlush.mockReturnValue(password.promise);
    const pending = handlers(request);
    await vi.waitFor(() => expect(mocks.accountsFlush).toHaveBeenCalledOnce());
    accounts.reject(new Error('account commit failed'));
    await Promise.resolve();
    expect(postMessage).not.toHaveBeenCalled();
    password.resolve();
    await pending;
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: ID, error: 'account commit failed' });
  });

  it('answers only the window that asked, never a channel every same-origin window reads', async () => {
    const channel = vi.fn();
    vi.stubGlobal('BroadcastChannel', class { constructor(name: string) { channel(name); } postMessage = vi.fn(); close = close; });
    const other = { id: 'window-b', postMessage: vi.fn() };
    const exportId = 'fw.window-a.2.pri(keyring.export.mnemonic)';
    rememberWebClient('fw.window-b.1.pri(accounts.list)', other);
    // Another window naming window A's session does not take over its replies.
    rememberWebClient(exportId, other);
    mocks.handle.mockResolvedValue({ seed: 'public fixture phrase' });

    await handlers({ id: exportId, message: 'pri(keyring.export.mnemonic)', request: {} } as Parameters<typeof handlers>[0]);

    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: exportId, response: { seed: 'public fixture phrase' } });
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(channel).not.toHaveBeenCalled();
  });
});
