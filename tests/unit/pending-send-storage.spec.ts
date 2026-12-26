import { createStorageBitcoinPendingSendStore, type BitcoinPendingSend } from '@extension-base/api/bitcoin/pendingSends';
import { createStorageSolanaPendingSendStore, type SolanaPendingSend } from '@extension-base/api/solana/pendingSends';

import vectors from '../../docs/universal-wallet-v2-vectors.json';
import * as keyring from '@/util/bitcoinKeyring';
import { buildBitcoinP2wpkhTransaction } from '@/util/bitcoinTransaction';

const publicTransaction = (vout = 0) => buildBitcoinP2wpkhTransaction({
  mnemonicOrSeed: vectors.vectors[0].mnemonic,
  inputs: [{ txid: '11'.repeat(32), value: 100_000, vout }],
  outputs: [{ address: vectors.vectors[1].expected.bitcoin.mainnet.firstReceiveAddress, value: 99_000 }],
  feeSat: 1_000,
});

// Produce real signed fixtures once, outside the storage assertions. Key
// derivation is covered separately and should not consume this test's timeout.
let bitcoinTransactions: ReturnType<typeof publicTransaction>[];
beforeAll(() => {
  // All 55 inputs use the same public vector and path. Derive its key once,
  // then let the production builder sign each distinct outpoint as usual.
  const key = keyring.deriveBitcoinKey({ mnemonicOrSeed: vectors.vectors[0].mnemonic });
  // The builder wipes each signing buffer. Give it a fresh copy on every call.
  const derive = vi.spyOn(keyring, 'deriveBitcoinKey').mockImplementation(() => ({
    ...key,
    privateKey: key.privateKey.slice(),
  }));
  try {
    bitcoinTransactions = Array.from({ length: 55 }, (_, index) => publicTransaction(index));
    expect(new Set(bitcoinTransactions.map(tx => tx.txid)).size).toBe(55);
  } finally {
    key.privateKey.fill(0);
    derive.mockRestore();
  }
}, 60_000);

