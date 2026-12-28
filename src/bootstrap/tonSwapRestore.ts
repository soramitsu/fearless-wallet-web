// Consume the standalone launch marker before the hash router sees it. The marker
// carries no authority: only the testnet origin may complete the port handshake.
export function captureTonSwapRestore(): (() => void) | undefined {
  if (window.location.hash !== '#tonswap-restore-testnet') return;
  const opener = window.opener as Window | null;
  window.opener = null;
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  if (!opener || window.top !== window) return;

  const lifetime = new AbortController();
  window.addEventListener('pagehide', () => lifetime.abort(), { once: true });
  return () => {
    void offerRestore(opener, lifetime.signal).catch(() => lifetime.abort());
  };
}

async function offerRestore(opener: Window, signal: AbortSignal): Promise<void> {
  const [{ default: router }, { keyringIsLocked }, { resumeTonSwap }] = await Promise.all([
    import('@/router'),
    import('@/extension/messaging'),
    import('@/util/tonSwap'),
  ]);
  await router.isReady();
  if (signal.aborted) return;

  // The SDK starts its restore deadline on receipt of the handshake. Leave the
  // user time to unlock, and never ask for credentials over the dApp channel.
  let offered = false;
  const check = async () => {
    if (await keyringIsLocked() || signal.aborted || offered) return;
    offered = true;
    unwatch();
    resumeTonSwap(opener);
  };
  const unwatch = router.afterEach((_to, _from, failure) => {
    if (!failure) void check().catch(unwatch);
  });
  signal.addEventListener('abort', unwatch, { once: true });
  await check();
}
