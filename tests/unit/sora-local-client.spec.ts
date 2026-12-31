import { afterEach, describe, expect, it, vi } from 'vitest';
import { SoraSubmissionUnknownError, soraSubmissionUnknownResponse, type SoraSubmissionProgress } from '@/sora/submission';
import { SoraClient, amount, observe, XOR, VAL, type Runtime } from '@/sora/client';
import { type Asset } from '@/sora/types';
import { poolMarkerForAmount, poolWithdrawal } from '@/sora/pools';
import { CrossChainSendLedger, type CrossChainSendRecords } from '@/cross-chain/sendLedger';

const asset = (address: string, decimals = 18): Asset => ({ address, decimals, symbol: 'TEST', name: 'Test', isMintable: false });
// The SORA Mainnet chainId of the registry, which is its genesis hash.
const SORA_MAINNET = '7e4e32d0feafd4f9c9414b0be86373f9a1efa904809b683453a9af6856d38ad5';
const SORA_TEST = '3266816be9fa51b32cfea58d3e33ca77246bc9618595a4300e44c8856a8d8a17';
function terminal(method: string, index = 2, section = 'system') {
  return {
    phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => index } },
    event: { section, method },
  };
}

// Sends whose outcome is not known yet, kept in memory for the test.
function memoryLedger() {
  let stored: CrossChainSendRecords | undefined;
  const ledger = new CrossChainSendLedger({
    load: async () => stored,
    save: async (records) => { stored = structuredClone(records); },
  });
  return { ledger, stored: () => stored ?? {} };
}
function fixture() {
  const { ledger, stored } = memoryLedger();
  const client = new SoraClient(ledger);
  const pair = { address: '5GrwvaEF5zXb26Fz9rcQpDWS64pdDujn2AUVFQZh3aTw6rVqY', isLocked: false } as Runtime;
  client.account = { json: null, pair };
  client.chainId = SORA_MAINNET;
  client.api = {
    isConnected: true,
    genesisHash: { toHex: () => `0x${SORA_MAINNET}` },
    rpc: { chain: { getHeader: vi.fn(async () => ({ number: { toNumber: () => 1_000 } })) } },
    query: { system: { account: vi.fn(async () => ({ nonce: { toNumber: () => 7 } })) } },
    tx: { liquidityProxy: { swap: vi.fn(() => ({})) }, poolXYK: { depositLiquidity: vi.fn(() => ({})), withdrawLiquidity: vi.fn(() => ({})) } },
  };
  client.dex.ids.set(XOR, 0);
  return { client, pair, stored };
}
/** A SORA extrinsic as the client sends it: signed locally with the pool nonce and mortal for 64 blocks, then sent. */
function sendable(send: (callback: (result: Runtime) => void) => unknown = () => Promise.resolve(vi.fn()), hash = `0x${'ab'.repeat(32)}`) {
  const tx: Runtime = {
    isSigned: false, hash: { toHex: () => hash }, nonce: { toNumber: () => 7 },
    era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 }, death: (block: number) => Math.floor((block - 40) / 64) * 64 + 104 } },
    signAsync: vi.fn(async () => { tx.isSigned = true; return tx; }),
    send: vi.fn(send),
  };
  return tx;
}
/** Resolves once the extrinsic was sent: the gate, signing and the record come first. */
const sent = (tx: Runtime) => vi.waitFor(() => expect(tx.send).toHaveBeenCalled());
describe('wallet-owned SORA transaction encoding', () => {
  it('unwraps optional DEX entries and excludes private DEXes', async () => {
    const { client } = fixture();
    client.api.query = { dexManager: { dexInfos: { entries: async () => [
      [{ args: [0] }, { unwrapOr: () => ({ baseAssetId: { code: XOR }, isPublic: { isFalse: false } }) }],
      [{ args: [5] }, { unwrapOr: () => ({ baseAssetId: { code: VAL }, isPublic: { isFalse: true } }) }],
      [{ args: [2] }, { unwrapOr: () => null }],
    ] } } };
    await client.initialize();
    expect(client.dex.baseAssetsIds).toEqual([XOR]);
    expect(client.dex.ids.get(XOR)).toBe(0);
  });
  it('treats an absent optional referral balance as zero', async () => {
    const { client } = fixture();
    vi.spyOn(client, 'formatAddress').mockReturnValue('public-account');
    vi.spyOn(client.assets, 'getAssetInfo').mockResolvedValue(asset(XOR));
    client.api.query = {
      system: { account: async () => ({ data: { free: '100', reserved: '3', frozen: '20' } }) },
      referrals: { referrerBalances: async () => ({ toString: () => '', unwrapOr: (fallback: unknown) => fallback }) },
    };
    expect((await client.assets.getAccountAsset(XOR)).balance).toEqual({ free: '100', reserved: '3', frozen: '20', bonded: '0', locked: '23', total: '103', transferable: '80' });
  });
  it('preserves the static staking fees consumed by recovery forms', async () => {
    const { client } = fixture();
    const builder = () => ({});
    const setController = Object.assign(builder, { meta: { args: [] } });
    client.api.tx.staking = { bondExtra: builder, rebond: builder, unbond: builder, setController, withdrawUnbonded: builder, setPayee: builder };
    vi.spyOn(client, 'fee').mockResolvedValue('123');
    await client.calcStaticNetworkFees();
    for (const key of ['StakingBondExtra', 'StakingRebond', 'StakingUnbond', 'StakingSetController', 'StakingWithdrawUnbonded', 'StakingSetPayee']) {
      expect(client.NetworkFee[key]).toBe('123');
    }
  });
  it('encodes both swap directions with exact scales and limits', async () => {
    const { client } = fixture();
    vi.spyOn(client, 'submit').mockResolvedValue();
    await client.swap.execute(asset(XOR, 18), asset(VAL, 6), '1.5', '2', '0.5');
    expect(client.api.tx.liquidityProxy.swap).toHaveBeenCalledWith(0, XOR, VAL, { WithDesiredInput: { desiredAmountIn: '1500000000000000000', minAmountOut: '1990000' } }, [], 'Disabled');
    await client.swap.execute(asset(XOR, 18), asset(VAL, 6), '1.5', '2', '0.5', true, 'XYKPool', 1);
    expect(client.api.tx.liquidityProxy.swap).toHaveBeenLastCalledWith(1, XOR, VAL, { WithDesiredOutput: { desiredAmountOut: '2000000', maxAmountIn: '1507500000000000000' } }, ['XYKPool'], 'AllowSelected');
  });
  it('encodes pool additions and removals in canonical base order', async () => {
    const { client } = fixture();
    vi.spyOn(client, 'submit').mockResolvedValue();
    await client.poolXyk.add(asset(VAL, 6), asset(XOR), '2', '1', '1');
    expect(client.api.tx.poolXYK.depositLiquidity).toHaveBeenCalledWith(0, XOR, VAL, '1000000000000000000', '2000000', '990000000000000000', '1980000');
    await client.poolXyk.remove(asset(XOR), asset(VAL, 6), '0.5', '1000000000000000000', '2000000', '1000000000000000000', '1');
    expect(client.api.tx.poolXYK.withdrawLiquidity).toHaveBeenCalledWith(0, XOR, VAL, '500000000000000000', '494999999999999505', '989999');
  });
  it('keeps both reviewed floors in canonical order when the pool moves within tolerance', async () => {
    const { client } = fixture();
    const submit = vi.spyOn(client, 'submit').mockResolvedValue();
    const args = [asset(VAL, 6), asset(XOR), '0.5', '1995000', '1000000000000000000', '1000000000000000000', '1'] as const;
    await client.poolXyk.remove(...args, ['1000000', '500000000000000000']);
    expect(client.api.tx.poolXYK.withdrawLiquidity).toHaveBeenCalledWith(0, XOR, VAL, '500000000000000000', '495000000000000000', '990000');
    await expect(client.poolXyk.remove(...args, ['1100000', '500000000000000000'])).rejects.toThrow('quote changed');
    expect(submit).toHaveBeenCalledOnce();
  });
  it('matches the runtime minimum-liquidity adjustment and full-pool withdrawal', () => {
    expect(poolWithdrawal('500', '2000', '1000')).toBe('500');
    expect(poolWithdrawal('1000', '2000', '1000')).toBe('2000');
    expect(poolMarkerForAmount('500', '2000', '1000', '500')).toBe('500');
    expect(() => poolMarkerForAmount('501', '2000', '1000', '500')).toThrow();
    const { client } = fixture();
    expect(client.poolXyk.estimatePoolTokensMinted(asset(XOR, 0), asset(VAL, 0), '100', '100', '1000', '1000', '1000')[0]).toBe('200');
  });
  it('preserves withdrawal bounds for shares smaller than 18 decimal places', async () => {
    const { client } = fixture();
    vi.spyOn(client, 'submit').mockResolvedValue();
    await client.poolXyk.remove(asset(XOR), asset(VAL), '0.000000000000000001', '1000000000000000000000000', '2000000000000000000000000', '100000000000000000000000', '1');
    expect(client.api.tx.poolXYK.withdrawLiquidity).toHaveBeenCalledWith(0, XOR, VAL, '1', '8', '18');
  });
  it('rejects unsafe inputs before submission', async () => {
    const { client } = fixture();
    const submit = vi.spyOn(client, 'submit').mockResolvedValue();
    await expect(client.swap.execute(asset(XOR), asset(VAL), '1', '2', '100')).rejects.toThrow('slippage');
    await expect(client.poolXyk.remove(asset(XOR), asset(VAL), '1', '1', '1', '0', '1')).rejects.toThrow();
    for (const input of ['0', '-1', 'NaN', 'Infinity', '0.0000001']) expect(() => amount(input, 6)).toThrow();
    expect(submit).not.toHaveBeenCalled();
  });
  it('uses the chain RPC wire format without transforming integer amounts', async () => {
    const { client } = fixture();
    vi.spyOn(client.assets, 'getAssetInfo').mockResolvedValue(asset(VAL, 6));
    client.provider = { send: vi.fn().mockResolvedValue({ amount: '900719925474099312345', route: [XOR, VAL] }) } as Runtime;
    const quote = await client.swap.getResultFromDexRpc(XOR, VAL, '2.5', true);
    expect(client.provider!.send).toHaveBeenCalledWith('liquidityProxy_quote', [0, XOR, VAL, '2500000', 'WithDesiredOutput', [], 'Disabled']);
    expect(quote.amount).toBe('900719925474099312345');
  });
  it('keeps no bridge builder of its own; cross-chain calls are built only by the reviewed builder', () => {
    expect(new SoraClient()).not.toHaveProperty('bridgeProxy');
  });
});
describe('local signing boundary', () => {
  it('rejects stale or locked signers before signing', async () => {
    const { client, pair } = fixture();
    const tx = sendable();
    await expect(client.submit(tx, { ...pair })).rejects.toThrow('signer');
    pair.isLocked = true;
    await expect(client.submit(tx)).rejects.toThrow('signer');
    expect(tx.signAsync).not.toHaveBeenCalled();
    expect(tx.send).not.toHaveBeenCalled();
  });
  it('rejects transactions built against a replaced connection', async () => {
    const { client } = fixture();
    client.api.registry = {};
    const tx = { ...sendable(), registry: {} };
    await expect(client.submit(tx)).rejects.toThrow('runtime changed');
    expect(tx.signAsync).not.toHaveBeenCalled();
  });
  // A wrong custom or registry node would have the transaction signed for, and move funds on, another chain.
  it('refuses to sign through a node whose genesis is not the SORA network\'s', async () => {
    for (const change of ['other chain', 'unreported genesis', 'unknown network', 'malformed chainId'] as const) {
      const { client } = fixture();
      if (change === 'other chain') client.api.genesisHash = { toHex: () => `0x${SORA_TEST}` };
      if (change === 'unreported genesis') client.api.genesisHash = { toHex: () => { throw new Error('not ready'); } };
      if (change === 'unknown network') client.chainId = undefined;
      if (change === 'malformed chainId') client.chainId = 'sora';
      const tx = sendable();
      await expect(client.submit(tx)).rejects.toThrow('substrate_network_genesis_mismatch');
      expect(tx.signAsync).not.toHaveBeenCalled();
    }

    const { client } = fixture();
    client.api.genesisHash = { toHex: () => `0x${SORA_MAINNET.toUpperCase()}` };
    const tx = sendable((cb) => { cb({ status: { isFinalized: true }, txHash: { toHex: () => `0x${'ab'.repeat(32)}` }, txIndex: 2, events: [terminal('ExtrinsicSuccess')] }); return Promise.resolve(vi.fn()); });
    await expect(client.submit(tx)).resolves.toBeUndefined();
  });
  it('waits for finalization and releases the subscription', async () => {
    const { client } = fixture();
    const stop = vi.fn();
    let callback: Runtime;
    const tx = sendable((cb) => { callback = cb; return Promise.resolve(stop); });
    const pending = client.submit(tx);
    await sent(tx);
    callback({ status: { isInBlock: true }, events: [] });
    expect(stop).not.toHaveBeenCalled();
    callback({ status: { isFinalized: true }, txHash: { toHex: () => `0x${'ab'.repeat(32)}` }, txIndex: 2, events: [terminal('ExtrinsicSuccess')] });
    await pending;
    expect(stop).toHaveBeenCalledOnce();
  });
  it('never sends signed bytes whose hash cannot be read: no result could be tied to them', async () => {
    const { client, stored } = fixture();
    const tx = sendable(undefined, 'unreadable');
    await expect(client.submit(tx)).rejects.toThrow('Missing signed SORA transaction');
    expect(tx.signAsync).toHaveBeenCalledOnce();
    expect(tx.send).not.toHaveBeenCalled();
    expect(stored()).toEqual({});
  });
  it('ties a finalized result without a readable hash to the signed bytes it settles', async () => {
    const { client } = fixture();
    const stop = vi.fn();
    let callback: Runtime;
    const tx = sendable((cb) => { callback = cb; return Promise.resolve(stop); });
    const pending = client.submit(tx);
    await sent(tx);
    callback({ status: { isFinalized: true }, txHash: { toHex: () => 'unreadable' }, txIndex: 2, events: [terminal('ExtrinsicSuccess')] });
    await expect(pending).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledOnce();
    expect(tx.send).toHaveBeenCalledOnce();
  });
  it.each(['isReady', 'isFuture'])('reports swap progress from %s through retraction and reinclusion', async (first) => {
    const { client } = fixture();
    const progress = vi.fn();
    const stop = vi.fn();
    let callback!: (result: Runtime) => void;
    const hash = '0x' + 'ab'.repeat(32);
    const tx = sendable((cb) => { callback = cb; return Promise.resolve(stop); }, hash);
    client.api.tx.liquidityProxy.swap.mockReturnValue(tx);
    const pending = client.swap.execute(asset(XOR), asset(VAL), '1', '2', '0.5', false, '', 0, progress);
    await sent(tx);
    expect(progress).not.toHaveBeenCalled();
    for (const status of [first, 'isReady', 'isBroadcast', 'isBroadcast', 'isReady', 'isInBlock', 'isBroadcast',
      'isInBlock', 'isRetracted', 'isRetracted', 'isReady', 'isInBlock']) {
      callback({ status: { [status]: true } });
    }
    await Promise.resolve();
    expect(progress.mock.calls.flat()).toEqual(['queued', 'broadcast', 'inBlock', 'retracted', 'inBlock']);
    expect(stop).not.toHaveBeenCalled();
    callback({ status: { isFinalized: true }, txIndex: 2, events: [terminal('ExtrinsicSuccess')] });
    await expect(pending).resolves.toBe(hash.slice(2));
    callback({ status: { isRetracted: true } });
    expect(progress).toHaveBeenCalledTimes(5);
    expect(tx.send).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });
  it('rejects dispatch errors and batch failures', async () => {
    for (const failure of [{ dispatchError: {} }, { txIndex: 2, events: [terminal('BatchInterrupted', 2, 'utility')] }]) {
      const { client } = fixture();
      const stop = vi.fn();
      const tx = sendable((cb) => { cb({ status: { isFinalized: true }, ...failure }); return Promise.resolve(stop); });
      await expect(client.submit(tx)).rejects.toThrow('failed');
      expect(stop).toHaveBeenCalledOnce();
    }
  });
  it('releases asynchronous storage subscriptions after an early unsubscribe', async () => {
    const stop = vi.fn();
    let ready: (stop: () => void) => void;
    const stream = observe(() => new Promise<() => void>((resolve) => { ready = resolve; }), (value) => value);
    const subscription = stream.subscribe();
    subscription.unsubscribe();
    ready!(stop);
    await Promise.resolve();
    expect(stop).toHaveBeenCalledOnce();
  });
});


