// Install before navigating, so the first requests run in the extension document rather than in a provisional
// about:blank execution context. Poll plain progress snapshots; never hold a CDP awaitPromise across navigation.
export const coldProbeSource = (runId) => `(() => {
  if (globalThis !== globalThis.top || location.protocol !== 'chrome-extension:' || location.pathname !== '/popup.html') return;
  // The CDP new-document hook also runs on reload. Only the original popup document may contact the wallet.
  const marker = ${JSON.stringify(`fw-cold-start-${runId}`)};
  if (sessionStorage.getItem(marker)) {
    globalThis.__fwColdStartProbe ??= { phase: 'complete', error: 'Original cold-start document was replaced' };
    return;
  }
  sessionStorage.setItem(marker, 'started');
  const state = globalThis.__fwColdStartProbe = { phase: 'connecting' };
  if (!globalThis.chrome?.runtime?.connect) {
    state.error = 'Extension runtime was unavailable in the extension document';
    state.phase = 'complete';
    return;
  }
  const port = chrome.runtime.connect({ name: 'fw-fearless-extension' });
  const pending = new Map();
  let dropped = null;
  port.onMessage.addListener((reply) => {
    if (!reply.subscription) pending.get(reply.id)?.(reply.error ? { error: reply.error } : reply.response);
  });
  port.onDisconnect.addListener(() => {
    dropped = chrome.runtime.lastError?.message ?? 'disconnected';
    for (const finish of [...pending.values()]) finish({ unanswered: true, dropped });
  });
  const ask = (message, id) => new Promise((resolve) => {
    const timer = setTimeout(() => finish({ unanswered: message, dropped }), 60000);
    const finish = (value) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(value);
    };
    pending.set(id, finish);
    if (dropped) finish({ unanswered: message, dropped });
    else try { port.postMessage({ id, message, request: null }); }
    catch { finish({ unanswered: message, dropped: 'postMessage failed' }); }
  });
  (async () => {
    state.phase = 'first-responses';
    const [hasMasterPassword, hasAccounts, keyringIsLocked] = await Promise.all([
      ask('pri(keyring.hasMasterPassword)', 'c1'),
      ask('pri(keyring.hasAccounts)', 'c2'),
      ask('pri(keyring.keyringIsLocked)', 'c3')
    ]);
    Object.assign(state, { hasMasterPassword, hasAccounts, keyringIsLocked });
    state.phase = 'settling';
    await new Promise((resolve) => setTimeout(resolve, 1500));
    state.phase = 'later-responses';
    const [hasMasterPasswordLater, keyringIsLockedLater] = await Promise.all([
      ask('pri(keyring.hasMasterPassword)', 'c4'), ask('pri(keyring.keyringIsLocked)', 'c5')
    ]);
    Object.assign(state, { hasMasterPasswordLater, keyringIsLockedLater, phase: 'complete' });
    port.disconnect();
  })().catch(() => { state.error = 'Cold-start probe failed'; state.phase = 'complete'; });
})()`;

/** Reattach only the observer. No navigation, probe injection or wallet messages are sent here. */
export async function observeColdProbe({ page, reconnect, navigation, waitFor }) {
  const { frameId, loaderId } = navigation;
  if (!frameId || !loaderId) throw new Error('Cold-start navigation did not identify the original document');
  let observer = page;
  let phase = 'unobserved';
  try {
    const outcome = await waitFor(async () => {
      if (observer.closed) {
        const next = await reconnect();
        if (!next) return { failure: 'Original cold-start tab disappeared' };
        if (observer !== page) observer.close();
        observer = next;
        await observer.ready;
      }
      const progress = await observer.eval('globalThis.__fwColdStartProbe');
      if (progress) phase = progress.phase;
      if (progress?.phase !== 'complete') return undefined;
      const { result } = await observer.send('Page.getFrameTree');
      const frame = result.frameTree.frame;
      if (frame.id !== frameId || frame.loaderId !== loaderId) return { failure: 'Original cold-start document was replaced' };
      return { progress };
    }, 135000, 'the first answers after a cold start');
    if (outcome.failure) throw new Error(outcome.failure);
    return outcome.progress;
  } catch (error) {
    error.message += `; probe phase=${phase}`;
    throw error;
  } finally {
    if (observer !== page) observer.close();
  }
}
