import { NOTHING_TO_TELL, type Shown } from '@extension-base/utils/onceShown';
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
import { cancelEvmInDoubtSend, handleTransfer, makeEVMTransfer, quoteEvmCancel, quoteEVMTransfer } from '@extension-base/api/evm/transfer';
import { EvmPreviousSendError } from '@extension-base/api/evm/inDoubtSends';
import { WalletResetContextChanged } from '@extension-base/api/walletResetGuard';
import type { BasicTxResponse } from '@extension-base/background/types/types';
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
  /** The gas the nodes estimate for a call; a rollup counts its L1 data in it. */
  gas?: bigint;
  reads: string[];
  broadcasts: Transaction[];
};
let chain: Chain;
const journal = () =>
  (memory.items.get('evmInDoubtSends') ?? []) as Array<{
    hashes: string[]; cancelHashes?: string[]; refusedHashes?: string[]; nonce: number; createdAt: number;
  }>;
const hex = (value: bigint) => '0x' + value.toString(16);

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
        case 'eth_estimateGas': return { id, result: '0x' + (chain.gas ?? 21_000n).toString(16) };
        case 'eth_gasPrice': case 'eth_maxPriorityFeePerGas': return { id, result: '0x' + chain.fee.toString(16) };
        case 'eth_getBlockByNumber': return { id, result: block };
        case 'eth_blockNumber': return { id, error: { code: -32005, message: 'rate limited' } };
        case 'eth_getTransactionByHash': {
          const [hash] = params as string[];
          // What the node says about a transaction in its pool: the fees it pays, as a node reports them.
          const tx = chain.broadcasts.find((sent) => sent.hash === hash);
          const fees = !tx ? {} : tx.type === 2
            ? { type: '0x2', maxFeePerGas: hex(tx.maxFeePerGas!), maxPriorityFeePerGas: hex(tx.maxPriorityFeePerGas!), gasPrice: hex(tx.maxFeePerGas!) }
            : { type: hex(BigInt(tx.type!)), gasPrice: hex(tx.gasPrice!) };

          this.lookups += 1;

          return { id, result: this.pool.has(hash) ? { hash, nonce: '0x' + (tx?.nonce ?? 7).toString(16), ...fees } : null };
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
  const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);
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
async function attempt(amount = '0.01', pageOpen = true) {
  const callback = vi.fn((_response: BasicTxResponse) => (pageOpen ? NOTHING_TO_TELL : undefined));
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
    const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);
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
      const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);
      await failGuard(reason, callback);
      expect(callback).toHaveBeenCalledExactlyOnceWith({
        status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }],
      });
    }
    expect(read).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('rethrows a fresh reset signal without propagating its diagnostics', async () => {
    const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);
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
    const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);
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
    // A browser sends the POST again when a kept-alive connection drops. The answer to the second copy is all it shows.
    ['a refusal of its second copy', { kind: 'error', pooled: true, error: { code: -32000, message: 'InsufficientFunds, Balance is zero' } }],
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
  ])('fails when the node refuses it and does not have it, and keeps its record: %s', async (message) => {
    const node = new FakeNode(new Set(), { kind: 'error', pooled: false, error: { code: -32000, message } });

    background(node);
    const { response } = await send();

    // One lookup: another node behind the same address can have it all the same, which the next send finds out.
    expect(node.lookups).toBe(1);
    const [{ hash }] = chain.broadcasts;
    expect(journal()).toEqual([expect.objectContaining({ nonce: 7, hashes: [hash], refusedHashes: [hash] })]);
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
    expect(chain.reads).toEqual(['nonce:latest', 'receipt', 'nonce:pending']);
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

  it('sends normally when the earlier send failed on chain', async () => {
    const first = await unknownFirst();

    chain.receipts.set(first.hash!, '0x0');
    chain.latest = 8;
    chain.pending = 8;
    background(new FakeNode(new Set()));
    const { response } = await attempt();

    expect(chain.reads).toEqual(['nonce:latest', 'receipt', 'nonce:pending']);
    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(8);
    expect(response).toEqual({ status: true });
    expect(journal()).toEqual([]);
  });

  // The nonce comes from one server of an endpoint, and the receipt is asked of another that is a block behind, or that
  // no longer keeps it. The payment may be on the chain: signed again with the next nonce, it would be paid twice.
  describe('whose nonce is used, with no receipt', () => {
    const unverified = (hash: string) => ({
      status: false, outcome: 'unknown', transactionHash: hash, errors: [{ code: 'transferError', message: 'evm_previous_send_unverified' }],
    });
    async function usedNonce() {
      const first = await unknownFirst();

      chain.latest = 8;
      background(new FakeNode(new Set()));

      return { first, kept: [expect.objectContaining({ hashes: [first.hash], nonce: 7 })] };
    }

    it.each([['the same transfer', '0.01'], ['another transfer', '0.02']])('stops %s once, and signs only after that was shown', async (_name, amount) => {
      const { first, kept } = await usedNonce();
      const sign = vi.spyOn(SigningKey.prototype, 'sign');
      const started = Date.now();
      // The page closed before the answer: nobody saw it.
      const unseen = await attempt(amount, false);

      expect(unseen.response).toStrictEqual(unverified(first.hash!));
      expect(getTransactionFailurePresentation(unseen.response)).toEqual({ key: 'assets.evmPreviousSendUnverified' });
      expect(unseen.acquireKey).not.toHaveBeenCalled();
      expect(chain.reads).toEqual(['nonce:latest', 'receipt', 'receipt', 'receipt', 'receipt']);
      expect(Date.now() - started).toBeGreaterThanOrEqual(6_000);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(journal()).toEqual(kept);

      const told = await attempt(amount);

      expect(told.response).toStrictEqual(unverified(first.hash!));
      expect(told.acquireKey).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
      expect(chain.broadcasts).toHaveLength(1);
      expect(journal()).toEqual([]);

      // The user has seen that it may have gone through, and sends again.
      expect((await attempt(amount)).response).toEqual({ status: true });
      expect(chain.broadcasts).toHaveLength(2);
      expect(chain.broadcasts[1].nonce).toBe(8);
    });

    it.each([
      ['went through', '0x1', (hash: string) => ({ status: true, transactionHash: hash }), 1],
      ['failed', '0x0', () => ({ status: true }), 2],
    ])('says that it %s when the receipt appears within seconds', async (_name, status, answer, broadcasts) => {
      const { first } = await usedNonce();

      setTimeout(() => chain.receipts.set(first.hash!, status), 3_000);
      const { response } = await attempt();

      expect(response).toStrictEqual(answer(first.hash!));
      expect(chain.reads.slice(0, 4)).toEqual(['nonce:latest', 'receipt', 'receipt', 'receipt']);
      expect(chain.broadcasts).toHaveLength(broadcasts);
      expect(journal()).toEqual([]);
    });

    it('keeps the earlier send in doubt when a later read fails', async () => {
      const { first, kept } = await usedNonce();

      setTimeout(() => (chain.fail = 'receipt'), 3_000);
      const { response, acquireKey } = await attempt();

      expect(response).toMatchObject({ transactionHash: first.hash, errors: [{ message: 'evm_previous_send_pending' }] });
      expect(acquireKey).not.toHaveBeenCalled();
      expect(journal()).toEqual(kept);
    });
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
    // The refused replacement may be included as well. The retry with unchanged fees is the first transaction itself.
    const replacement = chain.broadcasts[1].hash;
    expect(journal()).toEqual([expect.objectContaining(replacement === first.hash
      ? { hashes: [first.hash], nonce: 7 } : { hashes: [first.hash, replacement], refusedHashes: [replacement], nonce: 7 })]);
    expect(replacement === first.hash).toBe(journal()[0].refusedHashes === undefined);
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

  it('refuses another transfer of the account while the earlier send is unresolved, and sends it once that send failed on chain', async () => {
    const first = await unknownFirst();

    // The amount was edited: the same payment to the user, but another call.
    background(new FakeNode(new Set()));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const refused = await attempt('0.02');

    expect(refused.acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(chain.reads).toEqual(['nonce:latest', 'receipt', 'nonce:pending']);
    expect(chain.broadcasts).toHaveLength(1);
    expect(refused.response).toStrictEqual({
      status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }],
    });
    expect(getTransactionOutcome(refused.response)).toBe('failed');
    expect(getTransactionFailurePresentation(refused.response)).toEqual({ key: 'assets.evmPreviousSendPending' });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);

    chain.receipts.set(first.hash!, '0x0');
    chain.latest = 8;
    chain.pending = 8;
    const { response } = await attempt('0.02');

    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(8);
    expect(chain.broadcasts[1].value).toBe(20_000_000_000_000_000n);
    expect(response).toEqual({ status: true });
    expect(journal()).toEqual([]);
  });

  it.each([
    ['the same transfer', '0.01', (hash: string) => ({ status: true, transactionHash: hash })],
    ['another transfer', '0.02', (hash: string) => ({
      status: false, transactionHash: hash, errors: [{ code: 'transferError', message: 'evm_previous_send_confirmed' }],
    })],
  ])('tells %s once that an accepted send went through, when its page closed before the result', async (_name, amount, answer) => {
    background(new FakeNode(new Set()));
    await attempt('0.01', false);

    const [first] = chain.broadcasts;
    const kept = [expect.objectContaining({ hashes: [first.hash], nonce: 7 })];

    expect(journal()).toEqual(kept);
    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;
    // A quote settles nothing: it has no way to tell anyone of the earlier send.
    const quote = quoteEVMTransfer({
      from: sender.address, to: recipient, networkKey: 'Ethereum', amount, balance: { isUtility: true, id: 'ETH' } as never,
    }, fixture.state as unknown as State);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(quote).resolves.toMatchObject({ fee: expect.any(BigInt) });
    expect(journal()).toEqual(kept);

    // The page closed again before the answer: still untold.
    await attempt(amount, false);
    expect(journal()).toEqual(kept);

    const told = await attempt(amount);

    expect(told.response).toStrictEqual(answer(first.hash!));
    expect(told.acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(journal()).toEqual([]);

    expect((await attempt(amount)).response).toEqual({ status: true });
    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(8);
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

// The node that answered refused it, but another one behind the same address can have taken it: the browser sends a POST
// again when a kept-alive connection drops, and shows only the second answer. So at most one of a refused transaction
// and the next one may be included, or the user hears of the refused one first.
describe('an EVM send that a node refused', () => {
  const refusals = [
    'insufficient funds for gas * price + value: balance 0, tx cost 210000000000000',
    'replacement transaction underpriced', 'transaction underpriced', 'intrinsic gas too low', 'txpool is full',
  ];
  const confirmed = (hash: string) => ({
    status: false, transactionHash: hash, errors: [{ code: 'transferError', message: 'evm_previous_send_confirmed' }],
  });

  async function refusedFirst(message = refusals[0]) {
    background(new FakeNode(new Set(), { kind: 'error', pooled: false, error: { code: -32000, message } }));
    const { response } = await attempt();

    expect(response).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }] });
    chain.reads = [];

    return chain.broadcasts[0];
  }

  it.each(refusals.flatMap((message) => [[message, '0.01'], [message, '0.02']]))(
    'leaves its nonce to the next transfer without a stop (%s; then %s ETH)', async (message, amount) => {
      const first = await refusedFirst(message);

      chain.fee = 2_000_000_000n;
      background(new FakeNode(new Set()));
      expect((await attempt(amount)).response).toEqual({ status: true });
      expect(chain.broadcasts).toHaveLength(2);
      expect(chain.broadcasts[1].nonce).toBe(first.nonce);
      expect(chain.broadcasts[1].hash).not.toBe(first.hash);
      expect(journal()).toEqual([]);
    });

  it.each(['0.01', '0.02'])('is told once when it went through all the same, before %s ETH is sent', async (amount) => {
    const first = await refusedFirst();

    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;
    background(new FakeNode(new Set()));
    const unseen = await attempt(amount, false);
    const told = await attempt(amount);

    for (const { acquireKey, response } of [unseen, told]) {
      expect(response).toStrictEqual(confirmed(first.hash!));
      expect(acquireKey).not.toHaveBeenCalled();
    }
    expect(journal()).toEqual([]);
    expect((await attempt(amount)).response).toEqual({ status: true });
    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[1].nonce).toBe(8);
  });

  it('holds another transfer while a transaction waits at its nonce, which can be this one', async () => {
    const first = await refusedFirst();

    chain.pending = 8;
    background(new FakeNode(new Set()));
    const { response, acquireKey } = await attempt('0.02');

    expect(response).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }] });
    expect(acquireKey).not.toHaveBeenCalled();
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash] })]);
  });

  it('is told when it is included instead of the transfer that took its nonce', async () => {
    const first = await refusedFirst();

    background(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    await attempt('0.02');
    const second = chain.broadcasts[1];
    expect(journal()).toEqual([expect.objectContaining({
      call: { to: getAddress(recipient), value: '20000000000000000', data: '0x' }, nonce: 7,
      hashes: [first.hash, second.hash], refusedHashes: [first.hash],
    })]);

    // A third transfer waits, because the second may still be included.
    background(new FakeNode(new Set()));
    expect((await attempt('0.03')).response).toMatchObject({ errors: [{ message: 'evm_previous_send_pending' }] });
    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;
    // Even the second one, asked for again, was not the one that went through.
    expect((await attempt('0.02')).response).toStrictEqual(confirmed(first.hash!));
    expect(chain.broadcasts).toHaveLength(2);
    expect(journal()).toEqual([]);
  });

  it('is refused again without a trace of the earlier one, and still holds the nonce', async () => {
    const first = await refusedFirst();
    const second = await attempt('0.02');

    expect(second.response).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'transfer_failed' }] });
    const hashes = [first.hash, chain.broadcasts[1].hash];
    expect(journal()).toEqual([expect.objectContaining({ nonce: 7, hashes, refusedHashes: hashes })]);
  });

  it('keeps a record that an older version changed', async () => {
    const first = await refusedFirst();
    const [record] = journal();

    // It removes a hash from `hashes` alone, and does not know what `refusedHashes` is.
    memory.items.set('evmInDoubtSends', [{ ...record, refusedHashes: [first.hash, '0x' + 'ab'.repeat(32)] }]);
    background(new FakeNode(new Set()));
    expect((await attempt('0.02')).response).toEqual({ status: true });
    expect(chain.broadcasts[1].nonce).toBe(7);
  });
});

