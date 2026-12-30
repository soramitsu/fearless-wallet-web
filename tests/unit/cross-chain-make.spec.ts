import { NOTHING_TO_TELL } from '@extension-base/utils/onceShown';
import { assertCrossChainSendAvailable, crossChainSendOrigin, makeCrossChain } from '@extension-base/api/substrate/crossChain';
import { BasicTxErrorCode, TransferErrorCode } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import type { MakeCrossChainProps } from '@extension-base/api/substrate/types';
import type { BasicTxResponse } from '@extension-base/background/types/types';
import type { TrackableResult } from '@/cross-chain/trackedSend';
import {
  CrossChainPreviousSendUnresolvedError,
  CrossChainSendLedger,
  crossChainSendRecordKey,
  sendOriginKey,
  type CrossChainSendRecords,
} from '@/cross-chain/sendLedger';

const mocks = vi.hoisted(() => ({
  assertReviewedRuntimeAuthority: vi.fn(),
  createReviewedCrossChainExtrinsic: vi.fn(),
  validateReviewedCrossChainRequest: vi.fn(),
  signExtrinsic: vi.fn(),
  storageGet: vi.fn(),
  storageSet: vi.fn(),
}));

vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: mocks.storageGet, set: mocks.storageSet } }));
vi.mock('@extension-base/api/substrate', () => ({
  getPrecisionValue: (amount: string, precision: number) => `${amount}@${precision}`,
}));
vi.mock('@extension-base/api/substrate/shared/signExtrinsic', () => ({ signExtrinsic: mocks.signExtrinsic }));
vi.mock('@/cross-chain/reviewedRuntimeAuthority', () => ({
  assertReviewedRuntimeAuthority: mocks.assertReviewedRuntimeAuthority,
}));
vi.mock('@/cross-chain/reviewedExecution', () => ({
  createReviewedCrossChainExtrinsic: mocks.createReviewedCrossChainExtrinsic,
  createReviewedExecutionFingerprint: () => 'runtime-fingerprint',
  resolveReviewedRuntimeCall: () => ({ descriptor: {} }),
}));
vi.mock('@/cross-chain/originDryRun', () => ({ assertOriginExecutes: async () => undefined }));
vi.mock('@/cross-chain/requestValidation', () => ({
  validateReviewedCrossChainRequest: mocks.validateReviewedCrossChainRequest,
}));
vi.mock('@/cross-chain/quoteFingerprint', () => ({ createCrossChainQuoteFingerprint: () => 'quote-fingerprint' }));

const ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const OTHER = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
const ROUTE = 'reviewed-v1:wallet-xcm:polkadot:asset-hub:polkadot-dot';
const HASH = 'ab'.repeat(32);
const POLKADOT = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const DOT = '887a17c7-1370-4de0-97dd-5422e294fa75';
const execution = { kind: 'relay-native-xcm-v3', originChainId: POLKADOT, destinationFee: '0.001', assetPrecision: 10 };

const inBlock = (extra: Partial<TrackableResult> = {}): TrackableResult => ({
  status: { type: 'InBlock', isInBlock: true, isFinalized: false, isDropped: false, isInvalid: false, isUsurped: false },
  ...extra,
});

type Send = (callback: (result: TrackableResult) => void) => Promise<() => void>;

const included: Send = async (callback) => {
  callback(inBlock());

  return () => undefined;
};

function memoryLedger() {
  let stored: CrossChainSendRecords | undefined;
  const store = {
    load: vi.fn(async () => stored),
    save: vi.fn(async (records: CrossChainSendRecords) => {
      stored = structuredClone(records);
    }),
  };

  return { ledger: new CrossChainSendLedger(store), store, stored: () => stored };
}

type BalanceRow = { name: string; transferable?: string };

