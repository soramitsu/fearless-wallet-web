import { base58Decode } from '@polkadot/util-crypto';

import type { SolanaParsedAccount, SolanaTokenAccountEntry } from './index';
import { withRequestTimeout } from '@/util/endpointFailover';

export const DISCOVERY_PROGRAMS = Object.freeze([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);
const MAX_ACCOUNTS = 500;
const MAX_REPLY_BYTES = 32_768;
const MAX_SLOT_DIFFERENCE = 64;
const BATCH_SIZE = 10;
const MAX_HOLDINGS_BYTES = 1024 * 1024;

export type TokenAccountList = Array<{ programId: string; keys: string[] }>;

export class DiscoveryUnavailable extends Error {
  constructor() { super('solana_discovery_unavailable'); }
}

type DiscoveryInput = {
  signal: AbortSignal;
  endpoint: string;
  genesis: string;
  owner: string;
  fetchFn: (input: string | URL, init?: RequestInit) => Promise<Response>;
  getSlot: () => Promise<number>;
  /** Rejects with DiscoveryUnavailable when no node could answer, and with anything else for a contradictory answer. */
  listKeys?: (programId: string, minSlot: number) => Promise<unknown>;
  holdingsEndpoint?: string;
  /** Longest wait for one answer of a discovery service, so a hanging one leaves time for the next. */
  serviceTimeoutMs?: number;
  /** Addresses listed a moment ago. Only their contents are read again. */
  known?: TokenAccountList;
  getAccounts: (keys: string[], minSlot: number) => Promise<SolanaParsedAccount[]>;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valid(value: unknown): asserts value {
  if (!value) throw new Error('invalid_solana_discovery');
}

function pubkey(value: unknown): asserts value is string {
  valid(typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(value) && base58Decode(value).length === 32);
}

function slot(value: unknown): asserts value is number {
  valid(typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
}

async function readBoundedBody(body: ReadableStream<Uint8Array>, signal: AbortSignal, limit: number): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let size = 0;
  let text = '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read().catch(() => { throw new DiscoveryUnavailable(); });
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new Error('oversize_solana_discovery');
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  signal.throwIfAborted();
  return text;
}

// Only call after JSON.parse has validated the syntax. JSON allows whitespace and
// u64 rent epochs, so a stringify comparison cannot validate provider replies.
function assertUniqueRpcKeys(text: string): void {
  const scopes: Array<Set<string> | null> = [];
  for (let i = 0; i < text.length; i++) {
    const token = text[i];
    if (token === '{' || token === '[') {
      valid(scopes.length < 64);
      scopes.push(token === '{' ? new Set<string>() : null);
    } else if (token === '}' || token === ']') {
      scopes.pop();
    } else if (token === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++;
      }
      const end = i + 1;
      while (i + 1 < text.length && /\s/u.test(text[i + 1])) i++;
      if (text[i + 1] !== ':') continue;
      const name = JSON.parse(text.slice(start, end)) as string;
      const names = scopes[scopes.length - 1];
      valid(names && !names.has(name));
      names.add(name);
    }
  }
}

export async function readPortfolioReply(response: Response, signal: AbortSignal): Promise<unknown> {
  const limit = 4 * 1024 * 1024;
  const length = Number(response.headers.get('content-length') ?? '0');
  if (!response.body || !Number.isSafeInteger(length) || length < 0 || length > limit) {
    void response.body?.cancel().catch(() => {});
    throw new Error('invalid_solana_read');
  }
  const text = await readBoundedBody(response.body, signal, limit);
  const reply: unknown = JSON.parse(text);
  assertUniqueRpcKeys(text);
  valid(record(reply) && !('error' in reply && 'result' in reply));
  return reply;
}

async function readManifest(input: DiscoveryInput, currentSlot: number, minContextSlot?: number) {
  input.signal.throwIfAborted();
  let response: Response;
  try {
    response = await input.fetchFn(input.endpoint, {
      method: minContextSlot === undefined ? 'GET' : 'POST',
      ...(minContextSlot === undefined ? {} : {
        body: JSON.stringify({ owner: input.owner, minContextSlot }),
        headers: { 'content-type': 'application/json' },
      }),
      credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: input.signal,
    });
  } catch {
    throw new DiscoveryUnavailable();
  }
  if (response.status === 206 || response.headers.has('content-range')) {
    void response.body?.cancel().catch(() => {});
    throw new Error('partial_solana_discovery');
  }
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {});
    throw new DiscoveryUnavailable();
  }
  if (response.redirected || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
      !response.body || !(Number(response.headers.get('content-length') ?? '0') <= MAX_REPLY_BYTES)) {
    void response.body?.cancel().catch(() => {});
    throw new Error('invalid_solana_discovery');
  }
  const text = await readBoundedBody(response.body, input.signal, MAX_REPLY_BYTES);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('invalid_solana_discovery');
  }
  // The service uses compact JSON. Reject duplicate fields and alternate numeric encodings.
  valid(record(data) && JSON.stringify(data) === text && data.version === 1 &&
    data.service === 'fearless-solana-discovery' && data.readOnly === true && data.chainId === 'solana:mainnet' &&
    data.genesis === input.genesis);
  slot(data.slot);
  valid(Math.abs(data.slot - currentSlot) <= MAX_SLOT_DIFFERENCE);
  return data;
}