describe('an EVM send whose nonce comes after an unused one', () => {
  const HOUR = 60 * 60_000;
  const DAY = 24 * HOUR;
  const pending = { errors: [{ message: 'evm_previous_send_pending' }] };
  const unverified = (hash: string) => ({
    status: false, outcome: 'unknown', transactionHash: hash, errors: [{ code: 'transferError', message: 'evm_previous_send_unverified' }],
  });
  const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

  /** A send at nonce 7 whose broadcast nobody answered. Nonce 6 is unused, and `waiting` is the pool's next nonce. */
  async function behindUnused(waiting = 6) {
    background(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    await attempt();
    chain.latest = 6;
    chain.pending = waiting;
    background(new FakeNode(new Set()));

    return chain.broadcasts[0];
  }

  // geth keeps such a transaction for 3 hours, Besu for 13. The next payment takes nonce 6, and then both are included.
  // A clock that was corrected meanwhile says nothing about what a node still has.
  it.each([['the clock moves on', DAY], ['the clock was set back by a day', -DAY]])(
    'holds the next transfer for a day, then says once that it may have gone through (%s)', async (_name, over) => {
      const first = await behindUnused();
      const { createdAt } = journal()[0];

      for (const age of [0, 10 * 60_000, 13 * HOUR, DAY - 60_000, -1_000, -HOUR, 60_000 - DAY]) {
        vi.setSystemTime(createdAt + age);
        for (const amount of ['0.01', '0.02']) {
          const held = await attempt(amount);
          expect(held.response).toMatchObject(pending);
          expect(held.acquireKey).not.toHaveBeenCalled();
        }
      }
      expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], createdAt })]);
      // The lookups take a moment of the clock.
      vi.setSystemTime(createdAt + over - (over < 0 ? 60_000 : 0));
      const told = await attempt('0.02');

      expect(told.response).toStrictEqual(unverified(first.hash!));
      expect(told.acquireKey).not.toHaveBeenCalled();
      expect(journal()).toEqual([]);
      expect((await attempt('0.02')).response).toEqual({ status: true });
      expect(chain.broadcasts).toHaveLength(2);
      expect(chain.broadcasts[1].nonce).toBe(6);
    });

  // Another wallet's transaction with too low a fee can wait at nonce 6 for good, and the cancel waits behind it as well.
  it.each([
    ['the same transfer', 7, '0.01'], ['another transfer', 7, '0.02'],
    ['the same transfer', 8, '0.01'], ['another transfer', 9, '0.02'],
  ])('ends the hold for %s, whatever the pool holds (next nonce %i)', async (_name, waiting, amount) => {
    const first = await behindUnused(waiting);

    wait(DAY);
    // A page that is gone has shown nothing.
    for (const pageOpen of [false, true]) {
      const { response, acquireKey } = await attempt(amount, pageOpen);
      expect(response).toStrictEqual(unverified(first.hash!));
      expect(acquireKey).not.toHaveBeenCalled();
    }
    expect((await attempt(amount)).response).toEqual({ status: true });
    expect(chain.broadcasts).toHaveLength(2);
  });

  it('ends the hold for a cancel too', async () => {
    const first = await behindUnused(8);
    const acquireKey = vi.fn(() => sender.privateKey);
    const cancel = async () => {
      const outcome = cancelEvmInDoubtSend({
        api: new FakeNode(new Set()), networkKey: 'Ethereum', owner: sender.address.toLowerCase(), chainId: 1n, acquireKey,
        approvedMaxFee: '1', report: () => NOTHING_TO_TELL,
      }).then(() => undefined, (error: unknown) => error);

      await vi.advanceTimersByTimeAsync(5_000);
      return outcome;
    };

    wait(DAY);
    expect(await cancel()).toMatchObject({ message: 'evm_previous_send_unverified', transactionHash: first.hash });
    expect(journal()).toEqual([]);
    expect(await cancel()).toMatchObject({ message: 'evm_no_previous_send' });
    expect(acquireKey).not.toHaveBeenCalled();
  });

  it('needs no answer about the pool once the day is over', async () => {
    const first = await behindUnused();
    const node = new FakeNode(new Set());
    const rpc = node.send.bind(node);

    vi.spyOn(node, 'send').mockImplementation(async (method, params) => {
      if (method === 'eth_getTransactionCount' && (params as string[])[1] === 'pending') throw new Error('no pool');
      return rpc(method, params);
    });
    background(node);
    expect((await attempt()).response).toMatchObject(pending);
    wait(DAY);
    expect((await attempt()).response).toStrictEqual(unverified(first.hash!));
  });

  it('counts the day from the last copy of the payment, and not from a cancel', async () => {
    const first = await behindUnused(8);

    wait(20 * HOUR);
    background(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    // The same transfer is signed again with its nonce, at a higher fee. A node keeps that copy from now on.
    chain.fee = 2_000_000_000n;
    await attempt();
    expect(chain.broadcasts.map(({ nonce }) => nonce)).toEqual([7, 7]);
    expect(chain.broadcasts[1].hash).not.toBe(first.hash);
    const signedAgain = journal()[0].createdAt;
    expect(signedAgain).toBeGreaterThanOrEqual(Date.now() - 120_000);

    // The day after the first copy is over, the one after the second is not.
    vi.setSystemTime(signedAgain + 5 * HOUR);
    chain.pending = 6;
    expect((await attempt('0.02')).response).toMatchObject(pending);

    // A cancel moves nothing, so it holds nothing longer.
    vi.setSystemTime(signedAgain + 23 * HOUR);
    const node = new FakeNode(new Set(), { kind: 'http', pooled: false });
    const cancelling = cancelEvmInDoubtSend({
      api: node, networkKey: 'Ethereum', owner: sender.address.toLowerCase(), chainId: 1n, acquireKey: () => sender.privateKey,
      approvedMaxFee: '1', report: () => NOTHING_TO_TELL,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    await cancelling;
    expect(journal()[0].cancelHashes).toHaveLength(1);
    expect(journal()[0].createdAt).toBe(signedAgain);
    background(new FakeNode(new Set()));
    vi.setSystemTime(signedAgain + DAY);
    expect((await attempt('0.02')).response).toStrictEqual(unverified(first.hash!));
    expect(journal()).toEqual([]);
  });

  it('counts it from the same signed bytes that were sent again as well', async () => {
    const first = await behindUnused(8);

    wait(20 * HOUR);
    background(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    await attempt();
    expect(chain.broadcasts[1].hash).toBe(first.hash);
    background(new FakeNode(new Set()));
    wait(5 * HOUR);
    expect((await attempt('0.02')).response).toMatchObject(pending);
    wait(19 * HOUR);
    expect((await attempt('0.02')).response).toStrictEqual(unverified(first.hash!));
  });
});

describe('cancelling an EVM send whose outcome is unknown', () => {
  const gwei = 1_000_000_000n;

  /**
   * A first send of 0.01 ETH that never reached a pool (its broadcast went unanswered and the network does not have
   * it): the account's nonce stays 7, and no receipt will ever come.
   */
  async function stuckFirst(node = new FakeNode(new Set(), { kind: 'http', pooled: false })) {
    background(node);
    const { response } = await attempt();
    const [first] = chain.broadcasts;

    expect(response).toMatchObject({ status: false, outcome: 'unknown', transactionHash: first.hash });
    // The fee cap is twice the 1 gwei base fee, plus the tip.
    if (first.type === 2) expect([first.maxFeePerGas, first.maxPriorityFeePerGas]).toEqual([2n * gwei + chain.fee, chain.fee]);
    chain.reads = [];

    return first;
  }

  /** A node of a network without EIP-1559: its blocks have no base fee. */
  function legacyNode(pool: Set<string>, behaviour?: SendBehaviour) {
    const node = new FakeNode(pool, behaviour);
    const rpc = node.send.bind(node);

    vi.spyOn(node, 'send').mockImplementation(async (method, params) =>
      method === 'eth_getBlockByNumber' ? { ...block, baseFeePerGas: undefined } : rpc(method, params));

    return node;
  }

  type Cancelled = { result?: Awaited<ReturnType<typeof cancelEvmInDoubtSend>>; error?: unknown };

  /** What `work` gives, with the nodes' batching and timeouts run on the fake clock. */
  async function settle<T>(work: Promise<T>): Promise<{ value?: T; error?: unknown }> {
    let settled = false;
    const outcome = work.then((value) => ({ value }), (error: unknown) => ({ error }));

    void outcome.then(() => (settled = true));
    for (let waited = 0; !settled && waited < 120_000; waited += 250) await vi.advanceTimersByTimeAsync(250);

    return outcome;
  }

  /** Cancels through `node` within `approvedMaxFee`, with the transfer module given (a restarted one, say). */
  async function cancel(node: FakeNode, approvedMaxFee = '1', module = { cancelEvmInDoubtSend }) {
    background(node);
    const acquireKey = vi.fn(() => sender.privateKey);
    const { value, error } = await settle(module.cancelEvmInDoubtSend({
      api: node, networkKey: 'Ethereum', owner: sender.address.toLowerCase(), chainId: 1n, acquireKey, approvedMaxFee, report: () => NOTHING_TO_TELL,
    }));

    return { result: value, error, acquireKey } as Cancelled & { acquireKey: typeof acquireKey };
  }

  /** The signed cancel: nothing to the account itself, at the first send's nonce, with 21000 gas unless given. */
  function expectCancel(tx: Transaction, nonce = 7, gasLimit = 21_000n) {
    expect(tx.from).toBe(sender.address);
    expect(tx.to).toBe(sender.address);
    expect(tx.value).toBe(0n);
    expect(tx.data).toBe('0x');
    expect(tx.gasLimit).toBe(gasLimit);
    expect(tx.nonce).toBe(nonce);
    expect(tx.chainId).toBe(1n);
  }

  it('signs a self-send at the earlier nonce, each fee 10% above the earlier transaction the node still has', async () => {
    const first = await stuckFirst();
    const node = new FakeNode(new Set([first.hash!]));
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const { result, acquireKey } = await cancel(node);
    const cancelTx = chain.broadcasts[1];

    expect(acquireKey).toHaveBeenCalledOnce();
    expect(sign).toHaveBeenCalledOnce();
    expect(chain.broadcasts).toHaveLength(2);
    expectCancel(cancelTx);
    // The current estimate is the earlier transaction's fee again: the node takes only a 10% higher replacement.
    expect(cancelTx.maxFeePerGas).toBe(3_300_000_000n);
    expect(cancelTx.maxPriorityFeePerGas).toBe(1_100_000_000n);
    expect(cancelTx.maxFeePerGas! * 100n).toBeGreaterThanOrEqual(first.maxFeePerGas! * 110n);
    expect(cancelTx.maxPriorityFeePerGas! * 100n).toBeGreaterThanOrEqual(first.maxPriorityFeePerGas! * 110n);
    expect(result).toEqual({ accepted: true, transactionHash: cancelTx.hash });
    // Accepted is not settled: the first send may still be included instead, so the record keeps both.
    expect(journal()).toEqual([expect.objectContaining({ nonce: 7, hashes: [first.hash, cancelTx.hash], cancelHashes: [cancelTx.hash] })]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('rounds each 10% up', async () => {
    chain.fee = gwei + 1n;
    const first = await stuckFirst();

    chain.fee = gwei;
    const { result } = await cancel(new FakeNode(new Set([first.hash!])));
    const cancelTx = chain.broadcasts[1];

    expect(result?.accepted).toBe(true);
    // 110% of 3000000001 is 3300000001.1, and of 1000000001 is 1100000001.1.
    expect(cancelTx.maxFeePerGas).toBe(3_300_000_002n);
    expect(cancelTx.maxPriorityFeePerGas).toBe(1_100_000_002n);
  });

  it('bumps the gas price on a network without EIP-1559', async () => {
    const first = await stuckFirst(legacyNode(new Set(), { kind: 'http', pooled: false }));

    expect(first.type).toBe(0);
    expect(first.gasPrice).toBe(gwei);
    const { result } = await cancel(legacyNode(new Set([first.hash!])));
    const cancelTx = chain.broadcasts[1];

    expectCancel(cancelTx);
    expect(cancelTx.type).toBe(0);
    expect(cancelTx.gasPrice).toBe(1_100_000_000n);
    expect(result).toEqual({ accepted: true, transactionHash: cancelTx.hash });

    // Neither is known to this node: the current gas price.
    const again = await cancel(legacyNode(new Set()));
    expect(chain.broadcasts[2].gasPrice).toBe(gwei);
    expect(again.result).toEqual({ accepted: true, transactionHash: chain.broadcasts[2].hash });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash, cancelTx.hash, chain.broadcasts[2].hash] })]);
  });

  it('keeps a current estimate that is higher than the 10% bump', async () => {
    const first = await stuckFirst();

    // The base fee is still 1 gwei; the tip is now 1.5 gwei: the cap estimate 3.5 gwei is above 3.3.
    chain.fee = 1_500_000_000n;
    const { result } = await cancel(new FakeNode(new Set([first.hash!])));
    const cancelTx = chain.broadcasts[1];

    expect(result?.accepted).toBe(true);
    expect(cancelTx.maxFeePerGas).toBe(3_500_000_000n);
    expect(cancelTx.maxPriorityFeePerGas).toBe(1_500_000_000n);
  });

  it.each([
    ['the same fees as the earlier one', 1_000_000_000n, 3n * gwei, gwei],
    ['a higher current estimate', 2_000_000_000n, 4n * gwei, 2n * gwei],
  ])('pays the current estimate when the node knows no earlier transaction: %s', async (_name, fee, maxFee, tip) => {
    const first = await stuckFirst();

    chain.fee = fee;
    const node = new FakeNode(new Set());
    const { result } = await cancel(node);
    const cancelTx = chain.broadcasts[1];

    expect(node.lookups).toBeGreaterThan(0);
    expectCancel(cancelTx);
    expect([cancelTx.maxFeePerGas, cancelTx.maxPriorityFeePerGas]).toEqual([maxFee, tip]);
    expect(result).toEqual({ accepted: true, transactionHash: cancelTx.hash });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash, cancelTx.hash], cancelHashes: [cancelTx.hash] })]);
  });

  it('gives the cancel the gas a rollup needs, 20% above the node\'s estimate, within the approved fee', async () => {
    const first = await stuckFirst();
    const node = new FakeNode(new Set([first.hash!]));

    // Arbitrum counts the L1 data of a transfer in its gas: a cancel with 21000 would be refused.
    chain.gas = 400_001n;
    background(node);
    // 480002 gas at 3.3 gwei.
    expect(await settle(quoteEvmCancel({ api: node, networkKey: 'Ethereum', owner: sender.address, chainId: 1n })))
      .toEqual({ value: 480_002n * 3_300_000_000n });
    expect((await cancel(node, '0.0015840065')).error).toHaveProperty('message', 'transfer_fee_changed');
    expect(chain.broadcasts).toHaveLength(1);

    const { result } = await cancel(node, '0.0015840066');
    const cancelTx = chain.broadcasts[1];

    expectCancel(cancelTx, 7, 480_002n);
    expect(result).toEqual({ accepted: true, transactionHash: cancelTx.hash });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash, cancelTx.hash], cancelHashes: [cancelTx.hash] })]);
  });

  it('signs no cancel when the node cannot estimate its gas', async () => {
    const first = await stuckFirst();
    const node = new FakeNode(new Set([first.hash!]));
    const rpc = node.send.bind(node);

    vi.spyOn(node, 'send').mockImplementation(async (method, params) => {
      if (method === 'eth_estimateGas') throw makeError('synthetic lookup detail', 'SERVER_ERROR');
      return rpc(method, params);
    });
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const { error, acquireKey } = await cancel(node);

    expect(error).toBeDefined();
    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash] })]);
  });

  it('quotes the most the cancel pays, and refuses before opening a key when that is above the approved fee', async () => {
    const first = await stuckFirst();
    const node = new FakeNode(new Set([first.hash!]));

    background(node);
    // 21000 gas at 3.3 gwei.
    expect(await settle(quoteEvmCancel({ api: node, networkKey: 'Ethereum', owner: sender.address, chainId: 1n })))
      .toEqual({ value: 69_300n * gwei });
    expect(chain.broadcasts).toHaveLength(1);

    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const { error, acquireKey } = await cancel(node, '0.0000692999');

    expect(error).toHaveProperty('message', 'transfer_fee_changed');
    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash] })]);
    expect(journal()[0]).not.toHaveProperty('cancelHashes');

    const approved = await cancel(node, '0.0000693');
    expect(approved.result?.accepted).toBe(true);
  });

  it.each([null, '', '1e-3', '-1', '0.0000000000000000001'])('requires an approved fee in the native coin (%j)', async (fee) => {
    await stuckFirst();
    const { error, acquireKey } = await cancel(new FakeNode(new Set()), fee as unknown as string);

    expect(error).toHaveProperty('message', 'transfer_fee_approval_required');
    expect(acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('refuses without a record of the account on the chain, and signs nothing', async () => {
    const node = new FakeNode(new Set());
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const none = await cancel(node);

    expect(none.error).toHaveProperty('message', 'evm_no_previous_send');
    expect(none.acquireKey).not.toHaveBeenCalled();

    // A record of the account on another chain is not one to cancel here, and a node of another chain settles nothing.
    await stuckFirst();
    const goerli = new FakeNode(new Set());
    vi.spyOn(goerli, 'getNetwork').mockResolvedValue(Network.from(5n));
    for (const [api, chainId, message] of [[goerli, 5n, 'evm_no_previous_send'], [goerli, 1n, 'transfer_failed']] as const) {
      background(api);
      chain.latest = 9;
      const elsewhere = await settle(cancelEvmInDoubtSend({
        api, networkKey: 'Ethereum', owner: sender.address, chainId, acquireKey: () => sender.privateKey, approvedMaxFee: '1',
      }));

      expect(elsewhere.error).toHaveProperty('message', message);
    }
    expect(journal()).toHaveLength(1);
    expect(sign).toHaveBeenCalledOnce();
    expect(chain.broadcasts).toHaveLength(1);
  });

  it.each([
    ['its nonce is used, and nothing shows by what', { receipt: undefined, latest: 8 }, 'evm_previous_send_unverified'],
    ['it failed on chain', { receipt: '0x0', latest: 8 }, 'evm_no_previous_send'],
    ['it went through', { receipt: '0x1', latest: 8 }, 'evm_previous_send_confirmed'],
  ])('signs no cancel once the earlier send is settled: %s', async (_name, { receipt, latest }, message) => {
    const first = await stuckFirst();

    if (receipt) chain.receipts.set(first.hash!, receipt);
    chain.latest = latest;
    const { error, acquireKey } = await cancel(new FakeNode(new Set()));

    expect(error).toHaveProperty('message', message);
    if (message !== 'evm_no_previous_send') expect(error).toHaveProperty('transactionHash', first.hash);
    expect(acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
    expect(journal()).toEqual([]);
  });

  it.each(['nonce', 'receipt'] as const)('signs nothing and keeps the record when the %s lookup fails', async (fail) => {
    const first = await stuckFirst();

    chain.fail = fail;
    const { error, acquireKey } = await cancel(new FakeNode(new Set()));

    expect(EvmPreviousSendError.is(error)).toBe(true);
    expect(error).toHaveProperty('code', 'evm_previous_send_pending');
    expect(acquireKey).not.toHaveBeenCalled();
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash] })]);
  });

  it('signs nothing when the node cannot say what the earlier transaction pays', async () => {
    const first = await stuckFirst();
    const node = new FakeNode(new Set([first.hash!]));
    const rpc = node.send.bind(node);

    vi.spyOn(node, 'send').mockImplementation(async (method, params) =>
      method === 'eth_getTransactionByHash' ? { hash: (params as string[])[0], nonce: '0x7' } : rpc(method, params));
    const { error, acquireKey } = await cancel(node);

    expect(error).toHaveProperty('code', 'evm_previous_send_pending');
    expect(acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('cannot run beside a send of the account on the chain', async () => {
    await stuckFirst();
    // A send of the same transfer, pinned to nonce 7, whose node never answers.
    const node = new FakeNode(new Set(), { kind: 'silent', pooled: false });

    background(node);
    let settled = false;
    const sending = startSend(vi.fn(), () => sender.privateKey).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(1_000);
    const { error, acquireKey } = await cancel(node);
    while (!settled) await vi.advanceTimersByTimeAsync(1_000);
    await sending;

    expect(error).toHaveProperty('message', 'evm_previous_send_pending');
    expect(acquireKey).not.toHaveBeenCalled();
    expect(chain.broadcasts.filter(({ to }) => to === sender.address)).toEqual([]);
  });

  it('reports the cancel once when it is included, refusing that send, and then sends', async () => {
    const first = await stuckFirst();
    const { result } = await cancel(new FakeNode(new Set([first.hash!])));
    const cancelTx = chain.broadcasts[1];

    expect(result?.accepted).toBe(true);
    // Until the network settles nonce 7, nothing is signed: not even the same transfer, which the user cancelled.
    background(new FakeNode(new Set()));
    for (const amount of ['0.01', '0.02']) {
      const held = await attempt(amount);

      expect(held.acquireKey).not.toHaveBeenCalled();
      expect(held.response).toStrictEqual({ status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }] });
      expect(getTransactionFailurePresentation(held.response)).toEqual({ key: 'assets.evmPreviousSendPending' });
    }
    expect(chain.broadcasts).toHaveLength(2);

    // The cancel is included.
    chain.receipts.set(cancelTx.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;
    const stopped = await attempt('0.02');

    expect(stopped.acquireKey).not.toHaveBeenCalled();
    expect(stopped.response).toStrictEqual({
      status: false, transactionHash: cancelTx.hash, errors: [{ code: 'transferError', message: 'evm_previous_send_cancelled' }],
    });
    expect(getTransactionOutcome(stopped.response)).toBe('failed');
    expect(getTransactionFailurePresentation(stopped.response)).toEqual({ key: 'assets.evmPreviousSendCancelled' });
    expect(journal()).toEqual([]);

    const { response } = await attempt('0.02');

    expect(response).toEqual({ status: true });
    expect(chain.broadcasts).toHaveLength(3);
    expect(chain.broadcasts[2].nonce).toBe(8);
    expect(chain.broadcasts[2].value).toBe(20_000_000_000_000_000n);
  });

  it('reports the earlier send as gone through when it is included instead of the cancel', async () => {
    const first = await stuckFirst();
    const { result } = await cancel(new FakeNode(new Set([first.hash!])));

    expect(result?.accepted).toBe(true);
    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;
    // The same transfer as the earlier one: the user cancelled it, so it is reported, not taken as this send.
    const stopped = await attempt();

    expect(stopped.acquireKey).not.toHaveBeenCalled();
    expect(stopped.response).toStrictEqual({
      status: false, transactionHash: first.hash, errors: [{ code: 'transferError', message: 'evm_previous_send_confirmed' }],
    });
    expect(getTransactionFailurePresentation(stopped.response)).toEqual({ key: 'assets.evmPreviousSendConfirmed' });
    expect(journal()).toEqual([]);
    expect((await attempt()).response).toEqual({ status: true });
    expect(chain.broadcasts[2].nonce).toBe(8);
  });

  it.each([
    ['a quote', quoteEvmCancel],
    ['a cancel', cancelEvmInDoubtSend],
  ])('keeps the record of an earlier send that went through when the page that asked for %s is gone', async (_name, ask) => {
    const first = await stuckFirst();

    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    const node = new FakeNode(new Set());
    background(node);
    const asked = (report: () => typeof NOTHING_TO_TELL | undefined) => settle<unknown>(ask({
      api: node, networkKey: 'Ethereum', owner: sender.address, chainId: 1n, acquireKey: () => sender.privateKey, approvedMaxFee: '1', report,
    }));

    expect((await asked(() => undefined)).error).toMatchObject({ code: 'evm_previous_send_confirmed', transactionHash: first.hash });
    expect(journal()).toHaveLength(1);
    expect((await asked(() => NOTHING_TO_TELL)).error).toMatchObject({ code: 'evm_previous_send_confirmed', transactionHash: first.hash });
    expect(journal()).toEqual([]);
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('keeps both hashes when the cancel’s own outcome is unknown, and cancels again with the same nonce', async () => {
    const first = await stuckFirst();
    const unknown = await cancel(new FakeNode(new Set(), { kind: 'http', pooled: false }));
    const cancelTx = chain.broadcasts[1];

    expectCancel(cancelTx);
    expect(unknown.result).toEqual({ accepted: false, transactionHash: cancelTx.hash });
    expect(journal()).toEqual([expect.objectContaining({ nonce: 7, hashes: [first.hash, cancelTx.hash], cancelHashes: [cancelTx.hash] })]);

    // Signed again unchanged, it is the same transaction: the record does not grow.
    const again = await cancel(new FakeNode(new Set()));
    expect(again.result).toEqual({ accepted: true, transactionHash: cancelTx.hash });
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash, cancelTx.hash], cancelHashes: [cancelTx.hash] })]);

    // A node that has both prices the next cancel above both.
    chain.fee = 1_000_000_000n;
    const third = await cancel(new FakeNode(new Set([first.hash!, cancelTx.hash!])));
    const replacement = chain.broadcasts[3];

    expectCancel(replacement);
    expect(replacement.maxFeePerGas).toBe(3_300_000_000n);
    expect(third.result).toEqual({ accepted: true, transactionHash: replacement.hash });
    expect(journal()).toEqual([expect.objectContaining({
      hashes: [first.hash, cancelTx.hash, replacement.hash], cancelHashes: [cancelTx.hash, replacement.hash],
    })]);

    // Either cancel being included settles the send.
    chain.receipts.set(cancelTx.hash!, '0x1');
    chain.latest = 8;
    expect((await attempt('0.02')).response).toMatchObject({ errors: [{ message: 'evm_previous_send_cancelled' }] });
    expect(journal()).toEqual([]);
  });

  it('remembers a cancel the node refuses, which can be included all the same, and still sends the earlier transfer again', async () => {
    const first = await stuckFirst();
    const { error } = await cancel(new FakeNode(new Set(), {
      kind: 'error', pooled: false, error: { code: -32000, message: 'replacement transaction underpriced' },
    }));

    expect(error).toBeDefined();
    expect(chain.broadcasts).toHaveLength(2);
    const refused = chain.broadcasts[1].hash!;
    const kept = [expect.objectContaining({ hashes: [first.hash, refused], cancelHashes: [refused], refusedHashes: [refused] })];
    expect(journal()).toEqual(kept);
    expect(console.warn).not.toHaveBeenCalled();

    // Another transfer still waits; the same one is sent again with the earlier nonce.
    background(new FakeNode(new Set()));
    expect((await attempt('0.02')).response).toMatchObject({ errors: [{ message: 'evm_previous_send_pending' }] });
    expect(journal()).toEqual(kept);
    chain.receipts.set(refused, '0x1');
    chain.latest = 8;
    expect((await attempt('0.02')).response).toMatchObject({ transactionHash: refused, errors: [{ message: 'evm_previous_send_cancelled' }] });
    expect(chain.broadcasts).toHaveLength(2);
    expect(journal()).toEqual([]);
  });

  it('sends the earlier transfer again, with its nonce, after a cancel that the node refused', async () => {
    const first = await stuckFirst();

    await cancel(new FakeNode(new Set(), {
      kind: 'error', pooled: false, error: { code: -32000, message: 'replacement transaction underpriced' },
    }));
    background(new FakeNode(new Set()));
    expect((await attempt()).response).toEqual({ status: true });
    expect(chain.broadcasts[2].nonce).toBe(first.nonce);
    expect(journal()).toEqual([]);
  });

  it('cancels a send recorded before a background restart, and settles it after another', async () => {
    const first = await stuckFirst();

    // A replacement worker: fresh modules, stores and locks. Only wallet storage remains.
    vi.resetModules();
    const restarted = await import('@extension-base/api/evm/transfer');
    const { result } = await cancel(new FakeNode(new Set()), '1', restarted);
    const cancelTx = chain.broadcasts[1];

    expectCancel(cancelTx);
    expect(result?.accepted).toBe(true);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash, cancelTx.hash], cancelHashes: [cancelTx.hash] })]);

    chain.receipts.set(cancelTx.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;
    vi.resetModules();
    const again = await import('@extension-base/api/evm/transfer');
    const callbacks = [vi.fn(() => NOTHING_TO_TELL), vi.fn(() => NOTHING_TO_TELL)];

    for (const callback of callbacks) {
      const sending = again.makeEVMTransfer({
        from: sender.address, to: recipient, networkKey: 'Ethereum', approvedChainId: 1n, amount: '0.02',
        acquireKey: () => sender.privateKey, balance: { isUtility: true, id: 'ETH' } as never, callback, approvedMaxFee: '1',
      }, fixture.state as unknown as State);
      await vi.advanceTimersByTimeAsync(1_000);
      await sending;
    }

    expect(callbacks[0]).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: false, errors: [expect.objectContaining({ message: 'evm_previous_send_cancelled' })],
    }));
    expect(callbacks[1]).toHaveBeenCalledExactlyOnceWith({ status: true });
    expect(chain.broadcasts[2].nonce).toBe(8);
  });
});
