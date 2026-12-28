import assert from 'node:assert/strict';

// Ask the browser process, not the web page. A headless page can still report
// visibilityState "visible", a normal viewport and a non-zero outerWidth.
export async function chromiumSession(browser, standalone = false) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { arguments: flags } = await session.send('Browser.getBrowserCommandLine');
    assert.ok(flags.includes('--enable-automation'));
    assert.ok(!flags.some((arg) => /^--headless(?:=|$)/.test(arg)), 'Expected headed Chromium');
    if (standalone) {
      assert.ok(flags.includes('--disable-extensions'));
      assert.ok(!flags.some((arg) => /^--(?:load-extension|disable-extensions-except)(?:=|$)/.test(arg)));
    } else {
      assert.ok(flags.some((arg) => arg.startsWith('--load-extension=')));
    }
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const processes = processInfo.filter((info) => info.type === 'browser');
    assert.equal(processes.length, 1);
    return identity(standalone ? 'site' : 'chrome', processes[0].id);
  } finally {
    await session.detach();
  }
}

function identity(app, pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Missing browser process');
  return { app, pid };
}

export function firefoxSession(capabilities) {
  assert.equal(capabilities.browserName, 'firefox');
  assert.equal(capabilities['moz:headless'], false, 'Expected headed Firefox');
  return identity('firefox', capabilities['moz:processID']);
}

// Supply only windows from the OS's on-screen, normal-layer list, front to
// back, for this PID. Browser and OS window IDs are not interchangeable.
export function assertHeadedWindow(session, native, view) {
  const { app, pid } = session;
  assert.ok(['chrome', 'site', 'firefox'].includes(app));
  identity(app, pid);
  assert.equal(native.pid, pid);
  assert.equal(native.active, true, 'Browser is not frontmost');
  // macOS reports attached panels (e.g. Chrome's translation bubble) before
  // the window they belong to. Keep the first surface large enough to show
  // the review, so an approval popup still wins over a larger main window.
  const win = native.windows.find(
    ({ bounds }) =>
      Number.isFinite(bounds.Width) && Number.isFinite(bounds.Height) && bounds.Width >= 240 && bounds.Height >= 300
  );
  assert.ok(win && win.pid === pid, 'No visible window for browser process');
  assert.ok(Number.isSafeInteger(win.id) && win.id > 0);
  assert.equal(view.visible, true);
  assert.equal(view.focused, true);
  assert.ok(Number.isFinite(view.document) && view.document > 0);
  return win.id;
}

// Call before opening the wallet, on each approval and at confirmation.
// The two approvals can use new windows. The dApp must retain its document.
export function assertHeadedVisit(records, proof, captures) {
  assert.deepEqual(
    records.map((r) => r.stage),
    ['dapp', 'claim', 'swap', 'settled']
  );
  const [first, claim, swap, last] = records;
  assert.equal(first.view.document, proof.dappDocument);
  assert.equal(last.view.document, first.view.document);
  for (const entry of records) {
    assert.deepEqual(entry.session, first.session);
    assertHeadedWindow(entry.session, entry.native, entry.view);
  }
  for (const item of [claim, swap]) {
    assert.equal(item.view.document, captures[item.stage].document);
    assert.notEqual(item.view.document, first.view.document);
  }
  if (first.session.app === 'site') {
    assert.equal(claim.view.document, proof.walletDocument);
    assert.equal(swap.view.document, proof.walletDocument);
  }
}
