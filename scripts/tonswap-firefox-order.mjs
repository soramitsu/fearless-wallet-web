import assert from 'node:assert/strict';
import console from 'node:console';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const origin = 'https://test.tonswap.org';
const restore = { method: 'restoreConnection', id: null };

function timestamp(value) {
  assert.equal(typeof value, 'string');
  const ms = Date.parse(value);
  assert.ok(Number.isFinite(ms) && new Date(ms).toISOString() === value, 'Expected a UTC event timestamp');
  return ms;
}

function assertVisit(event, proof) {
  assert.equal(event.app, 'firefox');
  assert.equal(event.origin, origin);
  assert.ok(event.url.startsWith(origin + '/'));
  assert.equal(event.navigation, origin + '/swap');
  assert.equal(event.type, 'navigate');
  assert.equal(event.count, 1);
  assert.equal(event.beforeunload, 0);
  assert.match(event.marker, /\S/);
  assert.equal(event.marker, proof.marker);
  assert.equal(event.timing, proof.dappDocument);
}

// Date strings establish the observed sequence. performance.timeOrigin establishes
// document order separately, because Firefox may round or offset its clock.
export function assertFirefoxOrder({ proof, event, marker, upgrade }) {
  assertVisit(event, proof);
  assert.equal(event.stage, 'restored');
  timestamp(event.at);
  assert.match(event.address, /\S/);
  assert.equal(event.connected, true);
  assert.equal(proof.connected, true);
  assert.deepEqual(event.events, []);
  assert.deepEqual(event.rpc, [restore]);
  assert.deepEqual(proof.rpc, [restore]);
  assert.deepEqual(event.bridge, { type: 'injected', jsBridgeKey: 'Fearless', nextRpcRequestId: 0 });
  assert.deepEqual(proof.beforeWallet.toSorted(), [event.url, 'about:blank'].sort());
  assert.equal(proof.walletNavigations, 1);
  assert.equal(upgrade.priorTabClosed, true);
  assert.equal(upgrade.installations, 1);
  assert.equal(upgrade.sameProcess, true);
  assert.equal(upgrade.method, 'installTemporaryAddon');
  assert.match(upgrade.before.id, /\S/);
  assert.equal(upgrade.before.id, upgrade.after.id);

  // Older journals only recorded the ISO time attached to the event.
  const restoredAt = Object.hasOwn(event, 'runnerAt') ? event.runnerAt : event.at;
  assert.equal(restoredAt, proof.restoredAt);
  assert.equal(proof.walletRequestedAt, marker);
  const times = [proof.installedAt, proof.dappRequestedAt, restoredAt, marker, proof.at].map(timestamp);
  for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] < times[i], 'Firefox event order changed');

  assert.equal(upgrade.after.document, proof.walletDocument);
  const docs = [upgrade.before.document, proof.dappDocument, proof.walletDocument];
  assert.ok(
    docs.every((x) => Number.isFinite(x) && x > 0),
    'Invalid Firefox document time'
  );
  assert.ok(docs[0] < docs[1] && docs[1] < docs[2], 'Firefox document order changed');
}

if (import.meta.main) {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/tonswap-firefox-order.mjs <run-directory>');
  const read = (name) => readFileSync(join(process.argv[2], 'web', 'firefox-' + name), 'utf8').trim();
  const proof = JSON.parse(read('dapp-first.json'));
  const records = read('document.jsonl')
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const stages = [
    'initial',
    'restored',
    'claim-review',
    'claim-wallet',
    'claim-approved',
    'idle-complete',
    'swap-review',
    'swap-wallet',
    'approved',
    'settled',
  ];
  assert.deepEqual(
    records.map((r) => r.stage),
    stages
  );
  assertFirefoxOrder({
    proof,
    event: records[1],
    marker: read('wallet-open.once'),
    upgrade: JSON.parse(read('upgrade.json')),
  });
  const actions = ['claim', 'confirm', 'swap', 'confirm'];
  const calls = [restore, { method: 'sendTransaction', id: '0' }, { method: 'sendTransaction', id: '1' }];
  let previous = 0;
  let previousRunner = timestamp(proof.dappRequestedAt);
  for (const record of records) {
    assertVisit(record, proof);
    const at = timestamp(record.at);
    assert.ok(previous <= at, 'Out-of-order Firefox visit');
    previous = at;
    if (Object.hasOwn(record, 'runnerAt')) {
      const runnerAt = timestamp(record.runnerAt);
      assert.ok(previousRunner <= runnerAt, 'Out-of-order Firefox observations');
      previousRunner = runnerAt;
    }
    if (record.stage !== 'initial') {
      assert.equal(record.connected, true);
      assert.equal(record.address, records[1].address);
    }
    const stage = stages.indexOf(record.stage);
    const clicks = ['claim-review', 'claim-wallet', 'swap-review', 'swap-wallet'].filter(
      (name) => stages.indexOf(name) <= stage
    ).length;
    assert.deepEqual(record.events, actions.slice(0, clicks));
    // The first snapshot may already have seen the automatic restore.
    if (stage || record.rpc.length) assert.deepEqual(record.rpc, calls.slice(0, 1 + Math.floor(clicks / 2)));
  }
  console.log('Verified Firefox document order, one restore, one claim and one swap.');
}
