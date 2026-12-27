import type { TonConnectEvent, TonConnectService, TonConnectWalletResponse } from '.';
import { TONSWAP_TESTNET_ORIGIN } from '@/util/tonSwap';
import { parseAppRequest, TON_CONNECT_PROTOCOL_VERSION, TON_CONNECT_TESTNET } from '@/util/tonConnect/protocol';

export type TonSwapWebRequest = {
  method: 'connect' | 'restoreConnection' | 'send' | 'disconnect';
  params: unknown[];
  cancelId?: string;
};

const manifestUrl = `${TONSWAP_TESTNET_ORIGIN}/tonconnect-manifest.json`;

// The standalone wallet has its own entry in TONSWAP's picker and does not offer signing arbitrary data.
function webEvent(event: TonConnectEvent): TonConnectEvent {
  if (event.event !== 'connect') return event;

  const { device, items } = event.payload;
  const features = device.features.filter((feature) => typeof feature === 'string' || feature.name === 'SendTransaction');

  return { ...event, payload: { items, device: { ...device, appName: 'FearlessWeb', features } } };
}

// The wallet window checks its peer before forwarding. The worker accepts neither an origin nor a
// caller-selected manifest and uses the normal TON Connect session, approval queue and broadcaster.
export async function handleTonSwapWeb(
  service: TonConnectService,
  { method, params }: TonSwapWebRequest,
  signal?: AbortSignal
): Promise<TonConnectEvent | TonConnectWalletResponse | boolean> {
  if (!Array.isArray(params)) throw new Error('Invalid TONSWAP parameters');

  switch (method) {
    case 'connect': {
      const [version, request] = params;
      if (params.length !== 2 || version !== TON_CONNECT_PROTOCOL_VERSION || !request || typeof request !== 'object' ||
          !('manifestUrl' in request) || request.manifestUrl !== manifestUrl ||
          !('items' in request) || !Array.isArray(request.items) || request.items.length !== 1 ||
          request.items[0]?.name !== 'ton_addr' ||
          (request.items[0].network !== undefined && request.items[0].network !== TON_CONNECT_TESTNET))
        throw new Error('TONSWAP requires a TON Testnet address request');

      return webEvent(await service.connect(TONSWAP_TESTNET_ORIGIN, version, {
        manifestUrl,
        items: [{ name: 'ton_addr', network: TON_CONNECT_TESTNET }],
      }, signal));
    }
    case 'restoreConnection':
      if (params.length) break;
      return webEvent(await service.restoreConnection(TONSWAP_TESTNET_ORIGIN));
    case 'send': {
      const request = parseAppRequest(params[0]);
      if (params.length !== 1 || request.method !== 'sendTransaction') break;

      return service.send(TONSWAP_TESTNET_ORIGIN, request, signal);
    }
    case 'disconnect':
      if (params.length) break;
      return service.disconnectPage(TONSWAP_TESTNET_ORIGIN);
  }

  throw new Error('Unsupported TONSWAP request');
}
