import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  IrohaToriiError,
  IrohaToriiWalletClient,
  IrohaTransactionRejectedError,
  IrohaTransactionStatusUnknownError,
} from '@extension-base/services/iroha-torii-service';
import { irohaNodeCapabilities, PUBLIC_ROUTE } from '../helpers/irohaRouting';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { encodeIrohaI105Address } from '@/util/iroha';

// SORA Nexus as it will be on data model 5; Taira as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'nexus'));

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../docs/universal-wallet-v2-vectors.json'), 'utf8')) as {
  vectors: Array<{ expected: { iroha: { nexus: { i105: string }; taira: { i105: string } } } }>;
};

const TAIRA_ACCOUNT_ID = fixture.vectors[0].expected.iroha.taira.i105;
const NEXUS_ACCOUNT_ID = fixture.vectors[0].expected.iroha.nexus.i105;
const XOR = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const HASH = `${'ab'.repeat(31)}a1`;
const NETWORK_ID = UNIVERSAL_WALLET_IROHA_NETWORKS.taira.networkId;
const SIGNED_TRANSACTION = Uint8Array.of(1, 2, 3, 4);

const EMPTY_PAGE = { items: [], next_cursor: null };
const FANOUT: Record<string, string> = {
  'x-iroha-fanout-routes-attempted': '2',
  'x-iroha-fanout-routes-succeeded': '2',
  'x-iroha-fanout-routes-failed': '0',
  'x-iroha-fanout-routes-denied': '0',
  'x-iroha-fanout-routes-unavailable': '0',
  'x-iroha-fanout-routes-not-found': '0',
};

type FetchCall = { url: string; init: RequestInit };

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    status,
  });
}

function statusBody(kind: string, resolvedFrom = 'state', extra: Record<string, unknown> = {}) {
  return { hash: HASH, scope: 'global', resolved_from: resolvedFrom, status: { kind, block_height: 9, ...extra } };
}

function createClient(responses: Array<Response | Error | (() => Response | Promise<Response>)>, options = {}) {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  const fetchFn = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });

    const next = queue.shift();

    if (!next) throw new Error(`unexpected request ${String(url)}`);
    if (next instanceof Error) throw next;

    return typeof next === 'function' ? next() : next;
  });
  const client = new IrohaToriiWalletClient({ baseUrl: 'https://taira.sora.org', fetchFn, network: 'taira', ...options });

  return { calls, client, fetchFn };
}