describe('owned SORA fee refreshes', () => {
  function deferredFee() {
    let finish!: (value: string) => void;
    const promise = new Promise<string>((resolve) => { finish = resolve; });
    return { promise, finish };
  }
  function feeFixture() {
    const { client } = fixture();
    client.api.registry = {};
    client.api.tx = { staking: { bondExtra: () => ({}) } };
    return client;
  }

  it('rejects an old endpoint response without overwriting replacement fees', async () => {
    const client = feeFixture();
    const oldFee = deferredFee();
    vi.spyOn(client, 'fee').mockReturnValueOnce(oldFee.promise).mockResolvedValue('29');
    const oldRefresh = client.calcStaticNetworkFees();
    const rejected = expect(oldRefresh).rejects.toThrow('changed');

    client.api = { ...client.api, registry: {} };
    await client.calcStaticNetworkFees();
    expect(client.NetworkFee.StakingBondExtra).toBe('29');
    oldFee.finish('17');

    await rejected;
    expect(client.NetworkFee.StakingBondExtra).toBe('29');
  });

  it('rejects fees calculated before a registry replacement on the same API', async () => {
    const client = feeFixture();
    const pendingFee = deferredFee();
    const previousFees = { StakingBondExtra: '11' };
    client.NetworkFee = previousFees;
    vi.spyOn(client, 'fee').mockReturnValue(pendingFee.promise);
    const pending = client.calcStaticNetworkFees();
    const rejected = expect(pending).rejects.toThrow('changed');

    client.api.registry = {};
    pendingFee.finish('17');

    await rejected;
    expect(client.NetworkFee).toBe(previousFees);
  });

  it('does not let an earlier request replace a newer refresh on the same endpoint', async () => {
    const client = feeFixture();
    const earlierFee = deferredFee();
    vi.spyOn(client, 'fee').mockReturnValueOnce(earlierFee.promise).mockResolvedValue('29');
    const earlier = client.calcStaticNetworkFees();
    const rejected = expect(earlier).rejects.toThrow('changed');

    await client.calcStaticNetworkFees();
    expect(client.NetworkFee.StakingBondExtra).toBe('29');
    earlierFee.finish('17');

    await rejected;
    expect(client.NetworkFee.StakingBondExtra).toBe('29');
  });
});


