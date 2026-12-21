import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { signAndSendExtrinsic } from '@extension-base/api/substrate/shared/signAndSendExtrinsic';
import { signExtrinsic } from '@extension-base/api/substrate/shared/signExtrinsic';
import type State from '@extension-base/background/handlers/State';
import type { BasicTxResponse } from '@extension-base/background/types/types';
import { SoraClient, XOR, VAL, type Runtime } from '@/sora/client';
import { soraSubmissionUnknownResponse } from '@/sora/submission';
import { type Asset } from '@/sora/types';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import {
  CrossChainPreviousSendUnresolvedError,
  CrossChainSendLedger,
  crossChainSendRecordKey,
  type CrossChainSendRecords,
} from '@/cross-chain/sendLedger';

vi.mock('@extension-base/api/substrate/shared/signExtrinsic', () => ({ signExtrinsic: vi.fn(async () => undefined) }));

const SORA = '7e4e32d0feafd4f9c9414b0be86373f9a1efa904809b683453a9af6856d38ad5';
const ALICE = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
// The same account as SORA writes it.
const ALICE_SORA = encodeAddress(decodeAddress(ALICE), 69);
const FIRST = 'ab'.repeat(32);
const NEXT = 'cd'.repeat(32);
const RECORD_KEY = crossChainSendRecordKey(ALICE, `substrate:${SORA}`);
const asset = (address: string, decimals = 18): Asset => ({ address, decimals, symbol: 'TEST', name: 'Test', isMintable: false });
const success = (index = 2) => ({ phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => index } }, event: { section: 'system', method: 'ExtrinsicSuccess' } });

/** Wallet storage, which outlives a restart of the background worker. */
function walletStorage() {
  let stored: CrossChainSendRecords | undefined;
  const store = {
    load: vi.fn(async () => stored),
    save: vi.fn(async (records: CrossChainSendRecords) => { stored = structuredClone(records); }),
  };
  return { store, stored: () => stored ?? {} };
}

type Answer = 'lost' | 'finalized' | 'failed' | 'refused' | 'invalid' | 'pending';

/** A SORA extrinsic signed with the pool nonce, mortal for 64 blocks, that the node answers as `answer`. */
function operation(answer: Answer, hash = FIRST) {
  const tx: Runtime = {
    isSigned: false, nonce: { toNumber: () => 7 }, hash: { toHex: () => `0x${hash}` },
    era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 }, death: (block: number) => Math.floor((block - 40) / 64) * 64 + 104 } },
    signAsync: vi.fn(async () => { tx.isSigned = true; return tx; }),
    // Signs and sends in one call, as polkadot-js does; the wallet signs first and sends after recording.
    signAndSend: vi.fn(async (_pair: Runtime, _options: Runtime, receive: (result: Runtime) => void) => {
      tx.isSigned = true;
      return tx.send(receive);
    }),
    send: vi.fn(async (receive: (result: Runtime) => void) => {
      if (answer === 'lost') throw new Error('disconnected from wss://node: 1006:: Abnormal Closure');
      if (answer === 'refused') throw Object.assign(new Error('1010: Invalid Transaction: Inability to pay some fees'), { code: 1010 });
      if (answer === 'invalid') receive({ status: { isInvalid: true }, events: [] });
      if (answer === 'finalized') receive({ status: { isFinalized: true }, txIndex: 2, events: [success()] });
      if (answer === 'failed') receive({ status: { isFinalized: true }, txIndex: 2, dispatchError: {}, events: [] });
      return vi.fn();
    }),
  };
  return tx;
}

