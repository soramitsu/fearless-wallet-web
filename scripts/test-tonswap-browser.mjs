import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { PNG } from 'pngjs';
import {
  captureBrowserApproval,
  captureFirefoxApproval,
  checkApprovalPng,
  chooseTonSwapWallet,
  visibleFirefoxReview,
} from './tonswap-browser.mjs';

function delayedPicker(names) {
  let ready = false;
  const clicks = [];
  const buttons = {
    allInnerTexts: async () => (ready ? names : []),
    filter({ hasText }) {
      const entries = names.filter((name) => hasText.test(name));
      return {
        async waitFor({ state }) {
          assert.equal(state, 'visible');
          assert.ok(entries.length > 0, 'No exact match');
          ready = true;
        },
        async click() {
          assert.ok(ready);
          clicks.push(...entries);
        },
      };
    },
  };
  const page = {
    getByTestId(id) {
      assert.equal(id, 'wallet-picker');
      return {
        locator: (selector) => {
          assert.equal(selector, 'button');
          return buttons;
        },
      };
    },
  };
  return { page, clicks };
}

for (const [name, standalone] of [
  ['Fearless Wallet', false],
  ['Fearless Web', true],
]) {
  test('waits for the delayed ' + name + ' entry and selects it once', async () => {
    const { page, clicks } = delayedPicker(['Fearless Wallet for Mac', name]);
    assert.equal((await chooseTonSwapWallet(page, { standalone })).selected, name);
    assert.deepEqual(clicks, [name]);
  });
}

test('never picks a partial, duplicate or wrong-platform entry', async () => {
  for (const names of [
    ['Fearless Wallet for Mac'],
    ['Fearless Wallet', 'Fearless Wallet'],
    ['Fearless Wallet', 'Fearless Wallet for Android'],
  ]) {
    const { page, clicks } = delayedPicker(names);
    await assert.rejects(chooseTonSwapWallet(page));
    assert.deepEqual(clicks, []);
  }
});

const rect = { width: 360, height: 600, left: 0, top: 0 };
function png(blank = false) {
  const image = new PNG(rect);
  image.data.fill(255);
  if (!blank) for (let i = 0; i < 4000; i += 4) image.data.fill(0, i, i + 3);
  return PNG.sync.write(image);
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fw-approval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const expectedText = 'TONSwap testnet approval';
  const target = { screenshotContentActor: 'popup', browsingContextID: 42 };
  const review = { text: expectedText, document: 14, visible: true, expanded: false };
  const calls = [];
  const bytes = png();
  const request = async (packet) => {
    calls.push(packet);
    if (packet === 'getRoot') return { screenshotActor: 'parent' };
    if (packet.type === 'prepareCapture') return { value: { rect } };
    assert.equal(packet.type, 'capture');
    return { value: { data: 'data:image/png;base64,' + bytes.toString('base64') } };
  };
  const options = { request, target, inspect: async () => review, expectedText, file: join(dir, 'review.png') };
  return { options, review, bytes, calls };
}

test('captures the reviewed Firefox context once and persists the exact PNG', async (t) => {
  const { options, bytes, calls } = await fixture(t);
  const result = await captureFirefoxApproval(options);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].to, 'popup');
  assert.equal(calls[2].to, 'parent');
  assert.equal(calls[2].args.browsingContextID, 42);
  assert.deepEqual(calls[2].args.rect, rect);
  assert.deepEqual(await readFile(options.file), bytes);
  assert.equal(result.sha256, checkApprovalPng(bytes).sha256);
});

test('missing actor, hidden or expanded review, changed document and capture failure cannot yield evidence', async (t) => {
  const { options, review } = await fixture(t);
  for (const change of [{ visible: false }, { expanded: true }, { text: 'different request' }]) {
    await assert.rejects(captureFirefoxApproval({ ...options, inspect: async () => ({ ...review, ...change }) }));
  }
  await assert.rejects(captureFirefoxApproval({ ...options, target: {} }), /target/);
  await assert.rejects(
    captureFirefoxApproval({
      ...options,
      request: async () => {
        throw Error('unavailable');
      },
    }),
    /unavailable/
  );
  let id = 0;
  await assert.rejects(
    captureFirefoxApproval({ ...options, inspect: async () => ({ ...review, document: ++id }) }),
    /changed/
  );
  await assert.rejects(readFile(options.file), { code: 'ENOENT' });
});

