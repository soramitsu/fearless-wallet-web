import assert from 'node:assert/strict';
import console from 'node:console';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { Address } from '@ton/core';
import { auditTonSwapTestnet } from './audit-tonswap-testnet.mjs';
import { assertHeadedVisit } from './tonswap-headed.mjs';

const clients = new Map([
  ['chrome', 'chrome'],
  ['ff', 'firefox'],
  ['web', 'site'],
]);
const restore = { method: 'restoreConnection', id: null };

function time(value) {
  assert.equal(typeof value, 'string');
  const ms = Date.parse(value);
  assert.ok(Number.isFinite(ms), 'Invalid run timestamp');
  return ms;
}

// The runner brackets the whole sequence. Compare wall clocks with those
// bounds, and compare browser document clocks only with each other.
function assertRunVisit(run, transaction, visit) {
  const { address, legacy, proof, records, captures, settled, journal } = visit;
  const app = clients.get(transaction.app);
  assert.ok(app && address.kind === app && records[0].session.app === app, 'Wrong client');
  assert.equal(address.release, run.commit, 'Mixed wallet builds');
  const owner = Address.parseFriendly(address.addr);
  assert.ok(owner.isTestOnly);
  assert.equal(owner.address.toRawString(), transaction.owner);
  assert.equal(address.raw, transaction.owner);
  assert.equal(Address.parse(legacy.current.address).toRawString(), transaction.owner);
  assert.equal(legacy.current.network, '-3');
  assert.equal(legacy.current.origin, 'https://test.tonswap.org');
  assert.ok(Number.isSafeInteger(legacy.current.connectedAt) && legacy.current.connectedAt > 0);
  assert.match(legacy.document, /\S/);
  assert.equal(legacy.current.lastRequestId, undefined);
  assert.equal(legacy.current.manifest.verifiedSource, undefined);
  for (const field of ['address', 'connectedAt', 'origin', 'network']) {
    assert.equal(settled.current[field], legacy.current[field], 'Connection changed');
  }
  assert.equal(settled.current.lastRequestId, '1');
  assert.equal(settled.current.manifest.verifiedSource, 'https://test.tonswap.org/tonconnect-manifest.json');
  assert.match(proof.marker, /\S/);
  assert.equal(settled.document, proof.marker);
  assert.deepEqual(
    legacy.rpc.filter((call) => call.method !== 'restoreConnection'),
    [{ method: 'connect', id: null }]
  );
  assert.notEqual(legacy.document, proof.marker);
  assert.equal(settled.walletDocument, proof.walletDocument);
  assert.deepEqual(proof.rpc, [restore]);
  assert.deepEqual(settled.rpc, [
    restore,
    { method: 'sendTransaction', id: '0' },
    { method: 'sendTransaction', id: '1' },
  ]);
  assert.equal(proof.connected, true);
  const tabs = proof.beforeWallet.filter((url) => url !== 'about:blank');
  assert.equal(tabs.length, 1);
  assert.ok(tabs[0].startsWith('https://test.tonswap.org/'));
  assert.ok(Number.isFinite(proof.walletDocument) && proof.dappDocument < proof.walletDocument, 'Wallet opened first');
  // Standalone restores through the newly opened wallet tab. Extensions
  // restore in the background before their wallet UI is opened.
  const restored = time(proof.restoredAt);
  assert.ok(time(proof.dappRequestedAt) <= restored && restored <= time(records[1].at));
  assert.ok(
    app === 'site' ? restored >= time(proof.walletRequestedAt) : restored < time(proof.walletRequestedAt),
    'Unexpected restore order'
  );
  assertHeadedVisit(records, proof, captures);
  const [first, claim, swap, last] = records;
  assert.ok(
    time(legacy.at) <= time(proof.installedAt) && time(proof.installedAt) <= time(proof.dappRequestedAt),
    'Expected an existing grant'
  );
  const sequence = [
    run.start,
    time(proof.dappRequestedAt),
    time(first.at),
    time(proof.walletRequestedAt),
    time(claim.at),
    time(captures.claim.capturedAt),
    time(swap.at),
    time(captures.swap.capturedAt),
    time(last.at),
    time(settled.at),
    run.end,
  ];
  assert.ok(
    sequence.every((at, i) => !i || at >= sequence[i - 1]),
    'Visit outside run or out of order'
  );
  // A block timestamp has one-second resolution. Use the whole visit as
  // the bound so small differences in the validator clock are harmless.
  assert.ok(
    transaction.confirmed * 1000 >= time(proof.dappRequestedAt) && transaction.confirmed * 1000 <= time(last.at),
    'Swap outside visit'
  );
  const stages = ['initial', 'restored', 'claim-review', 'claim-wallet', 'claim-approved'];
  if (app === 'firefox') stages.push('idle-complete');
  stages.push('swap-review', 'swap-wallet', 'approved', 'settled');
  assert.deepEqual(
    journal.map((event) => event.stage),
    stages,
    'Incomplete visit'
  );
  const clicks = [];
  for (const event of journal) {
    if (event.stage !== 'initial') assert.equal(event.connected, true);
    if (event.stage === 'claim-review') clicks.push('claim');
    if (event.stage === 'swap-review') clicks.push('swap');
    if (event.stage.endsWith('-wallet')) clicks.push('confirm');
    assert.deepEqual(event.events, clicks);
    assert.equal(event.app, app);
    assert.equal(event.origin, 'https://test.tonswap.org');
    assert.equal(event.marker, proof.marker);
    assert.equal(event.timing, proof.dappDocument);
    assert.equal(event.type, 'navigate');
    assert.equal(event.count, 1);
    assert.equal(event.beforeunload, 0);
  }
  return {
    app,
    wallet: transaction.owner,
    document: proof.marker,
    swap: transaction.transaction,
    pid: first.session.pid,
  };
}