/** A direct transfer on SORA, signed by signExtrinsic (mocked) with nonce 7, that the node answers as `answer`. */
function transfer(answer: 'lost' | 'finalized', hash = NEXT, nonce = 7) {
  return {
    hash: { toHex: () => `0x${hash}` },
    nonce: { toNumber: () => nonce },
    era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 }, death: (block: number) => Math.floor((block - 40) / 64) * 64 + 104 } },
    registry: { findMetaError: () => ({ section: 'balances', name: 'InsufficientBalance' }) },
    send: vi.fn(async (callback: (result: unknown) => void) => {
      if (answer === 'lost') throw new Error('disconnected from wss://node: 1006:: Abnormal Closure');
      callback({
        status: { type: 'Finalized', isFinalized: true, isInBlock: false, isDropped: false, isInvalid: false, isUsurped: false },
        events: [{ event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } }],
      });
      return vi.fn();
    }),
  };
}

describe('a SORA operation whose outcome is unknown holds back the next send from that account on SORA', () => {
  let storage: ReturnType<typeof walletStorage>;
  let node: { head: number; nonce: number; fail: boolean };
  // One ledger in the background, as `sendsInDoubtLedger` is: SORA operations and direct transfers share it.
  let ledger: CrossChainSendLedger;
  let client: SoraClient;

  const read = <T>(value: () => T) => vi.fn(async () => {
    if (node.fail) throw new Error('No response received from RPC endpoint in 60s');
    return value();
  });

  function soraClient(sendsInDoubt = ledger) {
    const sora = new SoraClient(sendsInDoubt);
    sora.chainId = SORA;
    sora.account = { json: null, pair: { address: ALICE_SORA, isLocked: false } as Runtime };
    sora.api = client?.api ?? {
      isConnected: true,
      genesisHash: { toHex: () => `0x${SORA}` },
      rpc: { chain: { getFinalizedHead: read(() => '0xf1'), getHeader: read(() => ({ number: { toNumber: () => node.head } })) } },
      query: { system: { account: Object.assign(
        read(() => ({ nonce: { toNumber: () => node.nonce } })), { at: read(() => ({ nonce: { toNumber: () => node.nonce } })) }
      ) } },
      tx: {
        staking: { bondExtra: vi.fn() },
        demeterFarmingPlatform: { deposit: vi.fn() },
        liquidityProxy: { swap: vi.fn() },
      },
    };
    sora.dex.ids.set(XOR, 0);
    return sora;
  }

  async function lostOperation() {
    const error = await client.submit(operation('lost')).catch((value) => value);
    expect(error).toMatchObject({ name: 'SoraSubmissionUnknownError', transactionHash: FIRST });
    expect(storage.stored()).toEqual({
      [RECORD_KEY]: {
        address: ALICE, routeId: `substrate:${SORA}`, originNet: SORA, nonce: 7, hash: FIRST,
        expiresAtBlock: 1_064, recordedAt: expect.any(Number),
      },
    });
  }

  const wallet = () => ({ keyringService: { isResetting: false, walletResetRevision: 0 } }) as unknown as State;
  const sendDirect = (extrinsic: unknown, callback = vi.fn()) =>
    signAndSendExtrinsic(
      {
        address: ALICE, apiProps: { api: client.api } as never, callback, chainId: SORA, network: 'SORA Mainnet',
        extrinsic: extrinsic as never, isMobile: false,
      },
      wallet(),
      ledger
    ).then(() => callback.mock.calls[0]?.[0] as BasicTxResponse | undefined);

  beforeEach(() => {
    vi.mocked(signExtrinsic).mockClear();
    storage = walletStorage();
    ledger = new CrossChainSendLedger(storage.store);
    node = { head: 1_000, nonce: 7, fail: false };
    client = undefined as unknown as SoraClient;
    client = soraClient();
  });

  it('refuses a retry while the first may still be included, with its hash, and signs nothing', async () => {
    await lostOperation();
    const retry = operation('finalized', NEXT);

    const error = await client.submit(retry).catch((value) => value);
    expect(error).toBeInstanceOf(CrossChainPreviousSendUnresolvedError);
    expect(error).toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: FIRST });
    expect(retry.send).not.toHaveBeenCalled();
    expect(retry.signAsync).not.toHaveBeenCalled();
    // Swap, staking, pool and farming screens show the earlier hash as an unknown outcome.
    expect(soraSubmissionUnknownResponse(error)).toEqual({
      status: false, outcome: 'unknown', transactionHash: FIRST, errors: [{ message: 'substrate_previous_send_unresolved' }],
    });
  });

  it.each([
    ['a bond', (sora: SoraClient) => sora.staking.bondExtra({ value: '1' }), 'staking', 'bondExtra'],
    ['a farm stake', (sora: SoraClient) => sora.demeterFarming.stake(asset(VAL), asset(VAL), '1'), 'demeterFarmingPlatform', 'deposit'],
    ['a swap', (sora: SoraClient) => sora.swap.execute(asset(XOR), asset(VAL), '1', '2', '0.5'), 'liquidityProxy', 'swap'],
  ] as const)('refuses %s while an earlier send may still be included', async (_label, run, pallet, call) => {
    await lostOperation();
    const retry = operation('finalized', NEXT);
    client.api.tx[pallet][call].mockReturnValue(retry);

    await expect(run(client)).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: FIRST });
    expect(retry.send).not.toHaveBeenCalled();
    expect(retry.signAsync).not.toHaveBeenCalled();
  });

  it('reports the first once its nonce was used, with its hash, then lets the next go', async () => {
    await lostOperation();
    node.nonce = 8;

    await expect(client.submit(operation('finalized', NEXT))).rejects.toMatchObject({ transactionHash: FIRST });
    expect(storage.stored()).toEqual({});
    const next = operation('finalized', NEXT);
    await expect(client.submit(next)).resolves.toBeUndefined();
    expect(next.send).toHaveBeenCalledOnce();
    expect(storage.stored()).toEqual({});
  });

  it('lets the next go once the first expired without using its nonce', async () => {
    await lostOperation();

    node.head = 1_063;
    await expect(client.submit(operation('finalized', NEXT))).rejects.toMatchObject({ transactionHash: FIRST });
    node.head = 1_064;
    const next = operation('finalized', NEXT);
    await expect(client.submit(next)).resolves.toBeUndefined();
    expect(next.send).toHaveBeenCalledOnce();
  });

  it('refuses and keeps the record while SORA cannot be read', async () => {
    await lostOperation();
    node.fail = true;

    const retry = operation('finalized', NEXT);
    await expect(client.submit(retry)).rejects.toMatchObject({ transactionHash: FIRST });
    expect(retry.send).not.toHaveBeenCalled();
    expect(storage.stored()[RECORD_KEY]).toMatchObject({ hash: FIRST });
  });

  it('still refuses the retry after the background restarts', async () => {
    await lostOperation();
    const restarted = soraClient(new CrossChainSendLedger(storage.store));

    await expect(restarted.submit(operation('finalized', NEXT))).rejects.toMatchObject({ transactionHash: FIRST });
  });

  it('records the send after signing and after the swap checkpoint, before it leaves', async () => {
    const order: string[] = [];
    const tx = operation('finalized');
    tx.signAsync.mockImplementation(async () => { order.push('sign'); tx.isSigned = true; return tx; });
    const send = tx.send.getMockImplementation()!;
    tx.send.mockImplementation(async (receive: (result: Runtime) => void) => { order.push('send'); return send(receive); });
    const save = storage.store.save.getMockImplementation()!;
    storage.store.save.mockImplementation(async (records: CrossChainSendRecords) => {
      order.push(Object.keys(records).length ? 'record' : 'clear');
      await save(records);
    });
    const checkpoint = { remember: vi.fn(async () => { order.push('checkpoint'); }), assertCurrent: vi.fn() };

    await expect(client.submit(tx, undefined, undefined, checkpoint)).resolves.toBeUndefined();
    expect(order).toEqual(['sign', 'checkpoint', 'record', 'send', 'clear']);
  });

  it.each([
    ['in a finalized block', 'finalized', false],
    ['failed in a finalized block', 'failed', false],
    ['refused by the node when it was submitted', 'refused', false],
    ['found invalid by the pool, which another node may still include', 'invalid', true],
    ['lost', 'lost', true],
  ] as const)('forgets the record only when the outcome settles the send: %s', async (_label, answer, kept) => {
    await client.submit(operation(answer)).catch(() => undefined);

    expect(Boolean(storage.stored()[RECORD_KEY])).toBe(kept);
  });

  it('does not send an operation whose expiry cannot be recorded', async () => {
    node.fail = true;
    const tx = operation('finalized');

    await expect(client.submit(tx)).rejects.toThrow('substrate_send_record_unavailable');
    expect(tx.send).not.toHaveBeenCalled();
    expect(storage.store.save).not.toHaveBeenCalled();
  });

  it('runs one send at a time from an account on SORA', async () => {
    let answer!: () => void;
    const first = operation('pending');
    first.send.mockImplementation(async (receive: (result: Runtime) => void) => {
      answer = () => receive({ status: { isFinalized: true }, txIndex: 2, events: [success()] });
      return vi.fn();
    });
    const sending = client.submit(first);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalledOnce());

    const second = operation('finalized', NEXT);
    await expect(client.submit(second)).rejects.toThrow('substrate_send_in_progress');
    await expect(sendDirect(transfer('finalized'))).rejects.toThrow('substrate_send_in_progress');
    expect(second.send).not.toHaveBeenCalled();

    answer();
    await expect(sending).resolves.toBeUndefined();
    await expect(client.submit(second)).resolves.toBeUndefined();
  });

  // A direct transfer and a SORA operation both take the account's next SORA nonce.
  it('holds back a direct transfer on SORA behind a SORA operation, and the other way round', async () => {
    await lostOperation();

    await expect(sendDirect(transfer('finalized'))).rejects.toMatchObject({
      message: 'substrate_previous_send_unresolved', transactionHash: FIRST,
    });
    expect(signExtrinsic).not.toHaveBeenCalled();

    node.nonce = 8;
    await expect(sendDirect(transfer('finalized'))).rejects.toMatchObject({ transactionHash: FIRST });
    // The transfer is recorded under the same key as the operation.
    const response = await sendDirect(transfer('lost', NEXT, 8));
    expect(response).toMatchObject({ outcome: 'unknown', transactionHash: NEXT });
    expect(Object.keys(storage.stored())).toEqual([RECORD_KEY]);

    const swap = operation('finalized', FIRST);
    await expect(client.submit(swap)).rejects.toMatchObject({ transactionHash: NEXT });
    expect(swap.send).not.toHaveBeenCalled();
  });

  it('holds back a SORA operation behind a cross-chain send from the account on SORA', async () => {
    const route = 'reviewed-v1:sora-substrate-bridge:sora:polkadot:xor';
    // Recorded under its route and the network's name, as cross-chain sends are.
    await ledger.record({
      address: ALICE, routeId: route, originNet: SORA_NETWORK_NAME.toUpperCase(), nonce: 7, hash: NEXT,
      expiresAtBlock: 1_064, recordedAt: Date.now(),
    });

    const tx = operation('finalized');
    await expect(client.submit(tx)).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: NEXT });
    expect(tx.send).not.toHaveBeenCalled();
    node.nonce = 8;
    await expect(client.submit(tx)).rejects.toMatchObject({ transactionHash: NEXT });
    await expect(client.submit(tx)).resolves.toBeUndefined();
  });

  it('is not held back by a send from the account on another network', async () => {
    const polkadot = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
    await ledger.record({
      address: ALICE, routeId: `substrate:${polkadot}`, originNet: polkadot, nonce: 7, hash: NEXT,
      expiresAtBlock: 1_064, recordedAt: Date.now(),
    });

    await expect(client.submit(operation('finalized'))).resolves.toBeUndefined();
  });
});
