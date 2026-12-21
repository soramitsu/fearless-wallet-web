import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import {
  assertNoUnresolvedSend,
  CrossChainSendLedger,
  crossChainSendRecordKey,
  sendOriginKey,
  substrateSendRoute,
  type CrossChainSendRecord,
  type CrossChainSendRecords,
  type CrossChainSendResolutionApi,
  type SendOrigin,
} from '@/cross-chain/sendLedger';

const ALICE = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const BOB = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
const ROUTE = 'reviewed-v1:wallet-xcm:polkadot:asset-hub:dot';
const NOW = 1_800_000_000_000;
const POLKADOT = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const KUSAMA = 'b0a8d493285c2df73290dfb7e61f870f17b41801197a149ca93654499ea3dafe';
// Alice on Polkadot: every route from her there takes her next Polkadot nonce.
const ORIGIN: SendOrigin = { address: ALICE, genesis: POLKADOT, network: 'Polkadot' };

const record = (overrides: Partial<CrossChainSendRecord> = {}): CrossChainSendRecord => ({
  address: ALICE,
  routeId: ROUTE,
  originNet: 'Polkadot',
  nonce: 7,
  hash: 'ab'.repeat(32),
  expiresAtBlock: 1_064,
  recordedAt: NOW,
  ...overrides,
});

function memoryStore(initial: unknown = undefined) {
  let stored: unknown = initial;
  const store = {
    load: vi.fn(async () => stored),
    save: vi.fn(async (records: CrossChainSendRecords) => {
      stored = JSON.parse(JSON.stringify(records));
    }),
  };

  return { store, stored: () => stored as CrossChainSendRecords | undefined };
}

const chain = ({ head = 1_000, nonce = 7, fail = false }: { head?: number; nonce?: number; fail?: boolean } = {}) =>
  ({
    rpc: {
      chain: {
        getHeader: vi.fn(async () => {
          if (fail) throw new Error('No response received from RPC endpoint in 60s');

          return { number: { toNumber: () => head } };
        }),
      },
    },
    query: { system: { account: vi.fn(async () => ({ nonce: { toNumber: () => nonce } })) } },
  }) satisfies CrossChainSendResolutionApi;

