import { cryptoWaitReady } from '@polkadot/util-crypto';
import { handlers, isWalletPagePort, state } from '@extension-base/background/handlers';
import { PORT_CONTENT, PORT_EXTENSION } from '@extension-base/defaults';
import { initStorage } from '@extension-base/stores/Storage';
import KeyringStore from '@extension-base/stores/KeyringStore';
import { tonStore } from '@extension-base/stores/TonStore';
import MigrationService from '@extension-base/services/migration-service';
import axios from 'axios';
import { keyring } from '@subwallet/ui-keyring';
import { WALLET_STORAGE_UNAVAILABLE } from './backgroundBootstrap';
import type { chrome } from '@extension-base/utils/crossenv';
import type { MessageTypes, Port, TransportRequestMessage } from '@extension-base/background/types/types';
import { boundedAttempts, withDeadline } from '@/bootstrap/boundedAttempts';
import { retryableInitialization } from '@/bootstrap/retryableInitialization';

console.info('background initialization');

const ASSET_DISCOVERY_ALARM = 'fearless-asset-discovery-sweep';
const REGISTRY_RETRY_ALARM = 'fearless-network-registry-retry';
const STORAGE_READ = { attempts: 3, retryDelaysMs: [250, 1000] };
// A request is answered within this time even when a read never answers. It is shorter
// than the popup's own 20 s start-up limit, so the popup can show the storage message.
const STORAGE_WAIT_MS = 15000;
// Bound the wait for site requests and the initial wallet readiness check.
// The restore continues after the deadline. Handlers then see the current state.
const RESTORE_WAIT_MS = 15000;

axios.defaults.adapter = 'fetch';

let initialRead = true;
let accountsLoaded = false;
let passwordRestored = false;
let tonAccountsLoaded = false;
let walletRecordsLoaded = false;
let currentAccountLoaded = false;

// ui-keyring's restoreKeyringPassword() cannot report a failed read, and treating one as "no
// master password" would offer to set a new password. Read the record strictly and apply it
// as restoreKeyringPassword() does (Base.js in @subwallet/ui-keyring 0.1.14).
async function restoreKeyringPassword(): Promise<void> {
  const record = await new KeyringStore().getAndWait();

  if (record) keyring.keyring.setupMasterPassword(record.passwordHash);
}

// The first try waits for the reads the keyring services started when they were created;
// a later try reads storage again. Finished steps are not repeated, so a failed password or
// TON read does not read the accounts again.
async function readWalletStorage(): Promise<void> {
  const initial = initialRead;
  const { keyringService } = state;

  initialRead = false;

  if (!accountsLoaded) {
    await keyringService.loadAll();
    accountsLoaded = true;
  }

  if (!passwordRestored) {
    await restoreKeyringPassword();
    passwordRestored = true;
  }

  if (!tonAccountsLoaded) {
    await (initial ? tonStore.loaded : keyringService.tonKeyring.loadAll());
    tonAccountsLoaded = true;
  }

  if (!walletRecordsLoaded) {
    walletRecordsLoaded = true;
    state.eventService.emit('crypto.ready', true);
  }

  if (!currentAccountLoaded) {
    await (initial ? keyringService.currentAccountReady : keyringService.restoreCurrentAccount());

    currentAccountLoaded = true;
  }
}

// Settles the first time the wallet storage has been read, however many tries that took.
let markWalletStorageRead: () => void = () => {};
const walletStorageRead = new Promise<void>((resolve) => {
  markWalletStorageRead = resolve;
});

