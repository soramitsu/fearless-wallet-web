import { createHmac, randomBytes } from 'node:crypto';

const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const PROGRAMS = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
];
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAX_ACCOUNTS = 500;
const MAX_SLOT_DIFFERENCE = 64;

function validateUpstream(value) {
  // API keys can be part of the path or query. URL.parse avoids throwing a
  // diagnostic containing the original value on a malformed configuration.
  const url = typeof value === 'string' && URL.parse(value);
  if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      !/^https:\/\/[^/?#@\\]+(?:[/?]|$)/i.test(value) ||
      /[\s\\#\u0000-\u001f\u007f]|%(?![a-f0-9]{2})/i.test(value)) {
    throw new Error('Invalid SOLANA_DISCOVERY_RPC_URL');
  }
  return value;
}

function pubkey(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return null;
  let n = 0n;
  for (const letter of value) {
    const digit = ALPHABET.indexOf(letter);
    if (digit < 0) return null;
    n = n * 58n + BigInt(digit);
  }
  const bytes = [];
  while (n) {
    bytes.push(Number(n & 255n));
    n >>= 8n;
  }
  for (let i = 0; value[i] === '1'; i++) bytes.push(0);
  return bytes.length === 32 ? Buffer.from(bytes.reverse()) : null;
}

function reply(status, body, origin) {
  const headers = {
    'Cache-Control': 'private, no-store',
    'CDN-Cache-Control': 'no-store',
    'Vercel-CDN-Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin',
  };
  if (status === 429) headers['Retry-After'] = '10';
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return body === null ? new Response(null, { status, headers }) : Response.json(body, { status, headers });
}

function discard(message) {
  if (message.body && !message.body.locked) void message.body.cancel().catch(() => {});
}

async function limitedText(message, limit, signal) {
  if (!message.body || signal.aborted || Number(message.headers.get('content-length') || 0) > limit) {
    discard(message);
    throw Error('invalid body');
  }
  const reader = message.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  // A fixed buffer also bounds memory for streams split into many tiny chunks.
  const buffer = Buffer.alloc(limit);
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (bytes + value.byteLength > limit) throw Error('oversize');
      buffer.set(value, bytes);
      bytes += value.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytes));
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function parseRpc(text) {
  // JSON.parse checks syntax but keeps only the last value of a repeated name.
  // Check names in each object, including escaped spellings. Re-serializing would
  // reject formatted replies and legitimate u64 rent epochs rounded by JS.
  const result = JSON.parse(text);
  const scopes = [];
  for (let i = 0; i < text.length; i++) {
    const token = text[i];
    if (token === '{' || token === '[') {
      if (scopes.length >= 32) throw Error('deep provider response');
      scopes.push(token === '{' ? new Set() : null);
    } else if (token === '}' || token === ']') {
      scopes.pop();
    } else if (token === '"') {
      const start = i;
      while (text[++i] !== '"') if (text[i] === '\\') i++;
      const end = i + 1;
      while (/\s/u.test(text[i + 1])) i++;
      if (text[i + 1] !== ':') continue;
      const key = JSON.parse(text.slice(start, end));
      const names = scopes.at(-1);
      if (names.has(key)) throw Error('repeated provider key');
      names.add(key);
    }
  }
  return result;
}

// State lives only in this instance. Store a salted digest in a bounded window, never the owner.
function budget(now) {
  const salt = randomBytes(32);
  const clients = new Map();
  let reset = 0;
  let total = 0;
  return (ip) => {
    const time = now();
    if (time >= reset) {
      clients.clear();
      total = 0;
      reset = time + 10_000;
    }
    if (total >= 30) return false;
    const key = createHmac('sha256', salt).update(ip).digest('hex');
    const count = clients.get(key) || 0;
    if (count >= 10) return false;
    clients.set(key, count + 1);
    total++;
    return true;
  };
}

function rpcReader(fetchFn, signal, upstream) {
  let sequence = 0;
  return async (method, params, cap = 4096) => {
    signal.throwIfAborted();
    const id = ++sequence;
    const pending = fetchFn(upstream, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ id, jsonrpc: '2.0', method, params }),
    });
    // Also release our slot if the provider adapter ignores fetch cancellation.
    const { promise, reject } = Promise.withResolvers();
    const cancel = () => reject(Error('provider unavailable'));
    signal.addEventListener('abort', cancel, { once: true });
    let response;
    try {
      if (signal.aborted) cancel();
      response = await Promise.race([promise, pending]);
    } catch (error) {
      if (signal.aborted) void Promise.resolve(pending).then(discard).catch(() => {});
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    if (response.status !== 200 || response.redirected || response.headers.has('content-range') ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '')) {
      discard(response);
      throw Error('provider unavailable');
    }
    const json = parseRpc(await limitedText(response, cap, signal));
    if (json?.id !== id || json.jsonrpc !== '2.0' || 'error' in json) throw Error('bad provider response');
    return json.result;
  };
}