function validateToken(account: SolanaParsedAccount, owner: string, programId: string, mints: Map<string, string>): void {
  valid(account && account.executable === false && account.owner === programId && record(account.data));
  const parsed = account.data.parsed;
  valid(record(parsed) && parsed.type === 'account' && record(parsed.info));
  const info = parsed.info;
  pubkey(info.mint);
  valid(info.owner === owner && (info.state === 'initialized' || info.state === 'frozen'));
  const amount = info.tokenAmount;
  valid(record(amount) && typeof amount.amount === 'string' && /^(0|[1-9]\d{0,19})$/u.test(amount.amount) &&
    BigInt(amount.amount) <= 0xffff_ffff_ffff_ffffn && typeof amount.decimals === 'number' &&
    Number.isInteger(amount.decimals) && amount.decimals >= 0 && amount.decimals <= 255);
  const identity = programId + '/' + amount.decimals;
  valid(!mints.has(info.mint) || mints.get(info.mint) === identity);
  mints.set(info.mint, identity);
}

// A successful JSON-RPC response can still contain foreign, duplicate or
// undecodable accounts. Never reconcile a partially parsed portfolio as complete.
export function validateTokenGroups(owner: string, groups: SolanaTokenAccountEntry[][]): void {
  const seen = new Set<string>();
  const mints = new Map<string, string>();
  valid(groups.length === DISCOVERY_PROGRAMS.length);
  for (const [i, entries] of groups.entries()) {
    for (const entry of entries) {
      pubkey(entry.pubkey);
      valid(!seen.has(entry.pubkey));
      seen.add(entry.pubkey);
      validateToken(entry.account, owner, DISCOVERY_PROGRAMS[i], mints);
    }
  }
}

/** Token account addresses from a holdings service. Its amounts are ignored: the caller reads every account itself. */
async function readHoldings(input: DiscoveryInput, endpoint: string): Promise<TokenAccountList> {
  input.signal.throwIfAborted();
  let response: Response;
  try {
    response = await input.fetchFn(endpoint + input.owner, {
      method: 'GET', headers: { accept: 'application/json' },
      credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: input.signal,
    });
  } catch {
    throw new DiscoveryUnavailable();
  }
  if (response.status !== 200 || response.headers.has('content-range') || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new DiscoveryUnavailable();
  }
  const text = await readBoundedBody(response.body, input.signal, MAX_HOLDINGS_BYTES);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('invalid_solana_discovery');
  }
  assertUniqueRpcKeys(text);
  valid(record(data) && record(data.tokens));
  const lists = DISCOVERY_PROGRAMS.map(programId => ({ programId, keys: [] as string[] }));
  for (const accounts of Object.values(data.tokens)) {
    valid(Array.isArray(accounts));
    for (const entry of accounts) {
      const list = lists.find(({ programId }) => record(entry) && entry.programId === programId);
      valid(list && record(entry));
      pubkey(entry.account);
      list.keys.push(entry.account);
    }
  }
  // The service names no slot, so nothing shows that an empty answer is current.
  if (lists.every(({ keys }) => !keys.length)) throw new DiscoveryUnavailable();
  return lists;
}

function askService<T>(input: DiscoveryInput, ask: (bounded: DiscoveryInput) => Promise<T>): Promise<T> {
  if (input.serviceTimeoutMs === undefined) return ask(input);
  return withRequestTimeout(
    signal => ask({ ...input, signal: AbortSignal.any([input.signal, signal]) }),
    input.serviceTimeoutMs, () => new DiscoveryUnavailable()
  );
}

