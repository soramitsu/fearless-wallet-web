import assert from 'node:assert/strict';
import test from 'node:test';

import { assertFirefoxOrder } from './tonswap-firefox-order.mjs';

const stamp = (ms) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
function fixture(skew = 0) {
  const now = Date.UTC(2026, 0, 1) + skew;
  const origin = 'https://test.tonswap.org';
  const marker = stamp(40);
  const event = {
    app: 'firefox',
    stage: 'restored',
    url: origin + '/#/swap/t3/usdt',
    origin,
    navigation: origin + '/swap',
    type: 'navigate',
    count: 1,
    beforeunload: 0,
    timing: now + 20,
    marker: 'visit',
    connected: true,
    address: '0Q1234…1234',
    at: stamp(skew + 30),
    runnerAt: stamp(30),
    bridge: { type: 'injected', jsBridgeKey: 'Fearless', nextRpcRequestId: 0 },
    events: [],
    rpc: [{ method: 'restoreConnection', id: null }],
  };
  const proof = {
    installedAt: stamp(10),
    dappRequestedAt: stamp(20),
    restoredAt: event.runnerAt,
    walletRequestedAt: marker,
    at: stamp(50),
    dappDocument: event.timing,
    walletDocument: now + 39,
    walletNavigations: 1,
    marker: event.marker,
    connected: true,
    beforeWallet: ['about:blank', event.url],
    rpc: [{ ...event.rpc[0] }],
  };
  const upgrade = {
    priorTabClosed: true,
    sameProcess: true,
    method: 'installTemporaryAddon',
    installations: 1,
    before: { id: 'extension', document: now },
    after: { id: 'extension', document: proof.walletDocument },
  };
  return { proof, event, marker, upgrade };
}

test('Firefox and runner clocks can differ in either direction', () => {
  for (const skew of [-60000, 0, 60000]) assertFirefoxOrder(fixture(skew));
});
test('historical receipts only have the ISO timestamp on the restore event', () => {
  const receipt = fixture();
  delete receipt.event.runnerAt;
  assertFirefoxOrder(receipt);
  receipt.event.at = stamp(31);
  assert.throws(() => assertFirefoxOrder(receipt));
});
test('requires each runner timestamp and its independent witness', () => {
  for (const key of ['installedAt', 'dappRequestedAt', 'restoredAt', 'walletRequestedAt', 'at']) {
    const r = fixture();
    delete r.proof[key];
    assert.throws(() => assertFirefoxOrder(r), key);
  }
  for (const patch of [{ runnerAt: stamp(31) }, { runnerAt: null }, { at: 'invalid' }]) {
    const r = fixture();
    Object.assign(r.event, patch);
    assert.throws(() => assertFirefoxOrder(r));
  }
  assert.throws(() => assertFirefoxOrder({ ...fixture(), marker: stamp(41) }));
});
test('reversed or simultaneous runner events and document creation are rejected independently', () => {
  for (const skew of [-60000, 60000]) {
    for (const n of [5, 20, 30, 60]) {
      const r = fixture(skew);
      r.marker = r.proof.walletRequestedAt = stamp(n);
      assert.throws(() => assertFirefoxOrder(r));
    }
    const reversed = fixture(skew);
    reversed.proof.dappRequestedAt = stamp(8);
    assert.throws(() => assertFirefoxOrder(reversed));
    for (const delta of [-1, 0]) {
      const r = fixture(skew);
      r.proof.walletDocument = r.upgrade.after.document = r.proof.dappDocument + delta;
      assert.throws(() => assertFirefoxOrder(r));
    }
  }
});
test('rejects reconnects, reloads, reused tabs and mismatched identities', () => {
  for (const patch of [
    { stage: 'initial' },
    { connected: false },
    { events: ['select'] },
    { events: ['retry'] },
    { type: 'reload' },
    { count: 2 },
    { beforeunload: 1 },
    { marker: 'other' },
    { timing: 1 },
    { origin: 'https://example.org' },
    { bridge: null },
    { rpc: [] },
    { rpc: [{ method: 'connect', id: null }] },
  ]) {
    const r = fixture();
    Object.assign(r.event, patch);
    assert.throws(() => assertFirefoxOrder(r));
  }
  for (const mutate of [
    (r) => r.proof.walletNavigations++,
    (r) => (r.proof.beforeWallet[0] = 'moz-extension://test/popup.html'),
    (r) => r.proof.rpc.push({ method: 'restoreConnection', id: null }),
    (r) => (r.upgrade.priorTabClosed = false),
    (r) => (r.upgrade.after.id = 'other'),
    (r) => r.upgrade.after.document++,
    (r) => r.upgrade.installations++,
    (r) => (r.proof.dappDocument = r.event.timing = undefined),
  ]) {
    const r = fixture();
    mutate(r);
    assert.throws(() => assertFirefoxOrder(r));
  }
});
