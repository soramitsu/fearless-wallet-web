import * as bitcoin from 'bitcoinjs-lib';

import { BitcoinIndexerError, type BitcoinEsploraUtxo } from '@extension-base/services/bitcoin-indexer-service';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import {
  BitcoinSendError,
  BitcoinTransactionStatusUnknownError,
  prepareBitcoinSend,
  quoteBitcoinSend,
  selectBitcoinFeeRateSatPerVbyte,
  sendBitcoinTransaction,
  type BitcoinSendClient,
} from '@/util/bitcoinSend';
import { deriveBitcoinReceiveAddress, getBitcoinReceivePath } from '@/util/bitcoinKeyring';
import { estimateP2wpkhTransactionVSize } from '@/util/bitcoinTransaction';

const mnemonic = vectors.vectors[0].mnemonic;
const mainnetAddress = vectors.vectors[0].expected.bitcoin.mainnet.firstReceiveAddress;
const mainnetRecipient = vectors.vectors[1].expected.bitcoin.mainnet.firstReceiveAddress;
const testnetAddress = vectors.vectors[0].expected.bitcoin.testnet.firstReceiveAddress;
const txid = '11'.repeat(32);
const secondTxid = '22'.repeat(32);

const confirmedUtxo = (value: number, vout = 0, id = txid): BitcoinEsploraUtxo => ({
  status: { confirmed: true, block_hash: '22'.repeat(32), block_height: 100, block_time: 1_700_000_000 },
  txid: id,
  value,
  vout,
});

const unconfirmedUtxo = (value: number, vout = 0, id = '33'.repeat(32)): BitcoinEsploraUtxo => ({
  status: { confirmed: false },
  txid: id,
  value,
  vout,
});

const mockClient = ({
  estimates = { 1: 5, 3: 2 },
  txidFromBroadcast = true,
  utxos = [confirmedUtxo(100_000)],
}: {
  estimates?: Record<string, number>;
  txidFromBroadcast?: boolean;
  utxos?: BitcoinEsploraUtxo[] | ((address: string) => BitcoinEsploraUtxo[]);
} = {}): BitcoinSendClient => ({
  broadcastTransaction: vi.fn(async (txHex: string) =>
    txidFromBroadcast ? bitcoin.Transaction.fromHex(txHex).getId() : '44'.repeat(32)
  ),
  getFeeEstimates: vi.fn(async () => estimates),
  getUtxos: vi.fn(async (address: string) => (typeof utxos === 'function' ? utxos(address) : utxos)),
});

const expectBitcoinSendError = async (action: Promise<unknown>, code: string): Promise<void> => {
  await expect(action).rejects.toMatchObject({
    code,
    name: 'BitcoinSendError',
  });
};

