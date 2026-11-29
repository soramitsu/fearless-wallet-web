import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { coldProbeSource, observeColdProbe } from './cold-probe.mjs';

const flush = () => new Promise((resolve) => setImmediate(resolve));
function fixture(storage = new Map()) {
  const sent = [];
  const timers = new Map();
  let tick = 0;
  let onMessage;
  let onDisconnect;
  let disconnected = false;
  const context = vm.createContext({
    location: { protocol: 'chrome-extension:', pathname: '/popup.html' },
    sessionStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    chrome: { runtime: { connect: () => ({
      onMessage: { addListener: (callback) => { onMessage = callback; } },
      onDisconnect: { addListener: (callback) => { onDisconnect = callback; } },
      postMessage: (request) => sent.push(request),
      disconnect: () => { disconnected = true; },
    }) } },
    setTimeout: (callback, ms) => { const id = ++tick; timers.set(id, { callback, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext('globalThis.top = globalThis', context);
  vm.runInContext(coldProbeSource('this-launch'), context);
  return {
    sent, timers, context,
    reply: (id, response) => onMessage({ id, response }),
    drop: () => onDisconnect(),
    disconnected: () => disconnected,
    settle: () => {
      const entry = [...timers.entries()].find(([, timer]) => timer.ms === 1500);
      assert.ok(entry, 'later checks wait until first responses have been captured');
      timers.delete(entry[0]); entry[1].callback();
    },
  };
}

test('first responses are sent immediately and cannot be overwritten by later responses', async () => {
  const f = fixture();
  assert.deepEqual(f.sent.map(({ id }) => id), ['c1', 'c2', 'c3']);
  f.reply('c1', false); f.reply('c2', true); f.reply('c3', false);
  await flush();
  assert.equal(f.context.__fwColdStartProbe.hasMasterPassword, false);
  f.settle(); await flush();
  assert.deepEqual(f.sent.map(({ id }) => id), ['c1', 'c2', 'c3', 'c4', 'c5']);
  f.reply('c4', true); f.reply('c5', true); await flush();
  assert.equal(f.context.__fwColdStartProbe.phase, 'complete');
  assert.equal(f.context.__fwColdStartProbe.hasMasterPassword, false);
  assert.equal(f.context.__fwColdStartProbe.hasMasterPasswordLater, true);
  assert.equal(f.context.__fwColdStartProbe.keyringIsLocked, false);
  assert.equal(f.context.__fwColdStartProbe.keyringIsLockedLater, true);
  assert.equal(f.timers.size, 0);
  assert.equal(f.disconnected(), true);
});

test('a replacement document does not resend requests, and a second hook preserves the original state', () => {
  const storage = new Map();
  const original = fixture(storage);
  const progress = original.context.__fwColdStartProbe;
  vm.runInContext(coldProbeSource('this-launch'), original.context);
  assert.equal(original.context.__fwColdStartProbe, progress);
  assert.equal(original.sent.length, 3);
  const replacement = fixture(storage);
  assert.equal(replacement.sent.length, 0);
  assert.match(replacement.context.__fwColdStartProbe.error, /replaced/);
});

const navigation = { frameId: 'original-tab', loaderId: 'original-document' };
const firstReply = { phase: 'complete', hasMasterPassword: false, hasMasterPasswordLater: true };
function readOnlyObserver(loaderId = navigation.loaderId) {
  return {
    eval: async (expression) => {
      assert.equal(expression, 'globalThis.__fwColdStartProbe');
      return firstReply;
    },
    send: async (method) => {
      assert.equal(method, 'Page.getFrameTree');
      return { result: { frameTree: { frame: { id: navigation.frameId, loaderId } } } };
    },
    close() {},
  };
}

test('a disconnected observer reads the original first reply without replacing a bad answer', async () => {
  const page = { closed: false, async eval() { this.closed = true; throw new Error('DevTools disconnected'); } };
  let reconnects = 0;
  const result = await observeColdProbe({
    page, navigation,
    reconnect: () => { reconnects++; return readOnlyObserver(); },
    waitFor: async (read) => { await assert.rejects(read, /disconnected/); return read(); },
  });
  assert.equal(reconnects, 1);
  assert.equal(result, firstReply);
  assert.equal(result.hasMasterPassword, false);
});

test('a missing target or a replacement document cannot supply answers for the original launch', async () => {
  for (const reconnect of [() => undefined, () => readOnlyObserver('another-document')]) {
    await assert.rejects(observeColdProbe({
      page: { closed: true }, navigation, reconnect, waitFor: (read) => read(),
    }), /Original cold-start (tab disappeared|document was replaced)/);
  }
});

test('a worker disconnect reports unanswered first requests instead of retrying them', async () => {
  const f = fixture(); f.drop(); await flush();
  f.settle(); await flush();
  const result = f.context.__fwColdStartProbe;
  assert.equal(result.phase, 'complete');
  assert.equal(result.hasMasterPassword.unanswered, true);
  assert.equal(result.hasMasterPassword.dropped, 'disconnected');
  assert.equal(result.hasMasterPasswordLater.unanswered, 'pri(keyring.hasMasterPassword)');
  assert.equal(f.sent.length, 3);
  assert.equal(f.timers.size, 0);
});

test('a missing answer stays a failure even when a later answer is healthy', async () => {
  const f = fixture();
  f.reply('c2', true); f.reply('c3', true);
  [...f.timers.values()].find(({ ms }) => ms === 60000).callback();
  await flush(); f.settle(); await flush();
  f.reply('c4', true); f.reply('c5', true); await flush();
  assert.equal(f.context.__fwColdStartProbe.hasMasterPassword.unanswered, 'pri(keyring.hasMasterPassword)');
  assert.equal(f.context.__fwColdStartProbe.hasMasterPasswordLater, true);
  assert.equal(f.context.__fwColdStartProbe.phase, 'complete');
});
