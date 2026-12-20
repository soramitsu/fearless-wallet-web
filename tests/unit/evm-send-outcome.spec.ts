import {
  JsonRpcProvider,
  Network,
  getAddress,
  SigningKey,
  Transaction,
  Wallet,
  makeError,
  type JsonRpcError,
  type JsonRpcPayload,
  type JsonRpcResult,
} from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleTransfer, makeEVMTransfer } from '@extension-base/api/evm/transfer';
import { WalletResetContextChanged } from '@extension-base/api/walletResetGuard';
import type State from '@extension-base/background/handlers/State';
import {
  getTransactionFailurePresentation,
  getTransactionOutcome,
  getUnknownTransactionHash,
} from '@/helpers/transactionFailure';

const fixture = vi.hoisted(() => ({ state: {} }));
// Wallet storage: kept in memory, and emptied before each test.
const memory = vi.hoisted(() => {
  const items = new Map<string, unknown>();
  const storage = {
    get: async (keys: string[]) =>
      Object.fromEntries(keys.filter((key) => items.has(key)).map((key) => [key, structuredClone(items.get(key))])),
    set: async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) items.set(key, structuredClone(value));
    },
  };
  return { items, storage };
});
vi.mock('@extension-base/background/handlers', () => ({ state: fixture.state }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/stores/Storage', () => ({ storage: memory.storage }));

// Unfunded public key; the nodes are in-process stubs and nothing reaches a network.
const sender = new Wallet('0x' + '11'.repeat(32));
const recipient = '0x' + '22'.repeat(20);

// What a node does with eth_sendRawTransaction. `pooled` says whether the network has the transaction afterwards.
type SendBehaviour =
  | { kind: 'answer'; pooled: boolean }
  | { kind: 'destroyed'; pooled: boolean }
  | { kind: 'http'; pooled: boolean }
  | { kind: 'error'; pooled: boolean; error: { code: number; message: string } }
  | { kind: 'malformed'; pooled: boolean }
  | { kind: 'silent'; pooled: boolean };

// The network the nodes share: its account nonces, receipts and every transaction a node was sent.
type Chain = {
  latest: number;
  pending: number;
  receipts: Map<string, string>;
  fail?: 'nonce' | 'receipt';
  /** The gas price and priority fee the nodes quote, in wei. */
  fee: bigint;
  reads: string[];
  broadcasts: Transaction[];
};
let chain: Chain;
const journal = () => (memory.items.get('evmInDoubtSends') ?? []) as Array<{ hashes: string[]; nonce: number }>;

const block = {
  number: '0x10', hash: '0x' + '33'.repeat(32), parentHash: '0x' + '44'.repeat(32), timestamp: '0x1',
  nonce: '0x0000000000000000', difficulty: '0x0', gasLimit: '0x1c9c380', gasUsed: '0x0', miner: '0x' + '00'.repeat(20),
  extraData: '0x', baseFeePerGas: '0x3b9aca00', transactions: [],
};

// A node of a network whose mempool `pool` it shares with the network's other nodes. Its block number is rate-limited.
class FakeNode extends JsonRpcProvider {
  sent = 0;
  lookups = 0;

  constructor(private readonly pool: Set<string>, private readonly behaviour: SendBehaviour = { kind: 'answer', pooled: true }) {
    super('http://127.0.0.1:1', Network.from(1n), { batchStallTime: 10, batchMaxCount: 30 });
  }

  async _send(payload: JsonRpcPayload | JsonRpcPayload[]): Promise<JsonRpcResult[]> {
    const list = Array.isArray(payload) ? payload : [payload];
    const raw = list.find(({ method }) => method === 'eth_sendRawTransaction');

    if (raw) {
      const hash = Transaction.from((raw.params as string[])[0]).hash!;

      this.sent += 1;
      chain.broadcasts.push(Transaction.from((raw.params as string[])[0]));
      if (this.behaviour.pooled) this.pool.add(hash);
      if (this.behaviour.kind === 'silent') return new Promise(() => undefined);
      if (this.behaviour.kind === 'http') throw makeError('server response 503 Service Unavailable', 'SERVER_ERROR');
      // A balance read's failover replaces and destroys this provider while the node's answer is on its way back.
      if (this.behaviour.kind === 'destroyed') this.destroy();
    }

    const answers = list.map(({ id, method, params }): JsonRpcResult | JsonRpcError => {
      switch (method) {
        case 'eth_chainId': return { id, result: '0x1' };
        case 'eth_getTransactionCount': {
          const [, tag] = params as string[];

          chain.reads.push(`nonce:${tag}`);
          if (tag === 'latest' && chain.fail === 'nonce') return { id, error: { code: -32603, message: 'synthetic lookup detail' } };

          return { id, result: '0x' + (tag === 'latest' ? chain.latest : chain.pending).toString(16) };
        }
        case 'eth_getTransactionReceipt': {
          const [hash] = params as string[];
          const status = chain.receipts.get(hash);

          chain.reads.push('receipt');
          if (chain.fail === 'receipt') return { id, error: { code: -32603, message: 'synthetic lookup detail' } };

          return { id, result: status ? { transactionHash: hash, status, blockNumber: '0x10' } : null };
        }
        case 'eth_estimateGas': return { id, result: '0x5208' };
        case 'eth_gasPrice': case 'eth_maxPriorityFeePerGas': return { id, result: '0x' + chain.fee.toString(16) };
        case 'eth_getBlockByNumber': return { id, result: block };
        case 'eth_blockNumber': return { id, error: { code: -32005, message: 'rate limited' } };
        case 'eth_getTransactionByHash': {
          const [hash] = params as string[];

          this.lookups += 1;

          return { id, result: this.pool.has(hash) ? { hash, nonce: '0x7' } : null };
        }
        case 'eth_sendRawTransaction': {
          if (this.behaviour.kind === 'error') return { id, error: this.behaviour.error };
          if (this.behaviour.kind === 'malformed') return { id, result: 'accepted' };

          return { id, result: Transaction.from((params as string[])[0]).hash! };
        }
        default: return { id, error: { code: -32601, message: `the method ${method} does not exist` } };
      }
    });

    // ethers reads error answers from the same list.
    return answers as JsonRpcResult[];
  }
}

/** The background with these nodes. A destroyed provider has been replaced by the next one, as by a failover. */
function background(...nodes: FakeNode[]) {
  Object.assign(fixture.state, {
    keyringService: { isResetting: false, walletResetRevision: 0 },
    balanceService: { evmBalanceService: { fetchBalance: vi.fn() } },
    getEvmApi: () => ({ api: nodes.find((node) => !node.destroyed) ?? nodes[nodes.length - 1] }),
  });
}

function startSend(callback: NonNullable<Parameters<typeof makeEVMTransfer>[0]['callback']>, acquireKey: () => string, amount = '0.01') {
  return makeEVMTransfer(
    {
      from: sender.address,
      to: recipient,
      networkKey: 'Ethereum',
      approvedChainId: 1n,
      amount,
      acquireKey,
      balance: { isUtility: true, id: 'ETH' } as never,
      callback,
      approvedMaxFee: '1',
    },
    fixture.state as unknown as State
  );
}

/** Sends 0.01 ETH and returns what the Send screen was told, and after how long. */
async function send() {
  const callback = vi.fn();
  const started = Date.now();
  let settled = false;
  const acquireKey = vi.fn(() => sender.privateKey);
  const sending = startSend(callback, acquireKey);

  sending.then(() => (settled = true), () => (settled = true));
  while (!settled && Date.now() - started < 120_000) await vi.advanceTimersByTimeAsync(250);
  await sending;
  expect(callback).toHaveBeenCalledOnce();
  expect(acquireKey).toHaveBeenCalledOnce();

  return { response: callback.mock.calls[0][0], elapsed: Date.now() - started };
}

/** Sends `amount` ETH, and returns what the Send screen was told and whether a key was taken. */
async function attempt(amount = '0.01') {
  const callback = vi.fn();
  const started = Date.now();
  let settled = false;
  const acquireKey = vi.fn(() => sender.privateKey);
  const sending = startSend(callback, acquireKey, amount);

  sending.then(() => (settled = true), () => (settled = true));
  while (!settled && Date.now() - started < 120_000) await vi.advanceTimersByTimeAsync(250);
  await sending;
  expect(callback).toHaveBeenCalledOnce();

  return { response: callback.mock.calls[0][0], acquireKey };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  memory.items.clear();
  chain = { latest: 7, pending: 7, receipts: new Map(), reads: [], broadcasts: [], fee: 1_000_000_000n };
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('local EVM signing failures', () => {
  function failGuard(reason: unknown, callback: NonNullable<Parameters<typeof handleTransfer>[0]['callback']>) {
    background(new FakeNode(new Set()));
    const acquireKey = vi.fn(() => sender.privateKey);
    return handleTransfer({
      networkKey: 'Ethereum', from: sender.address, to: recipient, amount: '0.01',
      acquireKey, approvedMaxFee: '1', balance: { isUtility: true, id: 'ETH' } as never,
      tx: { from: sender.address, to: recipient, chainId: 1n }, callback, finalGuard: () => { throw reason; },
    }).finally(() => expect(acquireKey).not.toHaveBeenCalled());
  }

  it.each([
    'transfer_fee_changed', 'transfer_fee_unavailable', 'transfer_fee_approval_required',
    'legacy_password_required', 'previous_password_required', 'ton_seed_needs_previous_password',
  ])('returns only the public code %s, without its cause', async (message) => {
    const callback = vi.fn();
    await failGuard(new Error(message, { cause: 'synthetic private detail' }), callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith({ status: false, errors: [{ code: 'transferError', message }] });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('hides arbitrary errors without invoking getters, inherited messages or coercion hooks', async () => {
    const read = vi.fn(() => 'previous_password_required');
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    for (const reason of [
      new Error('synthetic private detail'), new Error('constructor'), 'transfer_fee_changed: synthetic detail',
      Object.create(new Error('legacy_password_required')),
      Object.defineProperty(new Error(), 'message', { get: read }),
      { toString: read }, { message: { toString: read } }, revoked.proxy,
    ]) {
      const callback = vi.fn();
      await failGuard(reason, callback);
      expect(callback).toHaveBeenCalledExactlyOnceWith({
        status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }],
      });
    }
    expect(read).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('rethrows a fresh reset signal without propagating its diagnostics', async () => {
    const callback = vi.fn();
    const reset = Object.assign(new WalletResetContextChanged(), { message: 'synthetic private detail', cause: 'marker' });
    const reason = await failGuard(reset, callback).catch((error: unknown) => error);
    expect(reason).toBeInstanceOf(WalletResetContextChanged);
    expect(reason).not.toBe(reset);
    expect(reason).toHaveProperty('message', 'Wallet changed during transfer. Start again after unlocking.');
    expect(reason).not.toHaveProperty('cause');
    expect(callback).not.toHaveBeenCalled();
  });
});

describe('an EVM send before submission', () => {
  it.each(['eth_estimateGas', 'eth_getTransactionCount'])('bounds %s without signing when its answer comes late', async (method) => {
    const node = new FakeNode(new Set());
    background(node);
    const release = Promise.withResolvers<void>();
    const rpc = node.send.bind(node);
    const calls = vi.spyOn(node, 'send').mockImplementation(async (name, params) => {
      if (name === method) await release.promise;
      return rpc(name, params);
    });
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const callback = vi.fn();
    const acquireKey = vi.fn(() => sender.privateKey);
    // Extension.makeTransfer reports preparation errors to the same subscriber.
    const sending = startSend(callback, acquireKey).catch((error) => callback({ status: false, errors: [{ message: error.message }] }));
    await vi.advanceTimersByTimeAsync(31_000);

    expect(calls).toHaveBeenCalledWith(method, expect.anything());
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: false }));
    release.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    await sending;
    expect(callback).toHaveBeenCalledOnce();
    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(node.sent).toBe(0);
    expect(node.lookups).toBe(0);
  });
});

describe('an EVM send the node may have taken', () => {
  it('retains the local hash when the broadcast error cannot be read and lookups fail', async () => {
    const node = new FakeNode(new Set());
    background(node);
    const rpc = node.send.bind(node);
    const broadcasts: string[] = [];
    const reason = Object.defineProperty(new Error('synthetic provider detail'), 'code', {
      get() { throw new Error('synthetic diagnostic detail'); },
    });
    vi.spyOn(node, 'send').mockImplementation(async (method, params) => {
      if (method === 'eth_sendRawTransaction') {
        broadcasts.push(Transaction.from((params as string[])[0]).hash!);
        throw reason;
      }
      if (method === 'eth_getTransactionByHash') throw new Error('synthetic lookup detail');
      return rpc(method, params);
    });

    const { response } = await send();
    expect(broadcasts).toHaveLength(1);
    expect(response).toStrictEqual({
      status: false, outcome: 'unknown', transactionHash: broadcasts[0],
      errors: [{ code: 'transferError', message: 'evm_broadcast_ambiguous' }],
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('is sent when the node takes it, whatever the block number lookup does', async () => {
    const node = new FakeNode(new Set());

    background(node);
    const { response } = await send();

    expect(node.sent).toBe(1);
    expect(response).toEqual({ status: true });
    await vi.advanceTimersByTimeAsync(8_000);
    const state = fixture.state as State;
    expect(state.balanceService.evmBalanceService.fetchBalance).toHaveBeenCalledOnce();
  });

  it('drops the delayed balance refresh if the original wallet was reset', async () => {
    background(new FakeNode(new Set()));
    await send();
    const state = fixture.state as State;
    Object.assign(state.keyringService, { walletResetRevision: 1 });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(state.balanceService.evmBalanceService.fetchBalance).not.toHaveBeenCalled();
  });

  it('is looked up on the network’s current provider when its own was destroyed with the answer on its way', async () => {
    const pool = new Set<string>();
    const sending = new FakeNode(pool, { kind: 'destroyed', pooled: true });
    const replacement = new FakeNode(pool);

    background(sending, replacement);
    const { response } = await send();

    expect(sending.sent).toBe(1);
    expect(replacement.sent).toBe(0);
    expect(replacement.lookups).toBeGreaterThan(0);
    expect(response).toEqual({ status: true });
  });

  it.each([
    ['an HTTP error', { kind: 'http', pooled: true }],
    ['a gateway disconnect', { kind: 'error', pooled: true, error: { code: -32000, message: 'upstream connection reset' } }],
    ['a rate-limit answer', { kind: 'error', pooled: true, error: { code: -32005, message: 'limit exceeded' } }],
    ['an answer that is not its hash', { kind: 'malformed', pooled: true }],
    ['"already known"', { kind: 'error', pooled: true, error: { code: -32000, message: 'already known' } }],
  ] as const)('is sent when the network has it after %s', async (_name, behaviour) => {
    const node = new FakeNode(new Set(), behaviour);

    background(node);
    const { response } = await send();

    expect(node.lookups).toBeGreaterThan(0);
    expect(response).toEqual({ status: true });
  });

  it.each([
    ['an HTTP error', { kind: 'http', pooled: false }],
    ['a gateway error', { kind: 'error', pooled: false, error: { code: -32000, message: 'Bad Gateway' } }],
    ['a rate-limit answer', { kind: 'error', pooled: false, error: { code: 429, message: 'Too Many Requests' } }],
    ['an internal error', { kind: 'error', pooled: false, error: { code: -32603, message: 'Internal error' } }],
    ['"nonce too low"', { kind: 'error', pooled: false, error: { code: -32000, message: 'nonce too low: next nonce 8, tx nonce 7' } }],
    ['"Known transaction"', { kind: 'error', pooled: false, error: { code: -32000, message: 'Known transaction' } }],
    ['the provider destroyed', { kind: 'destroyed', pooled: false }],
  ] as const)('has an unknown outcome, shown with its hash, when the network does not have it after %s', async (_name, behaviour) => {
    const pool = new Set<string>();
    const node = new FakeNode(pool, behaviour);
    const replacement = new FakeNode(pool);

    background(node, replacement);
    const { response, elapsed } = await send();
    const hash = response.transactionHash;

    expect(hash).toMatch(/^0x[0-9a-f]{64}$/u);
    expect(response).toEqual({
      status: false,
      outcome: 'unknown',
      transactionHash: hash,
      errors: [expect.objectContaining({ message: 'evm_broadcast_ambiguous' })],
    });
    // The Send screen says it may already have been sent and shows the hash, 0x included, to check first.
    expect(getTransactionOutcome(response)).toBe('unconfirmed');
    expect(getUnknownTransactionHash(response)).toBe(hash);
    expect(getTransactionFailurePresentation(response)).toEqual({ key: 'assets.transactionStatusUnknownDetails' });
    expect(console.warn).not.toHaveBeenCalled();
    // A few lookups within about ten seconds.
    expect(node.lookups + replacement.lookups).toBe(4);
    expect(elapsed).toBeLessThanOrEqual(10_000);
  });

  it('stops waiting for a node that never answers and looks the transaction up', async () => {
    const node = new FakeNode(new Set(), { kind: 'silent', pooled: true });

    background(node);
    const { response, elapsed } = await send();

    expect(response).toEqual({ status: true });
    expect(elapsed).toBeLessThanOrEqual(45_000);
  });

  it.each([
    ['insufficient funds for gas * price + value: balance 0, tx cost 210000000000000'],
    ['replacement transaction underpriced'],
    ['transaction underpriced'],
    ['intrinsic gas too low'],
    ['unknown transaction type'],
  ])('fails, without looking anything up, when the node refuses it: %s', async (message) => {
    const node = new FakeNode(new Set(), { kind: 'error', pooled: false, error: { code: -32000, message } });

    background(node);
    const { response } = await send();

    expect(node.lookups).toBe(0);
    expect(response).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }] });
    expect(console.warn).not.toHaveBeenCalled();
    expect(getTransactionOutcome(response)).toBe('failed');
  });
});

describe('an EVM send retried after an unknown outcome', () => {
  /** A first send of 0.01 ETH that the node may have taken; the network holds it, unseen, so the next free nonce is 8. */
  async function unknownFirst() {
    background(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    const { response } = await attempt();
    const [first] = chain.broadcasts;

    expect(response).toMatchObject({ status: false, outcome: 'unknown', transactionHash: first.hash });
    expect(first.nonce).toBe(7);
    // Remembered in wallet storage, with only public data.
    expect(journal()).toEqual([{
      owner: sender.address, chainId: '1', call: { to: getAddress(recipient), value: '10000000000000000', data: '0x' },
      nonce: 7, hashes: [first.hash], createdAt: expect.any(Number),
    }]);
    chain.pending = 8;
    chain.reads = [];

    return first;
  }

  it.each([
    ['unchanged fees: the earlier transaction itself', 1_000_000_000n],
    ['a higher fee: a replacement', 2_000_000_000n],
  ])('signs the retry with the earlier nonce, so that the network includes at most one of them (%s)', async (_name, fee) => {
    const first = await unknownFirst();

    chain.fee = fee;
    background(new FakeNode(new Set()));
    const { response, acquireKey } = await attempt();

    expect(acquireKey).toHaveBeenCalledOnce();
    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(first.nonce);
    expect(chain.broadcasts[1].hash === first.hash).toBe(fee === 1_000_000_000n);
    // The latest nonce is read before the receipt, so a transaction included between the two reads is still seen.
    expect(chain.reads).toEqual(['nonce:latest', 'receipt']);
    expect(response).toEqual({ status: true });
    expect(journal()).toEqual([]);
  });

  it('reports an earlier send that was included, and signs nothing', async () => {
    const first = await unknownFirst();

    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    background(new FakeNode(new Set()));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const { response, acquireKey } = await attempt();

    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(response).toEqual({ status: true, transactionHash: first.hash });
    expect(getTransactionOutcome(response)).toBe('success');
    expect(journal()).toEqual([]);
  });

  it.each([
    ['failed on chain', { receipt: '0x0', latest: 8 }],
    ['can no longer be included: another transaction used its nonce', { receipt: undefined, latest: 9 }],
  ])('sends normally when the earlier send %s', async (_name, { receipt, latest }) => {
    const first = await unknownFirst();

    if (receipt) chain.receipts.set(first.hash!, receipt);
    chain.latest = latest;
    chain.pending = latest;
    background(new FakeNode(new Set()));
    const { response } = await attempt();

    expect(chain.reads).toEqual(['nonce:latest', 'receipt', 'nonce:pending']);
    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(latest);
    expect(response).toEqual({ status: true });
    expect(journal()).toEqual([]);
  });

  it.each([
    ['unchanged fees', 1_000_000_000n, 'insufficient funds for gas * price + value'],
    ['a higher fee', 2_000_000_000n, 'replacement transaction underpriced'],
  ])('keeps the earlier send in doubt, with its hash, when the node refuses the retry with its nonce (%s)', async (_name, fee, message) => {
    const first = await unknownFirst();

    chain.fee = fee;
    background(new FakeNode(new Set(), { kind: 'error', pooled: false, error: { code: -32000, message } }));
    const { response } = await attempt();

    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(first.nonce);
    expect(response).toStrictEqual({
      status: false, outcome: 'unknown', transactionHash: first.hash,
      errors: [{ code: 'transferError', message: 'evm_broadcast_ambiguous' }],
    });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);
  });

  it.each(['nonce', 'receipt'] as const)('signs nothing and keeps the record when the %s lookup fails', async (fail) => {
    const first = await unknownFirst();

    chain.fail = fail;
    background(new FakeNode(new Set()));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const { response, acquireKey } = await attempt();

    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(response).toStrictEqual({
      status: false, outcome: 'unknown', transactionHash: first.hash,
      errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }],
    });
    // The earlier send may be this very transfer: the Send screen says it may already have been sent, with its hash.
    expect(getTransactionOutcome(response)).toBe('unconfirmed');
    expect(getTransactionFailurePresentation(response)).toEqual({ key: 'assets.transactionStatusUnknownDetails' });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('refuses any send of the account while one is still being sent, and signs it once', async () => {
    const node = new FakeNode(new Set(), { kind: 'silent', pooled: true });

    background(node);
    const firstKey = vi.fn(() => sender.privateKey);
    let settled = false;
    const sending = startSend(vi.fn(), firstKey).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(firstKey).toHaveBeenCalledOnce();
    const { response, acquireKey } = await attempt();
    while (!settled) await vi.advanceTimersByTimeAsync(1_000);
    await sending;

    expect(acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(response).toStrictEqual({
      status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }],
    });
    expect(getTransactionOutcome(response)).toBe('failed');
    expect(getTransactionFailurePresentation(response)).toEqual({ key: 'assets.evmPreviousSendPending' });
  });

  it('remembers a replacement whose outcome is unknown too, so that either one being included settles the send', async () => {
    const first = await unknownFirst();

    chain.fee = 2_000_000_000n;
    background(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    const { response } = await attempt();
    const replacement = chain.broadcasts[1];

    expect(replacement.nonce).toBe(first.nonce);
    expect(response).toMatchObject({ status: false, outcome: 'unknown', transactionHash: replacement.hash });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash, replacement.hash], nonce: 7 })]);

    // The replacement is included: the nonce moved on, and the first transaction has no receipt.
    chain.receipts.set(replacement.hash!, '0x1');
    chain.latest = 8;
    chain.reads = [];
    background(new FakeNode(new Set()));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const third = await attempt();

    expect(sign).not.toHaveBeenCalled();
    expect(chain.reads).toEqual(['nonce:latest', 'receipt', 'receipt']);
    expect(chain.broadcasts).toHaveLength(2);
    expect(third.response).toEqual({ status: true, transactionHash: replacement.hash });
    expect(journal()).toEqual([]);
  });

  it.each([
    ['failed on chain', { receipt: '0x0', latest: 8 }],
    ['was replaced by another transaction', { receipt: undefined, latest: 9 }],
  ])('refuses another transfer of the account while the earlier send is unresolved, and sends it once that send %s', async (_name, { receipt, latest }) => {
    const first = await unknownFirst();

    // The amount was edited: the same payment to the user, but another call.
    background(new FakeNode(new Set()));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const refused = await attempt('0.02');

    expect(refused.acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(chain.reads).toEqual(['nonce:latest', 'receipt']);
    expect(chain.broadcasts).toHaveLength(1);
    expect(refused.response).toStrictEqual({
      status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }],
    });
    expect(getTransactionOutcome(refused.response)).toBe('failed');
    expect(getTransactionFailurePresentation(refused.response)).toEqual({ key: 'assets.evmPreviousSendPending' });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);

    if (receipt) chain.receipts.set(first.hash!, receipt);
    chain.latest = latest;
    chain.pending = latest;
    const { response } = await attempt('0.02');

    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(latest);
    expect(chain.broadcasts[1].value).toBe(20_000_000_000_000_000n);
    expect(response).toEqual({ status: true });
    expect(journal()).toEqual([]);
  });

  it('stops another transfer once, saying the earlier send went through, and sends it the next time', async () => {
    const first = await unknownFirst();

    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    background(new FakeNode(new Set()));
    const stopped = await attempt('0.02');

    expect(stopped.acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(stopped.response).toStrictEqual({
      status: false, transactionHash: first.hash, errors: [{ code: 'transferError', message: 'evm_previous_send_confirmed' }],
    });
    expect(getTransactionOutcome(stopped.response)).toBe('failed');
    expect(getTransactionFailurePresentation(stopped.response)).toEqual({ key: 'assets.evmPreviousSendConfirmed' });
    expect(journal()).toEqual([]);

    const { response } = await attempt('0.02');

    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(8);
    expect(response).toEqual({ status: true });
  });
});
