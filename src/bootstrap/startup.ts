import { installWebPasswordStorage } from './webPasswordStore';
import { startupCopy } from './startupCopy';
import { WALLET_STORAGE_UNAVAILABLE } from '@/extension/entry/backgroundBootstrap';

/** Mount a recovery surface before importing wallet dependencies. Reloading
 * retries from a fresh application instance without duplicating subscriptions. */
export async function startWallet(
  load: () => Promise<{ mountApplication: () => Promise<void> }>,
  prepare: () => Promise<unknown> = () => Promise.resolve(),
  timeoutMs = 20000
): Promise<void> {
  const copy = startupCopy[navigator.language.startsWith('ru') ? 'ru' : 'en'];
  // The build-time palette (VITE_FW_PALETTE); the page entry has loaded the tokens before this runs.
  const neonGlass = process.env.VITE_FW_PALETTE !== 'legacy';
  const surface = document.createElement('section');
  surface.dataset.testid = 'walletStartup';
  surface.setAttribute('role', 'status');
  surface.setAttribute('aria-live', 'polite');
  Object.assign(surface.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '10000',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '16px',
    padding: '24px',
    // The page entry loads the tokens first; the fallback is the colour this surface had before them.
    background: 'var(--fw-bg-base, #191919)',
    color: neonGlass ? 'var(--fw-text-1)' : '#fff',
    fontFamily: neonGlass ? 'var(--fw-font-body)' : 'Sora, system-ui, sans-serif',
    textAlign: 'center',
  });
  const title = document.createElement('h1');
  title.textContent = 'Fearless Wallet';
  const message = document.createElement('p');
  message.textContent = copy.startingWallet;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = copy.retry;
  retry.hidden = true;
  Object.assign(retry.style, {
    minHeight: '48px',
    padding: '12px 24px',
    border: neonGlass ? '1px solid var(--fw-accent-edge)' : '2px solid #fff',
    borderRadius: '8px',
    // White on accent.fill is 5.04:1 or more.
    background: neonGlass ? 'var(--fw-fill)' : '#e6007a',
    color: '#fff',
    font: 'inherit',
    cursor: 'pointer',
  });
  retry.addEventListener('click', () => window.location.reload());
  surface.append(title, message, retry);
  document.body.appendChild(surface);
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await prepare();
        const application = await load();
        if (expired) return;
        // Routing can finish after the timeout has offered recovery. Only a successful
        // mount may dismiss that notice, without reloading or mounting a second time.
        await application.mountApplication();
        surface.remove();
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error('Startup timed out'));
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    console.error('Wallet initialization failed');
    expired = true;
    // The background could not read the wallet's stored records and changed nothing.
    const storageUnavailable = error instanceof Error && error.message === WALLET_STORAGE_UNAVAILABLE;
    message.textContent = storageUnavailable ? copy.storageUnavailable : copy.startupUnavailable;
    surface.setAttribute('role', 'alert');
    retry.hidden = false;
    retry.focus();
  } finally {
    clearTimeout(timer);
  }
}

export async function prepareWebWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) throw new Error('Service workers unavailable');
  installWebPasswordStorage();
  const workerUrl = import.meta.env.DEV ? '/src/extension/entry/background-web.ts' : './service-worker.js';
  await navigator.serviceWorker.register(workerUrl, { type: 'module' });
  await navigator.serviceWorker.ready;
}
