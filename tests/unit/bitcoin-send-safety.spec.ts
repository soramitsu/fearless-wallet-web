import { NOTHING_TO_TELL } from '@extension-base/utils/onceShown';
import * as bitcoin from 'bitcoinjs-lib';

import {
  BitcoinBroadcastError,
  BitcoinEsploraClient,
  type BitcoinEsploraUtxo,
  type BitcoinOutspend,
} from '@extension-base/services/bitcoin-indexer-service';
import {
  createStorageBitcoinPendingSendStore,
  resolveBitcoinPendingSends,
  type BitcoinPendingSend,
} from '@extension-base/api/bitcoin/pendingSends';
import { makeBitcoinTransfer, quoteBitcoinTransfer } from '@extension-base/api/bitcoin/transfer';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';
import { WalletEcosystem } from '@/interfaces';
import {
  BITCOIN_MAX_FEE_RATE_SAT_PER_VBYTE,
  prepareBitcoinSend,
  quoteBitcoinSend,
  selectBitcoinFeeRateSatPerVbyte,
  summarizeBitcoinSpendable,
} from '@/util/bitcoinSend';
import { deriveBitcoinReceiveAddress } from '@/util/bitcoinKeyring';
import { buildBitcoinP2wpkhTransaction, estimateBitcoinTransactionVSize } from '@/util/bitcoinTransaction';

const mnemonic = vectors.vectors[0].mnemonic;
const mainnetAddress = vectors.vectors[0].expected.bitcoin.mainnet.firstReceiveAddress;
const testnetAddress = vectors.vectors[0].expected.bitcoin.testnet.firstReceiveAddress;
const recipient = vectors.vectors[1].expected.bitcoin.mainnet.firstReceiveAddress;
const taprootRecipient = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const legacyRecipient = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
// Keep the existing per-test floors on normal runs. A loaded release host can
// set a longer budget through the bounded setting validated in vitest.config.ts.
declare const __FEARLESS_TEST_BUDGET__: number;
const signingTimeout = Math.max(15_000, __FEARLESS_TEST_BUDGET__);
const searchTimeout = Math.max(30_000, signingTimeout);
const originalBitcoinFlag = process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS;

const utxo = (value: number, txid: string, vout = 0, confirmed = true): BitcoinEsploraUtxo => ({
  status: confirmed ? { confirmed: true, block_height: 100 } : { confirmed: false },
  txid,
  value,
  vout,
});

const network = (): NetworkJson =>
  ({
    active: true,
    assets: [],
    chainId: 'bitcoin:mainnet',
    ecosystem: 'bitcoin',
    key: 'Bitcoin',
    name: 'Bitcoin',
    nodes: [],
    options: [],
    providers: {},
  }) as unknown as NetworkJson;

const createState = () =>
  ({
    balanceService: { fetchBalance: vi.fn(async () => []) },
    keyringService: {
      exportMnemonic: vi.fn(() => ({ seed: mnemonic })),
      getAllAccounts: vi.fn(() => [
        {
          address: 'stored-account',
          meta: {
            bitcoinAddress: mainnetAddress,
            bitcoinTestnetAddress: testnetAddress,
            walletEcosystem: WalletEcosystem.Substrate,
          },
        },
      ]),
    },
    networkService: { networkMap: { Bitcoin: network() } },
  }) as unknown as State;

const addressStats = (address: string) => {
  const used = address === mainnetAddress;

  return {
    address,
    chain_stats: { funded_txo_count: used ? 1 : 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: used ? 1 : 0 },
    mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 },
  };
};

const memoryPendingStore = (initial: BitcoinPendingSend[] = []) => {
  let records = [...initial];

  return {
    list: vi.fn(async () => records),
    remove: vi.fn(async (txids: string[]) => {
      records = records.filter(({ txid }) => !txids.includes(txid));
    }),
    save: vi.fn(async (record: BitcoinPendingSend) => {
      records = [...records.filter(({ txid }) => txid !== record.txid), record];
    }),
    get records() {
      return records;
    },
  };
};

const transferClient = ({
  broadcast,
  outspends = {},
  statuses = {},
  utxos = [utxo(100_000, '11'.repeat(32)), utxo(60_000, '22'.repeat(32), 1)],
}: {
  broadcast?: (txHex: string, txid?: string) => Promise<string>;
  outspends?: Record<string, BitcoinOutspend>;
  statuses?: Record<string, { confirmed: boolean } | null>;
  utxos?: BitcoinEsploraUtxo[];
} = {}) => ({
  broadcastTransaction: vi.fn(broadcast ?? (async (txHex: string) => bitcoin.Transaction.fromHex(txHex).getId())),
  getAddress: vi.fn(async (address: string) => addressStats(address)),
  getFeeEstimates: vi.fn(async () => ({ 1: 4, 2: 3 })),
  getOutspend: vi.fn(async (txid: string, vout: number) => outspends[`${txid}:${vout}`] ?? { spent: false }),
  getTransactionStatus: vi.fn(async (txid: string) => statuses[txid] ?? null),
  getUtxos: vi.fn(async (address: string) => (address === mainnetAddress ? utxos : [])),
});

const params = (state = createState(), overrides: Record<string, unknown> = {}) => ({
  amount: '0.0005',
  approvedMaxFee: '1',
  callback: vi.fn(() => NOTHING_TO_TELL),
  from: 'stored-account',
  networkKey: 'Bitcoin',
  state,
  to: recipient,
  ...overrides,
});

const discovery = { gapLimit: 2, maxLookahead: 20 };