describe('Iroha Torii REST client', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never includes a local-only identity in a URL on an unsupported network', async () => {
    const identity = { network_id: NETWORK_ID, network_prefix: 369 };
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string | URL) => {
      calls.push(String(url));

      return jsonResponse(String(url).endsWith('/v1/accounts/capabilities') ? identity : irohaNodeCapabilities());
    });
    const client = new IrohaToriiWalletClient({ baseUrl: 'https://taira.sora.org', fetchFn, network: 'taira' });
    const account = encodeIrohaI105Address('01'.repeat(1952), 'taira');
    await expect(client.getAccountAssets(account)).rejects.toThrow('iroha_signing_algorithm_unavailable');
    await expect(client.getAccountHistory(account)).rejects.toThrow('iroha_signing_algorithm_unavailable');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((url) => url.endsWith('/capabilities'))).toBe(true);
  });

  it.each(['taira', 'nexus'] as const)('verifies %s only by its genesis, prefix and data model together', async (network) => {
    const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[network];
    const other = network === 'taira' ? 'nexus' : 'taira';
    const identity = { network_id: profile.networkId, network_prefix: profile.chainDiscriminant };
    const verify = (account: unknown, node: unknown) => new IrohaToriiWalletClient({
      baseUrl: profile.toriiBaseUrl,
      fetchFn: async (url: string | URL) => jsonResponse(String(url).endsWith('/v1/node/capabilities') ? node : account),
      network,
    }).verifyNetwork();

    await expect(verify(identity, irohaNodeCapabilities(network))).resolves.toBeUndefined();
    await expect(verify({ ...identity, network_id: UNIVERSAL_WALLET_IROHA_NETWORKS[other].networkId }, irohaNodeCapabilities(network)))
      .rejects.toThrow('iroha_network_reset');
    await expect(verify({ ...identity, network_prefix: 0 }, irohaNodeCapabilities(network))).rejects.toThrow('iroha_network_reset');
    for (const node of [
      irohaNodeCapabilities(other), { ...irohaNodeCapabilities(network), data_model_version: String(profile.transactionWire.dataModelVersion) },
      {}, null,
    ]) {
      await expect(verify(identity, node)).rejects.toThrow('iroha_node_protocol_unsupported');
    }
    // Reads send no transaction: a transaction schema this build does not know stops payments only.
    for (const schema of ['00'.repeat(16), undefined]) {
      await expect(verify(identity, { ...irohaNodeCapabilities(network), signed_transaction_schema_hash_hex: schema })).resolves.toBeUndefined();
    }
  });

  it('reads account assets through the Torii REST route with bounded cursor paging', async () => {
    const page = { items: [{ account_id: TAIRA_ACCOUNT_ID, asset: XOR, quantity: '1.5', scope: 'global' }], next_cursor: 'AQ_next-1' };
    const { calls, client } = createClient([jsonResponse(page, 200, PUBLIC_ROUTE)]);

    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID, { cursor: 'AQ_prev' })).resolves.toMatchObject({
      body: page,
      status: 200,
    });

    const url = new URL(calls[0].url);

    expect(url.origin).toBe('https://taira.sora.org');
    expect(decodeURIComponent(url.pathname)).toBe(`/v1/accounts/${TAIRA_ACCOUNT_ID}/assets`);
    expect(url.searchParams.get('limit')).toBe('100');
    expect(url.searchParams.get('cursor')).toBe('AQ_prev');
    expect(calls[0].init).toMatchObject({
      credentials: 'omit',
      method: 'GET',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    expect(calls[0].init.headers).toEqual({ accept: 'application/json' });
  });

  it('passes the history filter to Torii and never calls MCP', async () => {
    const { calls, client } = createClient([jsonResponse({ items: [], next_cursor: null }, 200, PUBLIC_ROUTE)]);
    const filter = `asset_definition_id = "${XOR}" and type = "TRANSFER"`;

    await client.getAccountHistory(TAIRA_ACCOUNT_ID, { filter, limit: 25 });

    const url = new URL(calls[0].url);

    expect(decodeURIComponent(url.pathname)).toBe(`/v1/accounts/${TAIRA_ACCOUNT_ID}/history`);
    expect(url.searchParams.get('filter')).toBe(filter);
    expect(url.searchParams.get('limit')).toBe('25');
    expect(calls.every(({ url: requested }) => !requested.includes('/v1/mcp'))).toBe(true);
  });

  it('rejects malformed pages, cursors, filters, limits and foreign-network accounts before or after the request', async () => {
    const { client, fetchFn } = createClient([
      jsonResponse({ items: {}, next_cursor: null }, 200, PUBLIC_ROUTE),
      jsonResponse({ items: [], next_cursor: 'bad cursor' }, 200, PUBLIC_ROUTE),
      jsonResponse({ items: [] }, 200, PUBLIC_ROUTE),
    ]);

    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('invalid_iroha_page_response');
    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('invalid_iroha_page_response');
    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('invalid_iroha_page_response');
    await expect(client.getAccountAssets(NEXUS_ACCOUNT_ID)).rejects.toThrow('invalid_account_id');
    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID, { cursor: 'a/b' })).rejects.toThrow('invalid_cursor');
    await expect(client.getAccountHistory(TAIRA_ACCOUNT_ID, { filter: 'type = "A"\n' })).rejects.toThrow('invalid_filter');
    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID, { limit: 101 })).rejects.toThrow('invalid_limit');
    await expect(client.getAssetDefinition('not base58!')).rejects.toThrow('invalid_asset_id');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it.each([
    '{"items":[],"next_cursor":"more","next_cursor":null}',
    '{"items":[],"\\u0069tems":[],"next_cursor":null}',
    '{"items":[{"quantity":"3","\\u0071uantity" : "4"}],"next_cursor":null}',
    '{"items":[{"spec":{"scale":2,"scale":18}}],"next_cursor":null}',
    '{"items":[],"next_cursor":null,"extra":' + '['.repeat(64) + ']'.repeat(64) + '}',
  ])('rejects ambiguous or deeply nested collection data %#', async (body) => {
    const { client } = createClient([new Response(body, { headers: { ...PUBLIC_ROUTE, 'content-type': 'application/json' } })]);

    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('invalid_json');
  });

  it('accepts sibling keys and ignores punctuation inside escaped strings', async () => {
    const items = [{ id: 'one', label: '}, {"id": [\\]' }, { id: 'two', label: 'a\\"b', details: { id: 3 } }];
    const { client } = createClient([jsonResponse({ items, next_cursor: null }, 200, PUBLIC_ROUTE)]);

    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).resolves.toMatchObject({ body: { items, next_cursor: null } });
  });

  it('rejects a repeated status before accepting a transaction outcome', async () => {
    const text = JSON.stringify(statusBody('Applied')).replace('"kind":', '"kind":"Rejected","kind":');
    const { client } = createClient([new Response(text, { headers: { 'content-type': 'application/json' } })]);

    await expect(client.getTransactionStatus(HASH)).rejects.toThrow('invalid_json');
  });

  it('maps Torii JSON errors, non-JSON media and oversized bodies to typed failures', async () => {
    const { client } = createClient([
      jsonResponse({ code: 'query_validation_failed', message: 'invalid account_id' }, 400),
      new Response('<html/>', { headers: { 'content-type': 'text/html' }, status: 200 }),
      new Response('{}', { headers: { 'content-length': String(2_000_000), 'content-type': 'application/json' } }),
      new Response('{"items":', { headers: { 'content-type': 'application/json' }, status: 200 }),
      new Response('<html>Bad Gateway</html>', { headers: { 'content-type': 'text/html' }, status: 502 }),
    ]);

    const error = await client.getAccountAssets(TAIRA_ACCOUNT_ID).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IrohaToriiError);
    expect(error).toMatchObject({ code: 'query_validation_failed', message: 'invalid account_id', status: 400 });
    await expect(client.getParameters()).rejects.toThrow('invalid_json_content_type');
    await expect(client.getNodeCapabilities()).rejects.toThrow('iroha_response_too_large');
    await expect(client.getParameters()).rejects.toThrow('invalid_json');
    // A gateway error page keeps its HTTP status so a submission stays recognisably ambiguous.
    await expect(client.getParameters()).rejects.toMatchObject({ message: 'iroha_torii_http_502', status: 502 });
  });

  it('turns transport failures into timeout and network errors', async () => {
    const hanging = () => new Promise<Response>(() => undefined);
    const { client } = createClient([new TypeError('Failed to fetch'), hanging], { timeoutMs: 5 });

    await expect(client.getParameters()).rejects.toThrow('iroha_network_error');
    await expect(client.getParameters()).rejects.toThrow('iroha_request_timeout');
  });

  it('accepts only https or loopback Torii origins and strips a stored MCP path', () => {
    const fetchFn = vi.fn();

    expect(() => new IrohaToriiWalletClient({ baseUrl: 'http://taira.sora.org', fetchFn })).toThrow('invalid_base_url');
    expect(() => new IrohaToriiWalletClient({ baseUrl: 'https://user:pass@taira.sora.org', fetchFn })).toThrow('invalid_base_url');
    expect(() => new IrohaToriiWalletClient({ baseUrl: 'https://taira.sora.org?x=1', fetchFn })).toThrow('invalid_base_url');
    expect(() => new IrohaToriiWalletClient({ baseUrl: 'http://127.0.0.1:8080', fetchFn })).not.toThrow();
    expect(() => new IrohaToriiWalletClient({ headers: { cookie: 'x' } as never, fetchFn })).toThrow('invalid_header');

    const { calls, client } = createClient([jsonResponse({})], { baseUrl: 'https://taira.sora.org/v1/mcp/' });

    return client.getParameters().then(() => {
      expect(calls[0].url).toBe('https://taira.sora.org/v1/parameters');
    });
  });

  it('reads the network identity from the genesis block and rejects anything else', async () => {
    const { client } = createClient([
      jsonResponse({ hash: NETWORK_ID, height: 1, prev_block_hash: null }),
      jsonResponse({ hash: NETWORK_ID, height: 2, prev_block_hash: null }),
      jsonResponse({ hash: NETWORK_ID.toLowerCase(), height: 1, prev_block_hash: null }),
    ]);

    await expect(client.getNetworkId()).resolves.toBe(NETWORK_ID);
    await expect(client.getNetworkId()).rejects.toThrow('invalid_iroha_genesis_block');
    await expect(client.getNetworkId()).rejects.toThrow('invalid_iroha_genesis_block');
  });

  it('treats only the exact not-found status code as an unknown transaction', async () => {
    const { calls, client } = createClient([
      jsonResponse({ code: 'pipeline_transaction_status_not_found', message: 'none' }, 404),
      jsonResponse({ code: 'route_not_found', message: 'no route' }, 404),
      jsonResponse({ ...statusBody('Applied'), hash: HASH.replace('ab', 'cd') }),
    ]);

    await expect(client.getTransactionStatus(HASH)).resolves.toBeNull();
    await expect(client.getTransactionStatus(HASH)).rejects.toThrow('no route');
    await expect(client.getTransactionStatus(HASH)).rejects.toThrow('invalid_iroha_transaction_status');
    expect(calls[0].url).toBe(`https://taira.sora.org/v1/pipeline/transactions/status?hash=${HASH}&scope=global`);
    await expect(client.getTransactionStatus(`${'ab'.repeat(31)}a0`)).rejects.toThrow('invalid_hash');
  });

  it('submits exact versioned Norito bytes and checks the receipt hash', async () => {
    const receipt = { payload: { entrypoint_hash: HASH, signed_transaction_hash: `hash:${HASH.toUpperCase()}#F76A` } };
    const { calls, client } = createClient([
      jsonResponse(receipt, 202),
      jsonResponse({ payload: { signed_transaction_hash: `hash:${'cd'.repeat(31)}c1#ABCD` } }, 202),
      jsonResponse({ code: 'already_committed', message: 'duplicate' }, 409),
      jsonResponse({ code: 'queue_nexus_fee_rejected', message: 'fee bound' }, 422),
    ]);

    await expect(client.submitTransaction(SIGNED_TRANSACTION, HASH)).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({
      init: { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-norito' } },
      url: 'https://taira.sora.org/v1/pipeline/transactions',
    });
    expect(Array.from(calls[0].init.body as Uint8Array)).toEqual([1, 2, 3, 4]);
    await expect(client.submitTransaction(SIGNED_TRANSACTION, HASH)).rejects.toThrow('iroha_transaction_receipt_mismatch');
    await expect(client.submitTransaction(SIGNED_TRANSACTION, HASH)).resolves.toBeUndefined();
    await expect(client.submitTransaction(SIGNED_TRANSACTION, HASH)).rejects.toMatchObject({
      code: 'queue_nexus_fee_rejected',
      status: 422,
    });
    await expect(client.submitTransaction(Uint8Array.of(2, 1), HASH)).rejects.toThrow('invalid_signed_transaction');
  });

  it('requires all external receipt hashes to identify the signed action', async () => {
    const other = 'cd'.repeat(32);
    const payload = { entrypoint_hash: HASH, signed_transaction_hash: HASH };

    for (const response of [
      {}, { entrypoint_hash: HASH }, { signed_transaction_hash: HASH },
      { ...payload, entrypoint_hash: other }, { ...payload, signed_transaction_hash: other },
      { ...payload, tx_hash: other }, { ...payload, tx_hash: null },
      { ...payload, entrypoint_hash: 'hash:' + HASH.toUpperCase() + '#0000' },
    ]) {
      const { client } = createClient([jsonResponse({ payload: response }, 202)]);

      await expect(client.submitTransaction(SIGNED_TRANSACTION, HASH)).rejects.toThrow('iroha_transaction_receipt_mismatch');
    }
  });

  it('ignores local, partial, and heightless terminal answers until global state confirms the payment', async () => {
    const { client, calls } = createClient([
      jsonResponse({ ...statusBody('Applied'), scope: 'local' }),
      jsonResponse({ ...statusBody('Rejected'), scope: 'local' }),
      jsonResponse(statusBody('Applied'), 200, { 'x-iroha-fanout-routes-unavailable': '1' }),
      ...[0, -1, 1.2, undefined, '3'].map(block_height => jsonResponse(statusBody('Applied', 'state', { block_height }))),
      jsonResponse(statusBody('Applied', 'state', { block_height: 45 })),
    ]);

    await expect(client.waitForTransactionApplied(HASH, { pollIntervalMs: 50, timeoutMs: 5000 }))
      .resolves.toMatchObject({ hash: HASH, blockHeight: 45 });
    expect(calls).toHaveLength(9);
  });

  it.each(['local', 'proxy', 'external'])('accepts explicit public route evidence from %s', async source => {
    const { client } = createClient([jsonResponse(EMPTY_PAGE, 200, { ...PUBLIC_ROUTE, 'x-iroha-routed-by': source })]);

    await expect(client.getAssetDefinitions()).resolves.toMatchObject({ body: EMPTY_PAGE });
  });

  it('rejects partial HTTP responses even with valid public or fanout evidence', async () => {
    const { client } = createClient([
      jsonResponse(EMPTY_PAGE, 206, PUBLIC_ROUTE),
      jsonResponse(EMPTY_PAGE, 200, { ...FANOUT, 'content-range': 'bytes 0-99/200' }),
      jsonResponse(EMPTY_PAGE, 202, PUBLIC_ROUTE),
      jsonResponse({}, 206),
    ]);

    await expect(client.getAssetDefinitions()).rejects.toThrow('iroha_incomplete_route_response');
    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('iroha_incomplete_route_response');
    await expect(client.getAccountHistory(TAIRA_ACCOUNT_ID)).rejects.toThrow('iroha_incomplete_route_response');
    await expect(client.getParameters()).rejects.toThrow('iroha_incomplete_route_response');
  });

  it('requires fresh route evidence on each page of each list', async () => {
    const { client } = createClient([
      jsonResponse({ ...EMPTY_PAGE, next_cursor: 'page2' }, 200, PUBLIC_ROUTE),
      jsonResponse(EMPTY_PAGE),
      jsonResponse(EMPTY_PAGE),
      jsonResponse(EMPTY_PAGE),
    ]);

    await expect(client.getAssetDefinitions()).resolves.toMatchObject({ body: { next_cursor: 'page2' } });
    await expect(client.getAssetDefinitions({ cursor: 'page2' })).rejects.toThrow('iroha_incomplete_route_response');
    await expect(client.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('iroha_incomplete_route_response');
    await expect(client.getAccountHistory(TAIRA_ACCOUNT_ID)).rejects.toThrow('iroha_incomplete_route_response');
  });

  it.each([
    { 'x-iroha-route-dataspace-id': '1' },
    { 'x-iroha-route-lane-id': '00' },
    { 'x-iroha-route-lane-id': '0, 0' },
    { 'x-iroha-routed-by': 'unknown' },
    { 'x-iroha-fanout-routes-attempted': '1' },
    { 'x-iroha-fanout-routes-extra': '0' },
  ])('rejects incomplete or contradictory public route evidence %o', async headers => {
    const { client } = createClient([jsonResponse(EMPTY_PAGE, 200, { ...PUBLIC_ROUTE, ...headers })]);

    await expect(client.getAssetDefinitions()).rejects.toThrow('iroha_incomplete_route_response');
  });

  it('accepts a complete fanout and rejects each missing counter even on a public route', async () => {
    const { client } = createClient([jsonResponse(EMPTY_PAGE, 200, FANOUT)]);

    await expect(client.getAccountHistory(TAIRA_ACCOUNT_ID)).resolves.toMatchObject({ body: EMPTY_PAGE });
    for (const name of Object.keys(FANOUT)) {
      const partial = { ...FANOUT };

      delete partial[name];
      const { client: incomplete } = createClient([jsonResponse(EMPTY_PAGE, 200, { ...PUBLIC_ROUTE, ...partial })]);

      await expect(incomplete.getAccountAssets(TAIRA_ACCOUNT_ID)).rejects.toThrow('iroha_incomplete_route_response');
    }
  });

  it.each([
    ['0', '0'], ['1', '0'], ['2', '3'], ['01', '01'], ['-1', '-1'], ['1.5', '1.5'],
    ['1, 1', '1, 1'], ['9007199254740992', '9007199254740992'],
  ])('rejects invalid or unequal fanout counts %s/%s on a successful response', async (attempted, succeeded) => {
    const { client } = createClient([jsonResponse(EMPTY_PAGE, 200, {
      ...FANOUT,
      'x-iroha-fanout-routes-attempted': attempted,
      'x-iroha-fanout-routes-succeeded': succeeded,
    })]);

    await expect(client.getAssetDefinitions()).rejects.toThrow('iroha_incomplete_route_response');
  });

  it.each(['denied', 'failed', 'not-found', 'unavailable'])('rejects incomplete routed reads for %s', async route => {
    for (const count of ['1', '0, 1', '-1', 'unknown']) {
      const { client } = createClient([jsonResponse({}, 200, { ...FANOUT, ['x-iroha-fanout-routes-' + route]: count })]);

      await expect(client.getParameters()).rejects.toThrow('iroha_incomplete_route_response');
    }
  });

  it('waits for state-resolved Applied finality, ignoring cached and pending answers', async () => {
    const { client } = createClient([
      jsonResponse({ code: 'pipeline_transaction_status_not_found', message: 'none' }, 404),
      jsonResponse(statusBody('Queued', 'cache')),
      jsonResponse(statusBody('Applied', 'cache')),
      jsonResponse(statusBody('Rejected', 'cache')),
      jsonResponse(statusBody('Expired', 'queue')),
      new TypeError('Failed to fetch'),
      jsonResponse(statusBody('Applied')),
    ]);

    await expect(client.waitForTransactionApplied(HASH, { pollIntervalMs: 50, timeoutMs: 5_000 })).resolves.toMatchObject({
      blockHeight: 9,
      hash: HASH,
    });
  });

  it('reports rejected and expired transactions with the node reason', async () => {
    const { client } = createClient([
      jsonResponse(statusBody('Rejected', 'state', { reason: 'insufficient funds' })),
      jsonResponse(statusBody('Expired')),
    ]);

    const rejected = await client.waitForTransactionApplied(HASH).catch((caught: unknown) => caught);

    expect(rejected).toBeInstanceOf(IrohaTransactionRejectedError);
    expect(rejected).toMatchObject({ kind: 'Rejected', reason: 'insufficient funds' });
    await expect(client.waitForTransactionApplied(HASH)).rejects.toThrow(`Transaction ${HASH} was expired.`);
  });

  it('reports an unknown outcome instead of a failure when finality is not observed in time', async () => {
    const notFound = () => jsonResponse({ code: 'pipeline_transaction_status_not_found', message: 'none' }, 404);
    const { client } = createClient(Array.from({ length: 50 }, () => notFound));

    const error = await client
      .waitForTransactionApplied(HASH, { pollIntervalMs: 50, timeoutMs: 120 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IrohaTransactionStatusUnknownError);
    expect(error).toMatchObject({ transactionHash: HASH });
  });

  it('reconciles an ambiguous submission by status but surfaces definitive rejections immediately', async () => {
    const ambiguous = createClient([
      new TypeError('Failed to fetch'),
      jsonResponse(statusBody('Applied')),
      new Response('<html>Gateway Timeout</html>', { headers: { 'content-type': 'text/html' }, status: 504 }),
      jsonResponse(statusBody('Applied')),
    ]);

    await expect(
      ambiguous.client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH, { pollIntervalMs: 50, timeoutMs: 5_000 })
    ).resolves.toMatchObject({ hash: HASH });
    await expect(
      ambiguous.client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH, { pollIntervalMs: 50, timeoutMs: 5_000 })
    ).resolves.toMatchObject({ hash: HASH });

    const definitive = createClient([jsonResponse({ code: 'invalid_transaction_payload', message: 'bad bytes' }, 400)]);

    await expect(definitive.client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH)).rejects.toThrow('bad bytes');
    expect(definitive.fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([500, 501, 502, 503, 504])('reconciles HTTP %i without posting a replacement', async (status) => {
    const { client, fetchFn } = createClient([
      jsonResponse({ message: 'server error after submission' }, status),
      jsonResponse(statusBody('Applied')),
    ]);

    await expect(client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH)).resolves.toMatchObject({ hash: HASH });
    expect(fetchFn.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET']);
  });

  // A browser sends the POST again when a kept-alive connection drops, and shows only the answer to the second copy.
  it.each([
    [429, 'queue_full'], [429, 'per_user_queue_limit'], [400, 'transaction_expired'], [400, 'transaction_rejected'],
    [403, 'unregistered_authority'], [422, 'queue_nexus_fee_rejected'], [409, 'another_conflict'], [400, undefined], [403, undefined],
  ])('asks for the status after HTTP %i %s, which can answer a second copy of an accepted transaction', async (status, code) => {
    const { client, fetchFn } = createClient([
      jsonResponse({ code, message: 'refused' }, status),
      jsonResponse(statusBody('Applied')),
    ]);

    await expect(client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH)).resolves.toMatchObject({ hash: HASH });
    expect(fetchFn.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET']);
  });

  it.each([401, 404, 405, 413, 415])('takes HTTP %i, which judges the request itself, for a refusal', async (status) => {
    const { client, fetchFn } = createClient([jsonResponse({ message: 'refused' }, status)]);

    await expect(client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH)).rejects.toThrow('refused');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('reconciles a broken response body and malformed successful receipt against the original hash', async () => {
    const brokenBody = new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('connection lost while reading')); },
    }), { status: 202 });
    const { client, fetchFn } = createClient([
      brokenBody,
      jsonResponse(statusBody('Applied')),
      jsonResponse({ payload: { signed_transaction_hash: 'malformed' } }, 202),
      jsonResponse(statusBody('Applied')),
    ]);

    await expect(client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH)).resolves.toMatchObject({ hash: HASH });
    await expect(client.submitTransactionAndWait(SIGNED_TRANSACTION, HASH)).resolves.toMatchObject({ hash: HASH });
    expect(fetchFn.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'POST', 'GET']);
  });
});
