// The web wallet's service worker answers each window on its own (wallet-replies supplement): a phrase or key
// export must reach the window that asked, not every same-origin window listening on a shared channel.
const { container, worker, channels } = vi.hoisted(() => {
  const target = new EventTarget();
  const worker = { postMessage: vi.fn() };
  const container = Object.assign(target, {
    ready: Promise.resolve({ active: worker }),
    startMessages: vi.fn(),
  });
  const channels: string[] = [];
  // Before the messaging module connects on import.
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { serviceWorker: container }));
  vi.stubGlobal('BroadcastChannel', class {
    constructor(name: string) { channels.push(name); }
    addEventListener() {}
    postMessage() {}
    close() {}
  });
  return { container, worker, channels };
});

vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()),
  IS_EXTENSION: false,
}));

import { postWebReply, rememberWebClient } from '@extension-base/utils/webReplies';
import { sendMessage } from '@/extension/messaging';

const send = sendMessage as unknown as (message: string, request?: unknown) => Promise<unknown>;
const lastRequestId = () => (worker.postMessage.mock.lastCall?.[0] as { id: string }).id;
const fromWorker = (data: unknown) => container.dispatchEvent(new MessageEvent('message', { data }));

describe('web wallet replies', () => {
  it('reads its answers from the service worker, not from a channel other windows share', async () => {
    const request = send('pri(keyring.export.mnemonic)', { address: 'public-fixture' });
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled());

    fromWorker({ id: lastRequestId(), response: { seed: 'public fixture phrase' } });

    await expect(request).resolves.toEqual({ seed: 'public fixture phrase' });
    expect(channels).toEqual([]);
    expect(container.startMessages).toHaveBeenCalled();
  });

  it('ignores the storage bridge messages that share the service worker container', async () => {
    const request = send('pri(accounts.list)');
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(2));

    expect(() => fromWorker({ channel: 'fearless.web.password-store', operation: 'ready' })).not.toThrow();
    fromWorker({ id: lastRequestId(), response: [] });

    await expect(request).resolves.toEqual([]);
  });
});

describe('service worker reply routing', () => {
  it('posts a reply to the window whose session sent it, and to no other', () => {
    const asking = { id: 'client-a', postMessage: vi.fn() };
    const other = { id: 'client-b', postMessage: vi.fn() };
    rememberWebClient('fw.session-a.1.pri(accounts.list)', asking);
    rememberWebClient('fw.session-b.1.pri(accounts.list)', other);
    // A later window naming the first session does not take over its replies.
    rememberWebClient('fw.session-a.2.pri(keyring.export.mnemonic)', other);

    postWebReply({ id: 'fw.session-a.2.pri(keyring.export.mnemonic)', response: { seed: 'public fixture phrase' } });

    expect(asking.postMessage).toHaveBeenCalledExactlyOnceWith({
      id: 'fw.session-a.2.pri(keyring.export.mnemonic)',
      response: { seed: 'public fixture phrase' },
    });
    expect(other.postMessage).not.toHaveBeenCalled();
  });

  it('drops a reply that names no known window', () => {
    const asking = { id: 'client-c', postMessage: vi.fn() };
    rememberWebClient('fw.session-c.1.pri(accounts.list)', asking);

    postWebReply({ id: 'fw.session-unknown.1.pri(accounts.list)', response: [] });
    postWebReply({ id: 'session-c.1.pri(accounts.list)', response: [] });
    postWebReply({ id: undefined, error: 'Wallet services could not start.' });

    expect(asking.postMessage).not.toHaveBeenCalled();
  });

  it('does not record a sender that is not a window client', () => {
    const port = { postMessage: vi.fn() };
    rememberWebClient('fw.session-d.1.pri(accounts.list)', port);
    rememberWebClient('fw.session-d.1.pri(accounts.list)', null);

    postWebReply({ id: 'fw.session-d.1.pri(accounts.list)', response: [] });

    expect(port.postMessage).not.toHaveBeenCalled();
  });
});
