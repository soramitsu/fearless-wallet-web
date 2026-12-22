// What a website reads when its request fails. The user's node URL can hold their API key, and ethers writes the URL into
// its errors, so each case runs a real node that refuses the wallet, the real ethers provider and the real page code.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject, Subject } from 'rxjs';
import { HttpProvider } from '@polkadot/rpc-provider';
import { makeError } from 'ethers';
import { PORT_CONTENT, PORT_EXTENSION } from '@extension-base/defaults';
import { handlers } from '@extension-base/background/handlers';
import { handleResponse, sendMessage } from '@extension-base/page';
import { EvmApiHandler } from '@extension-base/services/network-service/handlers/EvmApiHandler';
import { Eip155RequestHandler } from '@extension-base/services/wallet-connect-service/requestHandlers/Eip155Handler';
import { PolkadotHandler } from '@extension-base/services/wallet-connect-service/requestHandlers/PolkadotHandler';
import { SolanaRpcClient } from '@extension-base/services/solana-rpc-service';
import { siteError, SiteError } from '@extension-base/utils/siteErrors';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type State from '@extension-base/background/handlers/State';
import type { Port } from '@extension-base/background/types/types';
import type { WalletConnectService } from '@extension-base/services/wallet-connect-service';
import type { WcSessionRequestEvent } from '@extension-base/services/wallet-connect-service/protocol/types';
import type { NetworkJson } from '@extension-base/types';
import { MobileTransactionUnconfirmedError } from '@/util/evmTransaction';

const mocks = vi.hoisted(() => ({ state: {} as Record<string, unknown>, extensionHandle: vi.fn() }));

vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()),
  IS_EXTENSION: true,
}));
// State is imported for its Substrate passthrough only.
vi.mock('@subwallet/ui-keyring', () => ({ keyring: {} }));
vi.mock('@subwallet/ui-keyring/observable/accounts', () => ({ accounts: { subject: { value: {} } } }));
vi.mock('@subwallet/ui-keyring/observable/addresses', () => ({ addresses: { subject: { value: {} } } }));
vi.mock('@extension-base/services', async () => await import('@extension-base/services/asset-discovery-service'));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({
  chrome: { runtime: { id: 'walletid', getURL: (path: string) => `chrome-extension://walletid/${path}` } },
}));
vi.mock('@extension-base/stores/BaseExtension', () => ({ default: class { static flush = vi.fn(); } }));
vi.mock('@extension-base/stores/BaseWeb', () => ({ default: class { static flush = vi.fn(); } }));
vi.mock('@extension-base/stores/KeyringStoreWeb', () => ({ default: class { static flush = vi.fn(); } }));
vi.mock('@extension-base/background/handlers/Extension', () => ({
  default: class {
    handle = mocks.extensionHandle;
  },
}));
vi.mock('@extension-base/background/handlers/State', () => ({
  default: class {
    constructor() {
      return mocks.state;
    }
  },
}));
vi.mock('@extension-base/services/wallet-connect-service/signingContext', () => ({
  captureWalletConnectSigningContext: () => ({ network: { name: 'Ethereum' } }),
}));

// The build replaces `http` and `process` with browser stand-ins.
const { createServer } = globalThis.process.getBuiltinModule('node:http');

vi.mock('@extension-base/services/wallet-connect-service/polkadotSigningContext', () => ({
  capturePolkadotSigningContext: (_state: unknown, event: unknown) => ({ event }),
}));

const SITE = 'https://dapp.example';
// Public fixture values in the places a node URL can hold a private one.
const KEY = 'fixtureKey0123456789';
const TOKEN = 'fixtureToken987654';
const PASSWORD = 'fixturePass42';
// Public test values: Solana's wrapped-SOL mint and the public key of an RFC 8032 test vector.
const ACCOUNT = {
  name: 'Fixture',
  ethereumAddress: `0x${'11'.repeat(20)}`,
  solanaAddress: 'So11111111111111111111111111111111111111112',
  irohaPublicKeyHex: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
};
const REVERT_DATA = '0x08c379a00000000000000000000000000000000000000000000000000000000000000020';
const INTERNAL = { code: -32603, message: 'Internal JSON-RPC error' };

type Call = { id: number; method: string; params?: unknown[] };
type Failure = (response: ServerResponse) => unknown;

const status = (code: number, headers: Record<string, string> = {}): Failure => (response) =>
  response.writeHead(code, headers).end('refused');

