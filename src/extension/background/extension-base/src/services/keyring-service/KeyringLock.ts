import { chrome } from '@extension-base/utils/crossenv';
import { TimeoutService } from '../timeout-service';
import type State from '@extension-base/background/handlers/State';
import { IS_EXTENSION } from '@/consts/global';
import { MIN30 } from '@/consts/time';

// Both MV3 backgrounds may be suspended after 30 seconds of inactivity.
export const UNLOCKED_HEARTBEAT_MS = 20_000;

export type KeepAlive = () => Promise<unknown>;

/**
 * The unlocked keyring lives only in the background. Firefox can suspend its event page
 * between approvals even with a port open. getPlatformInfo runs in Firefox's parent
 * process and resets the idle timer, just as it does for Chrome's service worker.
 */
export function backgroundKeepAlive(): KeepAlive | undefined {
  if (!IS_EXTENSION) return undefined;
  const manifest = chrome?.runtime?.getManifest?.();
  const background = manifest?.background as { service_worker?: string; scripts?: string[] } | undefined;
  const eventPage = manifest?.manifest_version === 3 && background?.scripts?.length;

  return background?.service_worker || eventPage ? () => chrome.runtime.getPlatformInfo() : undefined;
}

export class KeyringLockService extends TimeoutService {
  private deadline: number | undefined;
  // A lock or a newer session ends the heartbeat of the session before it.
  private session = 0;

  constructor(state: State, private readonly keepAlive = backgroundKeepAlive()) {
    super(state);
    state.keyringService.setSessionExpiryCheck(() => this.lockIfExpired());
    state.keyringService.lockSubject.subscribe(() => {
      this.clearLockTimer();
      state.requestService.cancelSigningRequests();
    });
  }

  setExtensionAutoLockTimeout() {
    this.deadline = Date.now() + MIN30;
    // Expiry must revoke the keys even while an open wallet keeps the worker alive.
    this.lazyNext('extensionAutoLock', () => this.state.keyringService.lockKeyring(), MIN30);
    this.session += 1;
    this.keepUnlocked(this.session);
  }

  lockIfExpired(): void {
    // Timers can be delayed by sleep or background throttling. Key access and
    // request dispatch also enforce the absolute deadline, without extending it.
    if (this.deadline !== undefined && Date.now() >= this.deadline) {
      this.clearLockTimer();
      this.state.keyringService.lockKeyring();
    }
  }

  clearLockTimer() {
    this.deadline = undefined;
    this.session += 1;
    this.clearTimeout('extensionAutoLock');
    this.clearTimeout('unlockedHeartbeat');
  }

  lockTimerIsExist() {
    this.lockIfExpired();
    return this.deadline !== undefined;
  }

  // This local call neither opens network connections nor renews the unlock deadline.
  private keepUnlocked(session: number): void {
    if (!this.keepAlive) return;
    this.lockIfExpired();
    // A lock, the deadline, a newer session or a wallet reset (which clears the password without a lock) ends it.
    if (session !== this.session || this.deadline === undefined || !this.state.keyringService.getPassword()) return;
    Promise.resolve().then(this.keepAlive).catch(() => {
      if (session !== this.session) return;
      // If the browser can suspend the background at any moment, lock immediately.
      // The browser's error text can name extension paths, so only a fixed line is logged.
      console.error('Could not keep the unlocked wallet');
      this.state.keyringService.lockKeyring();
      this.clearLockTimer();
    });
    this.lazyNext('unlockedHeartbeat', () => this.keepUnlocked(session), UNLOCKED_HEARTBEAT_MS);
  }
}