function harness({
  send = included,
  head = 1_000,
  nonce = 7,
  utilityRows = [{ name: 'Polkadot', transferable: '100' }],
}: { send?: Send; head?: number; nonce?: number; utilityRows?: BalanceRow[] } = {}) {
  const order: string[] = [];
  const chain = { head, nonce };
  const api = {
    isConnected: true,
    isReady: Promise.resolve(),
    isReadyOrError: Promise.resolve(),
    rpc: { chain: { getFinalizedHead: async () => '0xf1', getHeader: vi.fn(async () => ({ number: { toNumber: () => chain.head } })) } },
    query: { system: { account: Object.assign(
      vi.fn(async () => ({ nonce: { toNumber: () => chain.nonce } })), { at: async () => ({ nonce: { toNumber: () => chain.nonce } }) }
    ) } },
  };
  const extrinsic = {
    paymentInfo: vi.fn(async () => ({ partialFee: { toString: () => '100000000' } })),
    era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 }, death: (block: number) => Math.floor((block - 40) / 64) * 64 + 104 } },
    nonce: { toNumber: () => 7 },
    hash: { toHex: () => `0x${HASH}` },
    registry: { findMetaError: () => ({ section: 'balances', name: 'InsufficientBalance' }) },
    send: vi.fn(async (callback: (result: TrackableResult) => void) => {
      order.push('send');

      return send(callback);
    }),
  };
  const pair = { meta: {} };
  let selected = ADDRESS;
  const unlockPair = vi.fn(() => {
    order.push('unlock');

    return true;
  });
  const state = {
    keyringService: { getSubstrateAddress: (address: string) => address, getPair: () => pair, unlockPair },
    getAccountAddress: () => selected,
    networkService: {
      networkMap: {
        Polkadot: { name: 'Polkadot', chainId: POLKADOT, assets: [{ id: DOT, symbol: 'DOT', precision: 10 }] },
        'Polkadot Asset Hub': { name: 'Polkadot Asset Hub', chainId: 'asset-hub' },
      },
      substrateApiHandler: { initApi: vi.fn() },
    },
    getSubstrateApiMap: { polkadot: { api } },
    balanceService: {
      getTokenBalance: () => ({ balances: utilityRows }),
      substrateBalanceService: { fetchBalance: vi.fn(async () => undefined) },
    },
    actionCapabilityService: { isActionEnabled: () => true },
  } as unknown as State;

  mocks.validateReviewedCrossChainRequest.mockImplementation(() => ({
    action: 'crossChainXcm',
    routeId: ROUTE,
    providerId: 'wallet-xcm',
    xcmAssetId: 'dot',
    execution,
    minimum: '0.01',
  }));
  mocks.assertReviewedRuntimeAuthority.mockImplementation(async () => {
    order.push('quote');

    return { originApi: api, runtimeMinimum: '0' };
  });
  mocks.createReviewedCrossChainExtrinsic.mockResolvedValue({ extrinsic, executionFingerprint: 'runtime-fingerprint' });
  mocks.signExtrinsic.mockImplementation(async ({ finalGuard }: { finalGuard?: () => void }) => {
    order.push('guard');
    finalGuard?.();
    order.push('sign');
  });

  const callback = vi.fn((_response: BasicTxResponse) => NOTHING_TO_TELL);
  const props = (overrides: Partial<MakeCrossChainProps> = {}): MakeCrossChainProps =>
    ({
      assetId: DOT,
      assetKey: 'asset-key',
      routeId: ROUTE,
      routeProviderId: 'wallet-xcm',
      xcmAssetId: 'dot',
      execution,
      reviewedMinimum: '0.01',
      originNet: 'Polkadot',
      destinationNet: 'Polkadot Asset Hub',
      to: OTHER,
      from: ADDRESS,
      amount: '1',
      tokenBalance: {},
      callback,
      isMobile: false,
      expectedOriginFee: '0.01',
      expectedDestinationFee: '0.001',
      expectedExecutionFingerprint: 'quote-fingerprint',
      capturedPair: pair,
      ...overrides,
    }) as unknown as MakeCrossChainProps;

  return {
    api,
    callback,
    chain,
    extrinsic,
    order,
    props,
    selectAccount: (address: string) => {
      selected = address;
    },
    state,
    unlockPair,
  };
}

