import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/helpers', () => ({ isSameString: (a: string, b: string) => a === b }));
vi.mock('@/consts/global', () => ({ IS_EXTENSION_SMOKE: false }));
import { SubscriptionService } from '@extension-base/services/subscription-service';
import { rememberWebClient } from '@extension-base/utils/webReplies';
import type State from '@extension-base/background/handlers/State';

const service = () => new SubscriptionService({
  requestService: { mutateAuthorizations: vi.fn().mockResolvedValue(undefined) },
} as unknown as State);

afterEach(() => vi.unstubAllGlobals());

describe('web wallet subscription delivery', () => {
  it('delivers account selection changes to the subscribing window only', () => {
    const channel = vi.fn();
    vi.stubGlobal('BroadcastChannel', class { constructor(name: string) { channel(name); } postMessage = vi.fn(); close = vi.fn(); });
    const subscriber = { id: 'window-a', postMessage: vi.fn() };
    const other = { id: 'window-b', postMessage: vi.fn() };
    rememberWebClient('fw.window-a.1.pri(accounts.subscribe)', subscriber);
    rememberWebClient('fw.window-b.1.pri(accounts.subscribe)', other);
    const send = service().createSubscription('fw.window-a.1.pri(accounts.subscribe)');
    const accounts = [{ address: 'public-fixture', active: true }];
    send(accounts);
    expect(subscriber.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 'fw.window-a.1.pri(accounts.subscribe)', subscription: accounts });
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(channel).not.toHaveBeenCalled();
  });
  it('drops an update for a window it does not know', () => {
    const send = service().createSubscription('fw.window-unknown.1.pri(accounts.subscribe)');
    expect(() => send([])).not.toThrow();
  });
  it('continues to use the existing extension port when supplied', () => {
    const port = { postMessage: vi.fn() };
    const send = service().createSubscription('extension-id', port as never);
    send([]);
    expect(port.postMessage).toHaveBeenCalledWith({ id: 'extension-id', subscription: [] });
  });
});
