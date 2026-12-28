import { afterEach, expect, it, vi } from 'vitest';
import { captureTonSwapRestore } from '@/bootstrap/tonSwapRestore';
import { openTonSwap, resumeTonSwap, TONSWAP_TESTNET_ORIGIN } from '@/util/tonSwap';

const { request, locked, afterEachRoute } = vi.hoisted(() => ({
  request: vi.fn(),
  locked: vi.fn(),
  afterEachRoute: vi.fn(),
}));
vi.mock('@/router', () => ({ default: { isReady: () => Promise.resolve(), afterEach: afterEachRoute } }));
vi.mock('@/extension/messaging', () => ({ keyringIsLocked: locked }));
vi.mock('@/consts/global', () => ({ IS_EXTENSION: false, APP_VERSION: '1.0' }));
vi.mock('@/extension/messaging/ton-connect', () => ({ requestTonSwap: request }));

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  window.history.replaceState(null, '', '/');
  window.opener = null;
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it('pairs once with the exact testnet tab, rejects replay and aborts pending reviews on close', async () => {
  const popup = { focus: vi.fn(), closed: false } as unknown as Window;
  const open = vi.spyOn(window, 'open').mockReturnValue(popup);
  openTonSwap();
  const url = new URL(String(open.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe(TONSWAP_TESTNET_ORIGIN + '/swap');
  expect(new URLSearchParams(url.hash.slice(1)).get('fearlessWeb')).toBe(window.location.origin);

  const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: vi.fn() };
  const hello = (origin: string, source: Window) => window.dispatchEvent(new MessageEvent('message', {
    origin, source, ports: [port as unknown as MessagePort], data: { type: 'fearless:tonswap:testnet:v1' },
  }));
  hello(TONSWAP_TESTNET_ORIGIN + '.example.org', popup);
  hello(TONSWAP_TESTNET_ORIGIN, window);
  expect(port.postMessage).not.toHaveBeenCalled();
  hello(TONSWAP_TESTNET_ORIGIN, popup);
  hello(TONSWAP_TESTNET_ORIGIN, popup);
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  const data = { id: 1, method: 'connect', params: [2, {}] };
  await port.onmessage({ data: { ...data, method: 'approve' } });
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({ event: 'connect' });
  await port.onmessage({ data });
  await port.onmessage({ data });
  expect(request).toHaveBeenCalledTimes(1);
  expect(port.postMessage).toHaveBeenLastCalledWith({ id: 1, result: { event: 'connect' } });

  await port.onmessage({ data: { type: 'close' } });
  expect(request.mock.calls[0][2].aborted).toBe(true);
  expect(port.close).toHaveBeenCalled();
});

function transferredPort(opener: Window) {
  const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: vi.fn() };
  const hello = (origin: string, source: Window) => window.dispatchEvent(new MessageEvent('message', {
    origin, source, ports: [port as unknown as MessagePort], data: { type: 'fearless:tonswap:testnet:v1' },
  }));
  hello(TONSWAP_TESTNET_ORIGIN, window);
  hello('https://other.example', opener);
  expect(port.postMessage).not.toHaveBeenCalled();
  hello(TONSWAP_TESTNET_ORIGIN, opener);
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'fearless:tonswap:testnet:v1', version: '1.0' });
  return port;
}

it('preserves ordinary navigation and requires an opener for the dedicated restore launch', () => {
  const opener = { postMessage: vi.fn() };
  window.opener = opener;
  window.history.replaceState(null, '', '/#/portfolio');
  expect(captureTonSwapRestore()).toBeUndefined();
  expect(window.opener).toBe(opener);
  expect(window.location.hash).toBe('#/portfolio');
  window.opener = null;
  window.history.replaceState(null, '', '/#tonswap-restore-testnet');
  expect(captureTonSwapRestore()).toBeUndefined();
  expect(window.location.hash).toBe('');
});

it('waits for unlock before offering a single restore to the exact opening tab', async () => {
  const opener = { postMessage: vi.fn(), focus: vi.fn(), closed: false } as unknown as Window;
  const stop = vi.fn();
  afterEachRoute.mockReturnValue(stop);
  locked.mockResolvedValueOnce(true).mockResolvedValue(false);
  window.opener = opener;
  window.history.replaceState(null, '', '/wallet/?lang=en#tonswap-restore-testnet');
  const start = captureTonSwapRestore();
  expect(window.opener).toBeNull();
  expect(window.location.hash).toBe('');
  expect(window.location.pathname + window.location.search).toBe('/wallet/?lang=en');
  start!();
  await vi.waitFor(() => expect(locked).toHaveBeenCalledOnce());
  expect(opener.postMessage).not.toHaveBeenCalled();
  const navigate = afterEachRoute.mock.calls[0][0];
  navigate();
  navigate();
  await vi.waitFor(() => expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: 'fearless:tonswap:testnet:ready:v1' }, TONSWAP_TESTNET_ORIGIN
  ));
  expect(stop).toHaveBeenCalledOnce();
  const port = transferredPort(opener);
  request.mockResolvedValueOnce({ event: 'connect' }).mockResolvedValueOnce({ result: 'ok' }).mockResolvedValueOnce(true);
  const rpc = (id: number, method: string) => port.onmessage({ data: { id, method, params: [] } });
  await rpc(1, 'restoreConnection');
  await rpc(2, 'send');
  await rpc(3, 'disconnect');
  await rpc(4, 'send');
  expect(request.mock.calls.map(([method]) => method)).toEqual(['restoreConnection', 'send', 'disconnect']);
  expect(port.close).toHaveBeenCalledOnce();
});

it.each(['connect', 'send', 'disconnect'])('does not forward %s before a saved grant has restored', async (method) => {
  const opener = { postMessage: vi.fn(), closed: false } as unknown as Window;
  resumeTonSwap(opener);
  const port = transferredPort(opener);
  await port.onmessage({ data: { id: 1, method, params: [] } });
  expect(request).not.toHaveBeenCalled();
  expect(port.close).toHaveBeenCalledOnce();
});

it('does not offer a new connection or a second restore after a denied restore', async () => {
  const opener = { postMessage: vi.fn(), closed: false } as unknown as Window;
  resumeTonSwap(opener);
  const port = transferredPort(opener);
  request.mockResolvedValueOnce({ event: 'connect_error' });
  await port.onmessage({ data: { id: 1, method: 'restoreConnection', params: [] } });
  await port.onmessage({ data: { id: 2, method: 'connect', params: [] } });
  await port.onmessage({ data: { id: 3, method: 'restoreConnection', params: [] } });
  expect(request).toHaveBeenCalledOnce();
  expect(port.close).toHaveBeenCalledOnce();
});