describe('Bitcoin send service', () => {
  it.each([new TypeError('connection lost'), new BitcoinIndexerError('server error', 500)])(
    'preserves the locally computed hash after an uncertain broadcast (%s)',
    async (failure) => {
      const client = mockClient();
      const broadcast = vi.mocked(client.broadcastTransaction).mockRejectedValueOnce(failure);
      const params = {
        amountSat: 10_000,
        client,
        feeRateSatPerVbyte: 1,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress: mainnetRecipient,
      };
      const error = await sendBitcoinTransaction(params).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BitcoinTransactionStatusUnknownError);
      expect(error).toMatchObject({ transactionHash: bitcoin.Transaction.fromHex(broadcast.mock.calls[0][0]).getId() });
      expect(broadcast).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps a definitive rejected Bitcoin transaction as a failure', async () => {
    const client = mockClient();
    const failure = new BitcoinIndexerError('rejected', 400);
    vi.mocked(client.broadcastTransaction).mockRejectedValueOnce(failure);

    await expect(sendBitcoinTransaction({
      amountSat: 10_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    })).rejects.toBe(failure);
  });
  it('quotes and sends max from confirmed fragmented UTXOs with one exact output', async () => {
    const client = mockClient({ utxos: [confirmedUtxo(30_000), confirmedUtxo(30_000, 1, secondTxid), unconfirmedUtxo(100_000)] });
    const params = { amountSat: 1, client, sources: [{ address: mainnetAddress }], toAddress: mainnetRecipient };
    const summary = await quoteBitcoinSend({ ...params, amountSat: undefined });
    const quoted = await quoteBitcoinSend({ ...params, amountSat: summary.maxSendableSat });
    const quote = { fee: quoted.feeSat!, amountSat: summary.maxSendableSat, changeAddress: undefined };

    expect(quote.fee).toBe(estimateP2wpkhTransactionVSize(2, 1) * 2);
    expect(quote.amountSat).toBe(60_000 - quote.fee);
    expect(quote.changeAddress).toBeUndefined();
    expect(client.broadcastTransaction).not.toHaveBeenCalled();

    const sent = await sendBitcoinTransaction({ ...params, amountSat: quote.amountSat, approvedMaxFeeSat: quote.fee, mnemonicOrSeed: mnemonic });

    expect(sent.fee).toBe(quote.fee);
    expect(sent.change).toBe(0);
    expect(bitcoin.Transaction.fromHex(sent.txHex).outs.map(({ value }) => value)).toEqual([quote.amountSat]);
  });

  it('rounds the fractional fee once for the transaction when computing and spending Max', async () => {
    const params = {
      client: mockClient({ utxos: [confirmedUtxo(881), confirmedUtxo(341, 1)] }),
      feeRateSatPerVbyte: 5.01,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    // The second input adds 892 - 552 = 340 sat in fees, bringing the output from 329 to 330 sat.
    const summary = await quoteBitcoinSend(params);
    expect(summary).toMatchObject({ maxSendableSat: 330, spendableSat: 1_222, uneconomicalSat: 0 });
    const plan = { ...params, amountSat: summary.maxSendableSat };
    const quote = await quoteBitcoinSend(plan);
    expect(quote.feeSat).toBe(892);
    await expect(quoteBitcoinSend({ ...plan, amountSat: 331 })).resolves.toMatchObject({ unavailableReason: 'insufficient_funds' });
    const send = { ...plan, mnemonicOrSeed: mnemonic };
    await expectBitcoinSendError(prepareBitcoinSend({ ...send, approvedMaxFeeSat: 891 }), 'transfer_fee_changed');
    const prepared = await prepareBitcoinSend({ ...send, approvedMaxFeeSat: quote.feeSat });
    expect(prepared).toMatchObject({ fee: 892, change: 0, inputTotal: 1_222 });
    expect(bitcoin.Transaction.fromHex(prepared.txHex).outs.map(({ value }) => value)).toEqual([330]);
  });

  it('excludes inputs worth exactly their fee or less from Max', async () => {
    const params = {
      client: mockClient({ utxos: [confirmedUtxo(881), confirmedUtxo(340, 1), confirmedUtxo(339, 2)] }),
      feeRateSatPerVbyte: 5,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    const summary = await quoteBitcoinSend(params);
    expect(summary).toMatchObject({ maxSendableSat: 331, spendableSat: 881, uneconomicalSat: 679 });
    await expect(quoteBitcoinSend({ ...params, amountSat: summary.maxSendableSat })).resolves.toMatchObject({ feeSat: 550 });
  });

  it.each([
    { coin: confirmedUtxo(20_000), rate: 1, limit: 1, total: 20_000, inputs: 1 },
    { coin: unconfirmedUtxo(20_000), rate: 1, limit: 2, total: 120_000, inputs: 2 },
    { coin: confirmedUtxo(400), rate: 10, limit: 2, total: 100_400, inputs: 2 },
  ])('quotes a sendable Max when a retry must reuse $coin.value sat at $rate sat/vB', async ({ coin, rate, limit, total, inputs }) => {
    const params = {
      client: mockClient({ utxos: [confirmedUtxo(100_000, 1, secondTxid), coin] }),
      feeRateSatPerVbyte: rate,
      maxInputs: limit,
      requiredOutpoints: [{ txid: coin.txid, vout: coin.vout }],
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    const quote = await quoteBitcoinSend(params);
    const fee = estimateP2wpkhTransactionVSize(inputs, 1) * rate;
    expect(quote.maxSendableSat).toBe(total - fee);
    expect(quote.spendableSat).toBe(100_000 + coin.value);
    expect(quote.awaitingConfirmationSat).toBe(0);
    const plan = { ...params, amountSat: quote.maxSendableSat };
    await expect(quoteBitcoinSend(plan)).resolves.toMatchObject({ feeSat: fee });
    const prepared = await prepareBitcoinSend({ ...plan, approvedMaxFeeSat: fee, mnemonicOrSeed: mnemonic });
    expect(prepared).toMatchObject({ change: 0, fee, inputTotal: total });
    expect(prepared.selectedUtxos).toContainEqual(expect.objectContaining(params.requiredOutpoints[0]));
  });

  it('does not offer a positive Max when the mandatory coins are absent or exceed the input limit', async () => {
    const params = {
      client: mockClient({ utxos: [confirmedUtxo(80_000), confirmedUtxo(20_000, 1)] }),
      maxInputs: 1,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    await expect(quoteBitcoinSend({ ...params, requiredOutpoints: [{ txid, vout: 2 }] }))
      .resolves.toMatchObject({ maxSendableSat: 0, unavailableReason: 'pending_outpoint_required' });
    await expect(quoteBitcoinSend({ ...params, requiredOutpoints: [{ txid, vout: 0 }, { txid, vout: 1 }] }))
      .resolves.toMatchObject({ maxSendableSat: 0, unavailableReason: 'too_many_inputs_required' });
  });

  it('counts shared retry inputs once even when two pending spends list 51 coins each', async () => {
    const utxos = Array.from({ length: 51 }, (_, index) => confirmedUtxo(1_000, index));
    const inputs = utxos.map(({ txid, vout }) => ({ txid, vout }));
    const params = {
      client: mockClient({ utxos }),
      feeRateSatPerVbyte: 1,
      requiredOutpoints: [...inputs, ...inputs],
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    const feeSat = estimateP2wpkhTransactionVSize(51, 1);
    await expect(quoteBitcoinSend({ ...params, amountSat: 51_000 - feeSat }))
      .resolves.toMatchObject({ maxSendableSat: 51_000 - feeSat, feeSat });
  });

  it.each([
    { input: 50_440, fee: 440, change: 0 },
    { input: 50_470, fee: 470, change: 0 },
    { input: 50_471, fee: 141, change: 330 },
  ])('matches the approved fee at the change threshold for $input sat', async ({ input, fee, change }) => {
    const params = {
      amountSat: 50_000,
      client: mockClient({ utxos: [confirmedUtxo(input)] }),
      feeRateSatPerVbyte: 1,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    const quote = await quoteBitcoinSend(params);
    expect(quote.unavailableReason).toBeUndefined();
    expect(quote.feeSat).toBe(fee);
    const send = { ...params, mnemonicOrSeed: mnemonic };
    await expectBitcoinSendError(prepareBitcoinSend({ ...send, approvedMaxFeeSat: fee - 1 }), 'transfer_fee_changed');
    const prepared = await prepareBitcoinSend({ ...send, approvedMaxFeeSat: fee });
    expect(prepared).toMatchObject({ fee, change });
    expect(bitcoin.Transaction.fromHex(prepared.txHex).outs.map(({ value }) => value)).toEqual(change ? [50_000, change] : [50_000]);
  });

  it('rejects increased fees before deriving keys or broadcasting', async () => {
    const client = mockClient({ estimates: { 2: 20 } });

    await expectBitcoinSendError(sendBitcoinTransaction({
      amountSat: 50_000,
      approvedMaxFeeSat: 282,
      client,
      mnemonicOrSeed: 'invalid mnemonic proves signing was never reached',
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    }), 'transfer_fee_changed');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
  });

  it('prepares and broadcasts a confirmed mainnet spend with estimated fees', async () => {
    const client = mockClient();
    const result = await sendBitcoinTransaction({
      amountSat: 50_000,
      client,
      feeTargetBlocks: 2,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    });
    const tx = bitcoin.Transaction.fromHex(result.txHex);

    expect(result.broadcastTxid).toBe(result.txid);
    expect(result.feeRateSatPerVbyte).toBe(2);
    expect(result.feeTargetBlocks).toBe(2);
    expect(result.fee).toBe(estimateP2wpkhTransactionVSize(1, 2) * 2);
    expect(result.change).toBe(100_000 - 50_000 - result.fee);
    expect(result.changeAddress).toBe(mainnetAddress);
    expect(result.selectedUtxos).toEqual([
      expect.objectContaining({
        address: mainnetAddress,
        txid,
        value: 100_000,
        vout: 0,
      }),
    ]);
    expect(result.sourceAddresses).toEqual([mainnetAddress]);
    expect(tx.getId()).toBe(result.txid);
    expect(tx.outs.map(({ value }) => value)).toEqual([50_000, result.change]);
    expect(client.getFeeEstimates).toHaveBeenCalledTimes(1);
    expect(client.getUtxos).toHaveBeenCalledWith(mainnetAddress);
    expect(client.broadcastTransaction).toHaveBeenCalledWith(result.txHex, result.txid);
  });

  it('selects deterministic spendable UTXOs across discovered receive addresses', async () => {
    const secondPath = getBitcoinReceivePath('mainnet', 1);
    const secondAddress = deriveBitcoinReceiveAddress({ mnemonicOrSeed: mnemonic, path: secondPath });
    const client = mockClient({
      utxos: (address) =>
        address === mainnetAddress
          ? [unconfirmedUtxo(200_000)]
          : [confirmedUtxo(80_000, 1, '55'.repeat(32))],
    });
    const result = await prepareBitcoinSend({
      amountSat: 30_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      sources: [
        { address: mainnetAddress },
        { address: secondAddress, derivationPath: secondPath },
      ],
      toAddress: mainnetRecipient,
    });

    expect(result.selectedUtxos).toEqual([
      expect.objectContaining({
        address: secondAddress,
        derivationPath: secondPath,
        txid: '55'.repeat(32),
      }),
    ]);
    expect(result.sourceAddresses).toEqual([mainnetAddress, secondAddress]);
    expect(client.getUtxos).toHaveBeenCalledTimes(2);
  });

  it('rejects a duplicated outpoint returned for different discovered addresses', async () => {
    const secondPath = getBitcoinReceivePath('mainnet', 1);
    const secondAddress = deriveBitcoinReceiveAddress({ mnemonicOrSeed: mnemonic, path: secondPath });
    const client = mockClient({ utxos: [confirmedUtxo(100_000)] });

    await expectBitcoinSendError(
      prepareBitcoinSend({
        amountSat: 50_000,
        client,
        feeRateSatPerVbyte: 1,
        mnemonicOrSeed: mnemonic,
        sources: [
          { address: mainnetAddress },
          { address: secondAddress, derivationPath: secondPath },
        ],
        toAddress: mainnetRecipient,
      }),
      'duplicate_utxo'
    );
  });

  it('spends exactly the requested coin-control outpoints without auto-adding larger UTXOs', async () => {
    const client = mockClient({
      utxos: [
        confirmedUtxo(250_000, 0, txid),
        confirmedUtxo(60_000, 1, secondTxid),
      ],
    });
    const result = await prepareBitcoinSend({
      amountSat: 50_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      selectedOutpoints: [{ txid: secondTxid, vout: 1 }],
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    });

    expect(result.selectedUtxos).toEqual([
      expect.objectContaining({
        txid: secondTxid,
        value: 60_000,
        vout: 1,
      }),
    ]);
    expect(result.change).toBe(60_000 - 50_000 - result.fee);
    expect(result.inputTotal).toBe(60_000);
  });

  it('rejects malformed, duplicate, unavailable, and insufficient selected outpoints', async () => {
    const client = mockClient({
      utxos: [
        confirmedUtxo(20_000, 0, txid),
        confirmedUtxo(250_000, 1, secondTxid),
      ],
    });
    const base = {
      amountSat: 50_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };

    await expectBitcoinSendError(
      prepareBitcoinSend({
        ...base,
        selectedOutpoints: [{ txid: 'zz', vout: 0 }],
      }),
      'invalid_selected_outpoint'
    );
    await expectBitcoinSendError(
      prepareBitcoinSend({
        ...base,
        selectedOutpoints: [
          { txid, vout: 0 },
          { txid, vout: 0 },
        ],
      }),
      'duplicate_selected_outpoint'
    );
    await expectBitcoinSendError(
      prepareBitcoinSend({
        ...base,
        selectedOutpoints: [{ txid: '66'.repeat(32), vout: 0 }],
      }),
      'selected_utxo_unavailable'
    );
    await expectBitcoinSendError(
      prepareBitcoinSend({
        ...base,
        selectedOutpoints: [{ txid, vout: 0 }],
      }),
      'insufficient_funds'
    );
  });

  it('requires explicitly selected unconfirmed coins to opt in to unconfirmed spending', async () => {
    const client = mockClient({ utxos: [unconfirmedUtxo(100_000, 0, secondTxid)] });
    const base = {
      amountSat: 50_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      selectedOutpoints: [{ txid: secondTxid, vout: 0 }],
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };

    await expectBitcoinSendError(prepareBitcoinSend(base), 'selected_utxo_unavailable');
    await expect(prepareBitcoinSend({ ...base, includeUnconfirmed: true })).resolves.toMatchObject({
      selectedUtxos: [expect.objectContaining({ txid: secondTxid })],
    });
  });

  it('absorbs uneconomical dust change into the transaction fee', async () => {
    const noChangeFee = estimateP2wpkhTransactionVSize(1, 1);
    const client = mockClient({ utxos: [confirmedUtxo(50_000 + noChangeFee + 100)] });
    const result = await prepareBitcoinSend({
      amountSat: 50_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    });
    const tx = bitcoin.Transaction.fromHex(result.txHex);

    expect(result.absorbedDustSat).toBe(100);
    expect(result.change).toBe(0);
    expect(result.changeAddress).toBeUndefined();
    expect(result.fee).toBe(noChangeFee + 100);
    expect(tx.outs).toHaveLength(1);
  });

  // 770 sat paying 330 at 1 sat/vbyte leaves 330 without change (fee 110) but 299 change (fee 141), below the floor.
  it('adds another coin for change before paying a dust-sized remainder as fee, as the mobile apps do', async () => {
    const base = {
      amountSat: 330,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };
    const twoCoins = [confirmedUtxo(770, 0), confirmedUtxo(500, 1)];
    const twoInputFee = estimateP2wpkhTransactionVSize(2, 2);
    const result = await prepareBitcoinSend({ ...base, client: mockClient({ utxos: twoCoins }) });

    expect(result.selectedUtxos).toHaveLength(2);
    expect(result.absorbedDustSat).toBe(0);
    expect(result.fee).toBe(twoInputFee);
    expect(result.change).toBe(770 + 500 - 330 - twoInputFee);
    expect(bitcoin.Transaction.fromHex(result.txHex).outs).toHaveLength(2);
    await expect(quoteBitcoinSend({ ...base, client: mockClient({ utxos: twoCoins }) }))
      .resolves.toMatchObject({ feeSat: twoInputFee });

    // With no coin that can make change, the remainder is still paid as fee rather than refusing the payment.
    const single = await prepareBitcoinSend({ ...base, client: mockClient({ utxos: [confirmedUtxo(770)] }) });
    expect(single.absorbedDustSat).toBe(330);
    expect(single.fee).toBe(440);
    const limited = await prepareBitcoinSend({ ...base, client: mockClient({ utxos: twoCoins }), maxInputs: 1 });
    expect(limited.selectedUtxos).toHaveLength(1);
    expect(limited.fee).toBe(440);
  });

  it('supports opt-in unconfirmed UTXOs', async () => {
    const client = mockClient({ utxos: [unconfirmedUtxo(100_000)] });

    await expectBitcoinSendError(
      prepareBitcoinSend({
        amountSat: 50_000,
        client,
        feeRateSatPerVbyte: 1,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress: mainnetRecipient,
      }),
      'no_spendable_utxos'
    );

    await expect(
      prepareBitcoinSend({
        amountSat: 50_000,
        client,
        feeRateSatPerVbyte: 1,
        includeUnconfirmed: true,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress: mainnetRecipient,
      })
    ).resolves.toMatchObject({
      amountSat: 50_000,
      selectedUtxos: [expect.objectContaining({ txid: '33'.repeat(32) })],
    });
  });

  it('selects exact, next-slower, or slowest available fee estimates safely', () => {
    expect(selectBitcoinFeeRateSatPerVbyte({ 1: 9, 2: 4, 6: 2 }, 2)).toBe(4);
    expect(selectBitcoinFeeRateSatPerVbyte({ 1: 9, 6: 2 }, 2)).toBe(2);
    expect(selectBitcoinFeeRateSatPerVbyte({ 1: 9, 6: 2 }, 10)).toBe(2);
    expect(() => selectBitcoinFeeRateSatPerVbyte({}, 2)).toThrow(BitcoinSendError);
    expect(() => selectBitcoinFeeRateSatPerVbyte({ 2: 1 }, 0)).toThrow(BitcoinSendError);
    expect(() => selectBitcoinFeeRateSatPerVbyte({ 2: 10_001 }, 2)).toThrow(BitcoinSendError);
  });

  it('rejects unsafe send parameters before broadcast', async () => {
    const client = mockClient();
    const base = {
      amountSat: 50_000,
      client,
      feeRateSatPerVbyte: 1,
      mnemonicOrSeed: mnemonic,
      sources: [{ address: mainnetAddress }],
      toAddress: mainnetRecipient,
    };

    await expectBitcoinSendError(prepareBitcoinSend({ ...base, amountSat: 1 }), 'amount_below_dust');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, changeAddress: testnetAddress }), 'invalid_change_address');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, feeRateSatPerVbyte: 0 }), 'invalid_fee_rate');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, feeTargetBlocks: 0 }), 'invalid_fee_target');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, maxInputs: 0 }), 'invalid_max_inputs');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, mnemonicOrSeed: '   ' }), 'mnemonic_required');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, network: 'testnet' }), 'invalid_source_address');
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, sources: [] }), 'sources_required');
    await expectBitcoinSendError(
      prepareBitcoinSend({ ...base, sources: [{ address: mainnetAddress }, { address: mainnetAddress }] }),
      'duplicate_source_address'
    );
    await expectBitcoinSendError(
      prepareBitcoinSend({ ...base, sources: [{ address: mainnetAddress, derivationPath: '../bad' }] }),
      'invalid_derivation_path'
    );
    await expectBitcoinSendError(prepareBitcoinSend({ ...base, toAddress: testnetAddress }), 'invalid_recipient_address');
    expect(client.broadcastTransaction).not.toHaveBeenCalled();
  });

  it('rejects insufficient funds, too many required inputs, and broadcast mismatches', async () => {
    await expectBitcoinSendError(
      prepareBitcoinSend({
        amountSat: 50_000,
        client: mockClient({ utxos: [confirmedUtxo(30_000)] }),
        feeRateSatPerVbyte: 1,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress: mainnetRecipient,
      }),
      'insufficient_funds'
    );

    await expectBitcoinSendError(
      prepareBitcoinSend({
        amountSat: 90_000,
        client: mockClient({ utxos: [confirmedUtxo(40_000, 0), confirmedUtxo(40_000, 1), confirmedUtxo(40_000, 2)] }),
        feeRateSatPerVbyte: 1,
        maxInputs: 1,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress: mainnetRecipient,
      }),
      'too_many_inputs_required'
    );

    await expect(
      sendBitcoinTransaction({
        amountSat: 50_000,
        client: mockClient({ txidFromBroadcast: false }),
        feeRateSatPerVbyte: 1,
        mnemonicOrSeed: mnemonic,
        sources: [{ address: mainnetAddress }],
        toAddress: mainnetRecipient,
      })
    ).rejects.toMatchObject({ code: 'broadcast_txid_mismatch', name: 'BitcoinTransactionStatusUnknownError' });
  });
});