const pendingRecord = (overrides: Partial<BitcoinPendingSend> = {}): BitcoinPendingSend => ({
  accountAddress: 'stored-account',
  amountSat: 1,
  createdAt: 1,
  network: 'mainnet',
  outpoints: [{ txid: '22'.repeat(32), vout: 1 }],
  recipient,
  senderAddress: mainnetAddress,
  txHex: '00',
  txid: 'aa'.repeat(32),
  ...overrides,
});

/** A record of before 2026-10-13: it names no sender, and the account that it was filed under is gone. */
const orphanedRecord = (mnemonicOrSeed: string, derivationPath: string): BitcoinPendingSend => {
  const { txHex, txid } = buildBitcoinP2wpkhTransaction({
    mnemonicOrSeed,
    inputs: [{ address: deriveBitcoinReceiveAddress({ mnemonicOrSeed, path: derivationPath }), derivationPath, txid: '22'.repeat(32), value: 100_000, vout: 1 }],
    outputs: [{ address: recipient, value: 99_000 }],
    feeSat: 1_000,
  });

  return pendingRecord({ accountAddress: 'removed-account', senderAddress: undefined, txHex, txid });
};

const inputsOf = (tx: bitcoin.Transaction) =>
  tx.ins.map(({ hash, index }) => `${Buffer.from(hash).reverse().toString('hex')}:${index}`);

beforeEach(() => {
  process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS = 'true';
});

afterEach(() => {
  if (originalBitcoinFlag === undefined) delete process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS;
  else process.env.VUE_APP_ENABLE_BITCOIN_TRANSFERS = originalBitcoinFlag;
});

describe('Bitcoin fee bounds', () => {
  it('raises a below-relay estimate to 1 sat/vB and caps an inflated one at 1,000 sat/vB', () => {
    expect(selectBitcoinFeeRateSatPerVbyte({ 2: 0.4 })).toBe(1);
    expect(selectBitcoinFeeRateSatPerVbyte({ 2: 3.016 })).toBe(3.016);
    expect(selectBitcoinFeeRateSatPerVbyte({ 2: 5_000 })).toBe(BITCOIN_MAX_FEE_RATE_SAT_PER_VBYTE);
    expect(() => selectBitcoinFeeRateSatPerVbyte({ 2: 10_001 })).toThrow('invalid_fee_rate');
  });

  it('refuses a caller-supplied fee rate outside the bounds', async () => {
    const base = {
      amountSat: 50_000,
      client: transferClient(),
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: recipient,
    };

    await expect(prepareBitcoinSend({ ...base, feeRateSatPerVbyte: 0.5 })).rejects.toMatchObject({ code: 'invalid_fee_rate' });
    await expect(prepareBitcoinSend({ ...base, feeRateSatPerVbyte: 1_001 })).rejects.toMatchObject({
      code: 'invalid_fee_rate',
    });
  });
});

describe('Bitcoin coin selection', () => {
  it('skips coins that cost more to spend than they hold', async () => {
    const client = transferClient({ utxos: [utxo(600, '33'.repeat(32)), utxo(80_000, '44'.repeat(32))] });
    const prepared = await prepareBitcoinSend({
      amountSat: 79_000,
      client,
      feeRateSatPerVbyte: 10,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: recipient,
    }).catch((error) => error);

    // 600 sat is below the 680-sat cost of spending it at 10 sat/vB, so only the
    // 80,000-sat coin is usable and it cannot cover 79,000 plus the fee.
    expect(prepared).toMatchObject({ code: 'insufficient_funds' });
  });

  it('pays any recipient type with change back to the wallet change address', async () => {
    const changeAddress = vectors.vectors[0].expected.bitcoin.mainnet.firstReceiveAddress;

    for (const toAddress of [recipient, taprootRecipient, legacyRecipient]) {
      const prepared = await prepareBitcoinSend({
        amountSat: 50_000,
        changeAddress,
        client: transferClient(),
        feeRateSatPerVbyte: 2,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress,
      });
      const tx = bitcoin.Transaction.fromHex(prepared.txHex);

      expect(tx.outs.map(({ value }) => value)).toEqual([50_000, prepared.change]);
      expect(prepared.inputTotal).toBe(50_000 + prepared.change + prepared.fee);
      expect(prepared.fee).toBe(Math.ceil(estimateBitcoinTransactionVSize(1, [prepared.recipientType, 'p2wpkh']) * 2));
    }
  });

  it('sends exactly the quoted maximum with no change and no leftover', async () => {
    const client = transferClient();
    const quote = await quoteBitcoinSend({
      client,
      feeRateSatPerVbyte: 3,
      sources: [{ address: mainnetAddress }],
      toAddress: taprootRecipient,
    });
    const prepared = await prepareBitcoinSend({
      amountSat: quote.maxSendableSat,
      client,
      feeRateSatPerVbyte: 3,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: taprootRecipient,
    });

    expect(quote.spendableSat).toBe(160_000);
    expect(prepared.change).toBe(0);
    expect(prepared.absorbedDustSat).toBe(0);
    expect(prepared.amountSat + prepared.fee).toBe(160_000);
    expect(bitcoin.Transaction.fromHex(prepared.txHex).outs).toHaveLength(1);
  });

  it('separates spendable, awaiting-confirmation and uneconomical coins', () => {
    const summary = summarizeBitcoinSpendable({
      feeRateSatPerVbyte: 5,
      recipientType: 'p2wpkh',
      utxos: [
        { confirmed: true, txid: '11'.repeat(32), value: 50_000, vout: 0 },
        { confirmed: false, txid: '22'.repeat(32), value: 20_000, vout: 0 },
        { confirmed: true, txid: '33'.repeat(32), value: 300, vout: 0 },
      ],
    });

    expect(summary).toEqual({
      awaitingConfirmationSat: 20_000,
      maxSendableSat: 50_000 - Math.ceil(estimateBitcoinTransactionVSize(1, ['p2wpkh']) * 5),
      spendableSat: 50_000,
      uneconomicalSat: 300,
    });
  });

  it('quotes the fee for an amount and explains when it cannot be covered', async () => {
    const client = transferClient();
    const covered = await quoteBitcoinSend({
      amountSat: 50_000,
      client,
      sources: [{ address: mainnetAddress }],
      toAddress: recipient,
    });
    const tooMuch = await quoteBitcoinSend({
      amountSat: 159_999,
      client,
      sources: [{ address: mainnetAddress }],
      toAddress: recipient,
    });

    expect(covered).toMatchObject({ feeRateSatPerVbyte: 3, feeSat: estimateBitcoinTransactionVSize(1, ['p2wpkh', 'p2wpkh']) * 3 });
    expect(covered.unavailableReason).toBeUndefined();
    expect(tooMuch.unavailableReason).toBe('insufficient_funds');
  });
});

