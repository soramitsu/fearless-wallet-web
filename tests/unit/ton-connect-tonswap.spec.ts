import { Address, beginCell, Cell } from '@ton/core';
import { describe, expect, it } from 'vitest';
import { decodeTonSwap } from '@/util/tonConnect/tonSwapReview';
import { parseSendTransactionParams, previewTonMessage, type TonConnectTransaction } from '@/util/tonConnect/protocol';
import { signingReview } from '@/screens/extension-ui/signing/review';

// Public TON Testnet v4R2 messages captured from a standalone wallet. No site quote or indexer is needed.
const origin = 'https://test.tonswap.org';
const from = '0QDYMrOQbHu69oov2Ic50KkTX-XGlbtirFBPIocZasU-QPwp';
const owner = Address.parse(from);
const wallet = 'kQCtj6bcxrsxRTlI94IqUwLPXY1vBER8dkQqz9i-RJc5rIT7';
const stableWallet = Address.parseRaw('0:b9da6be10090586feebe198420911b2d19b2f75b3c013b18a29f2534034c6933');
const pool = Address.parseRaw('0:a6f1c2111a9f76bb037ad07714f19e765ad153226c93c6bd4f08bb8e141abd36');
const expiry = 1798380763;
const payload = 'te6cckEBAgEArQABsA+KfqXSAACDMRuveEO5rKAIAU3jhCI1Pu12BvWg7injPOy1oqZE2SeNep4RdxwoNXptADYMrOQbHu69oov2Ic50KkTX+XGlbtirFBPIocZasU+QCAhwxTEBAJ9TV1AzMPIw5rMRzbgBsGVnINj3de0UX7EOc6FSJr/LjSt2xVignkUOMtWKfIEANgys5Bse7r2ii/YhznQqRNf5caVu2KsUE8ihxlqxT5AACOkRRCs=';
const claim = {
  address: 'kQDeAoCcyddSBd-qj_gvoec0-g9FgD2N5NGdlFvag8ApRZQ4',
  payload: 'te6cckEBAQEADwAAGkZDTE0AAAGit9OopQCyeaIR',
  amount: '97713252',
};

function parse(message = { address: wallet, payload, amount: '150080871' }) {
  const params = JSON.stringify({ network: '-3', from, valid_until: expiry, messages: [message] });
  return parseSendTransactionParams([params], owner, expiry - 300, '-3');
}

function review(tx: TonConnectTransaction) {
  return signingReview({
    ecosystem: 'ton', method: 'sendTransaction', appName: 'TONSWAP', origin, url: origin, network: '-3',
    id: 'ton.test', account: { address: from, publicKey: 'ab'.repeat(32) },
    messages: tx.messages.map(previewTonMessage), validUntil: tx.validUntil,
    tonSwap: decodeTonSwap(origin, '-3', owner, tx),
  });
}

function transfer({
  tokenAmount = 1000000000n, destination = pool, excess = owner, recipient = owner, refund = owner,
  minimum = 992014n, forwarded = 70804120n, tag = 0xd2000083, flags = 0, opcode = 0x53575033,
  custom = false, extra = false, inline = false,
} = {}) {
  const swap = beginCell().storeUint(opcode, 32).storeCoins(minimum).storeUint(expiry, 32)
    .storeAddress(recipient).storeAddress(refund).storeUint(flags, 10);
  if (extra) swap.storeRef(Cell.EMPTY);
  return beginCell().storeUint(0x0f8a7ea5, 32).storeUint(tag, 32).storeUint(0, 32)
    .storeCoins(tokenAmount).storeAddress(destination).storeAddress(excess).storeMaybeRef(custom ? Cell.EMPTY : null)
    .storeCoins(forwarded).storeBit(!inline).storeRef(swap).endCell();
}

describe('TONSWAP Testnet approval', () => {
  it('shows both sides, routing, the expiry and wallet fee separately from attached TON', () => {
    const result = review(parse());
    expect(result).toMatchObject({
      blind: false, blocked: false, feeKind: 'estimate', fee: '0.0006 TON',
      actions: [
        { kind: 'swap', amount: '1 T3', minimum: '0.992014 USDT', to: from, pool: pool.toString({ testOnly: true }),
          expires: new Date(expiry * 1000).toISOString() },
        { kind: 'transfer', to: wallet, amount: '0.150080871 TON', forwardAmount: '0.07080412 TON', returnTo: from },
      ],
    });
    expect(JSON.parse(result.raw).tonSwap.queryId).toBe('15132095311429480312');
  });

  it('derives the stablecoin wallet before accepting the reverse direction', () => {
    const tx = parse();
    const [message] = tx.messages;
    message.payload = transfer({ tag: 0xd20000c2, tokenAmount: 1000001n, minimum: 1234567891n });
    expect(review(tx).blind).toBe(true);
    message.destination = stableWallet;
    message.address = stableWallet.toString({ testOnly: true });
    expect(review(tx).actions[0]).toMatchObject({ kind: 'swap', amount: '1.000001 USDT', minimum: '1.234567891 T3' });
  });

  it('matches only the pinned faucet and a complete T3 claim, allowing for first-use deployment', () => {
    expect(review(parse(claim))).toMatchObject({
      blind: false, fee: '0.00091 TON', feeKind: 'estimate',
      actions: [{ kind: 'claim', to: claim.address, asset: 'T3', amount: '0.097713252 TON' }],
    });
    expect(review(parse({ ...claim, address: wallet })).blind).toBe(true);
    const tx = parse(claim);
    tx.messages[0].payload = beginCell().storeSlice(Cell.fromBase64(claim.payload).beginParse()).storeBit(false).endCell();
    expect(review(tx).blind).toBe(true);
  });

  it('requires a matching testnet origin, sender, envelope and single bounceable message', () => {
    const tx = parse();
    const [message] = tx.messages;
    expect(decodeTonSwap(origin + '.example', '-3', owner, tx)).toBeUndefined();
    expect(decodeTonSwap(origin, '-239', owner, tx)).toBeUndefined();
    for (const change of [
      { from: undefined }, { from: pool.toRawString() }, { network: undefined }, { network: '-239' },
      { validUntil: expiry + 1 }, { messages: [message, message] },
      ...[{ bounce: false }, { stateInit: {} }, { destination: pool }, { amount: 70804120n }].map(
        (patch) => ({ messages: [{ ...message, ...patch }] })
      ),
    ]) {
      expect(review({ ...tx, ...change })).toMatchObject({ blind: true, feeKind: 'unavailable' });
    }
  });

  it.each([
    { destination: owner }, { excess: pool }, { recipient: pool }, { refund: pool }, { tokenAmount: 0n },
    { forwarded: 0n }, { minimum: 0n }, { flags: 1 }, { flags: 512 }, { flags: 2 }, { flags: 32 },
    { tag: 0xd2000084 }, { opcode: 0x53575034 }, { custom: true }, { extra: true }, { inline: true },
  ])('retains blind review for unverified terms %o', (patch) => {
    const tx = parse();
    tx.messages[0].payload = transfer(patch);
    expect(review(tx)).toMatchObject({ blind: true, feeKind: 'unavailable' });
  });

  it('rejects unused outer data even after a valid nested swap', () => {
    const tx = parse();
    const body = transfer();
    tx.messages[0].payload = body;
    expect(review(tx).blind).toBe(false);
    tx.messages[0].payload = beginCell().storeSlice(body.beginParse()).storeBit(false).endCell();
    expect(review(tx).blind).toBe(true);
  });
});
