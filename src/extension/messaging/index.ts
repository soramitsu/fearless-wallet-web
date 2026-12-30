import { getId } from '@extension-base/utils/utils';
import { PORT_EXTENSION } from '@extension-base/defaults';
import { chrome } from '@extension-base/utils/crossenv';
import type {
  MessageTypes,
  MessageTypesWithNoSubscriptions,
  MessageTypesWithNullRequest,
  MessageTypesWithSubscriptions,
  RequestTypes,
  ResponseTypes,
  SubscriptionMessageTypes,
  Port,
} from '@extension-base/background/types/types';
import type { Message } from '@extension-base/types';
import { IS_EXTENSION } from '@/consts/global';
import { takeBackgroundPort } from '@/extension/messaging/backgroundPort';
import { rememberAnswer } from '@/extension/messaging/outcomeShown';

interface Handler {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  subscriber?: (value: unknown) => void;
  progress?: (value: unknown) => void;
}

export class BackgroundDisconnectedError extends Error {}

type Handlers = Record<string, Handler>;

let port: Port | undefined;

const handlers: Handlers = {};
const backgroundDisconnectListeners = new Set<() => void>();

// A restarted worker loses its subscriptions and unlocked session. Consumers
// holding secrets must discard them instead of waiting for a lost lock event.
export function watchBackgroundDisconnect(listener: () => void): () => void {
  backgroundDisconnectListeners.add(listener);
  return () => { backgroundDisconnectListeners.delete(listener); };
}

function connectCallback(data: Message['data']) {
  const handler = handlers[data.id];

  if (!handler) {
    // Web replies share a channel across windows. Each window only consumes its
    // own session's request ids, including after reloading or switching wallets.
    if (IS_EXTENSION) console.warn('Unknown wallet response id');

    return;
  }

  if (!handler.subscriber) rememberAnswer(data.subscription ?? data.response, data.id);

  // Progress belongs to a single request. Its final response or a disconnect releases the handler.
  if (handler.progress && data.subscription !== undefined) return handler.progress(data.subscription);

  if (!handler.subscriber) delete handlers[data.id];

  if (data.subscription && handler.subscriber) handler.subscriber(data.subscription);
  else if (data.error) handler.reject(new Error(data.error));
  else handler.resolve(data.response);
}

// A request is answered on the port it was sent on. Once that port is gone (the extension's service worker was
// stopped or restarted) no answer can come, so the caller is told instead of waiting forever.
function rejectPendingRequests() {
  Object.entries(handlers).forEach(([id, handler]) => {
    if (handler.subscriber) return;

    delete handlers[id];
    handler.reject(new BackgroundDisconnectedError('Wallet background disconnected'));
  });
}

function connectExtension() {
  let receivedMessage = false;
  port = takeBackgroundPort() ?? chrome.runtime?.connect({ name: PORT_EXTENSION });
  port?.onDisconnect.addListener(() => {
    rejectPendingRequests();
    try {
      // An unavailable worker that never answered cannot have exposed secrets.
      // Do not turn its connection retries into a page-reload loop.
      if (receivedMessage) [...backgroundDisconnectListeners].forEach(listener => listener());
    } finally {
      connect();
    }
  });

  port?.onMessage.addListener((data: Message['data']): void => {
    receivedMessage = true;
    connectCallback(data);
  });
}

// The web worker answers this window alone (webReplies.ts), on the service worker container rather than on a
// channel every same-origin window can read.
function connectWeb() {
  const container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;

  container?.addEventListener('message', ({ data }: MessageEvent<Message['data']>) => {
    // The same container carries the password storage bridge, whose messages have no request id.
    if (data && typeof data === 'object' && typeof data.id === 'string') connectCallback(data);
  });
  container?.startMessages?.();
}

function connect() {
  console.info('Connecting to background script');

  if (IS_EXTENSION) connectExtension();
  else connectWeb();
}

// setup a listener for messages, any incoming resolves the promise
function sendMessage<TMessageType extends MessageTypesWithNullRequest>(
  message: TMessageType
): Promise<ResponseTypes[TMessageType]>;
function sendMessage<TMessageType extends MessageTypesWithNoSubscriptions>(
  message: TMessageType,
  request: RequestTypes[TMessageType]
): Promise<ResponseTypes[TMessageType]>;
function sendMessage<TMessageType extends MessageTypesWithSubscriptions>(
  message: TMessageType,
  request: RequestTypes[TMessageType],
  subscriber: (data: SubscriptionMessageTypes[TMessageType]) => void
): Promise<ResponseTypes[TMessageType]>;
function sendMessage<TMessageType extends MessageTypes>(
  message: TMessageType,
  request?: RequestTypes[TMessageType],
  subscriber?: (data: unknown) => void
): Promise<ResponseTypes[TMessageType]> {
  return createMessage(message, request, { subscriber }).response;
}

export function sendMessageWithProgress<TMessageType extends MessageTypesWithSubscriptions>(
  message: TMessageType,
  request: RequestTypes[TMessageType],
  progress: (data: SubscriptionMessageTypes[TMessageType]) => void
): Promise<ResponseTypes[TMessageType]> {
  return createMessage(message, request, { progress }).response;
}

// Callers must separately cancel the corresponding background operation. This
// releases only this window's callback, including after component unmount.
function createMessage<TMessageType extends MessageTypes>(
  message: TMessageType,
  request?: RequestTypes[TMessageType],
  callbacks: Pick<Handler, 'subscriber' | 'progress'> = {}
): { response: Promise<ResponseTypes[TMessageType]>; unsubscribe: () => void } {
  const id = getId(message);
  const response = new Promise<ResponseTypes[TMessageType]>((resolve, reject) => {
    handlers[id] = { reject, resolve, ...callbacks };
    if (IS_EXTENSION) port?.postMessage({ id, message, request: request ?? {} });
    else {
      navigator.serviceWorker?.ready.then((registration) =>
        registration?.active?.postMessage({ id, message, request: request ?? {} })
      );
    }
  });
  return {
    response,
    unsubscribe: () => {
      delete handlers[id];
    },
  };
}

export function subscribeMessage<TMessageType extends MessageTypesWithSubscriptions>(
  message: TMessageType,
  request: RequestTypes[TMessageType],
  subscriber: (data: SubscriptionMessageTypes[TMessageType]) => void
) {
  return createMessage(message, request, { subscriber });
}

connect();

export { sendMessage };

export * from '@/extension/messaging/staking';
export * from '@/extension/messaging/pools';
export * from '@/extension/messaging/polkamarkt';
export * from '@/extension/messaging/accounts';
export * from '@/extension/messaging/transfers';
export * from '@/extension/messaging/hashi';
export * from '@/extension/messaging/substrate-requests';
export * from '@/extension/messaging/onboarding';
export * from '@/extension/messaging/google';
export * from '@/extension/messaging/networks';
export * from '@/extension/messaging/balance';
export * from '@/extension/messaging/asset-discovery';
export * from '@/extension/messaging/sora-policy';
export * from '@/extension/messaging/legacy-exposure';
export * from '@/extension/messaging/common';
export * from '@/extension/messaging/wallet-connect-requests';
export * from '@/extension/messaging/iroha-connect-requests';
export * from '@/extension/messaging/ton-connect';
export * from '@/extension/messaging/pools';