test('refuses an existing receipt and blank or corrupt PNGs', async (t) => {
  const { options, bytes } = await fixture(t);
  await captureFirefoxApproval(options);
  await assert.rejects(captureFirefoxApproval(options), { code: 'EEXIST' });
  assert.deepEqual(await readFile(options.file), bytes);
  assert.throws(() => checkApprovalPng(png(true)), /Blank/);
  assert.throws(() => checkApprovalPng(bytes.subarray(0, 25)));
});

const popupPrefix = 'moz-extension://disposable/popup.html';
function reviewTabs(...documents) {
  const tabs = documents.map((document) => ({ url: popupPrefix + '#/transaction', document }));
  return {
    popupPrefix,
    tabs,
    getTarget: async (tab) => tab.document,
    evaluate: async (page, expression) => runInNewContext(expression, { document: page }),
  };
}

test('selects the visible transaction popup when the original wallet tab also renders the review', async () => {
  const hidden = { visibilityState: 'hidden', querySelector: () => ({}) };
  const popup = {
    visibilityState: 'visible',
    querySelector: (selector) => selector === '.signing-review details.signing-raw:not([open])',
  };
  const options = reviewTabs(hidden, popup);
  options.tabs.unshift({ url: 'moz-extension://other/popup.html#/transaction' });
  const { page, tab } = await visibleFirefoxReview(options);
  assert.equal(page, popup);
  assert.equal(tab, options.tabs[2]);
});

test('waits if only hidden, loading or expanded transaction views exist', async () => {
  const options = reviewTabs(
    { visibilityState: 'hidden', querySelector: () => ({}) },
    { visibilityState: 'visible', querySelector: () => null }
  );
  assert.equal(await visibleFirefoxReview(options), null);
});

test('binds both screenshot checks to the selected frame and fails when the popup is hidden', async (t) => {
  const { options } = await fixture(t);
  const review = { innerText: options.expectedText, getClientRects: () => [{}], querySelector: () => null };
  const document = { visibilityState: 'visible', querySelector: () => review };
  const selection = reviewTabs(document);
  selection.getTarget = async () => options.target;
  selection.evaluate = async (page, expression) => {
    assert.equal(page, options.target);
    return runInNewContext(expression, {
      document,
      location: { href: popupPrefix + '#/transaction' },
      performance: { timeOrigin: 99 },
      getComputedStyle: () => ({ visibility: 'visible' }),
    });
  };
  const { inspect } = await visibleFirefoxReview(selection);
  assert.equal((await inspect()).document, 99);
  document.visibilityState = 'hidden';
  await assert.rejects(captureFirefoxApproval({ ...options, inspect }), /visible/);
  await assert.rejects(readFile(options.file), { code: 'ENOENT' });
});

test('records the attempt before dispatch and never recaptures after a lost response', async (t) => {
  const { options, review } = await fixture(t);
  let captures = 0;
  const request = async (packet) => {
    if (packet.type !== 'capture') return options.request(packet);
    captures++;
    const attempt = JSON.parse(await readFile(options.file + '.attempt', 'utf8'));
    assert.equal(attempt.document, review.document);
    assert.equal(attempt.browsingContextID, packet.args.browsingContextID);
    assert.ok(Number.isFinite(Date.parse(attempt.requestedAt)));
    throw new Error('Lost response');
  };
  await assert.rejects(captureFirefoxApproval({ ...options, request }), /Lost response/);
  await assert.rejects(captureFirefoxApproval({ ...options, request }), { code: 'EEXIST' });
  assert.equal(captures, 1);
  await assert.rejects(readFile(options.file), { code: 'ENOENT' });
});