export function createDiscovery({ fetchFn = fetch, now = Date.now, rpcUrl = DEFAULT_RPC } = {}) {
  const upstream = validateUpstream(rpcUrl);
  const admit = budget(now);
  let active = 0;
  return async (request) => {
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== 'chrome-extension://nhlnehondigmgckngjomcpcefcdplmgc' &&
        !/^moz-extension:\/\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(origin)) {
      discard(request);
      return reply(403, { error: 'origin' });
    }
    const respond = (status, body) => {
      if (!request.bodyUsed) discard(request);
      return reply(status, body, origin);
    };
    const url = new URL(request.url);
    if (url.pathname !== '/api/discovery' || url.search) return respond(400, { error: 'path' });
    if (request.method === 'OPTIONS') return respond(204, null);
    if (!['GET', 'POST'].includes(request.method)) return respond(405, { error: 'method' });
    if (request.headers.has('range') || request.headers.has('content-range')) {
      return respond(400, { error: 'invalid request' });
    }
    if (active >= 4 || !admit(request.headers.get('x-vercel-forwarded-for') || 'local')) {
      return respond(429, { error: 'busy' });
    }
    // Reserve a slot before reading the first byte. One deadline covers the
    // upload, provider headers, and every response stream, including siblings.
    const abort = new AbortController();
    const signal = AbortSignal.any([request.signal, abort.signal]);
    const deadline = setTimeout(() => abort.abort(), 8_000);
    active++;
    try {
      let owner;
      let ownerBytes;
      let requestedSlot;
      if (request.method === 'POST') {
        if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') || '')) {
          return respond(415, { error: 'content type' });
        }
        try {
          const text = await limitedText(request, 128, signal);
          const body = JSON.parse(text);
          owner = body?.owner;
          requestedSlot = body?.minContextSlot;
          ownerBytes = pubkey(owner);
          if (requestedSlot !== undefined && (!Number.isSafeInteger(requestedSlot) || requestedSlot <= 0)) {
            throw Error('invalid minimum slot');
          }
          // Canonical order excludes extra or repeated fields. An absent minimum
          // is omitted by JSON.stringify for existing owner-only callers.
          if (!ownerBytes || JSON.stringify({ owner, minContextSlot: requestedSlot }) !== text) throw Error('invalid request');
        } catch {
          return respond(400, { error: 'invalid request' });
        }
      }
      const read = rpcReader(fetchFn, signal, upstream);
      const genesis = await read('getGenesisHash', []);
      if (genesis !== GENESIS) throw Error('wrong cluster');
      const slot = await read('getSlot', [{ commitment: 'confirmed' }]);
      if (!Number.isSafeInteger(slot) || slot <= 0) throw Error('invalid slot');
      const identity = { version: 1, service: 'fearless-solana-discovery', readOnly: true, chainId: 'solana:mainnet', genesis, slot };
      if (!owner) return respond(200, identity);

      if (requestedSlot !== undefined && Math.abs(requestedSlot - slot) > MAX_SLOT_DIFFERENCE) {
        return respond(400, { error: 'invalid request' });
      }
      const minContextSlot = Math.max(slot, requestedSlot ?? slot);
      const seen = new Set();
      const groups = await Promise.all(PROGRAMS.map(async (programId) => {
        // In both layouts bytes 32..63 are the token owner. No balances or other token data cross this service.
        const result = await read('getTokenAccountsByOwner', [
          owner, { programId },
          { commitment: 'confirmed', minContextSlot, encoding: 'base64', dataSlice: { offset: 32, length: 32 } },
        ], 512 * 1024);
        const at = result?.context?.slot;
        if (!Number.isSafeInteger(at) || at < minContextSlot || at - slot > MAX_SLOT_DIFFERENCE || !Array.isArray(result.value) ||
            seen.size + result.value.length > MAX_ACCOUNTS) throw Error('incomplete accounts');
        const keys = result.value.map(({ pubkey: key, account }) => {
          if (!pubkey(key) || seen.has(key) || account?.owner !== programId || account.executable !== false ||
              !Number.isSafeInteger(account.space) || account.space < 165 || !Array.isArray(account.data) ||
              account.data.length !== 2 || account.data[1] !== 'base64' || account.data[0] !== ownerBytes.toString('base64')) {
            throw Error('unbound account');
          }
          seen.add(key);
          return key;
        });
        return { programId, slot: at, keys };
      }));
      // Both groups, even when empty, have now independently reached this slot.
      return respond(200, { ...identity, slot: minContextSlot, owner, groups });
    } catch {
      return respond(503, { error: 'discovery unavailable' });
    } finally {
      clearTimeout(deadline);
      abort.abort();
      active--;
    }
  };
}
