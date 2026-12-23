import { NOTHING_TO_TELL, type Shown } from '@extension-base/utils/onceShown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUBSTRATE_SEND_TIMEOUT_MS, sendExtrinsic } from '@extension-base/api/substrate/shared/sendExtrinsic';
import { signAndSendExtrinsic } from '@extension-base/api/substrate/shared/signAndSendExtrinsic';
import { signExtrinsic } from '@extension-base/api/substrate/shared/signExtrinsic';
import { makeTransfer } from '@extension-base/api/substrate/transfer';
import { BasicTxErrorCode, TransferErrorCode, type BasicTxResponse } from '@extension-base/background/types/types';
import { assertSubstrateSendAvailable, sendsInDoubtLedger } from '@extension-base/api/substrate/shared/sendsInDoubt';
import type State from '@extension-base/background/handlers/State';
import { getTransactionOutcome, getUnknownTransactionHash } from '@/helpers/transactionFailure';
import {
  CrossChainPreviousSendUnresolvedError,
  CrossChainSendLedger,
  crossChainSendRecordKey,
  type CrossChainSendRecord,
  type CrossChainSendRecords,
} from '@/cross-chain/sendLedger';

const storage = vi.hoisted(() => ({ items: {} as Record<string, unknown> }));

vi.mock('@extension-base/api/substrate/shared/signExtrinsic', () => ({ signExtrinsic: vi.fn(async () => undefined) }));
// Wallet storage, which outlives a restart of the background worker.
vi.mock('@extension-base/stores/Storage', () => ({
  storage: {
    get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => key in storage.items).map((key) => [key, storage.items[key]])),
    set: async (value: Record<string, unknown>) => {
      storage.items = { ...storage.items, ...structuredClone(value) };
    },
  },
}));

const HASH = 'cd'.repeat(32);

type StatusType = 'Ready' | 'Broadcast' | 'InBlock' | 'Finalized' | 'Dropped' | 'Invalid' | 'Usurped';

const status = (type: StatusType) => ({
  type,
  isBroadcast: type === 'Broadcast',
  isInBlock: type === 'InBlock',
  isFinalized: type === 'Finalized',
  isDropped: type === 'Dropped',
  isInvalid: type === 'Invalid',
  isUsurped: type === 'Usurped',
});

/** A signed extrinsic whose node pushes statuses on demand, or refuses the submission. */
function fakeExtrinsic(rejectWith?: unknown) {
  const unsubscribe = vi.fn();
  let push: ((result: unknown) => void) | undefined;
  const extrinsic = {
    hash: { toHex: () => `0x${HASH.toUpperCase()}` },
    // Signed with nonce 7 and mortal for 64 blocks.
    nonce: { toNumber: () => 7 },
    era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 }, death: (block: number) => Math.floor((block - 40) / 64) * 64 + 104 } },
    registry: { findMetaError: vi.fn(() => ({ section: 'balances', name: 'InsufficientBalance' })) },
    send: vi.fn(async (callback: (result: unknown) => void) => {
      if (rejectWith !== undefined) throw rejectWith;
      push = callback;

      return unsubscribe;
    }),
  };

  return { extrinsic, unsubscribe, push: (result: unknown) => push?.(result) };
}

function startSend(extrinsic: unknown) {
  const callback = vi.fn();
  const sending = sendExtrinsic({ extrinsic: extrinsic as never, callback, txState: {}, apiProps: {} as never });

  return { callback, sending };
}

const response = (callback: ReturnType<typeof vi.fn>) => callback.mock.calls[0]?.[0] as BasicTxResponse;