describe('Bitcoin send kill switch', () => {
  it('honours a remote veto before touching keys or the indexer', async () => {
    const state = Object.assign(createState(), {
      sendKillSwitchService: { assertSendEnabled: vi.fn(async () => Promise.reject(new Error('bitcoin_transfer_disabled'))) },
    }) as unknown as State;
    const client = transferClient();

    await expect(makeBitcoinTransfer(params(state), client, discovery, memoryPendingStore())).rejects.toThrow(
      'bitcoin_transfer_disabled'
    );
    await expect(quoteBitcoinTransfer(params(state), client, discovery, memoryPendingStore())).rejects.toThrow(
      'bitcoin_transfer_disabled'
    );
    expect(state.keyringService.exportMnemonic).not.toHaveBeenCalled();
    expect(client.getAddress).not.toHaveBeenCalled();
  });
});

describe('Bitcoin ambiguous broadcast guard', () => {
  // These retry/paired-quote cases perform two complete scans and real HD-key work. Retain that coverage with a bounded
  // per-case crypto budget; the default 5 s remains in force for single-operation and timing/locking tests.
  it('is not held by the unfinished transaction of a removed account', async () => {
    const record = orphanedRecord(vectors.vectors[1].mnemonic, "m/84'/0'/0'/0/0");
    const store = memoryPendingStore([record]);
    const client = transferClient();

    await expect(quoteBitcoinTransfer(params(), client, discovery, store)).resolves.toMatchObject({ previousSend: undefined });
    await makeBitcoinTransfer(params(), client, discovery, store);

    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
    expect(client.getTransactionStatus).not.toHaveBeenCalledWith(record.txid);
    // It still holds its own account, if that is added again.
    expect(store.records).toEqual([record]);
  }, searchTimeout);

  it.each([
    ['first receive', "m/84'/0'/0'/0/0"],
    ['later receive', "m/84'/0'/0'/0/7"],
    ['change', "m/84'/0'/0'/1/12"],
    ['wrapped', "m/49'/0'/0'/0/3"],
    ['last searched', "m/49'/0'/0'/1/999"],
  ])('is held by an unfinished transaction that its %s key signed, whoever filed it', async (_, path) => {
    const store = memoryPendingStore([orphanedRecord(mnemonic, path)]);
    // Its coin is not listed any more, so no new transaction can conflict with it.
    const client = transferClient({ utxos: [utxo(100_000, '11'.repeat(32))] });

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_pending');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
    expect(store.records).toHaveLength(1);
  }, searchTimeout);

  it.each(['current', 'legacy', 'orphaned legacy'])('keeps the Bitcoin conflict barrier across account aliases for %s records', async recordKind => {
    const firstState = createState();
    const store = memoryPendingStore();
    const first = transferClient({ broadcast: async () => { throw new BitcoinBroadcastError('bitcoin_broadcast_ambiguous', true); } });
    await expect(makeBitcoinTransfer(params(firstState, { amount: '0.0012' }), first, discovery, store)).rejects.toThrow('bitcoin_broadcast_ambiguous');
    const earlier = structuredClone(store.records[0]);
    if (recordKind !== 'current') delete (store.records[0] as BitcoinPendingSend & { senderAddress?: string }).senderAddress;
    const otherState = createState();
    const [oldAccount] = firstState.keyringService.getAllAccounts();
    const alias = { ...oldAccount, address: 'public-alias', meta: { ...oldAccount.meta, bitcoinAddress: mainnetAddress.toUpperCase() } };
    vi.mocked(otherState.keyringService.getAllAccounts).mockReturnValue(
      (recordKind === 'legacy' ? [oldAccount, alias] : [alias]) as never
    );
    const second = transferClient();
    await makeBitcoinTransfer(params(otherState, { from: alias.address, amount: '0.0001' }), second, discovery, store);
    const replacement = bitcoin.Transaction.fromHex(second.broadcastTransaction.mock.calls[0][0]);
    expect(inputsOf(replacement)).toEqual(expect.arrayContaining(earlier.outpoints.map(({ txid, vout }) => `${txid}:${vout}`)));
  }, signingTimeout);

  it.each(['reset', 'rejected'])('preserves an earlier identical ambiguous send when its retry is %s', async boundary => {
    const state = createState();
    let stored: BitcoinPendingSend[] = [];
    let writes = 0;
    const backend = {
      get: async () => ({ bitcoinPendingSends: structuredClone(stored) }),
      set: async (value: { bitcoinPendingSends: BitcoinPendingSend[] }) => {
        stored = structuredClone(value.bitcoinPendingSends);
        if (++writes === 2 && boundary === 'reset') Object.assign(state.keyringService, { walletResetRevision: 1 });
      },
    };
    const store = createStorageBitcoinPendingSendStore(backend as never);
    const client = transferClient({ broadcast: async () => { throw new BitcoinBroadcastError('bitcoin_broadcast_ambiguous', true); } });
    await expect(makeBitcoinTransfer(params(state), client, discovery, store)).rejects.toThrow('bitcoin_broadcast_ambiguous');
    const earlier = structuredClone(stored);
    client.broadcastTransaction.mockImplementation(async () => { throw new BitcoinBroadcastError('bitcoin_broadcast_rejected', false); });
    await expect(makeBitcoinTransfer(params(state), client, discovery, store)).rejects.toThrow(
      boundary === 'reset' ? 'Wallet changed during transfer' : 'bitcoin_broadcast_rejected'
    );
    expect(stored).toEqual(earlier);
    expect(client.broadcastTransaction).toHaveBeenCalledTimes(boundary === 'reset' ? 1 : 2);
  }, signingTimeout);

  it('allows sending after an orphaned legacy Bitcoin record is proven settled and reported', async () => {
    const record = orphanedRecord(mnemonic, "m/84'/0'/0'/0/0");
    const store = memoryPendingStore([record]);
    const client = transferClient({ statuses: { [record.txid]: { confirmed: true } } });
    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_confirmed');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
    await makeBitcoinTransfer(params(), client, discovery, store);
    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
    expect(store.records).toEqual([]);
  });

  it('refuses overlapping sends while the earlier account operation is preparing', async () => {
    const state = createState();
    const store = memoryPendingStore();
    const client = transferClient();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    client.getFeeEstimates.mockImplementation(async () => { await waiting; return { 1: 4, 2: 3 }; });
    const first = makeBitcoinTransfer(params(state), client, discovery, store);
    await vi.waitFor(() => expect(client.getFeeEstimates).toHaveBeenCalledOnce());
    const second = makeBitcoinTransfer(params(state), client, discovery, store);
    const checked = expect(second).rejects.toThrow('bitcoin_previous_send_pending');
    release();
    await Promise.all([first, checked]);
    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
  });

  it('keeps the signed transaction when no endpoint confirmed the broadcast', async () => {
    const store = memoryPendingStore();
    const client = transferClient({
      broadcast: async () => {
        throw new BitcoinBroadcastError('bitcoin_broadcast_ambiguous', true);
      },
    });

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_broadcast_ambiguous');
    expect(store.records).toHaveLength(1);
    expect(store.records[0]).toMatchObject({ accountAddress: 'stored-account', amountSat: 50_000, network: 'mainnet' });
  });

  // A node's own settings decide some verdicts, and a browser sends a POST again when a kept-alive connection drops: the
  // first copy can have been taken by another node.
  it('makes the next send spend the coins of a transaction that every endpoint rejected', async () => {
    const store = memoryPendingStore();
    const broadcasts: string[] = [];
    const client = transferClient({
      broadcast: async (txHex) => {
        broadcasts.push(txHex);
        if (broadcasts.length === 1) throw new BitcoinBroadcastError('bitcoin_broadcast_rejected', false, 'min relay fee not met');

        return bitcoin.Transaction.fromHex(txHex).getId();
      },
    });

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_broadcast_rejected');
    expect(store.records).toHaveLength(1);
    await makeBitcoinTransfer(params(createState(), { amount: '0.0001' }), client, discovery, store);

    const [first, second] = broadcasts.map((hex) => bitcoin.Transaction.fromHex(hex));

    expect(inputsOf(second)).toEqual(expect.arrayContaining(inputsOf(first)));
    expect(store.records).toEqual([]);
  }, signingTimeout);

  it('says once that a rejected transaction went through all the same, before the next send', async () => {
    const store = memoryPendingStore();
    const rejecting = transferClient({
      broadcast: async () => {
        throw new BitcoinBroadcastError('bitcoin_broadcast_rejected', false, 'min relay fee not met');
      },
    });

    await expect(makeBitcoinTransfer(params(), rejecting, discovery, store)).rejects.toThrow('bitcoin_broadcast_rejected');
    const [{ txid }] = store.records;
    const broadcast = vi.fn(async (txHex: string) => bitcoin.Transaction.fromHex(txHex).getId());
    const client = transferClient({ broadcast, statuses: { [txid]: { confirmed: true } } });

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_confirmed');
    expect(broadcast).not.toHaveBeenCalled();
    expect(store.records).toEqual([]);
  }, signingTimeout);

  it('makes a retry spend the same coins so the two transactions conflict', async () => {
    const store = memoryPendingStore();
    let attempt = 0;
    const broadcasts: string[] = [];
    const client = transferClient({
      broadcast: async (txHex) => {
        broadcasts.push(txHex);
        attempt += 1;
        if (attempt === 1) throw new BitcoinBroadcastError('bitcoin_broadcast_ambiguous', true);

        return bitcoin.Transaction.fromHex(txHex).getId();
      },
    });

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_broadcast_ambiguous');
    // The retry pays a different (smaller) amount; the largest coin would be
    // enough on its own, yet the earlier coin must be spent again.
    await makeBitcoinTransfer(params(createState(), { amount: '0.0001' }), client, discovery, store);

    const [first, second] = broadcasts.map((hex) => bitcoin.Transaction.fromHex(hex));

    expect(inputsOf(second)).toEqual(expect.arrayContaining(inputsOf(first)));
    expect(store.records).toEqual([]);
  }, signingTimeout);

  it('keeps the record of a relayed send when reporting its success throws, so a retry cannot pay twice', async () => {
    const store = memoryPendingStore();
    const relayed: string[] = [];
    const client = transferClient({
      broadcast: async (txHex) => {
        relayed.push(txHex);
        return bitcoin.Transaction.fromHex(txHex).getId();
      },
    });
    const callback = vi.fn(() => { throw new Error('reply port closed'); });

    await expect(makeBitcoinTransfer(params(createState(), { callback }), client, discovery, store)).rejects.toThrow('reply port closed');
    const first = bitcoin.Transaction.fromHex(relayed[0]);
    expect(store.records).toEqual([expect.objectContaining({ txid: first.getId() })]);

    // The first transaction waits in the mempool. A retry for another amount signs nothing.
    client.getTransactionStatus.mockImplementation(async (txid: string) => (txid === first.getId() ? { confirmed: false } : null));
    await expect(makeBitcoinTransfer(params(createState(), { amount: '0.0001' }), client, discovery, store))
      .rejects.toThrow('bitcoin_previous_send_unconfirmed');
    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
  }, signingTimeout);

  // balance-privacy supplement: the console gets fixed messages, never the txid, an address or a raw error.
  it('logs no transaction id, address or raw error after a send', async () => {
    const logs = (['info', 'warn', 'error'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined));
    const later: Array<() => void> = [];
    const schedule = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, delay?: number) => {
      if (delay === 8000) { later.push(work); return 0; }
      return schedule(work, delay);
    }) as typeof setTimeout);
    try {
      const store = memoryPendingStore();
      store.remove.mockRejectedValue(new Error(`storage refused ${'cc'.repeat(32)}`));
      const state = createState();
      vi.mocked(state.balanceService.fetchBalance).mockRejectedValue(new Error(`node refused ${mainnetAddress}`));
      const client = transferClient();

      await makeBitcoinTransfer(params(state), client, discovery, store);
      later.forEach(work => work());
      await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('Failed to refresh Bitcoin balance after transfer'));

      const txid = bitcoin.Transaction.fromHex(client.broadcastTransaction.mock.calls[0][0]).getId();
      const printed = logs.flatMap(log => log.mock.calls).flat().map(String).join('\n');
      expect(console.warn).toHaveBeenCalledWith('Failed to clear a settled Bitcoin pending send');
      expect(printed).not.toContain(txid);
      expect(printed).not.toContain(mainnetAddress);
      expect(printed).not.toContain('refused');
    } finally {
      timers.mockRestore();
      logs.forEach(log => log.mockRestore());
    }
  }, signingTimeout);

  it('sends nothing new while the earlier transaction waits in the mempool', async () => {
    const store = memoryPendingStore([pendingRecord()]);
    // Esplora no longer lists a coin spent by a mempool transaction, so a new
    // transaction could not conflict with it.
    const client = transferClient({ statuses: { ['aa'.repeat(32)]: { confirmed: false } }, utxos: [utxo(100_000, '11'.repeat(32))] });

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_unconfirmed');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
    expect(store.records).toHaveLength(1);
  });

  it('says once that the earlier transaction confirmed, also after a quote, and then sends normally', async () => {
    const store = memoryPendingStore([pendingRecord()]);
    const client = transferClient({ statuses: { ['aa'.repeat(32)]: { confirmed: true } }, utxos: [utxo(100_000, '11'.repeat(32))] });
    const callback = vi.fn(() => NOTHING_TO_TELL);

    // The Send screen quotes several times before the send. A quote says nothing, so it must not forget the record.
    for (const amount of ['0', '0.0005']) {
      const quote = await quoteBitcoinTransfer(params(createState(), { amount }), client, discovery, store);

      expect(quote.unavailableReason).toBeUndefined();
      expect(store.records).toHaveLength(1);
    }

    await expect(makeBitcoinTransfer(params(createState(), { callback }), client, discovery, store))
      .rejects.toThrow('bitcoin_previous_send_confirmed');
    expect(callback).toHaveBeenCalledExactlyOnceWith({
      status: false, transactionHash: 'aa'.repeat(32), errors: [{ code: 'transferError', message: 'bitcoin_previous_send_confirmed' }],
    });
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
    expect(store.records).toEqual([]);

    await makeBitcoinTransfer(params(), client, discovery, store);

    const tx = bitcoin.Transaction.fromHex(client.broadcastTransaction.mock.calls[0][0]);

    expect(tx.ins).toHaveLength(1);
    expect(store.records).toEqual([]);
  }, signingTimeout);

  it('does not say that an earlier transaction went through when a competing spend confirmed', async () => {
    const record = pendingRecord();
    const store = memoryPendingStore([record]);
    const [coin] = record.outpoints;
    const client = transferClient({
      outspends: { [`${coin.txid}:${coin.vout}`]: { spent: true, txid: 'ee'.repeat(32), status: { confirmed: true } } },
      utxos: [utxo(100_000, '11'.repeat(32))],
    });
    const callback = vi.fn(() => NOTHING_TO_TELL);

    await makeBitcoinTransfer(params(createState(), { callback }), client, discovery, store);
    expect(callback).toHaveBeenCalledExactlyOnceWith({ status: true });
    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
    expect(store.records).toEqual([]);
  }, signingTimeout);

  it('keeps the record while no page is there to show the report', async () => {
    const store = memoryPendingStore([pendingRecord()]);
    const client = transferClient({ statuses: { ['aa'.repeat(32)]: { confirmed: true } }, utxos: [utxo(100_000, '11'.repeat(32))] });

    await expect(makeBitcoinTransfer(params(createState(), { callback: () => undefined }), client, discovery, store))
      .rejects.toThrow('bitcoin_previous_send_confirmed');
    expect(store.records).toHaveLength(1);
    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_confirmed');
    expect(store.records).toEqual([]);
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
  }, signingTimeout);

  it('holds and then reports a send whose page closed before its result', async () => {
    const store = memoryPendingStore();
    const statuses: Record<string, { confirmed: boolean } | null> = {};
    const client = transferClient({ statuses });

    await makeBitcoinTransfer(params(createState(), { callback: () => undefined }), client, discovery, store);
    expect(store.records).toHaveLength(1);

    const [{ txid }] = store.records;

    statuses[txid] = { confirmed: false };
    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_unconfirmed');
    statuses[txid] = { confirmed: true };
    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_confirmed');
    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
    expect(store.records).toEqual([]);
  }, signingTimeout);

  it('keeps the original payment pending while a competing spend is unconfirmed', async () => {
    const record = pendingRecord();
    const store = memoryPendingStore([record]);
    const [coin] = record.outpoints;
    const competing = { spent: true, txid: 'ee'.repeat(32), status: { confirmed: false } };
    const client = transferClient({
      outspends: { [`${coin.txid}:${coin.vout}`]: competing },
      utxos: [utxo(100_000, '11'.repeat(32))],
    });

    // Only unrelated coins are listed. The competitor can still disappear.
    const quote = await quoteBitcoinTransfer(params(), client, discovery, store);
    expect(quote.unavailableReason).toBe('bitcoin_previous_send_pending');
    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_pending');
    expect(store.records).toEqual([record]);
    expect(client.broadcastTransaction).not.toHaveBeenCalled();

    competing.status.confirmed = true;
    await makeBitcoinTransfer(params(), client, discovery, store);
    expect(store.records).toEqual([]);
    expect(client.broadcastTransaction).toHaveBeenCalledOnce();
  });

  it('never pays twice when the retry follows the first transaction into the mempool', async () => {
    const store = memoryPendingStore();
    let utxos = [utxo(100_000, '11'.repeat(32)), utxo(100_000, '22'.repeat(32), 1)];
    const statuses: Record<string, { confirmed: boolean } | null> = {};
    const broadcasts: string[] = [];
    const client = transferClient({
      broadcast: async (txHex) => {
        broadcasts.push(txHex);
        // The first send reached an endpoint but every response was lost.
        if (broadcasts.length === 1) throw new BitcoinBroadcastError('bitcoin_broadcast_ambiguous', true);

        return bitcoin.Transaction.fromHex(txHex).getId();
      },
      statuses,
    });

    client.getUtxos.mockImplementation(async (address: string) => (address === mainnetAddress ? utxos : []));

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_broadcast_ambiguous');

    // The first transaction is now in the mempool: Esplora reports it and no
    // longer lists the coin it spends.
    const first = bitcoin.Transaction.fromHex(broadcasts[0]);

    statuses[first.getId()] = { confirmed: false };
    utxos = utxos.filter(({ txid, vout }) => !inputsOf(first).includes(`${txid}:${vout}`));

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_unconfirmed');
    expect(broadcasts).toHaveLength(1);
    expect(store.records.map(({ txid }) => txid)).toEqual([first.getId()]);
  }, signingTimeout);

  it('refuses to build from other coins when a coin of an unresolved send is not listed', async () => {
    // Outcome unknown, yet the UTXO list (another endpoint's view, or a coin
    // already spent in the mempool) no longer contains the earlier coin.
    const store = memoryPendingStore([pendingRecord({ outpoints: [{ txid: '33'.repeat(32), vout: 0 }] })]);
    const client = transferClient();

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_pending');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
    expect(store.records).toHaveLength(1);
  });

  it('keeps the guard when the indexer cannot be asked about the earlier send', async () => {
    const store = memoryPendingStore([pendingRecord({ outpoints: [{ txid: '33'.repeat(32), vout: 0 }] })]);
    const client = transferClient();

    client.getTransactionStatus.mockRejectedValue(new Error('bitcoin_indexer_http_429'));

    await expect(makeBitcoinTransfer(params(), client, discovery, store)).rejects.toThrow('bitcoin_previous_send_pending');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
    expect(store.records).toHaveLength(1);
  });

  it('spends an unconfirmed coin of an unresolved send again', async () => {
    const store = memoryPendingStore([pendingRecord({ outpoints: [{ txid: '33'.repeat(32), vout: 0 }] })]);
    const client = transferClient({ utxos: [utxo(100_000, '11'.repeat(32)), utxo(30_000, '33'.repeat(32), 0, false)] });

    await makeBitcoinTransfer(params(), client, discovery, store);

    const tx = bitcoin.Transaction.fromHex(client.broadcastTransaction.mock.calls[0][0]);

    expect(inputsOf(tx)).toContain(`${'33'.repeat(32)}:0`);
    expect(store.records).toEqual([]);
  });

  it('refuses coin control that leaves out a coin of an unresolved transaction', async () => {
    const store = memoryPendingStore([pendingRecord()]);

    await expect(
      makeBitcoinTransfer(
        params(createState(), { bitcoinSelectedOutpoints: [{ txid: '11'.repeat(32), vout: 0 }] }),
        transferClient(),
        discovery,
        store
      )
    ).rejects.toThrow('bitcoin_previous_send_pending');
  });

  it('reports a pending earlier send in the quote', async () => {
    const store = memoryPendingStore([pendingRecord({ amountSat: 40_000 })]);
    const quote = await quoteBitcoinTransfer(params(), transferClient(), discovery, store);

    expect(quote).toMatchObject({
      pendingPreviousSend: true,
      previousSend: { amount: '0.0004', inMempool: false, recipient, txid: 'aa'.repeat(32) },
      recipientType: 'p2wpkh',
      spendable: '0.0016',
    });
    expect(quote.unavailableReason).toBeUndefined();
  });

  it('quotes an earlier send waiting in the mempool as blocking, with its details', async () => {
    const store = memoryPendingStore([pendingRecord({ amountSat: 40_000 })]);
    const client = transferClient({ statuses: { ['aa'.repeat(32)]: { confirmed: false } }, utxos: [utxo(100_000, '11'.repeat(32))] });

    for (const amount of ['0', '0.0005']) {
      const quote = await quoteBitcoinTransfer(params(createState(), { amount }), client, discovery, store);

      expect(quote).toMatchObject({
        pendingPreviousSend: false,
        previousSend: { amount: '0.0004', inMempool: true, recipient, txid: 'aa'.repeat(32) },
        unavailableReason: 'bitcoin_previous_send_unconfirmed',
      });
    }
  }, signingTimeout);

  it('does not claim the coins are reused when one of them is not listed', async () => {
    const store = memoryPendingStore([pendingRecord({ outpoints: [{ txid: '33'.repeat(32), vout: 0 }] })]);

    for (const amount of ['0', '0.0005']) {
      const quote = await quoteBitcoinTransfer(params(createState(), { amount }), transferClient(), discovery, store);

      expect(quote).toMatchObject({ pendingPreviousSend: false, unavailableReason: 'bitcoin_previous_send_pending' });
    }
  }, signingTimeout);

  it('resolves pending sends only when the indexer proves the outcome', async () => {
    const record = (txid: string): BitcoinPendingSend => pendingRecord({ accountAddress: 'a', txid });
    const client = {
      getOutspend: vi.fn(async (): Promise<{ spent: boolean; txid?: string }> => ({ spent: false })),
      getTransactionStatus: vi.fn(async (txid: string) => {
        if (txid === 'aa'.repeat(32)) return { confirmed: true };
        if (txid === 'dd'.repeat(32)) return { confirmed: false };
        if (txid === 'cc'.repeat(32)) throw new Error('offline');

        return null;
      }),
    };
    const txids = (records: BitcoinPendingSend[]) => records.map(({ txid }) => txid);

    const { inMempool, paid, resolved, unresolved } = await resolveBitcoinPendingSends(
      [record('aa'.repeat(32)), record('bb'.repeat(32)), record('cc'.repeat(32)), record('dd'.repeat(32))],
      client
    );

    expect(txids(paid)).toEqual(['aa'.repeat(32)]);
    expect(txids(resolved)).toEqual([]);
    expect(txids(inMempool)).toEqual(['dd'.repeat(32)]);
    expect(txids(unresolved)).toEqual(['bb'.repeat(32), 'cc'.repeat(32)]);

    // Some indexers omit the spending transaction status. Look it up before clearing the record.
    client.getOutspend.mockResolvedValue({ spent: true, txid: 'ee'.repeat(32) });
    expect(txids((await resolveBitcoinPendingSends([record('bb'.repeat(32))], client)).unresolved)).toEqual(['bb'.repeat(32)]);
    client.getOutspend.mockResolvedValue({ spent: true, txid: 'aa'.repeat(32) });
    expect(txids((await resolveBitcoinPendingSends([record('bb'.repeat(32))], client)).resolved)).toEqual(['bb'.repeat(32)]);
    // A coin spent by this very transaction: it is in the mempool.
    client.getOutspend.mockResolvedValue({ spent: true, txid: 'bb'.repeat(32) });
    expect(txids((await resolveBitcoinPendingSends([record('bb'.repeat(32))], client)).inMempool)).toEqual(['bb'.repeat(32)]);
    // The same, in a block, whatever the status lookup said: it went through.
    client.getOutspend.mockResolvedValue({ spent: true, txid: 'bb'.repeat(32), status: { confirmed: true } } as never);
    expect(txids((await resolveBitcoinPendingSends([record('bb'.repeat(32))], client)).paid)).toEqual(['bb'.repeat(32)]);
    // Spent, but the indexer does not say by what: still unknown.
    client.getOutspend.mockResolvedValue({ spent: true });
    expect(txids((await resolveBitcoinPendingSends([record('bb'.repeat(32))], client)).unresolved)).toEqual(['bb'.repeat(32)]);
  });

  it('persists pending sends through extension storage without losing concurrent writes', async () => {
    let stored: unknown = undefined;
    const backend = {
      get: vi.fn(async () => ({ bitcoinPendingSends: stored })),
      set: vi.fn(async (value: { bitcoinPendingSends?: unknown }) => {
        stored = value.bitcoinPendingSends;
      }),
    };
    const store = createStorageBitcoinPendingSendStore(backend as never);
    const record = (inputTxid: string): BitcoinPendingSend => {
      const tx = buildBitcoinP2wpkhTransaction({
        mnemonicOrSeed: vectors.vectors[0].mnemonic,
        inputs: [{ txid: inputTxid, value: 100_000, vout: 0 }],
        outputs: [{ address: recipient, value: 99_000 }],
        feeSat: 1_000,
      });
      return { accountAddress: 'a', amountSat: 1, createdAt: 1, network: 'mainnet',
        outpoints: [{ txid: inputTxid, vout: 0 }], recipient, txHex: tx.txHex, txid: tx.txid };
    };

    expect(await store.list()).toEqual([]);
    await Promise.all([store.save(record('aa'.repeat(32))), store.save(record('bb'.repeat(32)))]);
    expect((await store.list()).map(({ txid }) => txid)).toEqual([record('aa'.repeat(32)).txid, record('bb'.repeat(32)).txid]);
    await store.remove([record('aa'.repeat(32)).txid]);
    expect((await store.list()).map(({ txid }) => txid)).toEqual([record('bb'.repeat(32)).txid]);
  });
});

