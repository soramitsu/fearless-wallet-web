import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JsonRpcProvider,
  Network,
  Transaction,
  Wallet,
  ZeroAddress,
  getCreateAddress,
  makeError,
  type JsonRpcError,
  type JsonRpcPayload,
  type JsonRpcResult,
} from 'ethers';
import { makeEVMTransfer } from '@extension-base/api/evm/transfer';
import Extension from '@extension-base/background/handlers/Extension';
import { EipService } from '@extension-base/services/eip-service';
import EvmRequestHandler from '@extension-base/services/request-service/handlers/EvmRequestHandler';
import { Eip155RequestHandler } from '@extension-base/services/wallet-connect-service/requestHandlers/Eip155Handler';
import { NOTHING_TO_TELL, type Shown } from '@extension-base/utils/onceShown';
import { storedItems } from './helpers/memoryStorage';
import { onFakeClock } from './helpers/fakeClock';
import type State from '@extension-base/background/handlers/State';
import type { BasicTxResponse, Port } from '@extension-base/background/types/types';
import type { RequestService } from '@extension-base/services/request-service';
import type { WcSessionRequestEvent } from '@extension-base/services/wallet-connect-service/protocol/types';
import { CURRENT_WALLET_SECURITY_GENERATION } from '@/util/walletSecurity';

