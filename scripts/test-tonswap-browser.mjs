import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { captureFirefoxApproval, checkApprovalPng, chooseTonSwapWallet } from './tonswap-browser.mjs';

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
