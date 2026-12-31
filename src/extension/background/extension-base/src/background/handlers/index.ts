import KeyringStoreWeb from '@extension-base/stores/KeyringStoreWeb';
import { isWebPasswordRecoveryRequest } from '@extension-base/stores/WebPasswordRecoveryAccess';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import BaseExtensionStore from '@extension-base/stores/BaseExtension';
import { assert } from '@polkadot/util';
import { PORT_EXTENSION } from '@extension-base/defaults';
import { chrome } from '@extension-base/utils/crossenv';
import { siteError } from '@extension-base/utils/siteErrors';
import { postWebReply } from '@extension-base/utils/webReplies';
import Extension from '@extension-base/background/handlers/Extension';
import Tabs from '@extension-base/background/handlers/Tabs';
import State from '@extension-base/background/handlers/State';
import type { MessageTypes, Port, TransportRequestMessage } from '@extension-base/background/types/types';
import { IS_EXTENSION } from '@/consts/global';

export const state = new State();
export const extension = new Extension(state);
export const tabs = new Tabs(state);

/**
 * The privileged port is for the wallet's own pages. Its name alone proves nothing: a content script runs with the
 * extension's id and can pick any port name, but its sender URL is the web page it was injected into.
 */
export function isWalletPagePort(port: Port): boolean {
  const sender = port.sender;
  const runtimeId = chrome.runtime?.id;
  let walletOrigin: string | undefined;

  try {
    walletOrigin = chrome.runtime?.getURL('');
  } catch {
    return false;
  }

  return (
    typeof runtimeId === 'string' &&
    runtimeId !== '' &&
    sender?.id === runtimeId &&
    typeof walletOrigin === 'string' &&
    walletOrigin.endsWith('/') &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(walletOrigin)
  );
}

export function handlers<TMessageType extends MessageTypes>(
  { id, message, request }: TransportRequestMessage<TMessageType>,
  port?: Port
): Promise<void> {
  const isExtension = !port || port?.name === PORT_EXTENSION;

  if (!port && IS_EXTENSION) return Promise.resolve();

  const sender = port?.sender as chrome.runtime.MessageSender;
  // The site is the port's own document. The tab's URL names the page on screen, which for a prerendered or
  // unloading page is another site. An opaque origin ('null') stays as it is and is refused.
  const from = isExtension ? 'extension' : sender.origin ?? sender.url ?? '<unknown>';
  // const source = `${from}: ${id}: ${message}: ${
  //   message === 'evm(request)' && request && 'method' in request ? request?.method : ''
  // }`;

  // console.info(`[in] ${source}`);

  const promise = Promise.resolve().then(() => {
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly && !isWebPasswordRecoveryRequest(message))
      KeyringStoreWeb.assertWritable();
    if (isExtension && port && !isWalletPagePort(port)) throw new Error('Unauthorized sender');
    // The content script runs in top frames only. Another frame id is a subframe or a page still being prerendered.
    if (!isExtension && sender.frameId !== 0) throw new Error('Unauthorized sender');
    state.keyringLockService.lockIfExpired();
    return isExtension ? extension.handle(id, message, request, port) : tabs.handle(id, message, request, from, port);
  });

  return promise
    .finally(async () => {
      if (IS_EXTENSION) {
        await BaseExtensionStore.flush();
      } else {
        // Keep the worker alive for both stores even if one persistence operation fails.
        const results = await Promise.allSettled([BaseWebStore.flush(), KeyringStoreWeb.flush()]);
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
    })
    .then((response): void => {
      // console.info(`[out] ${source}`);

      if (IS_EXTENSION) {
        // between the start and the end of the promise, the user may have closed
        // the tab, in which case port will be undefined
        assert(port, 'Port has been disconnected');

        port.postMessage({ id, response });
      } else {
        // Only the window that asked receives the answer; it may be a phrase or key (webReplies.ts).
        postWebReply({ id, response });
      }
    })
    .catch((error: Error): void => {
      // console.info(`[err] ${source}:: ${error.message}`);

      // only send message back to port if it's still connected
      if (!port || !IS_EXTENSION) {
        postWebReply({ error: error.message, id });
      } else if (isExtension && isWalletPagePort(port)) {
        port.postMessage({ error: error.message, id });
      } else {
        const { message: text, code, data } = siteError(error, state, request);

        port.postMessage({ error: text, code, data, id });
      }
    });
}