// These stores are the durable duplicate-payment barrier after a worker restart.
// Exercise actual read-modify-write behavior with public signed-data fixtures.
describe.each(['bitcoin', 'solana'] as const)('%s pending send evidence', chain => {
  it.each([{}, [null], [{ network: 'mainnet', accountAddress: 'damaged public record' }]])('refuses damaged pending storage without overwriting it: %j', async damaged => {
    const key = chain === 'bitcoin' ? 'bitcoinPendingSends' : 'solanaPendingSends';
    const backend = { get: async () => ({ [key]: structuredClone(damaged) }), set: vi.fn(async () => {}) };
    const store = chain === 'bitcoin' ? createStorageBitcoinPendingSendStore(backend as never)
      : createStorageSolanaPendingSendStore(backend as never);
    await expect(store.list()).rejects.toThrow('Invalid saved pending transaction records');
    await expect(store.remove(['public id'])).rejects.toThrow('Invalid saved pending transaction records');
    expect(backend.set).not.toHaveBeenCalled();
  });

  it.each(chain === 'bitcoin' ? ['empty inputs', 'wrong transaction id', 'wrong input index'] : ['negative expiry'])('rejects inconsistent transaction evidence: %s', async damage => {
    const tx = bitcoinTransactions[0];
    const record = chain === 'bitcoin'
      ? { accountAddress: 'a', network: 'mainnet', txHex: tx.txHex, txid: tx.txid,
        outpoints: [{ txid: '11'.repeat(32), vout: 0 }] }
      : { accountAddress: 'a', network: 'mainnet', signature: 'public signature', transactionBase64: 'AQID', lastValidBlockHeight: -1 };
    if (damage === 'empty inputs') record.outpoints = [];
    if (damage === 'wrong transaction id') record.txid = '22'.repeat(32);
    if (damage === 'wrong input index') record.outpoints![0].vout = 1;
    const key = chain === 'bitcoin' ? 'bitcoinPendingSends' : 'solanaPendingSends';
    const backend = { get: async () => ({ [key]: [record] }), set: vi.fn(async () => {}) };
    const store = chain === 'bitcoin' ? createStorageBitcoinPendingSendStore(backend as never)
      : createStorageSolanaPendingSendStore(backend as never);
    await expect(store.list()).rejects.toThrow('Invalid saved pending transaction records');
    expect(backend.set).not.toHaveBeenCalled();
  });

  it('preserves original duplicates, other networks and more than fifty unresolved sends', async () => {
    const key = chain === 'bitcoin' ? 'bitcoinPendingSends' : 'solanaPendingSends';
    let stored: unknown[] = [];
    const backend = { get: async () => ({ [key]: structuredClone(stored) }),
      set: async (value: Record<string, unknown[]>) => { stored = structuredClone(value[key]); } };
    const bitcoinStore = createStorageBitcoinPendingSendStore(backend as never);
    const solanaStore = createStorageSolanaPendingSendStore(backend as never);
    const id = (index: number) => index.toString(16).padStart(64, '0');
    const record = (index: number) => {
      const tx = bitcoinTransactions[index];
      return chain === 'bitcoin'
      ? { accountAddress: 'public account', amountSat: 1, createdAt: index, network: 'mainnet',
        outpoints: [{ txid: '11'.repeat(32), vout: index }], recipient: 'public recipient', txHex: tx.txHex, txid: tx.txid }
      : { accountAddress: 'public account', createdAt: index, network: 'mainnet',
        lastValidBlockHeight: 456, signature: id(index), transactionBase64: 'AQID' };
    };
    const save = (value: ReturnType<typeof record>) => chain === 'bitcoin'
      ? bitcoinStore.save(value as BitcoinPendingSend) : solanaStore.save(value as SolanaPendingSend);
    await Promise.all(Array.from({ length: 55 }, (_, index) => save(record(index))));
    expect(stored).toHaveLength(55);
    const original = structuredClone(stored);
    await save({ ...record(0), createdAt: 999 });
    expect(stored).toEqual(original);
    const other = { ...record(0), network: chain === 'bitcoin' ? 'testnet' : 'devnet' };
    await save(other);
    expect(stored).toEqual([...original, other]);
    if (chain === 'solana') {
      // Marked on its own network alone.
      await solanaStore.refuse(id(1), 'devnet');
      expect(stored).toEqual([...original, other]);
      await solanaStore.refuse(id(1), 'mainnet');
      original[1] = { ...(original[1] as object), refused: true };
      expect(stored).toEqual([...original, other]);
    }
    if (chain === 'bitcoin') await bitcoinStore.remove([record(0).txid!], 'mainnet');
    else await solanaStore.remove([id(0)], 'mainnet');
    expect(stored).toEqual([...original.slice(1), other]);
  });

  it('keeps every update when two stores over the same storage write at once', async () => {
    const key = chain === 'bitcoin' ? 'bitcoinPendingSends' : 'solanaPendingSends';
    let stored: unknown[] = [];
    // Each read yields, so a second store can read the same old value before the first one writes.
    const backend = {
      get: async () => { const value = structuredClone(stored); await new Promise((resolve) => setTimeout(resolve, 5)); return { [key]: value }; },
      set: async (value: Record<string, unknown[]>) => { stored = structuredClone(value[key]); },
    };
    const create = () => chain === 'bitcoin' ? createStorageBitcoinPendingSendStore(backend as never)
      : createStorageSolanaPendingSendStore(backend as never);
    const record = (index: number) => {
      const tx = bitcoinTransactions[index];
      return chain === 'bitcoin'
        ? { accountAddress: 'public account', amountSat: 1, createdAt: index, network: 'mainnet',
          outpoints: [{ txid: '11'.repeat(32), vout: index }], recipient: 'public recipient', txHex: tx.txHex, txid: tx.txid }
        : { accountAddress: 'public account', createdAt: index, network: 'mainnet',
          lastValidBlockHeight: 456, signature: index.toString(16).padStart(64, '0'), transactionBase64: 'AQID' };
    };
    const id = (value: ReturnType<typeof record>) => ('txid' in value ? value.txid : value.signature);
    const [first, second] = [create(), create()];
    const save = (store: ReturnType<typeof create>, value: ReturnType<typeof record>) => store.save(value as never);

    // Two new records: neither may be lost.
    await Promise.all([save(first, record(0)), save(second, record(1))]);
    expect(stored.map((value) => id(value as never))).toEqual([id(record(0)), id(record(1))]);

    // A removal and a save: the removed record must not come back.
    await Promise.all([first.remove([id(record(0))]), save(second, record(2))]);
    expect(stored.map((value) => id(value as never))).toEqual([id(record(1)), id(record(2))]);
  });
});
