// Raw Chrome DevTools Protocol helpers for driving an unpacked extension in Chrome for Testing. No dependencies:
// Node 22+ has fetch and WebSocket built in.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { TEST_OAUTH_CLIENT_ID } from './config.mjs';
import { cdp } from './cdp.mjs';
import { coldProbeSource, observeColdProbe } from './cold-probe.mjs';
import { stopOwnedProcess } from './process-lifecycle.mjs';
import { captureBrowserDiagnostics, createBrowserDiagnostics, extensionIdFromManifestKey, extensionInspectorSource, extensionWorkerId, installedDiagnosticSources } from './browser-diagnostics.mjs';
export { cdp } from './cdp.mjs';

/** CHROME_BIN, else the newest Chrome for Testing in Playwright's cache. Branded Chrome ignores --load-extension. */
export function resolveChrome(env = process.env) {
  if (env.CHROME_BIN) return env.CHROME_BIN;
  const caches = [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')];
  const binaries = caches.flatMap((cache) =>
    (existsSync(cache) ? readdirSync(cache) : [])
      .filter((name) => /^chromium-\d+$/.test(name))
      .map((name) => ({ build: Number(name.split('-')[1]), dir: join(cache, name) }))
      .flatMap(({ build, dir }) =>
        [
          join(dir, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
          join(dir, 'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
          join(dir, 'chrome-linux64/chrome'),
          join(dir, 'chrome-linux/chrome'),
        ]
          .filter(existsSync)
          .map((bin) => ({ build, bin }))
      )
  );
  binaries.sort((a, b) => b.build - a.build);
  if (!binaries.length)
    throw new Error('No Chrome for Testing found: set CHROME_BIN (scripts/upgrade-e2e/install-cft.sh)');
  return binaries[0].bin;
}

// Shared upgrade assertions also run in Firefox without a Chrome installation.
let binary;
export const chromeForTesting = () => (binary ??= resolveChrome());

export const bridge = `(() => { window.__p = chrome.runtime.connect({ name: 'fw-fearless-extension' }); window.__h = {}; window.__n = 0; window.__replies = 0;
    window.__p.onMessage.addListener((d) => { const h = window.__h[d.id]; if (!h || d.subscription) return; window.__replies++; delete window.__h[d.id]; d.error ? h.rej(d.error) : h.res(d.response); });
    window.__send = (message, request) => new Promise((res, rej) => { const id = 'h.' + (++window.__n); window.__h[id] = { res, rej }; window.__p.postMessage({ id, message, request: request ?? null }); setTimeout(() => rej('timeout ' + message), 90000); }); return true; })()`;

/** A port nothing listens on now, for the browser's DevTools (a fixed port may belong to another program). */
export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every host name fails to resolve except localhost: the builds under test never reach a network. `hostRules` may map
// single hosts to local mocks first (Chrome applies the first matching rule).
export const NO_NETWORK = 'MAP * ~NOTFOUND , EXCLUDE localhost';

const browserDiagnostics = new Map();

export const launch = ({ profileDir, extDir, port, hostRules = [], args = [] }) => {
  const expectedId = extensionIdFromManifestKey(JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8')).key);
  const earlier = browserDiagnostics.get(port);
  const previous = earlier?.extDir === extDir ? earlier : undefined;
  const currentSources = installedDiagnosticSources(extDir);
  const sourceFiles = {
    current: currentSources,
    previous: new Set([...(previous?.knownSources ?? [])].filter((file) => !currentSources.has(file))),
  };
  const child = spawn(
    chromeForTesting(),
    [
      '--headless=new',
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      `--load-extension=${extDir}`,
      `--disable-extensions-except=${extDir}`,
      // The throwaway macOS profile must not wait on the user's login keychain.
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      '--no-first-run',
      '--no-default-browser-check',
      `--host-resolver-rules=${[...hostRules, NO_NETWORK].join(' , ')}`,
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--window-size=420,720',
      ...args,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  browserDiagnostics.set(port, {
    extDir, extId: expectedId,
    knownSources: new Set([...sourceFiles.previous, ...currentSources]),
    recorder: createBrowserDiagnostics(child, { file: join(dirname(extDir), 'browser-diagnostics.json'), sourceFiles }),
  });
  return child;
};

export const stop = async (chrome) => {
  try { await stopOwnedProcess(chrome); }
  finally { chrome?.stderr?.destroy(); }
  await sleep(1000);
};

/** Puts a build into the extension directory Chrome loads. The manifest key keeps the extension id, and with it
 * chrome.storage.local, the same across builds, as the Web Store does for an update. 3.0.x refuses to load without an
 * OAuth client id, so a build without one gets the test placeholder. */
export function installBuild(buildDir, extDir, manifestKey) {
  rmSync(extDir, { recursive: true, force: true });
  cpSync(buildDir, extDir, { recursive: true });
  const manifestPath = join(extDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const oauth2 =
    manifest.oauth2 && !manifest.oauth2.client_id
      ? { oauth2: { ...manifest.oauth2, client_id: TEST_OAUTH_CLIENT_ID } }
      : {};
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, ...oauth2, key: manifestKey }, null, 2)}\n`);
  return manifest.version;
}

// A DevTools endpoint that accepted the connection but does not answer (a browser still starting on a loaded machine)
// must not hang the run: every request to it gives up after a while and the caller retries.
const DEVTOOLS_TIMEOUT_MS = 15000;
export const devtools = (port, route, init) =>
  fetch(`http://127.0.0.1:${port}${route}`, { ...init, signal: AbortSignal.timeout(DEVTOOLS_TIMEOUT_MS) });

function observeTargets(port, list) {
  const entry = browserDiagnostics.get(port);
  if (entry) {
    entry.recorder.observeTargets(list);
    // Identity comes from the installed manifest key, even when its worker is absent.
    // Component extensions may also have a worker named background.js.
  }
  return list;
}

export const targets = async (port) => observeTargets(port, await (await devtools(port, '/json/list')).json());

/** Only lifecycle metadata and sanitized native errors are persisted; never messages or storage. */
export async function collectBrowserDiagnostics(port, reason) {
  const entry = browserDiagnostics.get(port);
  return captureBrowserDiagnostics(entry?.recorder, reason, {
    inspectTargets: async (signal) => observeTargets(port, await (await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
    })).json()),
    inspectExtension: async (_targets, signal) => {
      if (!entry.extId) return undefined;
      let target;
      let page;
      const close = () => page?.close();
      signal.addEventListener('abort', close, { once: true });
      try {
        target = await (await fetch(`http://127.0.0.1:${port}/json/new?chrome://extensions/`, {
          method: 'PUT', signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
        })).json();
        if (signal.aborted) return undefined;
        page = cdp(target.webSocketDebuggerUrl, { timeoutMs: 1000, connectTimeoutMs: 1000 });
        await page.ready;
        await waitFor(() => page.eval('!!globalThis.chrome?.developerPrivate?.getExtensionInfo'), 750, 'extension inspector');
        return await page.eval(extensionInspectorSource(entry.extId));
      } finally {
        signal.removeEventListener('abort', close);
        close();
        if (target?.id) await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`, {
          signal: AbortSignal.timeout(250),
        }).catch(() => undefined);
      }
    },
  });
}

/** Reloads the extension from chrome://extensions after its directory received a new build. Without it Chrome keeps
 * running the cached service worker of the old build next to the new popup; with it the new worker starts and
 * runtime.onInstalled fires with reason "update", as after a Web Store update. */
export async function reloadExtension(port, extId) {
  const target = await (await devtools(port, '/json/new?chrome://extensions/', { method: 'PUT' })).json();
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  try {
    await waitFor(() => page.eval('!!globalThis.chrome?.developerPrivate'), 20000, 'chrome://extensions');
    // Calls a developerPrivate method whose last argument is its callback; answers 'ok' or the error.
    const call = (method, args) =>
      page.eval(
        `new Promise((res) => chrome.developerPrivate.${method}(...${JSON.stringify(args)}, () => res(chrome.runtime.lastError ? String(chrome.runtime.lastError.message) : 'ok')))`
      );
    const devMode = await call('updateProfileConfiguration', [{ inDeveloperMode: true }]);
    const reload = await call('reload', [extId, { failQuietly: false }]);
    await sleep(3000);
    const info = await page.eval(
      `new Promise((res) => chrome.developerPrivate.getExtensionInfo(${JSON.stringify(extId)}, (i) => res({ state: i?.state, version: i?.version, runtimeErrors: (i?.runtimeErrors || []).map((e) => e.message).slice(0, 5) })))`
    );
    return { devMode, reload, ...info };
  } finally {
    page.close();
    await devtools(port, `/json/close/${target.id}`).catch(() => undefined);
  }
}

export async function waitFor(fn, ms = 30000, label = 'condition') {
  const started = Date.now();
  let last;
  while (Date.now() - started < ms) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

export async function serviceWorker(port) {
  const expectedId = browserDiagnostics.get(port)?.extId;
  if (!expectedId) throw new Error('No wallet identity recorded for this browser launch');
  try {
    return await waitFor(
      async () => (await targets(port)).find((target) => extensionWorkerId([target], expectedId)),
      60000,
      'service worker'
    );
  } catch (error) {
    await collectBrowserDiagnostics(port, 'worker-timeout');
    throw error;
  }
}

/** chrome.storage.local exactly as the background sees it. A worker that is still starting (or being replaced) is asked
 * again rather than read half-made. */
export function dumpStorage(port) {
  return waitFor(
    async () => {
      const sw = await serviceWorker(port);
      const client = cdp(sw.webSocketDebuggerUrl);
      await client.ready;
      try {
        return await client.eval('globalThis.chrome?.storage?.local ? chrome.storage.local.get(null) : undefined');
      } finally {
        client.close();
      }
    },
    60000,
    'chrome.storage.local in the service worker'
  );
}

/** Runs an expression in the service worker (test-only storage edits, such as removing a key a scenario needs gone). */
export async function inServiceWorker(port, expression) {
  const sw = await serviceWorker(port);
  const client = cdp(sw.webSocketDebuggerUrl);
  await client.ready;
  try {
    return await client.eval(expression);
  } finally {
    client.close();
  }
}

// A popup page with a second port to the background, so messages can be sent next to the real UI.
export async function openPopup(port, extId, hash = '') {
  const target = await (
    await devtools(port, `/json/new?chrome-extension://${extId}/popup.html${hash}`, { method: 'PUT' })
  ).json();
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await sleep(4000);
  // Locking intentionally reloads wallet pages to discard cached secrets. Install
  // a fresh bridge in the new document; never replay an interrupted request.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: bridge });
  await page.eval(bridge);
  page.call = (message, request) =>
    page
      .eval(
        `window.__send(${JSON.stringify(message)}, ${JSON.stringify(request ?? null)}).then((v) => ({ ok: v }), (e) => ({ err: String(e && e.message || e) }))`
      )
      .catch((error) => {
        // The message type identifies the stalled operation without logging passwords or key material.
        error.message = `${message}: ${error.message}`;
        throw error;
      });
  page.targetId = target.id;
  page.closeTarget = () => devtools(port, `/json/close/${target.id}`).catch(() => undefined);
  return page;
}

/**
 * A cold start of the background: Chrome starts on the profile and the first messages are sent from an extension page
 * the moment it can connect, as a content script or dApp request does after the worker woke up. Returns what those first
 * messages answered and what the same question answers 1.5 s later.
 */
export async function coldStartProbe({ profileDir, extDir, port, extId, hostRules = [], args = [] }) {
  const chrome = launch({ profileDir, extDir, port, hostRules, args });
  try {
    await waitFor(async () => (await devtools(port, '/json/version')).ok, 60000, 'DevTools');
    const target = await (await devtools(port, '/json/new?about:blank', { method: 'PUT' })).json();
    const page = cdp(target.webSocketDebuggerUrl, { timeoutMs: 10000 });
    await page.ready;
    try {
      await page.send('Runtime.enable');
      await page.send('Page.enable');
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: coldProbeSource(randomUUID()) });
      const navigation = await page.send('Page.navigate', { url: `chrome-extension://${extId}/popup.html` });
      if (navigation.result?.errorText) throw new Error(`Cold-start page navigation failed: ${navigation.result.errorText}`);
      return await observeColdProbe({
        page, navigation: navigation.result, waitFor,
        reconnect: async () => {
          const original = (await targets(port)).find((entry) => entry.id === target.id);
          return original && cdp(original.webSocketDebuggerUrl, { timeoutMs: 10000 });
        },
      });
    } finally {
      page.close();
    }
  } catch (error) {
    await collectBrowserDiagnostics(port, 'cold-start-failure').catch(() => {});
    throw error;
  } finally {
    await stop(chrome);
  }
}
