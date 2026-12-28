import assert from 'node:assert/strict';
import test from 'node:test';
import { assertHeadedVisit, assertHeadedWindow, chromiumSession, firefoxSession } from './tonswap-headed.mjs';
const browser = (flags) => ({
  newBrowserCDPSession: async () => ({
    send: async (command) =>
      command === 'Browser.getBrowserCommandLine'
        ? { arguments: ['--enable-automation', ...flags] }
        : { processInfo: [{ type: 'browser', id: 18 }] },
    detach: async () => {},
  }),
});
const session = { app: 'site', pid: 18 };
const native = { active: true, pid: 18, windows: [{ id: 12, pid: 18, bounds: { Width: 1000, Height: 700 } }] };
const view = { document: 1, visible: true, focused: true };
test('Chromium session reports browser PID without exposing launch paths', async () => {
  assert.deepEqual(await chromiumSession(browser(['--disable-extensions']), true), session);
  assert.deepEqual(await chromiumSession(browser(['--load-extension=/fixture'])), { ...session, app: 'chrome' });
});
test('rejects headless Chromium, loaded extensions on standalone and missing extension on Chrome', async () => {
  for (const flag of [
    '--headless',
    '--headless=new',
    '--headless=old',
    '--load-extension=/fixture',
    '--disable-extensions-except=/fixture',
  ]) {
    await assert.rejects(chromiumSession(browser(['--disable-extensions', flag]), true));
  }
  await assert.rejects(chromiumSession(browser([])));
});
test('Firefox requires explicit headed capability and a browser PID', () => {
  const caps = { browserName: 'firefox', 'moz:headless': false, 'moz:processID': 21 };
  assert.deepEqual(firefoxSession(caps), { app: 'firefox', pid: 21 });
  for (const override of [{ 'moz:headless': true }, { 'moz:headless': undefined }, { 'moz:processID': 0 }])
    assert.throws(() => firefoxSession({ ...caps, ...override }));
});
test('a visible page alone does not prove an active native window', () => {
  assert.equal(assertHeadedWindow(session, native, view), 12);
  for (const override of [
    { active: false },
    { pid: 14 },
    { windows: [] },
    { windows: [{ ...native.windows[0], pid: 50 }] },
  ])
    assert.throws(() => assertHeadedWindow(session, { ...native, ...override }, view));
  for (const override of [{ visible: false }, { focused: false }])
    assert.throws(() => assertHeadedWindow(session, native, { ...view, ...override }));
});
test('bind all stages to the browser process and original dApp and approval documents', () => {
  const records = ['dapp', 'claim', 'swap', 'settled'].map((stage, i) => ({
    stage,
    session,
    native,
    view: { ...view, document: [1, 2, 2, 1][i] },
  }));
  const validate = (value) =>
    assertHeadedVisit(value, { dappDocument: 1, walletDocument: 2 }, { claim: { document: 2 }, swap: { document: 2 } });
  validate(records);
  for (const key of ['document', 'pid', 'stage', 'approval']) {
    const bad = globalThis.structuredClone(records);
    if (key === 'document') bad[3].view.document++;
    if (key === 'pid') bad[2].session = { ...session, pid: 99 };
    if (key === 'stage') bad.splice(2, 0, bad[2]);
    if (key === 'approval') bad[1].view.document++;
    assert.throws(() => validate(bad));
  }
});

test('ignore attached translation panels but preserve the front approval popup', () => {
  const panel = { id: 1, pid: 18, bounds: { Width: 282, Height: 47 } };
  const popup = { id: 2, pid: 18, bounds: { Width: 577, Height: 640 } };
  const windowWith = (...windows) => assertHeadedWindow(session, { ...native, windows }, view);
  assert.equal(windowWith(panel, ...native.windows), 12);
  assert.equal(windowWith(panel, popup, ...native.windows), 2);
  assert.throws(() => windowWith(panel));
});