// Every request waits until the accounts, the master-password record, the TON accounts and
// the selected account are in memory; before that the wallet would look unlocked and empty.
// A failed read is tried a few times. After that, requests fail with WALLET_STORAGE_UNAVAILABLE
// instead of waiting, nothing is written, and the next request reads again.
const loadWalletStorage = retryableInitialization(async () => {
  try {
    await boundedAttempts(readWalletStorage, STORAGE_READ);
  } catch (error) {
    console.error('Wallet storage could not be read');

    throw new Error(WALLET_STORAGE_UNAVAILABLE, { cause: error });
  }

  // Before anything can add an account: what is stored now is what earlier builds wrote. The
  // security notice must never keep the wallet from starting.
  try {
    await state.legacyExposureService.init();
  } catch {
    console.error('Security notice state could not be prepared');
  }

  try {
    MigrationService.start();
  } catch {
    console.error('Wallet migration failed');
  }

  try {
    await state.ensureCurrentAccount();
  } catch {
    console.error('Default account could not be selected');
  }

  markWalletStorageRead();
});

const walletStorageReady = () => withDeadline(loadWalletStorage(), STORAGE_WAIT_MS, WALLET_STORAGE_UNAVAILABLE);

async function onInstalled(details: chrome.runtime.InstalledDetails) {
  // onInstall chooses a default account only when none is stored, so it must see the stored
  // one. Nobody waits on this event, so it waits for the read itself rather than a deadline.
  // Chrome sends this event once, so when storage cannot be read now the install work is not
  // dropped: it runs after the read a later request retries.
  await loadWalletStorage().catch(() => walletStorageRead);

  // Chrome has already installed this build. Reloading here would tear down
  // the first wallet window and its ports in the middle of startup.
  if (details.reason === 'update') await state.onboardingService.updateStorage('regular', true);

  state.onboardingService.init();

  initStorage().then(() => state.onInstall());
}

// A wallet page can use cached data while the worker starts. Only an explicit readiness
// check needs to join the initial restore, which waits for State.init() to finish.
async function handleMessage(data: TransportRequestMessage<MessageTypes>, port: Port): Promise<void> {
  const release = state.workerSleepService.hold();

  try {
    await walletStorageReady();

    const restored = state.workerSleepService.wake();

    const walletRequest = port.name === PORT_EXTENSION;
    const checkingStartup = walletRequest && data.message === 'pri(app.isReady)' && isWalletPagePort(port) && !state.isReady();

    // TON Connect restores a saved grant from local accounts. Waiting for unrelated
    // nodes here can exceed the injected SDK's 12 s deadline on a cold start.
    const restoringTon = port.name === PORT_CONTENT && data.message === 'ton(restoreConnection)';

    if (restoringTon || (walletRequest && !checkingStartup)) {
      void restored.catch(() => undefined);
    } else {
      await withDeadline(restored, RESTORE_WAIT_MS, 'Wallet connections are still opening').catch(() => {
        if (!walletRequest) console.warn('Site request handled before the wallet reconnected');
      });
    }

    return await handlers(data, port);
  } finally {
    release();
  }
}

// A wallet page (popup, side panel or tab) keeps the connections open until it closes. A
// site's port does not: only its requests do.
function onConnect(port: Port, closed: Promise<void>): void {
  if (port.name !== PORT_EXTENSION || !isWalletPagePort(port)) return;

  const wasAwake = !state.workerSleepService.isQuiet;

  state.workerSleepService.pageOpened(closed);
  if (wasAwake) state.onWalletPageOpened();
}

export const backgroundRuntime = {
  handleMessage,
  onConnect,
  onInstalled,
  async onAlarm(alarm: chrome.alarms.Alarm) {
    if (alarm.name === REGISTRY_RETRY_ALARM && state.isReady()) {
      if (await state.networkService.retryRegistryIfNeeded()) state.updateServiceInfo();
    }
    if (alarm.name === ASSET_DISCOVERY_ALARM && state.isReady()) {
      await state.runAssetDiscovery();
    }
  },
};

// Requests queued during start-up share this first read, so a storage failure reaches them
// as soon as it is known; they are not held until a second read.
export const backgroundReady = cryptoWaitReady()
  .then(() => {
    void loadWalletStorage().catch(() => {});

    return backgroundRuntime;
  });
