import { EXTENSION_PREFIX } from '@extension-base/defaults';

/**
 * The web wallet's service worker answers each window on its own. Replies used to go over a BroadcastChannel that
 * every same-origin window receives, so an exported phrase or key reached every open wallet window, whichever asked.
 * A request id names the window session that sent it (`fw.<session>.<counter>.<message>`, utils getId). Its reply,
 * and every later update of a subscription it opened, goes to the window that first used that session, and nowhere
 * else.
 */
export interface WebReplyTarget {
  readonly id: string;
  postMessage(message: unknown): void;
}

const windows = new Map<string, WebReplyTarget>();

function sessionOf(id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;

  const [prefix, session] = id.split('.', 2);

  return prefix === EXTENSION_PREFIX && session ? session : undefined;
}

/** Records the window a web request came from. A session stays with the first window that used it. */
export function rememberWebClient(id: unknown, client: unknown): void {
  const session = sessionOf(id);
  const target = client as Partial<WebReplyTarget> | null | undefined;

  if (!session || windows.has(session) || typeof target?.id !== 'string' || typeof target.postMessage !== 'function') return;

  windows.set(session, target as WebReplyTarget);
}

/** Posts a reply or subscription update to the window whose session sent its id. Anything else is dropped. */
export function postWebReply(message: { id?: unknown; [field: string]: unknown }): void {
  const session = sessionOf(message.id);

  (session ? windows.get(session) : undefined)?.postMessage(message);
}
