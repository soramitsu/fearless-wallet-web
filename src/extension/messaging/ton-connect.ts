import type { TonConnectNetwork } from '@/util/tonConnect/device';
import type { TonRequests } from '@extension-base/services/request-service/types';
import type { TonConnectApprovalRequest, TonConnectSessionView } from '@extension-base/services/ton-connect-service';
import type { TonSwapWebRequest } from '@extension-base/services/ton-connect-service/tonSwapWeb';
import { sendMessage } from '@/extension/messaging/index';

export async function requestTonSwap(
  method: TonSwapWebRequest['method'],
  params: unknown[],
  signal?: AbortSignal
): Promise<unknown> {
  signal?.throwIfAborted();
  if (!signal || (method !== 'connect' && method !== 'send'))
    return sendMessage('pri(tonConnect.tonSwapWeb)', { method, params });

  // An AbortSignal cannot cross the service-worker message boundary. Only this review
  // can be cancelled with this token, even if the same app is open in a second tab.
  const cancelId = crypto.randomUUID();
  const cancel = () => {
    void sendMessage('pri(tonConnect.cancelTonSwapWeb)', cancelId).catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await sendMessage('pri(tonConnect.tonSwapWeb)', { method, params, cancelId });
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function subscribeTonSigningRequests(cb: (requests: TonRequests) => void): Promise<TonRequests> {
  return sendMessage('pri(signing.tonRequests)', null, cb);
}

export function subscribeTonConnectRequests(
  cb: (requests: TonConnectApprovalRequest[]) => void
): Promise<TonConnectApprovalRequest[]> {
  return sendMessage('pri(tonConnect.requests)', null, cb);
}

export function approveTonConnectRequest(id: string, address: string, network?: TonConnectNetwork): Promise<boolean> {
  return sendMessage('pri(tonConnect.approve)', { id, address, network });
}

export function rejectTonConnectRequest(id: string): Promise<boolean> {
  return sendMessage('pri(tonConnect.reject)', { id });
}

export function subscribeTonConnectSessions(
  cb: (sessions: TonConnectSessionView[]) => void
): Promise<TonConnectSessionView[]> {
  return sendMessage('pri(tonConnect.sessions)', null, cb);
}

export function disconnectTonConnectSession(origin: string): Promise<TonConnectSessionView[]> {
  return sendMessage('pri(tonConnect.disconnect)', { origin });
}