describe('makeCrossChain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageGet.mockResolvedValue({});
    mocks.storageSet.mockResolvedValue(undefined);
  });

  it('signs after every guard, records the send before it leaves, and reports inclusion with the hash', async () => {
    const { ledger, store, stored } = memoryLedger();
    const h = harness();
    const save = store.save.getMockImplementation()!;
    store.save.mockImplementation(async (records: CrossChainSendRecords) => {
      h.order.push(Object.keys(records).length ? 'record' : 'clear');
      await save(records);
    });

    const response = await makeCrossChain(h.props(), h.state, ledger);

    expect(response).toEqual({ status: true, transactionHash: HASH });
    expect(h.callback).toHaveBeenCalledExactlyOnceWith(response);
    expect(h.order).toEqual(['quote', 'unlock', 'quote', 'guard', 'sign', 'record', 'send', 'clear']);
    expect(stored()).toEqual({});
  });

  it('reports an included send once when its page closed before the result, then sends', async () => {
    const { ledger, stored } = memoryLedger();
    const h = harness();
    const kept = () => expect(Object.values(stored() as CrossChainSendRecords)).toEqual([expect.objectContaining({ hash: HASH })]);

    await expect(makeCrossChain(h.props({ callback: () => undefined }), h.state, ledger)).resolves.toMatchObject({ status: true });
    kept();

    h.chain.nonce = 8;
    // What the form asks before it offers to send settles nothing: it has no way to tell anyone.
    await assertCrossChainSendAvailable(crossChainSendOrigin(ADDRESS, h.props()), h.api, ledger);

    for (const open of [false, true]) {
      kept();
      const callback = vi.fn(() => (open ? NOTHING_TO_TELL : undefined));
      await expect(makeCrossChain(h.props({ callback }), h.state, ledger)).rejects.toMatchObject({ transactionHash: HASH });
      expect(callback).toHaveBeenCalledExactlyOnceWith({
        status: false, outcome: 'unknown', transactionHash: HASH,
        errors: [{ code: 'crossChainError', message: 'cross_chain_previous_send_unresolved' }],
      });
    }
    expect(stored()).toEqual({});
    expect(h.extrinsic.send).toHaveBeenCalledOnce();

    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
    expect(stored()).toEqual({});
  });

  it('records the nonce, hash and mortality of the signed extrinsic', async () => {
    const { ledger, store } = memoryLedger();
    const h = harness({ send: async () => new Promise<() => void>(() => undefined) });
    vi.useFakeTimers();

    const pending = makeCrossChain(h.props(), h.state, ledger);
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled());

    expect(store.save.mock.calls[0][0][crossChainSendRecordKey(ADDRESS, ROUTE)]).toMatchObject({
      address: ADDRESS,
      routeId: ROUTE,
      originNet: 'Polkadot',
      nonce: 7,
      hash: HASH,
      expiresAtBlock: 1_064,
    });

    await vi.advanceTimersByTimeAsync(180_000);
    await expect(pending).resolves.toMatchObject({ outcome: 'unknown', transactionHash: HASH });
    vi.useRealTimers();
  });

  it('keeps the durable send record when the node cannot read dispatch events', async () => {
    const { ledger, stored } = memoryLedger();
    const h = harness({ send: async (callback) => {
      callback(inBlock({ events: [], internalError: new Error('private event lookup failure') }));
      return () => undefined;
    } });
    const response = await makeCrossChain(h.props(), h.state, ledger);

    expect(response).toEqual({
      status: false, outcome: 'unknown', transactionHash: HASH,
      errors: [{ code: TransferErrorCode.CROSSCHAIN_ERROR, message: 'cross_chain_dispatch_outcome_unavailable' }],
    });
    expect(h.callback).toHaveBeenLastCalledWith(response);
    expect(stored()?.[crossChainSendRecordKey(ADDRESS, ROUTE)]?.hash).toBe(HASH);
    mocks.signExtrinsic.mockClear();
    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toBeInstanceOf(CrossChainPreviousSendUnresolvedError);
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();
    expect(h.extrinsic.send).toHaveBeenCalledOnce();
  });

  it('blocks the same route after an unknown outcome until the chain resolves it', async () => {
    const { ledger, stored } = memoryLedger();
    const h = harness({
      send: async () => {
        throw new Error('WebSocket is not connected');
      },
    });

    const first = await makeCrossChain(h.props(), h.state, ledger);
    expect(first).toEqual({
      status: false,
      outcome: 'unknown',
      transactionHash: HASH,
      errors: [{ code: TransferErrorCode.CROSSCHAIN_ERROR, message: 'WebSocket is not connected' }],
    });
    expect(h.callback).toHaveBeenLastCalledWith(first);
    expect(stored()?.[crossChainSendRecordKey(ADDRESS, ROUTE)]?.hash).toBe(HASH);

    // Still includable: refused before quoting or signing again.
    mocks.signExtrinsic.mockClear();
    mocks.assertReviewedRuntimeAuthority.mockClear();
    const refused = makeCrossChain(h.props(), h.state, ledger);
    await expect(refused).rejects.toBeInstanceOf(CrossChainPreviousSendUnresolvedError);
    await expect(refused).rejects.toMatchObject({ transactionHash: HASH });
    expect(mocks.assertReviewedRuntimeAuthority).not.toHaveBeenCalled();
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();

    // The nonce was used: reported once with the hash, then forgotten.
    h.chain.nonce = 8;
    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toMatchObject({ transactionHash: HASH });
    expect(stored()).toEqual({});

    h.extrinsic.send.mockImplementation(included);
    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
  });

  it('allows the route again once the unknown send expired without using its nonce', async () => {
    const { ledger } = memoryLedger();
    const h = harness({
      send: async () => {
        throw new Error('No response received from RPC endpoint in 60s');
      },
    });
    await makeCrossChain(h.props(), h.state, ledger);

    h.chain.head = 1_064;
    h.extrinsic.send.mockImplementation(included);

    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
  });

  it('keeps the record when the pool reports the extrinsic invalid, until the chain settles it', async () => {
    const { ledger, stored } = memoryLedger();
    const h = harness({
      send: async (callback) => {
        callback({
          status: { type: 'Invalid', isInBlock: false, isFinalized: false, isDropped: false, isInvalid: true, isUsurped: false },
        });

        return () => undefined;
      },
    });

    // Still reported as a failure, without a hash to look up.
    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({
      status: false,
      errors: [{ code: TransferErrorCode.CROSSCHAIN_ERROR, message: 'cross_chain_extrinsic_invalid' }],
    });
    expect(stored()?.[crossChainSendRecordKey(ADDRESS, ROUTE)]).toMatchObject({ hash: HASH, expiresAtBlock: 1_064 });

    // Another node or fork may still include it: the route stays blocked and nothing is signed again.
    mocks.signExtrinsic.mockClear();
    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toMatchObject({ transactionHash: HASH });
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();

    // The mortal window passed with the nonce unused: it can never be included.
    h.chain.head = 1_064;
    h.extrinsic.send.mockImplementation(included);
    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
    expect(stored()).toEqual({});
  });

  it('does not send a mortal extrinsic whose expiry cannot be recorded', async () => {
    const { ledger, store } = memoryLedger();
    const h = harness();
    h.api.rpc.chain.getHeader.mockRejectedValue(new Error('WebSocket is not connected'));

    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toThrow('cross_chain_send_record_unavailable');
    expect(h.api.rpc.chain.getHeader).toHaveBeenCalledTimes(2);
    expect(store.save).not.toHaveBeenCalled();
    expect(h.extrinsic.send).not.toHaveBeenCalled();
  });

  it('reads the head once more before giving up on the expiry', async () => {
    const { ledger, store } = memoryLedger();
    const h = harness();
    h.api.rpc.chain.getHeader.mockRejectedValueOnce(new Error('No response received from RPC endpoint in 60s'));

    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
    expect(store.save.mock.calls[0][0][crossChainSendRecordKey(ADDRESS, ROUTE)]).toMatchObject({ expiresAtBlock: 1_064 });
  });

  it('records an immortal extrinsic without reading the head', async () => {
    const { ledger, store } = memoryLedger();
    const h = harness({ send: async () => new Promise<() => void>(() => undefined) });
    Object.assign(h.extrinsic.era, { isMortalEra: false });
    vi.useFakeTimers();

    const pending = makeCrossChain(h.props(), h.state, ledger);
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled());

    expect(store.save.mock.calls[0][0][crossChainSendRecordKey(ADDRESS, ROUTE)]).toMatchObject({ expiresAtBlock: null });
    expect(h.api.rpc.chain.getHeader).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(180_000);
    await pending;
    vi.useRealTimers();
  });

  it('runs one send per account at a time', async () => {
    const { ledger } = memoryLedger();
    const h = harness();
    let release!: () => void;
    mocks.signExtrinsic.mockImplementationOnce(
      ({ finalGuard }: { finalGuard?: () => void }) =>
        new Promise<void>((resolve) => {
          finalGuard?.();
          release = resolve;
        })
    );

    const first = makeCrossChain(h.props(), h.state, ledger);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));

    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toThrow('cross_chain_send_in_progress');
    expect(mocks.signExtrinsic).toHaveBeenCalledOnce();

    release();
    await expect(first).resolves.toMatchObject({ status: true });
    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toMatchObject({ status: true });
  });

  // A direct transfer takes the account's next nonce on the origin chain too: an edited retry on the other screen would
  // be signed with the next nonce, and both could be included.
  it('refuses while a direct transfer from the account on the origin chain may still be included, and signs nothing', async () => {
    const { ledger, stored } = memoryLedger();
    const h = harness();
    const DIRECT = 'cd'.repeat(32);
    // As a direct transfer records itself: the account and `substrate:<genesis>`.
    const direct = {
      address: ADDRESS, routeId: `substrate:${POLKADOT}`, originNet: POLKADOT, nonce: 7, hash: DIRECT,
      expiresAtBlock: 1_064, recordedAt: Date.now(),
    };
    await ledger.record(direct);

    const refused = makeCrossChain(h.props(), h.state, ledger);
    await expect(refused).rejects.toBeInstanceOf(CrossChainPreviousSendUnresolvedError);
    await expect(refused).rejects.toMatchObject({ message: 'cross_chain_previous_send_unresolved', transactionHash: DIRECT });
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();
    expect(h.extrinsic.send).not.toHaveBeenCalled();
    expect(Object.values(stored() ?? {})).toEqual([direct]);

    // The transfer used its nonce: reported once, with its hash, and forgotten; then the route goes.
    h.chain.nonce = 8;
    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toMatchObject({ transactionHash: DIRECT });
    expect(stored()).toEqual({});
    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
  });

  it('is not held back by a direct transfer from the account on another chain', async () => {
    const { ledger } = memoryLedger();
    const h = harness();
    const kusama = 'b0a8d493285c2df73290dfb7e61f870f17b41801197a149ca93654499ea3dafe';
    await ledger.record({
      address: ADDRESS, routeId: `substrate:${kusama}`, originNet: kusama, nonce: 7, hash: 'cd'.repeat(32),
      expiresAtBlock: 1_064, recordedAt: Date.now(),
    });

    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({ status: true, transactionHash: HASH });
  });

  it('waits for a direct transfer from the account on the origin chain that is being sent', async () => {
    const { ledger } = memoryLedger();
    const h = harness();
    const release = ledger.beginSend(sendOriginKey({ address: ADDRESS, genesis: POLKADOT }), 'substrate_send_in_progress');

    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toThrow('cross_chain_send_in_progress');
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();
    release();
  });

  it('does not send when the record cannot be written', async () => {
    const { ledger, store } = memoryLedger();
    store.save.mockRejectedValueOnce(new Error('QuotaExceededError'));
    const h = harness();

    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toThrow('QuotaExceededError');
    expect(h.extrinsic.send).not.toHaveBeenCalled();
  });

  it.each([
    ['locks', { keyringIsLocked: true }],
    ['locks and unlocks again', { walletAuthenticationRevision: 1 }],
    ['is reset', { walletResetRevision: 1 }],
  ])('does not send the signed extrinsic when the wallet %s while the send is recorded', async (_, change) => {
    const { ledger, store, stored } = memoryLedger();
    const h = harness();
    const save = store.save.getMockImplementation()!;
    store.save.mockImplementationOnce(async (records: CrossChainSendRecords) => {
      await save(records);
      Object.assign(h.state.keyringService, change);
    });

    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toThrow('Wallet changed during transfer');
    expect(h.extrinsic.send).not.toHaveBeenCalled();
    expect(h.callback).not.toHaveBeenCalled();
    // It never left, so the route is not blocked by its record.
    expect(stored()).toEqual({});
  });

  it('does not sign when the fee changed after the user confirmed it', async () => {
    const { ledger } = memoryLedger();
    const h = harness();

    await expect(makeCrossChain(h.props({ expectedOriginFee: '0.009' }), h.state, ledger)).rejects.toThrow(
      'cross_chain_fee_changed'
    );
    expect(h.unlockPair).not.toHaveBeenCalled();
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();
  });

  it('stops at the signing boundary when the selected account changed', async () => {
    const { ledger } = memoryLedger();
    const h = harness();
    mocks.signExtrinsic.mockImplementationOnce(async ({ finalGuard }: { finalGuard?: () => void }) => {
      h.selectAccount(OTHER);
      (h.state.keyringService as unknown as { getPair: (address: string) => unknown }).getPair = (address: string) =>
        address === OTHER ? { meta: {} } : h.props().capturedPair;
      finalGuard?.();
    });

    await expect(makeCrossChain(h.props(), h.state, ledger)).rejects.toThrow('cross_chain_selected_account_changed');
    expect(h.extrinsic.send).not.toHaveBeenCalled();
  });

  it('reports a dispatch failure with the hash and forgets the record', async () => {
    const { ledger, stored } = memoryLedger();
    const h = harness({
      send: async (callback) => {
        callback(
          inBlock({ dispatchError: { isModule: true, asModule: { index: 10, error: 2 }, toString: () => 'module' } })
        );

        return () => undefined;
      },
    });

    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({
      status: false,
      transactionHash: HASH,
      errors: [{ code: TransferErrorCode.CROSSCHAIN_ERROR, message: 'balances.InsufficientBalance' }],
    });
    expect(stored()).toEqual({});
  });

  it('reports a pool rejection for fees as a low balance, without a hash to look up', async () => {
    const { ledger } = memoryLedger();
    const message = '1010: Invalid Transaction: Inability to pay some fees , e.g. account balance too low';
    const h = harness({
      send: async () => {
        throw Object.assign(new Error(message), { code: 1010 });
      },
    });

    await expect(makeCrossChain(h.props(), h.state, ledger)).resolves.toEqual({
      status: false,
      errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message }],
    });
  });

  it('keeps unresolved sends in wallet storage by default', async () => {
    const h = harness({
      send: async () => {
        throw new Error('WebSocket is not connected');
      },
    });

    await makeCrossChain(h.props(), h.state);

    expect(mocks.storageSet).toHaveBeenCalledWith({
      crossChainSendsInDoubt: { [crossChainSendRecordKey(ADDRESS, ROUTE)]: expect.objectContaining({ hash: HASH }) },
    });
  });
});