async function inventory(input: DiscoveryInput, currentSlot: number) {
  // The accounts are read again at this slot or later, so a remembered address never brings back an old amount.
  if (input.known) return { slot: currentSlot, groups: input.known.map(group => ({ ...group, slot: currentSlot })) };
  try {
    const identity = await askService(input, bounded => readManifest(bounded, currentSlot));
    const minContextSlot = Math.max(currentSlot, Number(identity.slot));
    const data = await askService(input, bounded => readManifest(bounded, currentSlot, minContextSlot));
    slot(data.slot);
    valid(data.slot >= minContextSlot && data.owner === input.owner);
    return { slot: data.slot, groups: data.groups };
  } catch (error) {
    // Only transport unavailability can select another supplier. Never accept
    // an alternate answer after a contradictory identity or malformed inventory.
    if (!(error instanceof DiscoveryUnavailable) || !input.listKeys) throw error;
  }

  const { listKeys } = input;
  const expectedOwner = btoa(String.fromCharCode(...base58Decode(input.owner)));
  const groups = await Promise.all(DISCOVERY_PROGRAMS.map(async programId => {
    const result = await listKeys(programId, currentSlot);
    valid(record(result) && record(result.context) && Array.isArray(result.value) && result.value.length <= MAX_ACCOUNTS);
    const keys = result.value.map(entry => {
      valid(record(entry) && record(entry.account));
      const account = entry.account;
      valid(account.owner === programId && account.executable === false && typeof account.space === 'number' &&
        Number.isSafeInteger(account.space) && account.space >= 165 && Array.isArray(account.data) &&
        account.data.length === 2 && account.data[1] === 'base64' && account.data[0] === expectedOwner);
      return entry.pubkey;
    });
    return { programId, slot: result.context.slot, keys };
  })).catch(async (error: unknown) => {
    const { holdingsEndpoint } = input;
    if (!(error instanceof DiscoveryUnavailable) || !holdingsEndpoint) throw error;
    const lists = await askService(input, bounded => readHoldings(bounded, holdingsEndpoint));
    return lists.map(list => ({ ...list, slot: currentSlot }));
  });
  return { slot: currentSlot, groups };
}

// Discovery supplies addresses only. Read every balance from a separately genesis-checked RPC node.
// Never release a partial list to the balance reconciler, even for a query about a single mint.
export async function discoverTokenAccounts(input: DiscoveryInput, filter: string | { mint: string }): Promise<SolanaTokenAccountEntry[]> {
  pubkey(input.owner);
  if (typeof filter === 'string') valid(DISCOVERY_PROGRAMS.includes(filter));
  else pubkey(filter.mint);
  input.signal.throwIfAborted();
  const currentSlot = await input.getSlot();
  slot(currentSlot);
  const data = await inventory(input, currentSlot);
  valid(Array.isArray(data.groups) && data.groups.length === 2);

  const seen = new Set<string>();
  const requests: { pubkey: string; programId: string; at: number }[] = [];
  for (const [i, group] of data.groups.entries()) {
    valid(record(group) && group.programId === DISCOVERY_PROGRAMS[i] && Array.isArray(group.keys));
    slot(group.slot);
    // Even an empty group must be current. With no keys, there is no later account read to catch stale state.
    valid(group.slot >= Math.max(data.slot, currentSlot) && group.slot <= currentSlot + MAX_SLOT_DIFFERENCE &&
      seen.size + group.keys.length <= MAX_ACCOUNTS);
    for (const key of group.keys) {
      pubkey(key);
      valid(!seen.has(key));
      seen.add(key);
      requests.push({ pubkey: key, programId: DISCOVERY_PROGRAMS[i], at: group.slot });
    }
  }
  const entries: SolanaTokenAccountEntry[] = [];
  const mintProperties = new Map<string, string>();
  for (let start = 0; start < requests.length; start += BATCH_SIZE) {
    input.signal.throwIfAborted();
    const batch = requests.slice(start, start + BATCH_SIZE);
    const accounts = await input.getAccounts(batch.map((item) => item.pubkey), Math.max(...batch.map((item) => item.at)));
    input.signal.throwIfAborted();
    valid(accounts.length === batch.length);
    for (const [i, account] of accounts.entries()) {
      validateToken(account, input.owner, batch[i].programId, mintProperties);
      entries.push({ pubkey: batch[i].pubkey, account });
    }
  }
  return entries;
}

export function filterDiscoveredTokens(entries: SolanaTokenAccountEntry[], filter: string | { mint: string }) {
  if (typeof filter === 'string') {
    valid(DISCOVERY_PROGRAMS.includes(filter));
    return entries.filter(({ account }) => account.owner === filter);
  }
  pubkey(filter.mint);
  return entries.filter(({ account: { data } }) =>
    record(data) && record(data.parsed) && record(data.parsed.info) && data.parsed.info.mint === filter.mint
  );
}
