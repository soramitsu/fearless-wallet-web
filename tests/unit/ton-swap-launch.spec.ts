import { afterEach, expect, it, vi } from 'vitest';
import { openTonSwap, TONSWAP_TESTNET_ORIGIN } from '@/util/tonSwap';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/consts/global', () => ({ IS_EXTENSION: false, APP_VERSION: '1.0' }));
vi.mock('@/extension/messaging/ton-connect', () => ({ requestTonSwap: request }));

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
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