const fixture = vi.hoisted(() => ({ state: {} }));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: vi.fn(async () => false) }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/stores/Storage', () => import('./helpers/memoryStorage'));
vi.mock('@extension-base/background/handlers', () => ({ state: fixture.state, extension: {}, handlers: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({
  chrome: { runtime: { getURL: (path: string) => `chrome-extension://fixture/${path}` } },
}));

// A payment that a website or a WalletConnect dApp asked for, from its approval to what the asker and the user hear of
// it. Public, unfunded test keys; the node is an in-process stub and nothing reaches a network.
const owner = new Wallet(`0x${'11'.repeat(32)}`);
const shop = `0x${'22'.repeat(20)}`;
const other = `0x${'33'.repeat(20)}`;
const url = 'https://shop.example';
const pay = (value = '0x1', extra: Record<string, unknown> = {}) => ({ from: owner.address, to: shop, value, ...extra });

/** What becomes of a broadcast: whether the network has it afterwards, and what the wallet hears. */
type Broadcast = 'accepted' | 'answer lost' | 'refused';
let chain: { latest: number; pool: Map<string, Transaction>; mined: Map<string, 0 | 1>; sent: Transaction[]; next: Broadcast; onSend?: () => void };

class Node extends JsonRpcProvider {
  constructor() {
    super('http://127.0.0.1:1', Network.from(1n), { batchStallTime: 10, batchMaxCount: 30 });
  }

  async _send(payload: JsonRpcPayload | JsonRpcPayload[]): Promise<JsonRpcResult[]> {
    const list = Array.isArray(payload) ? payload : [payload];
    const raw = list.find(({ method }) => method === 'eth_sendRawTransaction');

    if (raw) {
      const transaction = Transaction.from((raw.params as string[])[0]);

      chain.sent.push(transaction);
      if (chain.next !== 'refused') chain.pool.set(transaction.hash!, transaction);
      chain.onSend?.();
      if (chain.next === 'answer lost') throw makeError('connection lost', 'SERVER_ERROR');
    }

    return list.map(({ id, method, params }): JsonRpcResult | JsonRpcError => {
      const [first, tag] = params as string[];

      switch (method) {
        case 'eth_chainId': return { id, result: '0x1' };
        case 'eth_getTransactionCount': {
          let count = chain.latest;

          if (tag === 'pending') while ([...chain.pool.values()].some(({ nonce }) => nonce === count)) count++;

          return { id, result: `0x${count.toString(16)}` };
        }
        case 'eth_getTransactionReceipt': {
          const status = chain.mined.get(first);

          return { id, result: status === undefined ? null : { transactionHash: first, status: `0x${status}`, blockNumber: '0x10' } };
        }
        case 'eth_getTransactionByHash': {
          const known = chain.pool.get(first);

          return { id, result: known ? { hash: first, nonce: `0x${known.nonce.toString(16)}`, gasPrice: '0x1' } : null };
        }
        case 'eth_estimateGas': return { id, result: '0x5208' };
        case 'eth_gasPrice': case 'eth_maxPriorityFeePerGas': return { id, result: '0x3b9aca00' };
        case 'eth_getBlockByNumber': return { id, result: {
          number: '0x10', hash: `0x${'33'.repeat(32)}`, parentHash: `0x${'44'.repeat(32)}`, timestamp: '0x1',
          nonce: '0x0000000000000000', difficulty: '0x0', gasLimit: '0x1c9c380', gasUsed: '0x0', miner: ZeroAddress,
          extraData: '0x', baseFeePerGas: '0x3b9aca00', transactions: [],
        } };
        case 'eth_sendRawTransaction':
          return chain.next === 'refused'
            ? { id, error: { code: -32000, message: 'insufficient funds for gas * price + value' } }
            : { id, result: Transaction.from(first).hash! };
        default: return { id, error: { code: -32601, message: `the method ${method} does not exist` } };
      }
    }) as JsonRpcResult[];
  }
}

/** The network includes these transactions, lowest nonce first. */
function mine(status: 0 | 1 = 1) {
  for (const transaction of [...chain.pool.values()].sort((a, b) => a.nonce - b.nonce)) {
    if (transaction.nonce !== chain.latest) continue;
    chain.mined.set(transaction.hash!, status);
    chain.latest++;
  }
  chain.pool.clear();
}
/** Payments that the network included and that succeeded. */
const paid = () => [...chain.mined.values()].filter((status) => status === 1).length;
type EvmRecord = { hashes: string[]; nonce: number };
const journal = () => (storedItems.get('evmInDoubtSends') ?? []) as EvmRecord[];

let state: State;
let handler: EvmRequestHandler;
let extension: Extension;
let site: EipService;
let dapp: Eip155RequestHandler;
let relay: ReturnType<typeof vi.fn>;

/** Starts the background with the wallet storage there is: at first, and after the browser stopped the worker. */
function startWorker(withProposal = true) {
  const auth = { isAllowed: true, evmAuthorizedAccount: owner.address, currentEvmNetworkKey: 'Ethereum' };
  const node = new Node();

  relay = vi.fn(async () => undefined);
  handler = new EvmRequestHandler({ popupOpen: vi.fn(), updateIcon: vi.fn() } as unknown as RequestService);
  state = Object.assign(fixture.state, {
    balanceService: { evmBalanceService: { fetchBalance: vi.fn() } },
    getAuthInfo: async () => auth,
    getEvmAuthorizationSnapshot: () => ({ authorization: auth, revision: 0 }),
    getEvmApi: () => ({ api: node }),
    networkService: { networkMap: { Ethereum: {
      name: 'Ethereum', chainId: '1', genesisHash: '0x1234', isEthereum: true, ecosystem: 'ethereum', disabled: false, active: true,
      assets: [{ symbol: 'ETH', precision: 18, isNative: true }],
    } } },
    keyringService: {
      isResetting: false,
      walletResetRevision: 0,
      tonKeyring: { getAccounts: () => [] },
      getSubstrateAddress: () => 'root',
      getEthereumAddress: () => owner.address,
      isMobileAccount: () => false,
      getAllAccounts: () => [{ address: 'root', meta: {
        name: 'Public fixture', ethereumAddress: owner.address, walletSecurityGeneration: CURRENT_WALLET_SECURITY_GENERATION,
      } }],
      getAddresses: () => [],
      getAddress: () => undefined,
      accountExportPrivateKey: vi.fn(() => ({ privateKey: owner.privateKey })),
    },
    walletConnectService: {
      isRequestExpired: () => false,
      getSessionRevision: () => 0,
      getSession: (topic: string) => ({
        topic, acknowledged: true, expiry: Math.floor(Date.now() / 1000) + 6_000_000,
        peer: { publicKey: 'public-peer', metadata: { url } },
        ...(withProposal ? {
          requiredNamespaces: { eip155: { chains: ['eip155:1'], methods: ['eth_sendTransaction'], events: [] } },
          optionalNamespaces: {},
        } : {}),
        namespaces: { eip155: { accounts: [`eip155:1:${owner.address}`], methods: ['eth_sendTransaction'], events: [] } },
      }),
      responseRequest: relay,
    },
    requestService: { evmRequestHandler: handler, getSignRequest: (id: string) => handler.getEvmSignRequest(id) },
  }) as unknown as State;
  extension = new Extension(state);
  site = new EipService(state);
  dapp = new Eip155RequestHandler(state, state.walletConnectService);
}

type Outcome = { approval: unknown; answer?: { hash?: string; error?: unknown } };
type Page = 'open' | 'closes while it is sent';
const settle = (work: Promise<string>) => work.then((hash) => ({ hash }), (error: unknown) => ({ error }));
type Window = 'visible' | 'hidden';
let messageId = 0;
/** Approves in the approval window. A visible one says when it has shown what the background answered. */
async function approveIn(window: Window, message: 'pri(signing.approve)' | 'pri(walletConnect.request.approve)', request: object): Promise<unknown> {
  const port = {
    postMessage: () => undefined, onDisconnect: { addListener: () => undefined, removeListener: () => undefined },
  } as unknown as Port;
  const id = `window-${++messageId}`;
  const answer = await onFakeClock(extension.handle(id, message, request as never, port)).catch((error: unknown) => error);

  if (window === 'visible' && typeof answer === 'object') await extension.handle(`${id}-shown`, 'pri(accounts.outcomeShown)', id as never, port);

  return answer;
}

/** A website asks for the payment and the user approves it. */
async function fromSite(tx: Record<string, unknown>, page: Page = 'open', window: Window = 'visible'): Promise<Outcome> {
  const closing = new AbortController();
  let answer: Outcome['answer'];

  void settle(site.evmSendTransaction('page-id', url, { method: 'eth_sendTransaction', params: [tx] } as never, closing.signal))
    .then((result) => { answer = result; });
  await vi.waitFor(() => expect(Object.keys(handler.signEvmSubject.value)).toHaveLength(1));
  const [id] = Object.keys(handler.signEvmSubject.value);

  if (page !== 'open') chain.onSend = () => closing.abort();
  const approval = await approveIn(window, 'pri(signing.approve)', { id, kind: 'evm' });

  chain.onSend = undefined;
  await vi.advanceTimersByTimeAsync(0);

  return { approval, answer };
}

let wcId = 0;
/** A WalletConnect dApp asks for the payment and the user approves it. `page` is whether the relay takes the answer. */
async function fromWalletConnect(tx: Record<string, unknown>, page: Page = 'open', window: Window = 'visible'): Promise<Outcome> {
  const event = {
    id: ++wcId, topic: 'public-topic', params: { chainId: 'eip155:1', request: { method: 'eth_sendTransaction', params: [tx] } },
  } as unknown as WcSessionRequestEvent;

  relay.mockReset().mockImplementation(async () => { if (page !== 'open') throw new Error('relay unreachable'); });
  dapp.handleRequest(event);
  await vi.waitFor(() => expect(handler.signWcSubject.value).toHaveLength(1));
  const { approvalId } = handler.signWcSubject.value[0];
  const approval = await approveIn(window, 'pri(walletConnect.request.approve)', { address: owner.address, approvalId });

  await vi.advanceTimersByTimeAsync(0);
  const { response } = (relay.mock.calls.at(-1)?.[0] ?? {}) as { response?: { result?: string; error?: unknown } };

  return { approval, answer: response && page === 'open' ? { hash: response.result, error: response.error } : undefined };
}

/** The user leaves the approval window's request alone and the website's page closes. */
function dropRequests() {
  for (const id of Object.keys(handler.signEvmSubject.value)) handler.getEvmSignRequest(id)?.reject(new Error('Cancelled'));
  for (const { approvalId } of handler.signWcSubject.value) handler.getSignWCRequest(approvalId)?.reject(new Error('Cancelled'));
}

/** The user sends from the wallet itself. */
async function fromWallet(amount = '0.01', to = other) {
  const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);

  await onFakeClock(makeEVMTransfer({
    from: owner.address, to, networkKey: 'Ethereum', approvedChainId: 1n, amount, acquireKey: () => owner.privateKey,
    balance: { isUtility: true, id: 'ETH' } as never, callback, approvedMaxFee: '1',
  }, state));

  return callback.mock.calls[0][0];
}

const stopped = (code: string, transactionHash: string) =>
  expect.objectContaining({ status: false, transactionHash, errors: [expect.objectContaining({ message: `evm_previous_send_${code}` })] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  storedItems.clear();
  chain = { latest: 7, pool: new Map(), mined: new Map(), sent: [], next: 'accepted' };
  startWorker();
});
afterEach(() => {
  dropRequests();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('blocks a legacy WalletConnect payment before approval or journaling when the proposal is missing', () => {
  startWorker(false);
  const event = {
    id: ++wcId, topic: 'public-topic', params: { chainId: 'eip155:1', request: { method: 'eth_sendTransaction', params: [pay()] } },
  } as unknown as WcSessionRequestEvent;

  expect(() => dapp.handleRequest(event)).toThrow('Reconnect the WalletConnect session before signing');
  expect(handler.signWcSubject.value).toHaveLength(0);
  expect(journal()).toHaveLength(0);
  expect(chain.sent).toHaveLength(0);
});

describe.each([
  ['a website', fromSite],
  ['a WalletConnect dApp', fromWalletConnect],
] as const)('an EVM payment %s asked for', (_name, ask) => {
  it('is not signed again after it landed and nobody was told: the approval says so once, then sends', async () => {
    const first = await ask(pay(), 'closes while it is sent');
    const [{ hash }] = chain.sent;

    expect(first.approval).toBe(true);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [hash], nonce: 7 })]);
    mine();

    const again = await ask(pay());

    expect(again.approval).toEqual(stopped('confirmed', hash!));
    // The request waits for the user, who knows now.
    expect(again.answer).toBeUndefined();
    expect(chain.sent).toHaveLength(1);
    expect(paid()).toBe(1);
    dropRequests();

    const confirmed = await ask(pay());

    expect(confirmed).toEqual({ approval: true, answer: expect.objectContaining({ hash: chain.sent[1].hash }) });
    expect(chain.sent[1].nonce).toBe(8);
  });

  it('is asked for again while the first may still land: it takes the same nonce, so only one of them pays', async () => {
    chain.next = 'answer lost';
    await ask(pay(), 'closes while it is sent');
    chain.next = 'accepted';
    const again = await ask(pay('0x1', { gasPrice: '0x77359400' }));

    expect(again.approval).toBe(true);
    expect(chain.sent.map(({ nonce }) => nonce)).toEqual([7, 7]);
    // Either can be the one included, so the record keeps both.
    expect(journal()).toEqual([expect.objectContaining({ hashes: chain.sent.map(({ hash }) => hash) })]);
    chain.pool.delete(chain.sent[0].hash!);
    mine();
    expect(paid()).toBe(1);
  });

  it.each(['answer lost', 'accepted'] as const)('holds another payment while the first may still land (%s)', async (next) => {
    chain.next = next;
    await ask(pay(), 'closes while it is sent');
    chain.next = 'accepted';

    expect((await ask(pay('0x2'))).approval).toEqual(stopped('pending', chain.sent[0].hash!));
    dropRequests();
    expect(await fromWallet()).toEqual({ status: false, errors: [expect.objectContaining({ message: 'evm_previous_send_pending' })] });
    expect(chain.sent).toHaveLength(1);
  });

  it('stops the wallet’s own next send once, when nobody was told that the payment landed', async () => {
    await ask(pay(), 'closes while it is sent');
    mine();

    expect(await fromWallet()).toEqual(stopped('confirmed', chain.sent[0].hash!));
    expect(chain.sent).toHaveLength(1);
    expect(await fromWallet()).toMatchObject({ status: true });
    expect(chain.sent).toHaveLength(2);
  });

  it('is recorded before it leaves, so a worker stopped meanwhile still remembers it', async () => {
    let atBroadcast: unknown;
    const send = Node.prototype._send;
    const watched = vi.spyOn(Node.prototype, '_send').mockImplementation(function (this: Node, payload) {
      if ([payload].flat().some(({ method }) => method === 'eth_sendRawTransaction')) atBroadcast = structuredClone(storedItems.get('evmInDoubtSends'));

      return send.call(this, payload);
    });

    await ask(pay());
    watched.mockRestore();
    mine();
    // The browser stopped the worker with the node's answer on its way: only what it had stored is left.
    storedItems.clear();
    if (atBroadcast) storedItems.set('evmInDoubtSends', atBroadcast);
    startWorker();

    expect((await ask(pay())).approval).toEqual(stopped('confirmed', chain.sent[0].hash!));
    expect(chain.sent).toHaveLength(1);
  });

  it('keeps saying that the first one landed until an open window has shown it', async () => {
    await ask(pay(), 'closes while it is sent');
    mine();

    for (let time = 0; time < 2; time++) {
      expect((await ask(pay(), 'open', 'hidden')).approval).toEqual(stopped('confirmed', chain.sent[0].hash!));
      dropRequests();
      expect(journal()).toHaveLength(1);
    }
    expect((await ask(pay())).approval).toEqual(stopped('confirmed', chain.sent[0].hash!));
    await vi.advanceTimersByTimeAsync(0);
    expect(journal()).toEqual([]);
  });

  it('leaves no record once its asker has the hash: an approval followed by a swap is not held', async () => {
    const approve = await ask(pay('0x0', { data: '0x095ea7b3' }));
    const swap = await ask(pay('0x5', { data: '0x38ed1739' }));

    expect(approve).toEqual({ approval: true, answer: expect.objectContaining({ hash: chain.sent[0].hash }) });
    expect(swap).toEqual({ approval: true, answer: expect.objectContaining({ hash: chain.sent[1].hash }) });
    expect(chain.sent.map(({ nonce }) => nonce)).toEqual([7, 8]);
    expect(journal()).toEqual([]);
    expect(await fromWallet()).toMatchObject({ status: true });
  });

  it('is refused by the node: its asker hears that, and the next one takes its nonce without a stop', async () => {
    chain.next = 'refused';
    const refused = await ask(pay());

    expect(refused.approval).toBe(false);
    expect(refused.answer?.error).toBeDefined();
    chain.next = 'accepted';
    expect((await ask(pay('0x2'))).approval).toBe(true);
    expect(chain.sent.map(({ nonce }) => nonce)).toEqual([7, 7]);
  });

  it('names its own nonce: never a second one beside a payment that may land, and never a used one', async () => {
    chain.next = 'answer lost';
    await ask(pay(), 'closes while it is sent');
    chain.next = 'accepted';

    expect((await ask(pay('0x1', { nonce: '0x8' }))).approval).toEqual(stopped('pending', chain.sent[0].hash!));
    dropRequests();
    mine();
    await ask(pay());
    dropRequests();
    expect((await ask(pay('0x1', { nonce: '0x7' }))).approval).toMatchObject({ message: 'nonce too low' });
    dropRequests();
    expect(chain.sent).toHaveLength(1);
    expect(journal()).toEqual([]);
  });

  it('can create a contract, which is held like any other', async () => {
    const create = { from: owner.address, value: '0x0', data: '0x6001600101' };

    chain.next = 'answer lost';
    await ask(create, 'closes while it is sent');
    chain.next = 'accepted';
    expect(chain.sent[0].to).toBeNull();
    expect(getCreateAddress(chain.sent[0] as never)).toMatch(/^0x/u);
    expect((await ask(pay('0x2'))).approval).toEqual(stopped('pending', chain.sent[0].hash!));
  });

  it('follows a transfer of the wallet that nobody saw land', async () => {
    chain.next = 'answer lost';
    const unseen = vi.fn((): Shown => undefined);
    await onFakeClock(makeEVMTransfer({
      from: owner.address, to: shop, networkKey: 'Ethereum', approvedChainId: 1n, amount: '0.000000000000000001', acquireKey: () => owner.privateKey,
      balance: { isUtility: true, id: 'ETH' } as never, callback: unseen, approvedMaxFee: '1',
    }, state));
    mine();
    chain.next = 'accepted';

    // The same call: a website's request is one of its own, never the wallet's send asked for again.
    expect((await ask(pay())).approval).toEqual(stopped('confirmed', chain.sent[0].hash!));
    expect(chain.sent).toHaveLength(1);
  });
});