describe('Esplora endpoint failover', () => {
  const okJson = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it('moves to the next indexer on throttling and honours Retry-After between rounds', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchFn = vi.fn(async (url: string | URL) => {
      if (url.toString().startsWith('https://a.example')) {
        return new Response('slow down', { headers: { 'retry-after': '2' }, status: 429 });
      }

      return fetchFn.mock.calls.length < 3 ? new Response('busy', { status: 503 }) : okJson({ 2: 3 });
    });
    const client = new BitcoinEsploraClient({
      baseUrls: ['https://a.example/api', 'https://b.example/api'],
      failover: { sleep },
      fetchFn,
    });

    await expect(client.getFeeEstimates()).resolves.toEqual({ 2: 3 });
    expect(sleep).toHaveBeenCalledWith(2_000);
  });

  it('does not fail over on a definite answer such as 400', async () => {
    const fetchFn = vi.fn(async () => new Response('bad address', { status: 400 }));
    const client = new BitcoinEsploraClient({ baseUrls: ['https://a.example/api', 'https://b.example/api'], fetchFn });

    await expect(client.getUtxos(mainnetAddress)).rejects.toMatchObject({ status: 400 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('uses blockstream.info and mempool.space for mainnet by default', () => {
    expect(new BitcoinEsploraClient().baseUrls).toEqual(['https://blockstream.info/api', 'https://mempool.space/api']);
    expect(new BitcoinEsploraClient({ network: 'testnet' }).baseUrls).toEqual([
      'https://blockstream.info/testnet/api',
      'https://mempool.space/testnet/api',
    ]);
  });

  it('classifies broadcast outcomes without ever calling a possibly-relayed transaction failed', async () => {
    const txid = 'ab'.repeat(32);
    // As Esplora passes on what bitcoind says.
    const nodeError = (code: number, message: string) =>
      new Response(`sendrawtransaction RPC error: ${JSON.stringify({ code, message })}`, { status: 400 });
    const respond = (responses: Array<Response | Error>) => {
      let index = 0;

      return vi.fn(async () => {
        const next = responses[Math.min(index, responses.length - 1)];

        index += 1;
        if (next instanceof Error) throw next;

        return next;
      });
    };
    const clientWith = (fetchFn: ReturnType<typeof respond>) =>
      new BitcoinEsploraClient({ baseUrls: ['https://a.example/api', 'https://b.example/api'], fetchFn });

    // Timeout on the first indexer, accepted by the second: success.
    await expect(
      clientWith(respond([new TypeError('network'), new Response(txid)])).broadcastTransaction('00aa', txid)
    ).resolves.toBe(txid);
    // The second indexer already has it: success.
    await expect(
      clientWith(
        respond([new TypeError('network'), new Response('sendrawtransaction RPC error: txn-already-in-mempool', { status: 400 })])
      ).broadcastTransaction('00aa', txid)
    ).resolves.toBe(txid);
    // Both definitively reject: rejected, nothing relayed.
    await expect(
      clientWith(respond([nodeError(-26, 'min relay fee not met'), nodeError(-26, 'min relay fee not met')])).broadcastTransaction('00aa', txid)
    ).rejects.toMatchObject({ ambiguous: false, message: 'bitcoin_broadcast_rejected' });
    // One timed out, one rejected: the first may have relayed it, so ambiguous.
    await expect(
      clientWith(respond([new TypeError('network'), new Response('bad-txns-inputs-missingorspent', { status: 400 })])).broadcastTransaction(
        '00aa',
        txid
      )
    ).rejects.toMatchObject({ ambiguous: true, message: 'bitcoin_broadcast_ambiguous' });
    // A browser sends the POST again when a kept-alive connection drops, and shows only the answer to the second copy.
    // These can answer it after the first was taken.
    for (const answer of [
      () => nodeError(-25, 'bad-txns-inputs-missingorspent'),
      () => nodeError(-26, 'mempool min fee not met'),
      () => nodeError(-26, 'txn-mempool-conflict'),
      () => nodeError(-26, 'insufficient fee, rejecting replacement'),
      () => new Response('Error', { status: 400 }),
      () => new Response('blocked', { status: 403 }),
    ]) {
      await expect(clientWith(respond([answer(), answer()])).broadcastTransaction('00aa', txid)).rejects.toMatchObject({ ambiguous: true });
    }
    // The address, the method or the size is wrong for every copy.
    await expect(
      clientWith(respond([new Response('', { status: 404 }), new Response('', { status: 413 })])).broadcastTransaction('00aa', txid)
    ).rejects.toMatchObject({ ambiguous: false, reason: 'http_413' });
  });
});