describe('Substrate send outcome', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const success = [{ event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } }];

  it('answers success only once a finalized block reports the extrinsic succeeded, not when it is broadcast or in a block', async () => {
    vi.useFakeTimers();
    const { extrinsic, push, unsubscribe } = fakeExtrinsic();
    const { callback, sending } = startSend(extrinsic);

    await vi.advanceTimersByTimeAsync(0);
    push({ status: status('Ready') });
    push({ status: status('Broadcast') });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callback).not.toHaveBeenCalled();

    // An including block can still be retracted.
    push({ status: status('InBlock'), events: success });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(callback).not.toHaveBeenCalled();

    push({ status: status('Finalized'), events: success });
    await sending;

    expect(callback).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith({ status: true });
    expect(getTransactionOutcome(response(callback))).toBe('success');
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it.each([[[]], [undefined], [[{ event: { section: 'balances', method: 'Transfer', data: [] } }]]])(
    'answers unknown with the hash for a finalized block without the success event (%j)',
    async (events) => {
      vi.useFakeTimers();
      const { extrinsic, push } = fakeExtrinsic();
      const { callback, sending } = startSend(extrinsic);

      await vi.advanceTimersByTimeAsync(0);
      push({ status: status('Finalized'), events });
      await sending;

      expect(callback).toHaveBeenCalledOnce();
      expect(response(callback)).toMatchObject({ status: false, outcome: 'unknown', transactionHash: HASH });
      expect(getTransactionOutcome(response(callback))).toBe('unconfirmed');
    }
  );

  it.each([
    // 0.5 DOT to an empty account, or 0.5 USDT on Asset Hub below its minimum balance.
    ['a token error', { isModule: false, toString: () => '{"token":"BelowMinimum"}' }, '{"token":"BelowMinimum"}'],
    ['a module error', { isModule: true, asModule: { index: 10, error: 2 }, toString: () => '{}' }, 'balances.InsufficientBalance'],
  ])('reports a dispatch failure in the block (%s) as failed, not done', async (_name, dispatchError, message) => {
    vi.useFakeTimers();
    const { extrinsic, push } = fakeExtrinsic();
    const { callback, sending } = startSend(extrinsic);

    await vi.advanceTimersByTimeAsync(0);
    push({ status: status('Broadcast') });
    push({
      status: status('Finalized'),
      dispatchError,
      events: [{ event: { section: 'system', method: 'ExtrinsicFailed', data: [] } }],
    });
    await sending;

    expect(callback).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith({ status: false, errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message }] });
    expect(getTransactionOutcome(response(callback))).toBe('failed');
  });

  it('answers unknown with the hash when no block arrives within the bound', async () => {
    vi.useFakeTimers();
    const { extrinsic, push, unsubscribe } = fakeExtrinsic();
    const { callback, sending } = startSend(extrinsic);

    await vi.advanceTimersByTimeAsync(0);
    push({ status: status('Ready') });
    push({ status: status('Broadcast') });
    await vi.advanceTimersByTimeAsync(SUBSTRATE_SEND_TIMEOUT_MS - 1);
    expect(callback).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await sending;

    expect(callback).toHaveBeenCalledOnce();
    expect(response(callback)).toMatchObject({ status: false, outcome: 'unknown', transactionHash: HASH });
    expect(response(callback).errors).toEqual([{ code: TransferErrorCode.TRANSFER_ERROR, message: expect.any(String) }]);
    // The popup then says the transfer may already have been sent, with this hash.
    expect(getUnknownTransactionHash(response(callback))).toBe(HASH);
    expect(getTransactionOutcome(response(callback))).toBe('unconfirmed');
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(SUBSTRATE_SEND_TIMEOUT_MS).toBe(120_000);
  });

  it.each(['Invalid', 'Dropped', 'Usurped'] as const)(
    'answers unknown with the hash when the pool reports %s after taking it',
    async (type) => {
      vi.useFakeTimers();
      const { extrinsic, push } = fakeExtrinsic();
      const { callback, sending } = startSend(extrinsic);

      await vi.advanceTimersByTimeAsync(0);
      push({ status: status('Broadcast') });
      push({ status: status(type) });
      await sending;

      expect(callback).toHaveBeenCalledOnce();
      expect(getUnknownTransactionHash(response(callback))).toBe(HASH);
    }
  );

  it('answers unknown with the hash when the connection fails during the submission', async () => {
    const { extrinsic } = fakeExtrinsic(new Error('disconnected from wss://node: 1006:: Abnormal Closure'));
    const { callback, sending } = startSend(extrinsic);

    await sending;

    expect(callback).toHaveBeenCalledOnce();
    expect(getUnknownTransactionHash(response(callback))).toBe(HASH);
  });

  it('still reports an explicit refusal at submission as a failure the caller explains', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const message = '1010: Invalid Transaction: Inability to pay some fees , e.g. account balance too low';
    const { extrinsic } = fakeExtrinsic(Object.assign(new Error(message), { code: 1010 }));
    const callback = vi.fn();
    const { api } = node();
    const { ledger, stored } = memoryLedger();

    await signAndSendExtrinsic(
      {
        address: ALICE,
        apiProps: { api } as never,
        callback,
        chainId: POLKADOT,
        extrinsic: extrinsic as never,
        isMobile: false,
      },
      wallet(),
      ledger
    );

    expect(callback).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith({ status: false, errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message }] });
    // Nothing was sent, so nothing holds back the next send.
    expect(stored()).toEqual({});
  });
});

