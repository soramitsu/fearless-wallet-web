import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AuthorityStore } from '../src/store.js';
import { AuthorityError } from '../src/validation.js';

function fixture(t, fault = () => {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fearless-store-transaction-'));
  const path = join(directory, 'authority.sqlite');
  const clock = { wall: 1_800_000_000_000, mono: 0 };
  const stores = [];
  const open = (create = false) => {
    const store = new AuthorityStore({ path, create, now: () => clock.wall, monotonic: () => clock.mono, fault });
    stores.push(store);
    return store;
  };
  const store = open(true);
  t.after(() => {
    for (const instance of stores) { try { instance.close(); } catch { /* Already closed. */ } }
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, open, clock };
}
const insert = run => run('INSERT INTO owners VALUES(?,?,?,?,?,?)', 'owner:fixture', 'backup:fixture', 'handle', 'binding', 0, 1);
const count = store => store.transaction(({ query }) => query('SELECT COUNT(*) AS n FROM owners').n);
const denies = (action, code) => assert.throws(action, error => error.code === code);

test('an authority denial rolls back mutations while preserving the observed clock barrier', (t) => {
  const { store, clock } = fixture(t);
  clock.mono = 50;
  denies(() => store.transaction(({ run }) => { insert(run); throw new AuthorityError('denied_fixture'); }), 'denied_fixture');
  assert.equal(count(store), 0);
  const meta = store.transaction(({ query }) => query('SELECT wall, observed FROM meta'));
  assert.equal(meta.wall, clock.wall);
  assert.equal(meta.observed, clock.wall + 50);
});

test('a forbidden asynchronous result rolls back earlier mutations without poisoning valid work', (t) => {
  const { store } = fixture(t);
  denies(() => store.transaction(({ run }) => { insert(run); return Promise.resolve('late'); }), 'async_transaction_forbidden');
  assert.equal(count(store), 0);
  store.transaction(({ run }) => insert(run));
  assert.equal(count(store), 1);
});

test('transaction SQL callbacks cannot write after a successful transaction has closed', (t) => {
  const { store } = fixture(t);
  let saved;
  store.transaction(sql => { saved = sql; });
  denies(() => insert(saved.run), 'transaction_closed');
  denies(() => saved.query('SELECT * FROM owners'), 'transaction_closed');
  denies(() => saved.all('SELECT * FROM owners'), 'transaction_closed');
  assert.equal(count(store), 0);
});

test('an asynchronous continuation cannot write after its transaction was rejected', async (t) => {
  const { store } = fixture(t);
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  let continuation;
  denies(() => store.transaction(({ run }) => {
    continuation = gate.then(() => insert(run));
    return continuation;
  }), 'async_transaction_forbidden');
  const rejected = assert.rejects(continuation, error => error.code === 'transaction_closed');
  resume();
  await rejected;
  assert.equal(count(store), 0);
});

test('rejecting an async action does not leave an unhandled promise rejection', async (t) => {
  const { store } = fixture(t);
  denies(() => store.transaction(() => Promise.reject(new Error('Asynchronous action failed'))), 'async_transaction_forbidden');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count(store), 0);
});

test('callbacks from a denied mutation cannot write into a later transaction', (t) => {
  const { store } = fixture(t);
  let saved;
  denies(() => store.transaction(sql => { saved = sql; throw new AuthorityError('denied_fixture'); }), 'denied_fixture');
  store.transaction(() => denies(() => insert(saved.run), 'transaction_closed'));
  assert.equal(count(store), 0);
});

for (const stage of ['beforeCommit', 'afterCommit']) {
  test(`${stage} failure poisons the process and restart reflects only durable mutations`, (t) => {
    let armed = false;
    const { store, open } = fixture(t, current => { if (armed && current === stage) throw new Error('Synthetic I/O'); });
    armed = true;
    denies(() => store.transaction(({ run }) => insert(run)), 'store_unavailable');
    denies(() => count(store), 'store_unavailable');
    armed = false;
    store.close();
    assert.equal(count(open()), stage === 'beforeCommit' ? 0 : 1);
  });
}

for (const invalid of [NaN, Infinity, -1, 0.5]) {
  test(`invalid monotonic sample ${invalid} denies mutation and poisons the store`, (t) => {
    const { store, clock } = fixture(t);
    clock.mono = invalid;
    let invoked = false;
    denies(() => store.transaction(() => { invoked = true; }), 'store_unavailable');
    assert.equal(invoked, false);
    clock.mono = 0;
    denies(() => count(store), 'store_unavailable');
  });
}

for (const offset of [-1, 0]) {
  test(`authority expiry at deadline ${offset === 0 ? 'exactly' : 'minus one millisecond'}`, (t) => {
    let armed = false;
    let clock;
    const fixtureValue = fixture(t, stage => { if (armed && stage === 'beforeCommit') clock.mono = 1000 + offset; });
    clock = fixtureValue.clock;
    const { store } = fixtureValue;
    armed = true;
    const action = () => store.transaction(({ run, now }) => { insert(run); return { expiresAt: (now + 1000) / 1000 }; });
    if (offset === 0) denies(action, 'authorization_expired');
    else assert.equal(action().expiresAt, (clock.wall + 1000) / 1000);
    armed = false;
    assert.equal(count(store), 1); // Expired output must not undo a durable one-use mutation.
  });
}

test('wall rollback is denied durably and the store recovers once wall time catches up', (t) => {
  const { store, open, clock } = fixture(t);
  assert.equal(count(store), 0);
  clock.wall--;
  clock.mono = 10;
  denies(() => store.transaction(({ run }) => insert(run)), 'clock_rollback');
  store.close();
  clock.mono = 0;
  const restarted = open();
  denies(() => count(restarted), 'clock_rollback');
  clock.wall++;
  assert.equal(count(restarted), 0);
});
