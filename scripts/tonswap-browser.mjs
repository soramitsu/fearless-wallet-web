import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';

// Setup only. An already-connected swap must never enter the picker.
export async function chooseTonSwapWallet(page, { standalone = false, timeout = 80_000 } = {}) {
  const name = standalone ? 'Fearless Web' : 'Fearless Wallet';
  const buttons = page.getByTestId('wallet-picker').locator('button');
  const wallet = buttons.filter({ hasText: standalone ? /^\s*Fearless Web\s*$/ : /^\s*Fearless Wallet\s*$/ });

  // The sheet can appear before the injected wallet catalogue. Keep the locator
  // live until its exact entry appears, including across catalogue re-renders.
  await wallet.waitFor({ state: 'visible', timeout });
  const choices = (await buttons.allInnerTexts()).map((text) => text.trim());
  assert.equal(choices.filter((choice) => choice === name).length, 1, 'Expected one matching wallet');
  assert.ok(!choices.includes('Fearless Wallet for Android'));
  if (standalone) assert.ok(!choices.includes('Fearless Wallet'));
  await wallet.click({ timeout });
  return { choices, selected: name };
}

export function checkApprovalPng(bytes) {
  const { width, height, data } = PNG.sync.read(bytes, { checkCRC: true });
  assert.ok(width >= 240 && height >= 300, 'Approval image is too small');
  // A window that has not painted can yield a valid, empty PNG.
  let light = 0;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const luminance = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
    if (luminance > 180) light++;
    if (luminance < 90) dark++;
  }
  assert.ok(light > 100 && dark > 100, 'Blank approval screenshot');
  return { width, height, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// Firefox exposes extension popups to DevTools even when Marionette does not
// enumerate them. Capture the same browsing context as the reviewed document.
export async function captureFirefoxApproval({ request, target, inspect, expectedText, file }) {
  const { browsingContextID, screenshotContentActor } = target;
  assert.ok(browsingContextID && screenshotContentActor, 'Missing Firefox screenshot target');
  const before = await inspect();
  assert.ok(Number.isFinite(before.document) && before.document > 0, 'Missing approval document identity');
  assert.equal(before.text, expectedText);
  assert.ok(expectedText && !before.expanded && before.visible, 'Expected a visible, collapsed review');
  const { screenshotActor } = await request('getRoot');
  assert.ok(screenshotActor, 'Missing parent screenshot actor');
  const { value: layout } = await request({
    to: screenshotContentActor,
    type: 'prepareCapture',
    args: { fullpage: true },
  });
  assert.ok(!layout.error && layout.rect?.width > 0 && layout.rect.height > 0, 'No capture rectangle');
  // Rendering the layout may have closed the popup or changed the review.
  // Reserve the destination before talking to the screenshot actor. Keep the
  // attempt record even on failure so a lost response cannot cause a recapture.
  assert.deepEqual(await inspect(), before, 'Approval changed before capture');
  const existing = await lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) throw Object.assign(new Error('Approval image already exists'), { code: 'EEXIST' });
  const attempt = { browsingContextID, document: before.document, requestedAt: new Date().toISOString() };
  await writeFile(file + '.attempt', JSON.stringify(attempt) + '\n', { flag: 'wx', mode: 0o600 });
  const { value: image } = await request({
    to: screenshotActor,
    type: 'capture',
    args: { fullpage: true, rect: layout.rect, snapshotScale: 1, browsingContextID, disableFlash: true },
  });
  assert.deepEqual(await inspect(), before, 'Approval changed during capture');
  const prefix = 'data:image/png;base64,';
  assert.ok(!image.error && image.data?.startsWith(prefix), 'Firefox did not return a PNG');
  const bytes = Buffer.from(image.data.slice(prefix.length), 'base64');
  const proof = checkApprovalPng(bytes);
  assert.ok(
    Math.abs(layout.rect.width - proof.width) <= 1 && Math.abs(layout.rect.height - proof.height) <= 1,
    'Unexpected approval image size'
  );
  await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  return { ...proof, browsingContextID, document: before.document, capturedAt: new Date().toISOString() };
}

// Firefox can render the same review in a hidden wallet tab and in the popup.
// Pick only the visible document. Never focus or navigate a background copy.
export async function visibleFirefoxReview({ tabs, popupPrefix, getTarget, evaluate }) {
  for (const tab of tabs) {
    if (tab.url !== popupPrefix + '#/transaction') continue;
    const page = await getTarget(tab);
    if (
      await evaluate(
        page,
        "document.visibilityState === 'visible' && !!document.querySelector('.signing-review details.signing-raw:not([open])')"
      )
    ) {
      // Read from this frame again on both sides of the screenshot, even if
      // Firefox reorders the tabs or the user switches windows.
      const inspect = async () => {
        const review = await evaluate(
          page,
          `(() => {
          const view = document.querySelector('.signing-review');
          if (!view) return null;
          return {
            url: location.href,
            document: performance.timeOrigin,
            text: view.innerText,
            visible: document.visibilityState === 'visible' && view.getClientRects().length > 0 &&
              getComputedStyle(view).visibility === 'visible',
            expanded: !!view.querySelector('details.signing-raw[open]'),
          };
        })()`
        );
        assert.equal(review?.url, tab.url, 'Review closed or navigated');
        return review;
      };
      return { tab, page, inspect };
    }
  }
  return null;
}