// Alice's and Bob's accounts in the generic format, and Alice's in Polkadot's.
const ALICE = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const ALICE_POLKADOT = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5';
const BOB = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
const POLKADOT = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const KUSAMA = 'b0a8d493285c2df73290dfb7e61f870f17b41801197a149ca93654499ea3dafe';
const RECORD_KEY = crossChainSendRecordKey(ALICE, `substrate:${POLKADOT}`);

const wallet = () => ({ keyringService: { isResetting: false, walletResetRevision: 0 } }) as unknown as State;

function memoryLedger() {
  let stored: CrossChainSendRecords | undefined;
  const store = {
    load: vi.fn(async () => stored),
    save: vi.fn(async (records: CrossChainSendRecords) => {
      stored = structuredClone(records);
    }),
  };

  return { ledger: new CrossChainSendLedger(store), store, stored: () => stored ?? {} };
}

/** A node at block `head` that reports the account nonce `nonce`, or fails every read. */
function node({ head = 1_000, nonce = 7 } = {}) {
  const chain = { head, nonce, fail: false };
  const read = <T>(value: () => T) => async () => {
    if (chain.fail) throw new Error('No response received from RPC endpoint in 60s');

    return value();
  };
  const api = {
    rpc: { chain: { getFinalizedHead: read(() => '0xf1'), getHeader: vi.fn(read(() => ({ number: { toNumber: () => chain.head } }))) } },
    query: { system: { account: Object.assign(
      vi.fn(read(() => ({ nonce: { toNumber: () => chain.nonce } }))), { at: read(() => ({ nonce: { toNumber: () => chain.nonce } })) }
    ) } },
  };

  return { chain, api };
}

/** A signed transfer the node answers as `answer`: lost on the way (unknown) or finalized with success. */
function transfer(answer: 'lost' | 'finalized') {
  const { extrinsic } = fakeExtrinsic(answer === 'lost' ? new Error('disconnected from wss://node: 1006:: Abnormal Closure') : undefined);
  if (answer === 'finalized') {
    extrinsic.send.mockImplementation(async (callback: (result: unknown) => void) => {
      callback({ status: status('Finalized'), events: [{ event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } }] });

      return vi.fn();
    });
  }

  return extrinsic;
}

