import assert from 'node:assert/strict';
import test from 'node:test';
import { beginCell, comment, external, internal, storeMessage } from '@ton/core';
import { keyPairFromSeed } from '@ton/crypto';
import { WalletContractV4 } from '@ton/ton';
import { sendReviewedTonFixture } from './checks.mjs';
import { verifyTonTransfer } from './head.mjs';

const request = { networkKey: 'TON Mainnet', from: 'source', to: 'destination', amount: '0.1', assetId: 'TON' };
const plan = { ...request, kind: 'native', account: 'owner', nativeId: 'TON', wallet: null, precision: 9, units: '100000000', fee: '0.02', tonMemo: '' };
const quote = { tonTransferPlan: plan, estimateFee: plan.fee, destEstimateFee: '0' };

test('waits for a balance, reviews the plan and submits exactly once, even on an ambiguous send', async () => {
  let checks = 0;
  let sends = 0;
  const popup = { async call(method, body) {
    if (method === 'pri(accounts.checkTransfer)') {
      assert.deepEqual(body, request);
      return ++checks === 1 ? { ok: { errors: [{ message: 'ton_transfer_review_required' }] } } : { ok: quote };
    }
    assert.equal(method, 'pri(accounts.makeTransfer)');
    assert.deepEqual(body, { ...request, approvedMaxFee: '0.02', tonTransferPlan: plan });
    sends++;
    throw new Error('transport disconnected');
  } };
  await assert.rejects(sendReviewedTonFixture(popup, request), /transport disconnected/);
  assert.deepEqual({ checks, sends }, { checks: 2, sends: 1 });
});

for (const [label, change] of Object.entries({
  missing: { tonTransferPlan: undefined }, wrongFee: { estimateFee: '0.03' }, destinationFee: { destEstimateFee: '1' },
  flagged: { errors: [{ message: 'unexpected' }] },
  ...Object.fromEntries(Object.keys(plan).map(field => [field, { tonTransferPlan: { ...plan, [field]: field === 'account' ? '' : 'changed' } }])),
})) {
  test('blocks a mismatched TON quote before submission: ' + label, async () => {
    const methods = [];
    const popup = { async call(method) { methods.push(method); return { ok: { ...quote, ...change } }; } };
    await assert.rejects(sendReviewedTonFixture(popup, request), /mismatched native TON/);
    assert.deepEqual(methods, ['pri(accounts.checkTransfer)']);
  });
}

for (const [label, body, memo] of [
  ['without a comment', undefined, ''], ['with a memo', comment('104729'), '104729'], ['with a long memo', comment('m'.repeat(123)), 'm'.repeat(123)],
]) {
  test(`reads the comment of a signed TON payment ${label}`, () => {
    const { publicKey, secretKey } = keyPairFromSeed(Buffer.alloc(32, 7));
    const wallet = WalletContractV4.create({ workchain: 0, publicKey });
    const transfer = wallet.createTransfer({
      seqno: 7, secretKey, sendMode: 3, messages: [internal({ to: wallet.address, value: 100_000_000n, body, bounce: false })],
    });
    const boc = beginCell().store(storeMessage(external({ to: wallet.address, body: transfer }))).endCell().toBoc().toString('base64');
    const expected = { from: wallet.address.toString(), publicKeyHex: publicKey.toString('hex'), seqno: 7 };

    assert.deepEqual(verifyTonTransfer(boc, { ...expected, tonMemo: memo }), { ok: true, valid: true, to: true, seqno: 7, memo });
    // The fixed comment that earlier versions sent, or any other memo, is not the reviewed payment.
    assert.equal(verifyTonTransfer(boc, { ...expected, tonMemo: 'ton transfer' }).ok, false);
  });
}