describe('confirmed quote at the signing boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageGet.mockResolvedValue({});
    mocks.storageSet.mockResolvedValue(undefined);
  });

  const refuses = async (h: ReturnType<typeof harness>, props: MakeCrossChainProps, message: string) => {
    await expect(makeCrossChain(props, h.state, memoryLedger().ledger)).rejects.toThrow(message);
    expect(h.unlockPair).not.toHaveBeenCalled();
    expect(mocks.signExtrinsic).not.toHaveBeenCalled();
    expect(h.extrinsic.send).not.toHaveBeenCalled();
  };

  it('refuses a destination fee that differs from the confirmed one', async () => {
    const h = harness();

    await refuses(h, h.props({ expectedDestinationFee: '0.002' }), 'cross_chain_destination_fee_changed');
  });

  it('refuses a quote fingerprint that differs from the confirmed one', async () => {
    const h = harness();

    await refuses(h, h.props({ expectedExecutionFingerprint: 'other-quote' }), 'cross_chain_runtime_fingerprint_changed');
  });

  it.each([
    ['an unreadable origin fee', { expectedOriginFee: 'abc' }, 'cross_chain_fee_confirmation_required'],
    ['a negative origin fee', { expectedOriginFee: '-0.01' }, 'cross_chain_fee_confirmation_required'],
    ['an empty origin fee', { expectedOriginFee: '' }, 'cross_chain_fee_confirmation_required'],
    ['an unreadable destination fee', { expectedDestinationFee: 'x' }, 'cross_chain_destination_fee_confirmation_required'],
  ])('refuses %s as a confirmation', async (_label, overrides, message) => {
    const h = harness();

    await refuses(h, h.props(overrides), message);
  });

  it.each([
    ['no utility balance row', []],
    [
      'two utility balance rows for the origin',
      [
        { name: 'Polkadot', transferable: '100' },
        { name: 'polkadot', transferable: '100' },
      ],
    ],
  ])('refuses %s instead of guessing which one pays the fee', async (_label, utilityRows) => {
    const h = harness({ utilityRows });

    await refuses(h, h.props(), 'cross_chain_fee_balance_unavailable');
  });

  it.each([
    ['cannot cover the amount and the fee', '1.0099', false],
    ['covers the amount and the fee exactly', '1.01', true],
    ['is unreadable', undefined, false],
  ])('checks the sent asset that pays its own fee when it %s', async (_label, transferable, sends) => {
    const h = harness({ utilityRows: [{ name: 'Polkadot', transferable }] });

    if (sends) await expect(makeCrossChain(h.props(), h.state, memoryLedger().ledger)).resolves.toMatchObject({ status: true });
    else await refuses(h, h.props(), 'cross_chain_fee_balance_insufficient');
  });

  it.each([
    ['covers the fee', '0.01', true],
    ['cannot cover the fee', '0.0099', false],
  ])('checks only the fee when another asset is sent and the utility balance %s', async (_label, transferable, sends) => {
    const h = harness({ utilityRows: [{ name: 'Polkadot', transferable }] });
    const props = h.props({ assetId: 'polkadot-usdt' });

    if (sends) await expect(makeCrossChain(props, h.state, memoryLedger().ledger)).resolves.toMatchObject({ status: true });
    else await refuses(h, props, 'cross_chain_fee_balance_insufficient');
  });
});