describe('a Substrate send whose outcome is unknown holds back the next send from that account on that network', () => {
  let chain: ReturnType<typeof node>;
  let ledger: ReturnType<typeof memoryLedger>;

  beforeEach(() => {
    vi.mocked(signExtrinsic).mockClear();
    chain = node();
    ledger = memoryLedger();
  });

  const send = (
    extrinsic: unknown,
    { address = ALICE, chainId = POLKADOT, sendsInDoubt = ledger.ledger, callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL) } = {}
  ) =>
    signAndSendExtrinsic(
      {
        address,
        apiProps: { api: chain.api } as never,
        callback,
        chainId,
        extrinsic: extrinsic as never,
        isMobile: false,
      },
      wallet(),
      sendsInDoubt
    ).then(() => callback.mock.calls[0]?.[0] as BasicTxResponse | undefined);

  async function lostSend() {
    const recordedBeforeReport = vi.fn((_response: BasicTxResponse) => ledger.stored()[RECORD_KEY]);
    const response = await send(transfer('lost'), { callback: vi.fn((response) => { recordedBeforeReport(response); return NOTHING_TO_TELL; }) });

    // The Send screen keeps showing the hash, and the record was written before it was told.
    expect(getUnknownTransactionHash(response)).toBe(HASH);
    expect(recordedBeforeReport).toHaveReturnedWith(expect.objectContaining({ hash: HASH }));
    expect(ledger.stored()[RECORD_KEY]).toEqual({
      address: ALICE,
      routeId: `substrate:${POLKADOT}`,
      originNet: POLKADOT,
      nonce: 7,
      hash: HASH,
      expiresAtBlock: 1_064,
      recordedAt: expect.any(Number),
    });
    vi.mocked(signExtrinsic).mockClear();
  }

  it('refuses a retry while the first send may still be included, and signs nothing', async () => {
    await lostSend();
    const retry = transfer('finalized');

    const refused = send(retry);
    await expect(refused).rejects.toBeInstanceOf(CrossChainPreviousSendUnresolvedError);
    await expect(refused).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: HASH });
    expect(signExtrinsic).not.toHaveBeenCalled();
    expect(retry.send).not.toHaveBeenCalled();
    expect(ledger.stored()[RECORD_KEY]).toMatchObject({ hash: HASH });

    // The same account written with another network's prefix is the same account.
    await expect(send(retry, { address: ALICE_POLKADOT })).rejects.toMatchObject({ transactionHash: HASH });
    expect(signExtrinsic).not.toHaveBeenCalled();
  });

  it('reports a first send whose nonce was used once, with its hash, then lets the next send go', async () => {
    await lostSend();
    chain.chain.nonce = 8;

    const retry = transfer('finalized');
    await expect(send(retry)).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: HASH });
    expect(signExtrinsic).not.toHaveBeenCalled();
    expect(ledger.stored()).toEqual({});

    await expect(send(retry)).resolves.toEqual({ status: true });
    expect(signExtrinsic).toHaveBeenCalledOnce();
    expect(retry.send).toHaveBeenCalledOnce();
    // A settled send leaves no record behind.
    expect(ledger.stored()).toEqual({});
  });

  it('lets the next send go once the first send expired without using its nonce', async () => {
    await lostSend();
    const retry = transfer('finalized');

    chain.chain.head = 1_063;
    await expect(send(retry)).rejects.toMatchObject({ transactionHash: HASH });
    expect(signExtrinsic).not.toHaveBeenCalled();

    chain.chain.head = 1_064;
    await expect(send(retry)).resolves.toEqual({ status: true });
    expect(signExtrinsic).toHaveBeenCalledOnce();
    expect(ledger.stored()).toEqual({});
  });

  it('refuses and keeps the record while the chain cannot be read', async () => {
    await lostSend();
    chain.chain.fail = true;
    chain.chain.nonce = 8;
    chain.chain.head = 2_000;

    await expect(send(transfer('finalized'))).rejects.toMatchObject({
      message: 'substrate_previous_send_unresolved',
      transactionHash: HASH,
    });
    expect(signExtrinsic).not.toHaveBeenCalled();
    expect(ledger.stored()[RECORD_KEY]).toMatchObject({ hash: HASH, nonce: 7 });
  });

  it('still refuses the retry after the background restarts', async () => {
    await lostSend();
    const restarted = new CrossChainSendLedger(ledger.store);

    await expect(send(transfer('finalized'), { sendsInDoubt: restarted })).rejects.toMatchObject({ transactionHash: HASH });
    expect(signExtrinsic).not.toHaveBeenCalled();
  });

  it('does not hold back another account, or the same account on another network', async () => {
    await lostSend();

    await expect(send(transfer('finalized'), { address: BOB })).resolves.toEqual({ status: true });
    await expect(send(transfer('finalized'), { chainId: KUSAMA })).resolves.toEqual({ status: true });
    expect(signExtrinsic).toHaveBeenCalledTimes(2);

    // Neither settled send cleared a record it did not write.
    expect(ledger.stored()).toEqual({ [RECORD_KEY]: expect.objectContaining({ hash: HASH }) });
    await expect(send(transfer('finalized'))).rejects.toMatchObject({ transactionHash: HASH });
  });

  it('runs one send at a time from an account on a network, whatever encoding the account is written in', async () => {
    const first = transfer('finalized');
    let answer: () => void = () => undefined;
    first.send.mockImplementation(async (callback: (result: unknown) => void) => {
      answer = () => callback({ status: status('Finalized'), events: [{ event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } }] });

      return vi.fn();
    });

    const sending = send(first);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalledOnce());
    await expect(send(transfer('finalized'), { address: ALICE_POLKADOT })).rejects.toThrow('substrate_send_in_progress');
    expect(signExtrinsic).toHaveBeenCalledOnce();
    // Another network counts its own nonces: a send there does not wait.
    await expect(send(transfer('finalized'), { chainId: KUSAMA })).resolves.toEqual({ status: true });

    answer();
    await expect(sending).resolves.toEqual({ status: true });
    await expect(send(transfer('finalized'), { address: ALICE_POLKADOT })).resolves.toEqual({ status: true });
  });

  it('does not send a transfer whose expiry cannot be recorded', async () => {
    chain.api.rpc.chain.getHeader.mockRejectedValue(new Error('WebSocket is not connected'));
    const extrinsic = transfer('finalized');

    await expect(send(extrinsic)).rejects.toThrow('substrate_send_record_unavailable');
    expect(chain.api.rpc.chain.getHeader).toHaveBeenCalledTimes(2);
    expect(extrinsic.send).not.toHaveBeenCalled();
    expect(ledger.store.save).not.toHaveBeenCalled();
  });
});

