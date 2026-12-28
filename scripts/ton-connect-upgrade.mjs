// Chrome for Testing only. Both TON Connect builds can have the same manifest
// version. Copying files over a stopped profile can leave the previous worker
// registered, even when fetching its script URL returns the new file.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';

async function loadedRuntime(cdp, worker, url, timeout) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: worker.targetId, flatten: false });
  let timer;
  let listener;

  try {
    const parsed = new Promise((accept, reject) => {
      timer = setTimeout(() => reject(new Error('Chrome did not report the running wallet script')), timeout);
      listener = (message) => {
        if (message.sessionId !== sessionId) return;
        const event = JSON.parse(message.message);
        if (event.method === 'Debugger.scriptParsed' && event.params.url === url) accept(event.params.hash);
      };
      cdp.on('Target.receivedMessageFromTarget', listener);
    });
    const enable = cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id: 1, method: 'Debugger.enable' }),
    });
    const [hash] = await Promise.all([parsed, enable]);

    return hash;
  } finally {
    clearTimeout(timer);
    cdp.off('Target.receivedMessageFromTarget', listener);
    await cdp.send('Target.detachFromTarget', { sessionId });
  }
}

/**
 * Use one browser CDP session and one unpacked directory for both builds.
 * After closing the setup tab, replace the files and pass the first result as
 * previous. Wait for installation before navigating to the dApp. No reload or
 * permission change is needed. Never inspect a user's normal browser profile.
 */
export async function installTonConnectWallet(cdp, directory, previous, timeout = 120_000) {
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: resolve(directory) });
  return verifyTonConnectWorker(cdp, directory, id, previous, timeout);
}

// Observe an ordinary cold start without asking Chrome to reinstall or reload.
export async function verifyTonConnectWorker(cdp, directory, id, previous, timeout = 120_000) {
  const path = resolve(directory);
  const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
  const runtime = 'background-runtime.js';
  const expected = createHash('sha256').update(await readFile(join(path, runtime))).digest('hex');
  if (previous && id !== previous.id) throw new Error('The wallet extension ID changed during the upgrade');

  const origin = `chrome-extension://${id}/`;
  const deadline = Date.now() + timeout;
  do {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const worker = targetInfos.find((target) =>
      target.type === 'service_worker' && target.url === origin + manifest.background.service_worker && target.targetId !== previous?.targetId
    );
    if (worker) {
      const hash = await loadedRuntime(cdp, worker, origin + runtime, timeout);
      if (hash !== expected) throw new Error('Chrome is running a different wallet build');
      return { id, targetId: worker.targetId, hash };
    }
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error('Chrome did not start a new wallet worker');
}