describe('the answer a WalletConnect dApp gets for a payment that was sent', () => {
  const event = { id: 99, topic: 'public-topic', params: { chainId: 'eip155:1', request: { method: 'eth_sendTransaction', params: [pay()] } } };
  const approve = async () => {
    dapp.handleRequest(event as unknown as WcSessionRequestEvent);
    await vi.waitFor(() => expect(handler.signWcSubject.value).toHaveLength(1));
    await approveIn('visible', 'pri(walletConnect.request.approve)', { address: owner.address, approvalId: handler.signWcSubject.value[0].approvalId });
    await vi.advanceTimersByTimeAsync(0);
  };

  it('is its hash, sent once more when the relay did not take it at first', async () => {
    relay.mockRejectedValueOnce(new Error('relay unreachable'));
    await approve();
    expect(relay.mock.calls.map(([{ response }]) => response)).toEqual(
      Array(2).fill(expect.objectContaining({ id: 99, result: chain.sent[0].hash })));
    expect(journal()).toEqual([]);
  });

  it('is never an error: the dApp could ask for the amount again', async () => {
    relay.mockRejectedValueOnce(new Error('relay unreachable')).mockRejectedValueOnce(new Error('relay unreachable'));
    await approve();
    expect(relay.mock.calls.filter(([{ response }]) => 'error' in response)).toEqual([]);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [chain.sent[0].hash] })]);
  });
});