describe('the Substrate transfer route', () => {
  beforeEach(() => {
    storage.items = {};
    vi.mocked(signExtrinsic).mockClear();
  });

  /** Polkadot, whose node answers each transfer as `answers` says, in turn. */
  function polkadot(answers: ('lost' | 'finalized')[]) {
    const { chain, api } = node();
    const extrinsics = answers.map((answer) => Object.assign(transfer(answer), { paymentInfo: async () => ({ partialFee: '1000000' }) }));
    const transferAllowDeath = vi.fn(() => extrinsics[transferAllowDeath.mock.calls.length - 1]);
    const state = {
      keyringService: { isResetting: false, walletResetRevision: 0, walletAuthenticationRevision: 0, getSubstrateAddress: (address: string) => address },
      balanceService: { getTokenBalance: () => ({ balances: [{ name: 'Polkadot', id: 'dot', precision: 10, type: 'normal' }] }) },
      networkService: {
        assetsMap: [{ id: 'dot', symbol: 'DOT', type: 'normal' }],
        networksGithub: [{ name: 'Polkadot', assets: [{ precision: 10 }] }],
        getNetworkJson: () => ({ name: 'Polkadot', chainId: POLKADOT }),
      },
      getSubstrateApiMap: { polkadot: { api: { ...api, isReady: Promise.resolve(), tx: { balances: { transferAllowDeath } } } } },
    } as unknown as State;

    return { api, chain, extrinsics, state };
  }

  const sendOneDot = (state: State, callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL)) =>
    makeTransfer({
      amount: '1', approvedMaxFee: '0.001', assetId: 'dot', callback, from: ALICE,
      isMobile: false, networkKey: 'Polkadot', state, to: BOB,
    }).then(() => callback.mock.calls[0]?.[0] as BasicTxResponse | undefined);

  it('refuses a second transfer while the first may still be included, and reports the first hash', async () => {
    const { chain, extrinsics, state } = polkadot(['lost', 'finalized', 'finalized']);

    expect(getUnknownTransactionHash(await sendOneDot(state))).toBe(HASH);
    // Kept in wallet storage, where a restarted background finds it.
    expect(storage.items.crossChainSendsInDoubt).toEqual({ [RECORD_KEY]: expect.objectContaining({ nonce: 7, hash: HASH }) });

    await expect(sendOneDot(state)).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: HASH });
    expect(signExtrinsic).toHaveBeenCalledOnce();
    expect(extrinsics[1].send).not.toHaveBeenCalled();

    chain.nonce = 8;
    await expect(sendOneDot(state)).rejects.toMatchObject({ transactionHash: HASH });
    expect(signExtrinsic).toHaveBeenCalledOnce();
    await expect(sendOneDot(state)).resolves.toEqual({ status: true });
    expect(signExtrinsic).toHaveBeenCalledTimes(2);
    expect(storage.items.crossChainSendsInDoubt).toEqual({});
  });

  it('reports an included transfer once when its page closed before the result, then sends', async () => {
    const { api, chain, state } = polkadot(['finalized', 'finalized', 'finalized', 'finalized']);
    const recorded = () => storage.items.crossChainSendsInDoubt;
    const kept = { [RECORD_KEY]: expect.objectContaining({ nonce: 7, hash: HASH }) };

    await sendOneDot(state, vi.fn((_response: BasicTxResponse): Shown => undefined));
    expect(recorded()).toEqual(kept);

    chain.nonce = 8;
    // What the form asks before it offers to send settles nothing: it has no way to tell anyone.
    await assertSubstrateSendAvailable(ALICE, POLKADOT, api, 'Polkadot');
    expect(recorded()).toEqual(kept);

    for (const open of [false, true]) {
      const callback = vi.fn(() => (open ? NOTHING_TO_TELL : undefined));

      expect(recorded()).toEqual(kept);
      await expect(sendOneDot(state, callback)).rejects.toMatchObject({ transactionHash: HASH });
      expect(callback).toHaveBeenCalledExactlyOnceWith({
        status: false, outcome: 'unknown', transactionHash: HASH,
        errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: 'substrate_previous_send_unresolved' }],
      });
    }
    expect(recorded()).toEqual({});
    expect(signExtrinsic).toHaveBeenCalledOnce();

    await expect(sendOneDot(state)).resolves.toEqual({ status: true });
    expect(signExtrinsic).toHaveBeenCalledTimes(2);
    expect(recorded()).toEqual({});
  });

  // A cross-chain send from Polkadot took Alice's next Polkadot nonce too, and is recorded under its route and the
  // network's name, as wallets since 4.2.0 write it. Retried as a direct transfer, both could be included.
  const XCM_ROUTE = 'reviewed-v1:wallet-xcm:polkadot:asset-hub:polkadot-dot';
  const XCM_HASH = 'ef'.repeat(32);
  const crossChainSend = (overrides: Partial<CrossChainSendRecord> = {}): CrossChainSendRecord => ({
    address: ALICE_POLKADOT, routeId: XCM_ROUTE, originNet: 'Polkadot', nonce: 7, hash: XCM_HASH,
    expiresAtBlock: 1_064, recordedAt: Date.now(), ...overrides,
  });

  it('refuses a transfer while a cross-chain send from the account on that network may still be included', async () => {
    const { api, chain, extrinsics, state } = polkadot(['finalized']);
    storage.items.crossChainSendsInDoubt = { [crossChainSendRecordKey(ALICE_POLKADOT, XCM_ROUTE)]: crossChainSend() };

    // A send is refused with the cross-chain send's hash, before anything is signed, and the Send screen offers none.
    await expect(sendOneDot(state)).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: XCM_HASH });
    expect(signExtrinsic).not.toHaveBeenCalled();
    expect(extrinsics[0].send).not.toHaveBeenCalled();
    await expect(assertSubstrateSendAvailable(ALICE, POLKADOT, api, 'Polkadot')).rejects.toThrow(
      'substrate_previous_send_unresolved'
    );

    // It used its nonce: reported once, with its hash, and forgotten; then the transfer goes.
    chain.nonce = 8;
    await expect(sendOneDot(state)).rejects.toMatchObject({ transactionHash: XCM_HASH });
    expect(storage.items.crossChainSendsInDoubt).toEqual({});
    await expect(sendOneDot(state)).resolves.toEqual({ status: true });
  });

  it('is not held back by a cross-chain send from the account on another network', async () => {
    const { state } = polkadot(['finalized']);
    const kusama = crossChainSend({ routeId: 'reviewed-v1:wallet-xcm:kusama:asset-hub:kusama-ksm', originNet: 'Kusama' });
    storage.items.crossChainSendsInDoubt = { [crossChainSendRecordKey(ALICE_POLKADOT, kusama.routeId)]: kusama };

    await expect(sendOneDot(state)).resolves.toEqual({ status: true });
    // Never resolved from Polkadot's nonce.
    expect(await sendsInDoubtLedger.inspect({ address: ALICE, genesis: KUSAMA, network: 'Kusama' }, {
      rpc: { chain: { getFinalizedHead: async () => '0xf1', getHeader: async () => ({ number: { toNumber: () => 1_000 } }) } },
      query: { system: { account: Object.assign(
        async () => ({ nonce: { toNumber: () => 7 } }), { at: async () => ({ nonce: { toNumber: () => 7 } }) }
      ) } },
    })).toMatchObject({ state: 'pending', record: { hash: XCM_HASH } });
  });
});
