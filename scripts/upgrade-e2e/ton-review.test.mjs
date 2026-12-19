import assert from 'node:assert/strict';
import test from 'node:test';
import { sendReviewedTonFixture } from './checks.mjs';

const request = { networkKey: 'TON Mainnet', from: 'source', to: 'destination', amount: '0.1', assetId: 'TON' };
const plan = { ...request, kind: 'native', account: 'owner', nativeId: 'TON', wallet: null, precision: 9, units: '100000000', fee: '0.02' };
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