const FAILURES: [string, Failure][] = [
  ['401', status(401)],
  ['403', status(403)],
  // ethers tries a 429 again a dozen times; the header keeps each wait at a millisecond.
  ['429', status(429, { 'retry-after': '1' })],
  ['500', status(500)],
  ['a page instead of JSON', (response) => response.writeHead(200).end('<html>')],
  ['a dropped connection', (response) => response.destroy()],
];

/** How the node treats every request, or what it answers each call with. */
let fail: Failure | undefined;
let answer: (call: Call) => { result: unknown } | { error: unknown };
let server: Server;
let host: string;
let nodeUrl: string;
let api: EvmApiHandler;
let network: NetworkJson;
/** Every message the wallet sent to the page, as the port delivers it. */
let toPage: string[];
let port: Port;
let cleanups: (() => void)[];

const provider = () => api.api.ethereum.api;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  // The extension's worker may ask any host; the test page may not.
  (window as unknown as { happyDOM: { settings: { fetch: { disableSameOriginPolicy: boolean } } } }).happyDOM.settings.fetch.disableSameOriginPolicy = true;
  fail = undefined;
  server = createServer((request, response) => {
    let body = '';

    request.on('data', (part) => (body += part));
    request.on('end', () => {
      if (fail) return fail(response);

      const calls = JSON.parse(body) as Call | Call[];
      const reply = (item: Call) => ({ jsonrpc: '2.0', id: item.id, ...answer(item) });

      return response.end(JSON.stringify(Array.isArray(calls) ? calls.map(reply) : reply(calls)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  nodeUrl = `http://fixture-user:${PASSWORD}@${host}/v2/${KEY}?token=${TOKEN}`;
  network = {
    name: 'Ethereum',
    chainId: '1',
    ecosystem: 'ethereum',
    active: true,
    isManual: true,
    currentProvider: nodeUrl,
    nodes: [],
    customNodes: [{ name: 'Mine', url: nodeUrl }],
  } as unknown as NetworkJson;
  api = new EvmApiHandler({ Ethereum: network });
  api.initEvmApi(network);

  toPage = [];
  port = {
    name: PORT_CONTENT,
    sender: { id: 'walletid', frameId: 0, origin: SITE, url: `${SITE}/` },
    onDisconnect: { addListener: vi.fn() },
    postMessage: (message: unknown) => {
      toPage.push(JSON.stringify(message));
      handleResponse(JSON.parse(toPage.at(-1)!) as never);
    },
  } as unknown as Port;
  vi.spyOn(window, 'postMessage').mockImplementation(((message: never) => void handlers(message, port)) as never);

  cleanups = [];

  for (const key of Object.keys(mocks.state)) delete mocks.state[key];
  Object.assign(mocks.state, {
    keyringLockService: { lockIfExpired: vi.fn() },
    getAuthInfo: vi.fn().mockResolvedValue({ isAllowed: true, currentEvmNetworkKey: 'Ethereum' }),
    keyringService: {
      getAllAccounts: () => [{ address: 'fixture', meta: ACCOUNT }],
      getAllSubstrateAccounts: () => [{ address: 'fixture' }],
      accountSubject: new BehaviorSubject({ fixture: { json: { address: 'fixture', meta: ACCOUNT } } }),
      addressSubject: new BehaviorSubject({}),
      currentAccountSubject: new BehaviorSubject(null),
    },
    requestService: {
      ensureUrlAuthorized: vi.fn().mockResolvedValue(true),
      getEvmNetworkInfo: () => network,
      subscribeAuthorizeUrlSubject: new Subject(),
      authorizeUrl: vi.fn(),
      evmRequestHandler: { onWCSign: vi.fn() },
      authRequestHandler: {
        mayPublishAccount: () => true,
        getSigningAuthorizationSnapshot: () => ({
          revision: 0,
          authorization: { isAllowed: true, solanaAuthorizedAccount: ACCOUNT.solanaAddress },
        }),
      },
    },
    networkService: { evmApiHandler: api, networkMap: { Ethereum: network } },
    subscriptionService: {
      createSubscription: (id: string) => (subscription: unknown) => port.postMessage({ id, subscription }),
      setUnsubscriptionHandle: (_id: string, cleanup: () => void) => cleanups.push(cleanup),
      cancelSubscription: vi.fn(),
    },
  });
});

afterEach(async () => {
  cleanups.forEach((cleanup) => cleanup());
  api.destroyAll();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** The node's URL, by every part that identifies or opens it, must be absent from all the page received. */
function expectNoEndpoint(text: string) {
  for (const part of [host, host.split(':')[0], KEY, TOKEN, PASSWORD, 'fixture-user', '/v2/', 'requestUrl'])
    expect(text.toLowerCase()).not.toContain(part.toLowerCase());
}

const call = (method: string, params: unknown = []) =>
  sendMessage('evm(request)', { method, params }).then(
    (result) => ({ result }),
    (error: Error & { code?: number; data?: unknown }) => ({ error })
  ) as Promise<{ result?: unknown; error: Error & { code?: number; data?: unknown } }>;

const wcEvent = (method = 'eth_sendTransaction') =>
  ({ id: 7, topic: 'fixture-topic', params: { chainId: 'eip155:1', request: { method, params: [] } } }) as unknown as WcSessionRequestEvent;

/** The real Substrate passthrough of State, on a provider the wallet exposes to the page. */
async function exposeSubstrate(substrate: object) {
  const { default: RealState } = await vi.importActual<typeof import('@extension-base/background/handlers/State')>(
    '@extension-base/background/handlers/State'
  );
  const { rpcSend, rpcSubscribe } = RealState.prototype;

  Object.assign(mocks.state, { injectedProviders: new Map([[port, substrate]]), rpcSend, rpcSubscribe });
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (result) => ({ result, error: undefined }),
    (error: Error & { code?: number; data?: unknown }) => ({ result: undefined, error: { code: error.code, message: error.message, data: error.data } })
  );

/** Answers a WalletConnect request whose approval fails with `error`, and gives what the peer receives. */
async function walletConnectReply(error: unknown) {
  const respond = vi.fn().mockResolvedValue(undefined);
  const requests = mocks.state.requestService as { evmRequestHandler: { onWCSign: ReturnType<typeof vi.fn> } };

  requests.evmRequestHandler.onWCSign.mockRejectedValue(error);
  new Eip155RequestHandler(
    mocks.state as unknown as State,
    { responseRequest: respond } as unknown as WalletConnectService
  ).handleRequest(wcEvent());
  await vi.waitFor(() => expect(respond).toHaveBeenCalledOnce());

  return respond.mock.calls[0][0] as { topic: string; response: { id: number; error: { code: number; message: string; data?: unknown } } };
}

const failureOf = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error);

describe('a node that does not answer the site’s request', () => {
  it.each(FAILURES)('gives the injected provider an error without the node’s URL: %s', async (_label, failure) => {
    fail = failure;

    const { error } = await call('eth_blockNumber');

    expect(toPage).toHaveLength(1);
    expectNoEndpoint(toPage[0]);
    expect({ code: error.code, message: error.message }).toEqual(INTERNAL);
  });

  it.each(FAILURES)('answers evm(provider.send) with an error without the node’s URL: %s', async (_label, failure) => {
    fail = failure;

    const replies: unknown[] = [];

    await sendMessage('evm(provider.send)', { id: 1, jsonrpc: '2.0', method: 'eth_blockNumber', params: [] } as never, (reply) =>
      replies.push(reply)
    );
    await vi.waitFor(() => expect(replies).toHaveLength(1));

    expect(replies).toEqual([{ error: INTERNAL }]);
    expectNoEndpoint(toPage.join());
    expect((mocks.state.subscriptionService as { cancelSubscription: unknown }).cancelSubscription).toHaveBeenCalledOnce();
  });

  it.each(FAILURES)('sends the page’s event listener an error without the node’s URL: %s', async (_label, failure) => {
    fail = failure;

    const events: { type: string; payload: unknown }[] = [];

    await sendMessage('evm(events.subscribe)', null as never, (event) => events.push(event as never));
    // ethers reports each failed attempt to read the node's network to the listeners of `error`.
    void provider().send('eth_blockNumber', []).catch(() => undefined);
    await vi.waitFor(() => expect(events.some(({ type }) => type === 'error')).toBe(true));

    expect(events.find(({ type }) => type === 'error')).toEqual({ type: 'error', payload: INTERNAL });
    expectNoEndpoint(toPage.join());
  });

  it('starts and stops the page’s events without a rejection that nobody handles', async () => {
    const started = vi.spyOn(provider(), 'on');
    const stopped = vi.spyOn(provider(), 'removeListener');

    await sendMessage('evm(events.subscribe)', null as never, () => undefined);
    cleanups.splice(0).forEach((cleanup) => cleanup());

    expect(started).toHaveBeenCalledOnce();
    expect(stopped).toHaveBeenCalledOnce();
    // ethers rejects a listener of an event that it does not know.
    await expect(Promise.all([started, stopped].map(({ mock }) => mock.results[0].value))).resolves.toHaveLength(2);
    expect(await provider().listenerCount('error')).toBe(0);
  });

  it.each(FAILURES)('answers a WalletConnect peer without the node’s URL: %s', async (_label, failure) => {
    fail = failure;

    const error = await failureOf(provider()._send({ id: 1, jsonrpc: '2.0', method: 'eth_blockNumber', params: [] }));
    const reply = await walletConnectReply(error);

    expect(error).toBeInstanceOf(Error);
    expectNoEndpoint(JSON.stringify(reply));
    expect(reply.response.error).toEqual(INTERNAL);
  });

  it('answers evm(provider.send) when the site’s network has no provider', async () => {
    api.destroyAll();
    Object.assign(mocks.state, { activateDappNetwork: vi.fn() });

    const replies: unknown[] = [];

    await sendMessage('evm(provider.send)', { id: 1, jsonrpc: '2.0', method: 'eth_blockNumber', params: [] } as never, (reply) =>
      replies.push(reply)
    );
    await vi.waitFor(() => expect(replies).toEqual([{ error: { code: -32000, message: 'EVM provider is unavailable' } }]));
  });

  it('keeps the reason for the wallet’s own pages', async () => {
    const postMessage = vi.fn();

    fail = status(403);
    mocks.extensionHandle.mockImplementation(() => provider()._send({ id: 1, jsonrpc: '2.0', method: 'eth_blockNumber', params: [] }));
    await handlers({ id: 'popup', message: 'pri(accounts.subscribe)', request: null } as never, {
      name: PORT_EXTENSION,
      sender: { id: 'walletid', url: 'chrome-extension://walletid/popup.html' },
      postMessage,
    } as unknown as Port);

    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: 'popup', error: expect.stringContaining('403 Forbidden') as string });
  });
});

describe('an error the node answered with', () => {
  it('gives the site a revert with its message, code and data', async () => {
    answer = () => ({
      error: { code: 3, message: 'execution reverted: ERC20: transfer amount exceeds balance', data: REVERT_DATA },
    });

    const { error } = await call('eth_call', [{ to: `0x${'22'.repeat(20)}`, data: '0x' }, 'latest']);

    expect(error).toBeInstanceOf(Error);
    expect({ code: error.code, message: error.message, data: error.data }).toEqual({
      code: 3,
      message: 'execution reverted: ERC20: transfer amount exceeds balance',
      data: REVERT_DATA,
    });
  });

  it.each([
    ['names its host', () => `unauthorized origin at ${host}`],
    ['repeats the key', () => `invalid project id ${KEY.toUpperCase()}`],
    ['repeats the query', () => `token ${TOKEN} has expired`],
    ['repeats the password', () => `wrong password ${PASSWORD}`],
    ['links to an address', () => 'see https://provider.example/upgrade'],
  ])('is not passed on when it %s', async (_label, message) => {
    answer = () => ({ error: { code: -32001, message: message() } });

    const { error } = await call('eth_blockNumber');

    expect({ code: error.code, message: error.message }).toEqual(INTERNAL);
    expectNoEndpoint(toPage.join());
  });

  it('is not passed on when its data holds the key', async () => {
    answer = () => ({ error: { code: -32001, message: 'unauthorized', data: { project: { id: KEY } } } });

    const { error } = await call('eth_blockNumber');

    expect(error.data).toBeUndefined();
    expect({ code: error.code, message: error.message }).toEqual(INTERNAL);
  });

  // Many nodes repeat the parameter they refuse. A different answer for the right guess would let a site find the user's
  // node by trying names.
  it('answers the same whether or not the site guessed the node’s host', async () => {
    answer = ({ params }) => ({ error: { code: -32602, message: `invalid argument 0: ${params?.[0]}` } });

    for (const guess of [host, 'other-node.example:8545']) {
      const { error } = await call('eth_getBalance', [guess, 'latest']);

      expect({ code: error.code, message: error.message }).toEqual({ code: -32602, message: `invalid argument 0: ${guess}` });
    }
  });

  it('is never the answer to a method that manages the node: the page reads 4200', async () => {
    answer = () => ({ result: { enode: 'enode://fixture' } });

    const { result, error } = await call('admin_nodeInfo');

    expect(result).toBeUndefined();
    expect({ code: error.code, message: error.message }).toEqual({ code: 4200, message: 'Unsupported EVM method' });
  });

  it('gives a WalletConnect peer the node’s refusal of its transaction, not the ethers error around it', async () => {
    const refusal = { code: -32000, message: 'insufficient funds for gas * price + value' };

    answer = ({ method }) => (method === 'eth_chainId' ? { result: '0x1' } : { error: refusal });

    const error = await failureOf(provider().send('eth_sendRawTransaction', ['0x02']));
    const reply = await walletConnectReply(error);

    expect((error as { code?: unknown }).code).toBe('INSUFFICIENT_FUNDS');
    expect(reply).toEqual({ topic: 'fixture-topic', response: { id: 7, jsonrpc: '2.0', error: refusal } });
  });
});

// The page's Substrate calls (`pub(rpc.send)`, `pub(rpc.subscribe)`) go to a node the wallet connects to itself.
describe('a Substrate node behind the page’s provider', () => {
  const wsUrl = () => `wss://${host}/${KEY}`;
  const calls = [
    ['pub(rpc.send)', () => sendMessage('pub(rpc.send)', { method: 'chain_getHeader', params: [] })],
    ['pub(rpc.subscribe)', () => sendMessage('pub(rpc.subscribe)', { type: 'chain', method: 'chain_subscribe', params: [] } as never, () => undefined)],
  ] as const;

  it.each(calls)('%s gives no part of the URL when the connection drops', async (_message, send) => {
    // What WsProvider raises for each request in flight.
    const dropped = vi.fn().mockRejectedValue(new Error(`disconnected from ${wsUrl()}: 1006:: Abnormal Closure`));

    await exposeSubstrate({ send: dropped, subscribe: dropped });

    expect(await outcome(send())).toEqual({ error: { ...INTERNAL, data: undefined } });
    expect(dropped).toHaveBeenCalledOnce();
    expectNoEndpoint(toPage.join());
    // The first one loads the background's whole state.
  }, 60_000);

  it.each(calls)('%s keeps the node’s own error with its code and data', async (_message, send) => {
    answer = () => ({ error: { code: 1010, message: 'Invalid Transaction', data: 'Inability to pay some fees' } });

    const node = new HttpProvider(`http://${host}/${KEY}`);
    const request = () => node.send('chain_getHeader', []);

    await exposeSubstrate({ send: request, subscribe: request });

    expect(await outcome(send())).toEqual({
      error: {
        code: 1010,
        message: expect.stringMatching(/^1010: Invalid Transaction: Inability to pay some fees/) as string,
        data: 'Inability to pay some fees',
      },
    });
  });

  it('does not stream a failed subscription’s error to the page', async () => {
    const subscribe = vi.fn().mockResolvedValue('subscription-1');

    await exposeSubstrate({ subscribe });
    await calls[1][1]();
    (subscribe.mock.calls[0][3] as (error: Error, value: unknown) => void)(new Error(`disconnected from ${wsUrl()}`), undefined);

    expect(toPage).toHaveLength(2);
    expectNoEndpoint(toPage.join());
  });
});

describe('the other networks a site can ask for', () => {
  const requests = () => mocks.state.requestService as Record<string, unknown>;

  it('answers a Solana send with the wallet’s code, not the node’s URL', async () => {
    fail = status(401);

    const client = new SolanaRpcClient({ rpcUrl: `http://${host}/${KEY}` });
    const confirmSignAndSendTransaction = vi.fn(() => client.sendRawTransaction('AQ=='));

    Object.assign(requests(), { solanaRequestHandler: { confirmSignAndSendTransaction } });

    const { error } = await outcome(sendMessage('solana(signAndSendTransaction)', { transactionBase64: 'AQ==' } as never));

    expect(confirmSignAndSendTransaction).toHaveBeenCalledOnce();
    expect(error).toEqual({ code: -32000, message: 'solana_broadcast_rejected', data: undefined });
    expectNoEndpoint(toPage.join());
  });

  it.each([
    ['iroha(authorizeUrl)', { origin: 'dApp' }],
    ['solana(authorizeUrl)', { origin: 'dApp' }],
    ['pub(authorize.tab)', { origin: 'dApp' }],
  ] as const)('gives %s no reason the wallet did not write, and code 4001 for a rejection', async (message, request) => {
    const authorizeUrl = vi.fn().mockRejectedValueOnce(new Error(`request to ${nodeUrl} failed`)).mockRejectedValueOnce(new Error('Rejected'));

    Object.assign(requests(), { authorizeUrl });

    expect((await outcome(sendMessage(message, request as never))).error).toEqual({ ...INTERNAL, data: undefined });
    expect((await outcome(sendMessage(message, request as never))).error).toEqual({ code: 4001, message: 'Rejected', data: undefined });
    expectNoEndpoint(toPage.join());
  });

  it('answers a Polkadot request over WalletConnect without the text of an unknown failure', async () => {
    const respond = vi.fn().mockResolvedValue(undefined);

    Object.assign(requests(), {
      signWalletConnect: () => ({ result: Promise.reject(new Error(`disconnected from wss://${host}/${KEY}`)), validate: vi.fn() }),
    });
    new PolkadotHandler(
      mocks.state as unknown as State,
      { responseRequest: respond } as unknown as WalletConnectService
    ).handleRequest(wcEvent('polkadot_signMessage'));
    await vi.waitFor(() => expect(respond).toHaveBeenCalledOnce());

    expect(respond).toHaveBeenCalledWith({ topic: 'fixture-topic', response: { id: 7, jsonrpc: '2.0', error: INTERNAL } });
  });
});

describe('a request nobody approved', () => {
  const authorize = () => (mocks.state.requestService as { authorizeUrl: ReturnType<typeof vi.fn> }).authorizeUrl;
  const connect = () => call('wallet_requestPermissions', { eth_accounts: {} });

  it('rejects the page’s request with code 4001', async () => {
    authorize().mockRejectedValue(new Error('Cancelled'));

    expect(await connect()).toMatchObject({ error: { code: 4001, message: 'Cancelled' } });
  });

  it.each(['Wallet locked. Request approval again after unlocking.', 'Reset wallet'])(
    'does not tell the site that the wallet ended it: %s',
    async (reason) => {
      authorize().mockRejectedValue(new Error(reason));

      expect(await connect()).toMatchObject({ error: { code: 4001, message: 'Cancelled' } });
      expect(await walletConnectReply(new Error(reason))).toMatchObject({ response: { error: { code: 4001, message: 'Cancelled' } } });
    }
  );

  it.each([
    ['the wallet’s Reject', new Error('USER_REJECTED')],
    ['a phone’s EIP-1193 rejection', Object.assign(new Error('Request rejected on Pixel 9'), { code: 4001 })],
    ['a phone’s WalletConnect rejection', Object.assign(new Error('User declined'), { code: 5000 })],
    ['a wrapped rejection', new Error('MetaMask: User Rejected Request (0x1)')],
  ])('answers a WalletConnect peer with code 4001: %s', async (_label, error) => {
    expect((await walletConnectReply(error)).response.error).toEqual({ code: 4001, message: 'User rejected.' });
  });
});

describe('the policy', () => {
  const state = { networkService: { networkMap: {} } } as unknown as State;

  it.each([
    ['an unknown wallet error', new Error('Account 5Fixture could not be read')],
    ['a thrown string', 'http://node.example/key'],
    ['nothing', undefined],
    ['null', null],
    ['an object without a code', { message: 'http://node.example/key' }],
    ['a node answer whose code is no number', { code: 'E_AUTH', message: 'unauthorized' }],
    ['an ethers error about its input', makeError('invalid address', 'INVALID_ARGUMENT', { argument: 'address', value: '0x1' })],
    ['an ethers error that keeps another error', makeError('boom', 'UNKNOWN_ERROR', { error: Object.assign(new Error('inner'), { code: 1 }) } as never)],
    ['a phone’s error with its own text', Object.assign(new Error('Failed to connect to node.example/10.0.0.1:443'), { code: -32000 })],
  ])('gives no reason for %s', (_label, error) => {
    expect(siteError(error, state)).toEqual(INTERNAL);
  });

  it('keeps the text that stops a site from paying twice', () => {
    const error = new MobileTransactionUnconfirmedError(`0x${'ab'.repeat(32)}`);

    expect(siteError(error)).toEqual({ code: -32000, message: error.message });
  });

  it('keeps a refusal made of the site’s own values, with its code', () => {
    expect(siteError(new SiteError(`The source ${SITE} has not been enabled`, 4100))).toEqual({
      code: 4100,
      message: `The source ${SITE} has not been enabled`,
    });
  });

  it('passes on no node text without the wallet’s node list to compare it with', () => {
    expect(siteError({ code: -32000, message: 'execution reverted' })).toEqual(INTERNAL);
  });
});
