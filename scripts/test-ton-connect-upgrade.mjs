import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromeWorkerScript } from './chrome-worker.mjs';
import { installTonConnectWallet, verifyTonConnectWorker } from './ton-connect-upgrade.mjs';

const origin = 'chrome-extension://test-wallet/';
const digest = (code) => createHash('sha256').update(code).digest('hex');

async function browser(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fw-ton-connect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cdp = new EventEmitter();
  cdp.script = 'background.js';
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ background: { service_worker: cdp.script } }));
  const installed = [];
  const detached = [];
  cdp.send = async (method, args) => {
    switch (method) {
      case 'Extensions.loadUnpacked':
        assert.equal(args.path, dir);
        installed.push('worker-' + installed.length);
        return { id: 'test-wallet' };
      case 'Target.getTargets':
        return { targetInfos: installed.map((targetId) => ({ type: 'service_worker', url: origin + cdp.script, targetId })) };
      case 'Target.attachToTarget':
        return { sessionId: args.targetId };
      case 'Target.sendMessageToTarget': {
        const params = { url: origin + 'background-runtime.js', hash: digest(cdp.running) };
        const message = JSON.stringify({ method: 'Debugger.scriptParsed', params });
        cdp.emit('Target.receivedMessageFromTarget', { sessionId: args.sessionId, message });
        return;
      }
      case 'Target.detachFromTarget':
        detached.push(args.sessionId);
        return;
      default:
        throw new Error(method);
    }
  };
  const install = async (disk, running, previous) => {
    await writeFile(join(dir, 'background-runtime.js'), disk);
    cdp.running = running;
    return installTonConnectWallet(cdp, dir, previous);
  };

  return { cdp, dir, install, installed, detached };
}

test('a same-version upgrade must start the new wallet worker under the existing ID', async (t) => {
  const { install, installed, detached } = await browser(t);
  const first = await install('previous', 'previous');
  const next = await install('updated', 'updated', first);
  assert.equal(next.id, first.id);
  assert.notEqual(next.targetId, first.targetId);
  assert.equal(next.hash, digest('updated'));
  assert.equal(installed.length, 2);
  assert.deepEqual(detached, installed);
});

test('rejects a cached worker even when the updated file is on disk, without attempting a second install', async (t) => {
  const { cdp, install, installed, detached } = await browser(t);
  const first = await install('previous', 'previous');
  await assert.rejects(install('updated', 'previous', first), /different wallet build/);
  assert.equal(installed.length, 2);
  assert.deepEqual(detached, installed);
  assert.equal(cdp.listenerCount('Target.receivedMessageFromTarget'), 0);
});

test('cold-start verification observes the fingerprinted worker without installing an extension', async (t) => {
  const { cdp, dir, installed, detached } = await browser(t);
  cdp.running = 'runtime';
  cdp.script = chromeWorkerScript('bootstrap', cdp.running);
  assert.notEqual(cdp.script, chromeWorkerScript('previous', cdp.running));
  assert.notEqual(cdp.script, chromeWorkerScript('bootstrap', 'previous'));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ background: { service_worker: cdp.script } }));
  await writeFile(join(dir, 'background-runtime.js'), cdp.running);
  installed.push('cold');
  const result = await verifyTonConnectWorker(cdp, dir, 'test-wallet');
  assert.equal(result.hash, digest(cdp.running));
  assert.deepEqual(installed, ['cold']);
  assert.deepEqual(detached, ['cold']);
});