export function auditTonSwapRun(directory) {
  const read = (file) => readFileSync(join(directory, file), 'utf8').trim();
  // The runner's UTC start and end markers have second precision.
  const end = read('run.end');
  const run = {
    start: time(read('run.start')),
    end: time(end) + (end.endsWith(' UTC') ? 999 : 0),
    commit: read('web/source-commit.txt'),
  };
  assert.match(run.commit, /^[a-f0-9]{40}$/);
  assert.equal(read('run.rc'), '0', 'Incomplete live run');
  // An interrupted supervisor can report success before chain receipts are written.
  for (const client of clients.values()) {
    assert.equal(read(client + '.rc'), '0', 'Incomplete client run: ' + client);
    assert.equal(read('web/' + client + '-live.rc'), '0', 'Incomplete live visit: ' + client);
  }
  const { decoded } = auditTonSwapTestnet(directory);
  const visits = decoded.map((transaction) => {
    const client = clients.get(transaction.app);
    const prefix = 'web/' + client + '-';
    const get = (name) => JSON.parse(read(prefix + name + '.json'));
    return assertRunVisit(run, transaction, {
      address: get('address'),
      legacy: get('grant-legacy'),
      proof: get('dapp-first'),
      settled: get('grant-settled'),
      records: ['dapp', 'claim', 'swap', 'settled'].map((stage) => get(stage + '-window')),
      captures: { claim: get('claim-capture'), swap: get('swap-capture') },
      journal: read(prefix + 'document.jsonl')
        .split('\n')
        .map((line) => JSON.parse(line)),
    });
  });
  for (const key of ['app', 'wallet', 'document', 'swap']) {
    assert.equal(new Set(visits.map((v) => v[key])).size, clients.size, 'Duplicate ' + key);
  }
  return { ...run, visits };
}

if (import.meta.main) {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/audit-tonswap-run.mjs <run-directory>');
  console.log(JSON.stringify(auditTonSwapRun(process.argv[2]), null, 2));
}