test('only one concurrent caller can ask Firefox for a screenshot', async (t) => {
  const { options, calls } = await fixture(t);
  const results = await Promise.allSettled([captureFirefoxApproval(options), captureFirefoxApproval(options)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.find((result) => result.status === 'rejected').reason.code, 'EEXIST');
  assert.equal(calls.filter((packet) => packet.type === 'capture').length, 1);
});

test('a PNG from an earlier runner prevents dispatch even without an attempt file', async (t) => {
  const { options, bytes, calls } = await fixture(t);
  await writeFile(options.file, bytes);
  await assert.rejects(captureFirefoxApproval(options), { code: 'EEXIST' });
  assert.ok(!calls.some((packet) => packet.type === 'capture'));
});

test('a review that changes during capture cannot be saved or recaptured', async (t) => {
  const { options, review, calls } = await fixture(t);
  const inspect = async () =>
    calls.some((packet) => packet.type === 'capture') ? { ...review, visible: false } : review;
  await assert.rejects(captureFirefoxApproval({ ...options, inspect }), /changed during capture/);
  await assert.rejects(captureFirefoxApproval(options), { code: 'EEXIST' });
  assert.equal(calls.filter((packet) => packet.type === 'capture').length, 1);
  await assert.rejects(readFile(options.file), { code: 'ENOENT' });
});

async function browserFixture(t) {
  const {
    options: { expectedText, file },
    bytes,
  } = await fixture(t);
  const calls = [];
  const parent = { opacity: '1', visibility: 'visible', getAnimations: () => [] };
  const view = {
    performance: { timeOrigin: 1234 },
    getComputedStyle: (element) => element,
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: (fn) =>
      Promise.resolve().then(() => {
        calls.push('frame');
        view.tick(calls.length);
        fn();
      }),
    tick: () => {},
  };
  const doc = { fonts: { status: 'loaded' }, defaultView: view, visibilityState: 'visible' };
  const review = {
    ...parent,
    isConnected: true,
    ownerDocument: doc,
    parentElement: parent,
    innerText: expectedText,
    querySelector: () => true,
    getClientRects: () => [rect],
    evaluate: (fn, args) => fn(review, args),
    dispose: () => calls.push('dispose'),
  };
  const page = {
    locator: () => ({ elementHandle: async () => review }),
    screenshot: async () => {
      calls.push('capture');
      return bytes;
    },
  };
  return { options: { page, file, expectedText }, view, review, parent, doc, calls };
}

test('waits through a parent fade, pending animation and font load before one capture', async (t) => {
  const { options, view, parent, doc, calls } = await browserFixture(t);
  view.tick = (frame) => {
    parent.opacity = frame === 1 ? '0.4' : '1';
    parent.getAnimations = () => (frame === 2 ? [{ pending: true }] : []);
    doc.fonts.status = frame === 4 ? 'loading' : 'loaded';
  };
  const result = await captureBrowserApproval(options);
  assert.equal(result.frames, 6);
  assert.equal(result.consecutive, 2);
  assert.equal(result.document, 1234);
  assert.deepEqual(calls.slice(6), ['capture', 'dispose']);
  assert.equal(checkApprovalPng(await readFile(options.file)).sha256, result.sha256);
  await assert.rejects(captureBrowserApproval(options), { code: 'EEXIST' });
  assert.equal(calls.filter((x) => x === 'capture').length, 1);
});

test('rejects changed or detached reviews without requesting a screenshot', async (t) => {
  for (const change of [{ isConnected: false }, { innerText: 'another payment' }, { querySelector: () => null }]) {
    const { options, review, view, calls } = await browserFixture(t);
    view.tick = (frame) => {
      if (frame === 2) Object.assign(review, change);
    };
    await assert.rejects(captureBrowserApproval(options), /changed/);
    assert.deepEqual(calls, ['frame', 'frame', 'dispose']);
  }
});

test('a dimming review during capture cannot produce evidence or be recaptured', async (t) => {
  const { options, parent, calls } = await browserFixture(t);
  const take = options.page.screenshot;
  options.page.screenshot = async () => {
    parent.opacity = '0.3';
    return take();
  };
  await assert.rejects(captureBrowserApproval(options), /dimmed/);
  await assert.rejects(readFile(options.file), { code: 'ENOENT' });
  parent.opacity = '1';
  await assert.rejects(captureBrowserApproval(options), { code: 'EEXIST' });
  assert.equal(calls.filter((x) => x === 'capture').length, 1);
});
