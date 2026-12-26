// Test-only rehearsal against the archived unsigned Firefox listing. No existing profile is accepted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import AdmZip from 'adm-zip';
import { bridge } from './chrome.mjs';
import { legacyDriver } from './drivers.mjs';
import { PASSWORDS, PHRASES } from './secrets.mjs';

const legacyHash = '419f02fc3521fba26fb24c0c8b54576f693045defd64021c20de0365d391f550';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifest = async (dir) => JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));

// Block remote HTTP(S), DNS and WebRTC in the throwaway browser. The RDP connection stays local.
const preferences = [
  'network.proxy.type=1',
  'network.proxy.http=127.0.0.1',
  'network.proxy.http_port=9',
  'network.proxy.ssl=127.0.0.1',
  'network.proxy.ssl_port=9',
  'network.proxy.no_proxies_on=',
  'network.dns.disabled=true',
  'network.trr.mode=5',
  'media.peerconnection.enabled=false',
].map((value) => '--pref=' + value);

export async function prepareFirefoxUpgrade(archive, root, id) {
  const bytes = await readFile(archive);
  assert.equal(digest(bytes), legacyHash, 'Unrecognized Firefox 3.0.9 archive');
  const candidate = join(root, 'dist/extension/firefox');
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.match(version, /^4\./);
  const check = async (dir, expected) => {
    const data = await manifest(dir);
    assert.equal(data.version, expected);
    assert.equal(data.browser_specific_settings?.gecko?.id, id);
  };
  await check(candidate, version);
  const sourceDir = await mkdtemp(join(tmpdir(), 'fearless-firefox-legacy-'));
  const dispose = () => rm(sourceDir, { recursive: true, force: true });
  try {
    new AdmZip(bytes).extractAllTo(sourceDir);
    await check(sourceDir, '3.0.9');
    return {
      sourceDir,
      dispose,
      preferences,
      phase: 'Firefox startup',
      async verify(client, api) {
        await verifyUpgrade(client, api, { candidate, id, version }, (phase) => {
          this.phase = phase;
          console.log('[firefox-upgrade]', phase);
        });
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function verifyUpgrade(client, api, { candidate, id, version }, phase) {
  const { requestRDP, waitForAddon, waitForRenderedPopup, evaluateJSON } = api;
  const initial = await waitForAddon(client);
  const prefix = new URL('popup.html', initial.manifestURL).href;
  const request = (packet) => requestRDP(client, packet, 'Firefox upgrade');
  // RDP can briefly report no tabs while Firefox changes processes. Confirm
  // the old popup has left the extension before unloading its add-on.
  async function waitForTab(accept) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { tabs } = await request('listTabs');
      assert.ok(tabs.length <= 1, 'Unexpected tabs in the disposable profile');
      if (tabs[0]?.actor && accept(tabs[0].url)) return tabs[0];
      await sleep(200);
    }
    throw new Error('Firefox upgrade tab did not become ready');
  }
  async function navigate(tab, url) {
    const { frame } = await request({ to: tab.actor, type: 'getTarget' });
    await request({ to: frame.actor, type: 'navigateTo', url });
  }
  async function openPopup(expected) {
    const addon = await waitForAddon(client);
    assert.equal(addon.manifestURL, initial.manifestURL);
    phase('waiting for the temporary browser tab');
    const tab = await waitForTab(() => true);
    await navigate(tab, prefix + '#/');
    // Firefox can discard a navigation before add-on activation. Only retry a blank tab.
    for (let retry = 0; retry < 10; retry++) {
      await sleep(2500);
      const current = (await request('listTabs')).tabs;
      if (current.length !== 1 || current[0].url !== 'about:blank') break;
      const active = await waitForAddon(client);
      assert.equal(active.manifestURL, initial.manifestURL);
      if (!active.version || active.version === expected) await navigate(current[0], prefix + '#/');
    }
    phase('verifying the rendered popup and extension identity');
    const { target } = await waitForRenderedPopup(client, prefix);
    const run = (expression) => evaluateJSON(client, target, expression);
    assert.deepEqual(await run('[browser.runtime.id, browser.runtime.getManifest().version]'), [id, expected]);
    await run(bridge);
    // Run each fixture operation once. Poll only for its return value.
    async function result(expression) {
      await run(`(() => {
        window.__fixtureResult = null;
        Promise.resolve(${expression}).then(
          value => { window.__fixtureResult = { value }; },
          () => { window.__fixtureResult = { failed: true }; }
        );
        return true;
      })()`);
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        await sleep(125);
        const reply = await run('window.__fixtureResult');
        if (!reply) continue;
        await run('delete window.__fixtureResult');
        if (reply.failed) throw new Error('Fixture operation failed');
        return reply.value;
      }
      throw new Error('Fixture operation timed out');
    }
    return {
      run,
      result,
      call: async (method, args) => ({
        ok: await result(`window.__send(${JSON.stringify(method)}, ${JSON.stringify(args ?? null)})`),
      }),
    };
  }

  phase('empty 3.0.9 profile');
  await sleep(1600);
  const old = await openPopup('3.0.9');
  const fresh = await old.result(`browser.storage.local.get(null).then(s =>
    !s['fw:keyring']?.passwordHash && !Object.keys(s).some(k => k.startsWith('fw:account:')))`);
  assert.equal(fresh, true);
  phase('creating the public test wallet');
  const master = PASSWORDS.master;
  const driver = legacyDriver(old, '3.0.9');
  await driver.createMasterPassword(master);
  const wallet = await driver.addMnemonicWallet({ name: 'FixtureFirefox', phrase: PHRASES.legalWinner12 });
  assert.ok(wallet.address && wallet.ethereumAddress);
  const before = await encryptedRecords(old);

  phase('leaving the old popup');
  const tab = await waitForTab((url) => url.startsWith(prefix));
  await navigate(tab, 'about:blank');
  await waitForTab((url) => url === 'about:blank');
  const { addonsActor } = await request('getRoot');
  // Replacement unloads the old background page and starts the new extension.
  // Allow one startup window for that single request. Never retry the install.
  api.beforeInstall();
  phase('installing the replacement');
  const started = Date.now();
  await requestRDP(
    client,
    { to: addonsActor, type: 'installTemporaryAddon', addonPath: candidate, openDevTools: false },
    'Firefox add-on replacement',
    30_000,
  );
  phase(`opening the upgraded popup after a ${Date.now() - started} ms install`);
  await sleep(4500);
  const current = await openPopup(version);
  phase('checking the locked wallet and encrypted records');
  assert.equal(await encryptedRecords(current), before);
  assert.equal(await current.run('location.hash.split("?")[0]'), '#/unlock');
  assert.equal((await current.call('pri(keyring.keyringIsLocked)')).ok, true);
  await legacyDriver(current, version).unlock(master);
  assert.equal((await current.call('pri(keyring.keyringIsLocked)')).ok, false);

  phase('checking the phrase, encrypted JSON and Ethereum recovery exports');
  const { checkExports } = await import('./checks.mjs');
  const { cryptoWaitReady } = await import('@polkadot/util-crypto');
  assert.ok(await cryptoWaitReady());
  let passed = 0;
  const report = {
    check(code, _name, ok) {
      assert.equal(code, 'A5');
      assert.ok(ok);
      passed++;
    },
  };
  await checkExports(report, current, { master, wallets: [{ ...wallet, phraseStored: true }] });
  assert.equal(passed, 3);
  assert.equal(await encryptedRecords(current), before);
  phase(`3.0.9 to ${version} recovery passed, checking production popup and CSP`);
}

async function encryptedRecords(page) {
  const pairs = await page.result(`browser.storage.local.get(null).then(all => Object.entries(all)
    .filter(([key]) => key.startsWith('fw:account:')).map(([key, entry]) => [key, entry.encoded]).sort())`);
  assert.equal(pairs.length, 2);
  assert.ok(pairs.every(([, encoded]) => typeof encoded === 'string' && encoded.length > 40));
  return digest(JSON.stringify(pairs));
}
