import { carriedNodeError } from '@extension-base/api/evm/nodeErrorAnswer';
import { getEvmApiKey } from '@extension-base/const/networks';
import {
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_SERVER_ERROR,
  PROVIDER_ERROR,
  type JsonRpcErrorObject,
} from '@extension-base/utils/jsonRpc';
import { SITE_ERROR_TEXTS } from '@extension-base/utils/siteErrorTexts';
import type State from '@extension-base/background/handlers/State';
import { unconfirmedMobileHash } from '@/util/evmTransaction';

/** A refusal whose text holds only the wallet's words and what the site itself sent. */
export class SiteError extends Error {
  constructor(
    message: string,
    readonly siteCode: number = JSON_RPC_SERVER_ERROR
  ) {
    super(message);
  }
}

const USER_REJECTED = 'User rejected.';
// The end of a request nobody approved, by the text the wallet ends it with, and what the site reads. A lock and a reset
// read as a rejection: a site has no reason to learn that the wallet was locked.
const REJECTIONS: ReadonlyMap<string, string> = new Map([
  ['Cancelled', 'Cancelled'],
  ['Rejected', 'Rejected'],
  ['USER_REJECTED', USER_REJECTED],
  [USER_REJECTED, USER_REJECTED],
  ['Reset wallet', 'Cancelled'],
  ['Wallet locked. Request approval again after unlocking.', 'Cancelled'],
]);
// What a phone paired over WalletConnect answers for a rejection: EIP-1193's code or WalletConnect's.
const PEER_REJECTION_CODES: ReadonlySet<unknown> = new Set([PROVIDER_ERROR.USER_REJECTED, 5000]);

// ethers raises these for an error the node answered with. Every other code is a request that got no answer, and its text
// holds the URL.
const ETHERS_NODE_ANSWERS: ReadonlySet<unknown> = new Set([
  'ACTION_REJECTED',
  'CALL_EXCEPTION',
  'INSUFFICIENT_FUNDS',
  'NONCE_EXPIRED',
  'REPLACEMENT_UNDERPRICED',
  'UNKNOWN_ERROR',
  'UNSUPPORTED_OPERATION',
]);

/** The wallet's own answer: a rejection or a refusal with a known text. */
function walletAnswer(error: Error): JsonRpcErrorObject | undefined {
  const { message } = error;
  const { code } = error as { code?: unknown };
  const rejection =
    REJECTIONS.get(message) ??
    (PEER_REJECTION_CODES.has(code) || message.includes('User Rejected Request') ? USER_REJECTED : undefined);

  if (rejection) return { code: PROVIDER_ERROR.USER_REJECTED, message: rejection };
  if (error instanceof SiteError) return { code: error.siteCode, message };

  // A payment the phone may have sent: the text and the hash are all a site has to look it up, so it does not pay again.
  const known = SITE_ERROR_TEXTS.get(message) ?? (unconfirmedMobileHash(error) ? JSON_RPC_SERVER_ERROR : undefined);

  return known === undefined ? undefined : { code: known, message };
}

/** The node's own JSON-RPC error: the object a call returned, or the one ethers raised an error for. */
function nodeAnswer(error: unknown): JsonRpcErrorObject | undefined {
  const answer = error instanceof Error
    ? ETHERS_NODE_ANSWERS.has((error as { code?: unknown }).code) ? carriedNodeError(error) : undefined
    : (error as { code?: unknown; message?: unknown; data?: unknown } | null | undefined);

  if (!answer || answer instanceof Error || !Number.isInteger(answer.code) || typeof answer.message !== 'string') return;

  return {
    code: answer.code as number,
    message: answer.message,
    ...(answer.data === undefined ? {} : { data: answer.data }),
  };
}

/**
 * Raises the failure of a site's Substrate call again, as the node's own error object when it is one: polkadot-js gives
 * that error the node's code. Its other errors have no code, and name the endpoint ("disconnected from wss://...").
 */
export function passNodeAnswer(error: unknown): never {
  const { code, message, data } = (error ?? {}) as { code?: unknown; message?: unknown; data?: unknown };

  throw Number.isInteger(code) ? { code, message, data } : error;
}

const MIN_PART = 8;

/**
 * The parts of a node URL that name the node or open it: its host, credentials, path segments and query, with the API key
 * the wallet adds to it.
 */
function endpointParts(url: string): string[] {
  let endpoint: URL;

  try {
    endpoint = new URL(`${url}${getEvmApiKey(url) ?? ''}`);
  } catch {
    return [url];
  }

  const { host, hostname, username, password, pathname, search, hash } = endpoint;
  const values = [username, password, ...pathname.split('/'), ...search.slice(1).split(/[&=]/), hash.slice(1)];
  const decoded = values.map((value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  });

  return [
    // A one-word host ("geth") is an ordinary word in a node's text.
    ...[host, hostname].filter((name) => /[.:]/.test(name) || name.length >= MIN_PART),
    ...[...values, ...decoded].filter((value) => value.length >= MIN_PART),
  ];
}

/** Every node URL the wallet is set up with. */
function configuredEndpoints(state: Pick<State, 'networkService'>): Set<string> {
  const urls = Object.values(state.networkService?.networkMap ?? {}).flatMap(({ nodes, customNodes, currentProvider }) => [
    ...[...(nodes ?? []), ...(customNodes ?? [])].map(({ url }) => url),
    currentProvider,
  ]);

  return new Set(urls.filter(Boolean));
}

/**
 * Whether a node's answer names an endpoint: any URL, or a part of a node URL the wallet is set up with.
 * A part the site sent itself does not count. Many nodes repeat the method they were asked for, and a different answer for
 * the right guess would let a site find the user's node by trying names.
 */
function namesEndpoint({ message, data }: JsonRpcErrorObject, state: Pick<State, 'networkService'>, asked: unknown): boolean {
  const text = `${message} ${JSON.stringify(data) ?? ''}`.toLowerCase();

  if (text.includes('://')) return true;

  const sent = (JSON.stringify(asked) ?? '').toLowerCase();

  return [...configuredEndpoints(state)]
    .flatMap(endpointParts)
    .some((part) => text.includes(part.toLowerCase()) && !sent.includes(part.toLowerCase()));
}

/**
 * What a website reads when its request fails.
 *
 * A node's URL is private: it can be the user's own node or carry an API key, and ethers and the browser write it into
 * their errors. A site therefore reads the wallet's own fixed texts, or the error a node answered with (a revert and its
 * data, "insufficient funds") when that names no endpoint. Everything else is an internal error without a reason.
 *
 * `asked` is what the site sent. Without `state` no node's text is passed on.
 */
export function siteError(error: unknown, state?: Pick<State, 'networkService'>, asked?: unknown): JsonRpcErrorObject {
  const own = error instanceof Error ? walletAnswer(error) : undefined;

  if (own) return own;

  const answer = state && nodeAnswer(error);

  return answer && !namesEndpoint(answer, state, asked)
    ? answer
    : { code: JSON_RPC_INTERNAL_ERROR, message: 'Internal JSON-RPC error' };
}