describe('SORA submission uncertainty after broadcasting', () => {
  const hash = `0x${'ab'.repeat(32)}`;
  afterEach(() => vi.useRealTimers());

  async function pendingSend(onProgress?: (progress: SoraSubmissionProgress) => void) {
    const { client, stored } = fixture();
    const stop = vi.fn();
    let callback!: (result: Runtime) => void;
    const tx = sendable((cb) => { callback = cb; return Promise.resolve(stop); }, hash);
    const pending = client.submit(tx, undefined, onProgress);
    await sent(tx);
    return { callback: (result: Runtime) => callback(result), pending, stop, tx, stored };
  }

  it.each([
    { events: undefined }, { events: [] }, { events: [{ event: { section: 'tokens', method: 'Transfer' } }] }, { events: [null] },
  ])(
    'does not infer success from finality without a dispatch result (%j)', async ({ events }) => {
      const { callback, pending, stop, tx } = await pendingSend();
      callback({ status: { isInBlock: true }, txIndex: 2, events: [terminal('ExtrinsicSuccess')] });
      callback({ status: { isRetracted: true } });
      callback({ status: { isFinalized: true }, events });
      await expect(pending).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
      expect(stop).toHaveBeenCalledOnce();
      expect(tx.send).toHaveBeenCalledOnce();
    }
  );

  const success = terminal('ExtrinsicSuccess');
  const failure = terminal('ExtrinsicFailed');

  it.each([
    ['duplicate success', { txIndex: 2, events: [success, success] }],
    ['duplicate failure', { txIndex: 2, events: [failure, failure] }],
    ['conflicting results', { txIndex: 2, events: [success, failure], dispatchError: {} }],
    ['conflicting error', { txIndex: 2, events: [success], dispatchError: {} }],
    ['different extrinsic', { txIndex: 3, events: [success] }],
    ['missing transaction index', { events: [success] }],
    ['unindexed success', { events: [{ event: success.event }] }],
    ['missing event phase', { txIndex: 2, events: [{ event: success.event }] }],
    ['wrong phase', { txIndex: 2, events: [{ ...success, phase: { isApplyExtrinsic: false } }] }],
    ['unreadable index', { txIndex: 2, events: [{ ...success, phase: { isApplyExtrinsic: true } }] }],
  ] as const)('keeps the signed hash unresolved on %s', async (_, response) => {
    const { callback, pending, stop, tx } = await pendingSend();
    callback({ status: { isFinalized: true }, ...response });
    await expect(pending).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
    expect(stop).toHaveBeenCalledOnce();
    expect(tx.send).toHaveBeenCalledOnce();
  });

  it('accepts a single terminal event at the exact transaction index including zero', async () => {
    const ok = await pendingSend();
    ok.callback({ status: { isFinalized: true }, txIndex: 0, events: [terminal('ExtrinsicSuccess', 0)] });
    await expect(ok.pending).resolves.toBeUndefined();
    const failed = await pendingSend();
    failed.callback({ status: { isFinalized: true }, txIndex: 2, events: [failure], dispatchError: {} });
    await expect(failed.pending).rejects.toMatchObject({ name: 'SoraDispatchError', transactionHash: hash.slice(2) });
  });

  it('does not attribute a different transaction result to the signed swap', async () => {
    const { callback, pending } = await pendingSend();
    callback({
      status: { isFinalized: true }, txHash: { toHex: () => '0x' + 'cf'.repeat(32) },
      txIndex: 2, events: [terminal('ExtrinsicSuccess')],
    });
    await expect(pending).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
  });

  it('retains the signed hash for a finalized batch failure even when its outer call succeeded', async () => {
    const { callback, pending } = await pendingSend();
    callback({ status: { isFinalized: true }, txIndex: 2, events: [terminal('ItemFailed', 2, 'utility'), success] });
    await expect(pending).rejects.toMatchObject({ name: 'SoraDispatchError', transactionHash: hash.slice(2) });
  });

  it('preserves uncertainty after a retraction even if the progress observer throws', async () => {
    const progress = vi.fn(() => { throw new Error('view closed'); });
    const { callback, pending, stop } = await pendingSend(progress);
    callback({ status: { isInBlock: true } });
    callback({ status: { isRetracted: true } });
    callback({ status: { isInvalid: true } });
    await expect(pending).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
    expect(progress.mock.calls.flat()).toEqual(['inBlock', 'retracted']);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('retains an included transaction hash when confirmation times out, without broadcasting again', async () => {
    vi.useFakeTimers();
    const { callback, pending, stop, tx } = await pendingSend();
    const rejected = expect(pending).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
    callback({ status: { isInBlock: true }, txHash: { toHex: () => hash }, events: [] });
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    expect(tx.send).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  it.each(['isFinalityTimeout', 'isDropped', 'isUsurped', 'isInvalid'])(
    'preserves uncertainty when %s follows inclusion', async (status) => {
      const { callback, pending, stop } = await pendingSend();
      callback({ status: { isInBlock: true }, txHash: { toHex: () => hash }, events: [] });
      callback({ status: { [status]: true }, events: [] });
      await expect(pending).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
      expect(stop).toHaveBeenCalledOnce();
    }
  );

  it('keeps invalid pre-inclusion transactions as definite rejections', async () => {
    const { callback, pending } = await pendingSend();
    callback({ status: { isInvalid: true }, events: [] });
    const error = await pending.catch((value) => value);
    expect(error.message).toBe('SORA transaction was rejected');
    expect(soraSubmissionUnknownResponse(error)).toBeNull();
  });

  it('does not settle a provisional dispatch failure until the block finalizes', async () => {
    const { callback, pending } = await pendingSend();
    let settled = false;
    const rejection = pending.catch((error) => { settled = true; return error; });
    callback({ status: { isInBlock: true }, dispatchError: {}, events: [] });
    await Promise.resolve();
    expect(settled).toBe(false);
    callback({ status: { isFinalized: true }, dispatchError: {}, events: [] });
    const error = await rejection;
    expect(error.message).toBe('SORA transaction failed on chain');
    expect(soraSubmissionUnknownResponse(error)).toBeNull();
  });

  it('does not claim success if finalized dispatch events could not be fetched', async () => {
    const { callback, pending } = await pendingSend();
    callback({ status: { isFinalized: true }, internalError: new Error('private provider error'), events: [] });
    await expect(pending).rejects.toBeInstanceOf(SoraSubmissionUnknownError);
  });

  it('preserves transport uncertainty with the signed hash', async () => {
    const { client } = fixture();
    const tx = sendable(() => Promise.reject(new Error('private transport detail')), hash);
    const error = await client.submit(tx).catch((value) => value);
    expect(soraSubmissionUnknownResponse(error)).toEqual({
      status: false, outcome: 'unknown', transactionHash: hash.slice(2),
      errors: [{ message: 'sora_broadcast_ambiguous' }],
    });
    expect(tx.send).toHaveBeenCalledOnce();
  });

  it.each([
    Object.defineProperty(new Error('private RPC rejection detail'), 'code', { value: 1010 }),
    new Error('1010: Invalid Transaction: Inability to pay some fees'),
    '1010: Invalid Transaction: Inability to pay some fees',
    ...[1001, 1002, 1011, 1012, 1014, 1015, 1016, 1018, 1019, 1020, 1021].map(code => ({ code })),
  ])('preserves a definite asynchronous pool rejection after local signing: %s', async (rejection) => {
    const { client } = fixture();
    const tx = sendable(() => Promise.reject(rejection), hash);
    const error = await client.submit(tx).catch(value => value);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('SORA transaction was rejected');
    expect(soraSubmissionUnknownResponse(error)).toBeNull();
    expect(tx.send).toHaveBeenCalledOnce();
  });

  it.each([
    { code: 1013, message: 'already imported' },
    Object.assign(new Error('1010: misleading error text'), { code: 1013 }),
    new Error('1013: Transaction Already Imported'),
    { code: 1040 }, { code: -32603 }, new Error('Connection closed'),
  ])('keeps non-definite RPC errors uncertain: %s', async (rejection) => {
    const { client } = fixture();
    const tx = sendable(() => Promise.reject(rejection), hash);
    await expect(client.submit(tx)).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
    expect(tx.send).toHaveBeenCalledOnce();
  });

  it.each(['isReady', 'isBroadcast', 'isInBlock'])(
    'does not reinterpret a late pool error as rejection after %s', async (status) => {
      const { client } = fixture();
      const tx = sendable((callback) => {
        callback({ status: { [status]: true }, txHash: { toHex: () => hash }, events: [] });
        return Promise.reject(Object.assign(new Error('1010: late RPC error'), { code: 1010 }));
      }, hash);
      await expect(client.submit(tx)).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
      expect(tx.send).toHaveBeenCalledOnce();
    }
  );

  it('preserves a rejection before signing as a definite failure, with nothing sent or recorded', async () => {
    const { client, stored } = fixture();
    const error = new Error('invalid local signing options');
    const tx = sendable();
    tx.signAsync.mockRejectedValue(error);
    await expect(client.submit(tx)).rejects.toBe(error);
    expect(soraSubmissionUnknownResponse(error)).toBeNull();
    expect(tx.send).not.toHaveBeenCalled();
    expect(stored()).toEqual({});
  });

  it('keeps the signed hash uncertain when sending throws at once', async () => {
    const { client } = fixture();
    const tx = sendable(() => { throw new Error('private transport detail'); }, hash);
    await expect(client.submit(tx)).rejects.toMatchObject({ outcome: 'unknown', transactionHash: hash.slice(2) });
  });

  it('drops malformed hashes and excludes diagnostic text from messaging responses', () => {
    const response = soraSubmissionUnknownResponse(new SoraSubmissionUnknownError('<provider-secret>'));
    expect(response).toEqual({ status: false, outcome: 'unknown', errors: [{ message: 'sora_broadcast_ambiguous' }] });
  });
});

describe('recoverable local SORA swaps', () => {
  function prepare() {
    const { client, pair } = fixture();
    const hash = 'a3'.repeat(32);
    const tx = sendable((receive) => {
      receive({ status: { isFinalized: true }, txIndex: 2, events: [terminal('ExtrinsicSuccess')] });
      return Promise.resolve(vi.fn());
    }, '0x' + hash);
    client.api.tx.liquidityProxy.swap.mockReturnValue(tx);
    const checkpoint = { remember: vi.fn(async () => undefined), assertCurrent: vi.fn() };
    const run = () => client.swap.execute(asset(XOR), asset(VAL), '1', '2', '0.5', false, '', 0, undefined, checkpoint);
    return { client, tx, pair, checkpoint, hash, run };
  }

  it('saves the exact signed extrinsic hash before the first network write', async () => {
    const { tx, pair, checkpoint, hash, run } = prepare();
    await expect(run()).resolves.toBe(hash);
    expect(tx.signAsync).toHaveBeenCalledExactlyOnceWith(pair, { nonce: -1 });
    expect(checkpoint.remember).toHaveBeenCalledExactlyOnceWith(expect.anything(), tx);
    expect(checkpoint.remember).toHaveBeenCalledBefore(tx.send);
    expect(tx.send).toHaveBeenCalledOnce();
  });

  it.each(['storage', 'account', 'policy', 'runtime', 'hash'])('never sends if %s changes while saving', async (failure) => {
    const { tx, client, checkpoint, run } = prepare();
    checkpoint.remember.mockImplementationOnce(async () => {
      if (failure === 'storage') throw new Error('full');
      if (failure === 'account') client.account = null;
      if (failure === 'policy') checkpoint.assertCurrent.mockImplementation(() => { throw new Error('paused'); });
      if (failure === 'runtime') client.api.runtimeVersion = { specVersion: 42 };
      if (failure === 'hash') tx.hash.toHex = () => '0x' + 'bc'.repeat(32);
      return undefined;
    });
    await expect(run()).rejects.toThrow();
    expect(tx.send).not.toHaveBeenCalled();
  });
});