describe('cross-chain send ledger', () => {
  it('lets one send run per account at a time', () => {
    const ledger = new CrossChainSendLedger(memoryStore().store);
    const release = ledger.beginSend(ALICE);

    expect(() => ledger.beginSend(ALICE)).toThrow('cross_chain_send_in_progress');
    expect(ledger.isSending(ALICE)).toBe(true);

    const releaseBob = ledger.beginSend(BOB);
    release();
    release();

    expect(ledger.isSending(ALICE)).toBe(false);
    expect(ledger.isSending(BOB)).toBe(true);
    expect(() => ledger.beginSend(ALICE)).not.toThrow();
    releaseBob();
  });

  it('reports nothing for a route without a record and never asks the chain', async () => {
    const api = chain();
    const ledger = new CrossChainSendLedger(memoryStore().store);

    await expect(ledger.inspect(ORIGIN, api)).resolves.toEqual({ state: 'none' });
    expect(api.rpc.chain.getHeader).not.toHaveBeenCalled();
  });

  it('keeps a recorded send pending while it can still be included', async () => {
    const { store } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    await ledger.record(record());

    await expect(ledger.inspect(ORIGIN, chain({ head: 1_063, nonce: 7 }))).resolves.toEqual({
      state: 'pending',
      record: record(),
    });
    await expect(ledger.inspect({ ...ORIGIN, genesis: KUSAMA, network: 'Kusama' }, chain())).resolves.toEqual({
      state: 'none',
    });
    await expect(ledger.inspect({ ...ORIGIN, address: BOB }, chain())).resolves.toEqual({ state: 'none' });
  });

  it('reports a used nonce as final and leaves clearing to the send that reports it', async () => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    await ledger.record(record());

    await expect(ledger.inspect(ORIGIN, chain({ head: 1_010, nonce: 8 }))).resolves.toEqual({
      state: 'consumed',
      record: record(),
    });
    expect(stored()?.[crossChainSendRecordKey(ALICE, ROUTE)]).toEqual(record());
  });

  it('forgets a send that expired without using its nonce: it can never be included', async () => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    await ledger.record(record());

    await expect(ledger.inspect(ORIGIN, chain({ head: 1_064, nonce: 7 }))).resolves.toEqual({ state: 'none' });
    expect(stored()).toEqual({});
  });

  it.each([
    ['spent its whole balance and was removed', 7, 0],
    ['was removed and has sent again since', 7, 3],
    ['had never sent anything before', 0, 0],
  ])('reports an expired send once when the account %s: nobody can tell whether it was included', async (_case, signed, nonce) => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    const sent = record({ nonce: signed });
    await ledger.record(sent);

    await expect(ledger.inspect(ORIGIN, chain({ head: 1_063, nonce }))).resolves.toEqual({ state: 'pending', record: sent });
    await expect(ledger.inspect(ORIGIN, chain({ head: 1_064, nonce }))).resolves.toEqual({ state: 'consumed', record: sent });
    expect(Object.values(stored() ?? {})).toEqual([sent]);

    const gate = () => assertNoUnresolvedSend(ledger, ORIGIN, chain({ head: 1_064, nonce }), 'substrate_previous_send_unresolved');

    await expect(gate()).rejects.toMatchObject({ message: 'substrate_previous_send_unresolved', transactionHash: sent.hash });
    await expect(gate()).resolves.toBeUndefined();
  });

  it('reads the head before the nonce so the nonce covers every block up to it', async () => {
    const order: string[] = [];
    const api = chain({ head: 2_000 });
    api.rpc.chain.getHeader.mockImplementation(async () => {
      order.push('head');

      return { number: { toNumber: () => 2_000 } };
    });
    api.query.system.account.mockImplementation(async () => {
      order.push('nonce');

      return { nonce: { toNumber: () => 7 } };
    });
    const ledger = new CrossChainSendLedger(memoryStore().store);
    await ledger.record(record());

    await ledger.inspect(ORIGIN, api);

    expect(order).toEqual(['head', 'nonce']);
    expect(api.query.system.account).toHaveBeenCalledWith(ALICE);
  });

  it('keeps an immortal send pending until its nonce is used', async () => {
    const ledger = new CrossChainSendLedger(memoryStore().store);
    await ledger.record(record({ expiresAtBlock: null }));

    await expect(ledger.inspect(ORIGIN, chain({ head: 10_000_000, nonce: 7 }))).resolves.toMatchObject({
      state: 'pending',
    });
    await expect(ledger.inspect(ORIGIN, chain({ head: 10_000_000, nonce: 9 }))).resolves.toMatchObject({
      state: 'consumed',
    });
  });

  it('keeps the route blocked when the chain cannot be read', async () => {
    const ledger = new CrossChainSendLedger(memoryStore().store);
    await ledger.record(record());

    await expect(ledger.inspect(ORIGIN, chain({ fail: true }))).resolves.toMatchObject({ state: 'pending' });
    await expect(ledger.inspect(ORIGIN, undefined as unknown as CrossChainSendResolutionApi)).resolves.toMatchObject({
      state: 'pending',
    });
  });

  it('clears only the record of the same extrinsic', async () => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    await ledger.record(record({ hash: 'cd'.repeat(32) }));

    await ledger.clear(ALICE, ROUTE, 'ab'.repeat(32));
    expect(stored()?.[crossChainSendRecordKey(ALICE, ROUTE)]?.hash).toBe('cd'.repeat(32));

    await ledger.clear(ALICE, ROUTE, 'cd'.repeat(32));
    expect(stored()).toEqual({});
  });

  it('refuses to write a malformed record', async () => {
    const { store } = memoryStore();
    const ledger = new CrossChainSendLedger(store);

    await expect(ledger.record(record({ hash: '0xabc' }))).rejects.toThrow('cross_chain_send_record_invalid');
    await expect(ledger.record(record({ nonce: -1 }))).rejects.toThrow('cross_chain_send_record_invalid');
    expect(store.save).not.toHaveBeenCalled();
  });

  it('passes a storage failure to the sender, which must then not send', async () => {
    const { store } = memoryStore();
    store.save.mockRejectedValueOnce(new Error('QuotaExceededError'));
    const ledger = new CrossChainSendLedger(store);

    await expect(ledger.record(record())).rejects.toThrow('QuotaExceededError');
    await expect(ledger.record(record())).resolves.toBeUndefined();
  });

  it('keeps records written concurrently for different accounts', async () => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);

    await Promise.all([ledger.record(record()), ledger.record(record({ address: BOB, hash: 'cd'.repeat(32) }))]);

    expect(Object.keys(stored() ?? {})).toHaveLength(2);
  });

  describe('settles a record of eight days ago from the chain, never by its age', () => {
    const old = () => {
      const { store, stored } = memoryStore({ [crossChainSendRecordKey(ALICE, ROUTE)]: record({ recordedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 }) });

      return { ledger: new CrossChainSendLedger(store), stored };
    };
    const send = (ledger: CrossChainSendLedger, api: CrossChainSendResolutionApi) =>
      assertNoUnresolvedSend(ledger, ORIGIN, api, 'substrate_previous_send_unresolved');

    it('says once that it went through, then lets the next send go', async () => {
      const { ledger, stored } = old();
      const api = chain({ head: 120_000, nonce: 8 });

      await expect(send(ledger, api)).rejects.toMatchObject({ transactionHash: 'ab'.repeat(32) });
      expect(stored()).toEqual({});
      await expect(send(ledger, api)).resolves.toBeUndefined();
    });

    it('forgets one that never landed without a word', async () => {
      const { ledger, stored } = old();

      await expect(send(ledger, chain({ head: 120_000, nonce: 7 }))).resolves.toBeUndefined();
      expect(stored()).toEqual({});
    });

    it('keeps it while the chain cannot be read', async () => {
      const { ledger, stored } = old();

      await expect(send(ledger, chain({ fail: true }))).rejects.toMatchObject({ transactionHash: 'ab'.repeat(32) });
      expect(Object.keys(stored() ?? {})).toHaveLength(1);
      await expect(send(ledger, chain({ head: 120_000, nonce: 8 }))).rejects.toMatchObject({ transactionHash: 'ab'.repeat(32) });
      expect(stored()).toEqual({});
    });
  });

  it('ignores malformed stored entries, and keeps every other record', async () => {
    const immortal = record({ address: BOB, expiresAtBlock: null });
    const { store, stored } = memoryStore({
      [crossChainSendRecordKey(BOB, ROUTE)]: immortal,
      [crossChainSendRecordKey(ALICE, 'tampered')]: record(),
      junk: 'value',
    });
    const ledger = new CrossChainSendLedger(store);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(ledger.inspect(ORIGIN, chain())).resolves.toEqual({ state: 'none' });
    await expect(ledger.inspect({ ...ORIGIN, address: BOB }, chain())).resolves.toMatchObject({ state: 'pending' });

    await ledger.record(record({ routeId: 'next-route' }));
    expect(Object.keys(stored() ?? {}).sort()).toEqual(
      [crossChainSendRecordKey(BOB, ROUTE), crossChainSendRecordKey(ALICE, 'next-route')].sort()
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('holds back every route from the account on that chain, whatever encoding or route recorded it', async () => {
    const ledger = new CrossChainSendLedger(memoryStore().store);
    // A cross-chain send recorded under its route and the network's name, as before.
    await ledger.record(record());
    const polkadotAlice = encodeAddress(decodeAddress(ALICE), 0);

    // A direct send, a SORA operation or another route from Alice on Polkadot.
    await expect(
      ledger.inspect({ address: polkadotAlice, genesis: POLKADOT, network: 'Polkadot' }, chain({ head: 1_063 }))
    ).resolves.toMatchObject({ state: 'pending', record: { hash: 'ab'.repeat(32) } });
    await expect(ledger.inspect({ ...ORIGIN, network: 'POLKADOT' }, chain({ head: 1_063 }))).resolves.toMatchObject({
      state: 'pending',
    });
  });

  it('holds a cross-chain route back behind a direct send from the account on that chain', async () => {
    const ledger = new CrossChainSendLedger(memoryStore().store);
    await ledger.record(record({ ...substrateSendRoute(ALICE, POLKADOT), hash: 'cd'.repeat(32) }));

    await expect(ledger.inspect(ORIGIN, chain({ head: 1_063 }))).resolves.toMatchObject({
      state: 'pending',
      record: { hash: 'cd'.repeat(32) },
    });
  });

  it('never resolves a send on another chain from this chain\'s nonce', async () => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    const kusama = record({ originNet: 'Kusama' });
    await ledger.record(kusama);

    await expect(ledger.inspect(ORIGIN, chain({ head: 5_000, nonce: 9 }))).resolves.toEqual({ state: 'none' });
    expect(stored()?.[crossChainSendRecordKey(ALICE, ROUTE)]).toEqual(kusama);
  });

  it('reports a send that may still be included before one whose nonce was used, and forgets expired ones', async () => {
    const { store, stored } = memoryStore();
    const ledger = new CrossChainSendLedger(store);
    await ledger.record(record({ nonce: 6, hash: '11'.repeat(32) }));
    await ledger.record(record({ routeId: 'expired', nonce: 7, hash: '22'.repeat(32), expiresAtBlock: 1_010 }));
    await ledger.record(record({ ...substrateSendRoute(ALICE, POLKADOT), nonce: 7, hash: '33'.repeat(32) }));

    await expect(ledger.inspect(ORIGIN, chain({ head: 1_020, nonce: 7 }))).resolves.toMatchObject({
      state: 'pending',
      record: { hash: '33'.repeat(32) },
    });
    expect(Object.values(stored() ?? {}).map(({ hash }) => hash)).toEqual(['11'.repeat(32), '33'.repeat(32)]);
    await expect(ledger.inspect(ORIGIN, chain({ head: 1_020, nonce: 8 }))).resolves.toMatchObject({
      state: 'consumed',
      record: { hash: '11'.repeat(32) },
    });
  });

  it('claims one send at a time per account and chain, whatever encoding the account is written in', () => {
    const ledger = new CrossChainSendLedger(memoryStore().store);
    const release = ledger.beginSend(sendOriginKey(ORIGIN), 'substrate_send_in_progress');
    const polkadotAlice = encodeAddress(decodeAddress(ALICE), 0);

    expect(() => ledger.beginSend(sendOriginKey({ address: polkadotAlice, genesis: POLKADOT.toUpperCase() })))
      .toThrow('cross_chain_send_in_progress');
    expect(() => ledger.beginSend(sendOriginKey({ address: ALICE, genesis: KUSAMA }))()).not.toThrow();
    release();
  });

  it.each([undefined, null, {}, [], 'text'])('treats stored value %j as no records', async (initial) => {
    const ledger = new CrossChainSendLedger(memoryStore(initial).store);

    await expect(ledger.inspect(ORIGIN, chain())).resolves.toEqual({ state: 'none' });
  });
});
