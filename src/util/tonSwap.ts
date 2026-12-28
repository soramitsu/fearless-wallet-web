import type { NetworkJson } from '@extension-base/types';
import { APP_VERSION, IS_EXTENSION } from '@/consts/global';
import { TON_ID } from '@/consts/currencies';

export const TONSWAP_TESTNET_ORIGIN = 'https://test.tonswap.org';
export const TONSWAP_TESTNET_MANIFEST_URL = `${TONSWAP_TESTNET_ORIGIN}/tonconnect-manifest.json`;
export const TONSWAP_TESTNET_URL = `${TONSWAP_TESTNET_ORIGIN}/swap`;

// Both TON networks use the same asset id. Only the registry's testnet row can offer this route.
export function supportsTonSwap(network: NetworkJson | undefined): boolean {
  return !!network && network.chainId === 'ton:testnet' && network.ecosystem === 'ton' &&
    !network.disabled && network.options?.includes('testnet') === true &&
    network.assets.some((asset) => asset.id === TON_ID && asset.isNative && asset.precision === 9);
}

export function openTonSwap(): void {
  if (IS_EXTENSION) {
    window.open(TONSWAP_TESTNET_URL, '_blank', 'noopener,noreferrer');

    return;
  }

  const url = new URL(TONSWAP_TESTNET_URL);
  url.hash = new URLSearchParams({ fearlessWeb: window.location.origin }).toString();
  const popup = window.open(url.href, '_blank');
  if (popup) pairTonSwap(popup, false);
}

// The dApp can open a wallet only to resume its existing grant. It must not be
// able to turn a missing, revoked or invalid grant into a connection prompt.
export function resumeTonSwap(opener: Window): void {
  if (IS_EXTENSION || opener.closed) return;
  pairTonSwap(opener, true);
  opener.postMessage({ type: 'fearless:tonswap:testnet:ready:v1' }, TONSWAP_TESTNET_ORIGIN);
}

function pairTonSwap(popup: Window, restoreOnly: boolean): void {
  // Each launch gets one channel from the exact peer window. Navigation
  // cannot transfer that channel to a new document, even at the same origin.
  const handshake = 'fearless:tonswap:testnet:v1';
  const controller = new AbortController();
  let port: MessagePort | undefined;
  let lastId = 0;
  let busy = false;
  let restored = false;
  const stop = () => {
    window.removeEventListener('message', onHello);
    window.removeEventListener('pagehide', stop);
    window.clearTimeout(timer);
    controller.abort();
    port?.close();
  };
  const onHello = (event: MessageEvent) => {
    if (event.origin !== TONSWAP_TESTNET_ORIGIN || event.source !== popup ||
        event.data?.type !== handshake || event.ports.length !== 1) return;

    window.removeEventListener('message', onHello);
    window.clearTimeout(timer);
    const channel = event.ports[0];
    port = channel;
    channel.onmessage = async ({ data }) => {
      if (controller.signal.aborted) return;
      if (popup.closed || data?.type === 'close') return stop();
      const { id, method, params } = data ?? {};
      if (!Number.isSafeInteger(id) || id <= lastId || busy || !Array.isArray(params) ||
          !['connect', 'restoreConnection', 'send', 'disconnect'].includes(method)) return;

      lastId = id;
      if (restoreOnly && (restored ? method !== 'send' && method !== 'disconnect' : method !== 'restoreConnection')) {
        channel.postMessage({ id });
        return stop();
      }

      busy = true;
      try {
        const { requestTonSwap } = await import('@/extension/messaging/ton-connect');
        const result = await requestTonSwap(method, params, controller.signal);
        if (restoreOnly && method === 'restoreConnection')
          restored = !!result && typeof result === 'object' && 'event' in result && result.event === 'connect';
        channel.postMessage({ id, result });
      } catch {
        channel.postMessage({ id });
      } finally {
        busy = false;
        if (restoreOnly && (!restored || method === 'disconnect')) stop();
        if (!controller.signal.aborted && !popup.closed && (method === 'connect' || method === 'send')) popup.focus();
      }
    };
    channel.postMessage({ type: handshake, version: APP_VERSION });
  };
  const timer = window.setTimeout(stop, 60000);
  window.addEventListener('message', onHello);
  window.addEventListener('pagehide', stop);
}
