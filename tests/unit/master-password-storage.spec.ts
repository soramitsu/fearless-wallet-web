import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cryptoWaitReady, mnemonicToEntropy } from '@polkadot/util-crypto';
import { keyring } from '@subwallet/ui-keyring';
import { BehaviorSubject } from 'rxjs';
import { compareSync, getRounds } from 'bcryptjs';

const fixture = vi.hoisted(() => ({
  data: {} as Record<string, KeyringPairJson & { accounts: Record<string, KeyringPairJson>; ton: TonStoreAccount; cipherSeed: string; pendingCipherSeed?: string }>,
  writes: [] as Array<() => void>,
  writeKeys: [] as string[][],
  removals: [] as Array<{ keys: string[]; finish: () => void }>,
  failRead: false, failWrite: false, failRemove: false, failSelection: false, failKey: '',
  runtime: { lastError: undefined as { message: string } | undefined, getURL: (path: string) => path },
}));
vi.mock('@subwallet/keyring/pair/nobody', () => ({ nobody: () => { throw new Error('Unused development pair'); } }));
// Every secret key and entropy array a keyring pair is given or decrypts, to check what a lock leaves in memory.
const keyBytes = vi.hoisted(() => ({ arrays: [] as Uint8Array[] }));
const recordKeyBytes = (...arrays: Array<Uint8Array | null | undefined>) =>
  arrays.forEach((bytes) => { if (bytes?.length) keyBytes.arrays.push(bytes); });
vi.mock('@subwallet/keyring/pair/decode', async (original) => {
  const actual = await original<typeof import('@subwallet/keyring/pair/decode')>();
  return { ...actual, decodePair: (...args: Parameters<typeof actual.decodePair>) => {
    const decoded = actual.decodePair(...args);
    recordKeyBytes(decoded.secretKey, decoded.entropy);
    return decoded;
  } };
});
// The service's own decodes (Polkadot's decodePair): the plaintext from the secret key to the end of its buffer.
const plaintexts = vi.hoisted(() => ({ arrays: [] as Uint8Array[] }));
vi.mock('@polkadot/keyring/pair/decode', async (original) => {
  const actual = await original<typeof import('@polkadot/keyring/pair/decode')>();
  return { ...actual, decodePair: (...args: Parameters<typeof actual.decodePair>) => {
    const decoded = actual.decodePair(...args);
    plaintexts.arrays.push(new Uint8Array(decoded.secretKey.buffer, decoded.secretKey.byteOffset));
    return decoded;
  } };
});
vi.mock('@subwallet/keyring/pair', async (original) => {
  const actual = await original<typeof import('@subwallet/keyring/pair')>();
  return { ...actual, createPair: (...args: Parameters<typeof actual.createPair>) => {
    recordKeyBytes(args[1].secretKey, (args[1] as { entropy?: Uint8Array | null }).entropy);
    return actual.createPair(...args);
  } };
});
vi.mock('@/consts/global', async (original) => ({ ...(await original<Record<string, unknown>>()), IS_EXTENSION: true }));
vi.mock('@extension-base/utils/crossenv', () => ({ chrome: {
  runtime: fixture.runtime,
  storage: { local: {
    get: (_keys: unknown, callback: (data: typeof fixture.data) => void) => {
      fixture.runtime.lastError = fixture.failRead ? { message: 'Removal read failed' } : undefined;
      callback(structuredClone(fixture.data));
      fixture.runtime.lastError = undefined;
    },
    set: (data: typeof fixture.data, callback: () => void) => {
      const snapshot = structuredClone(data);
      fixture.writeKeys.push(Object.keys(snapshot));
      fixture.writes.push(() => {
        const failed = fixture.failWrite || Object.keys(snapshot).some(key => key.startsWith(fixture.failKey || 'no-failure-prefix')) || (fixture.failSelection && Object.hasOwn(snapshot, 'fwcurrent_account:CurrentAccountInfo'));
        fixture.runtime.lastError = failed ? { message: 'Recovery write failed' } : undefined;
        if (!failed) Object.assign(fixture.data, snapshot);
        callback();
        fixture.runtime.lastError = undefined;
      });
    },
    remove: (keys: string | string[], callback: () => void) => {
      const snapshot = typeof keys === 'string' ? [keys] : [...keys];
      fixture.removals.push({ keys: snapshot, finish: () => {
        fixture.runtime.lastError = fixture.failRemove ? { message: 'Removal failed' } : undefined;
        if (!fixture.failRemove) snapshot.forEach((key) => delete fixture.data[key]);
        callback();
        fixture.runtime.lastError = undefined;
      } });
    },
  } },
} }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services/keyring-service/LegacyNetworkEnrollment', () => ({ enrollLegacyAccountNetworks: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/background/handlers', () => ({ state: {}, extension: {}, handlers: vi.fn() }));
vi.mock('@/extension/background/extension-base/src/background/handlers/utils', () => ({ isNativeEVMNetwork: () => false }));

import { Keyring } from '@subwallet/keyring/keyring';
import FWExtensionBase from '@extension-base/background/handlers/ExtensionBase';
import { accountStorageKey } from '@extension-base/services/keyring-service/AccountMetadata';
import { KeyringService } from '@extension-base/services/keyring-service';
import { TonKeyringService } from '@extension-base/services/keyring-service/TonKeyring';
import AccountsStore from '@extension-base/stores/Accounts';
import BaseExtensionStore from '@extension-base/stores/BaseExtension';
import CurrentAccountStore from '@extension-base/stores/CurrentAccountStore';
import KeyringStore from '@extension-base/stores/KeyringStore';
import type { TonStoreAccount } from '@extension-base/stores/TonStore';
import type { KeyringPair$Json as KeyringPairJson, KeypairType } from '@subwallet/keyring/types';
import { WalletEcosystem } from '@/interfaces';

const PASSWORD = 'Public removal fixture password';
const PHRASE = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk';
let service: KeyringService;
let pending: Promise<unknown>[];
function track<T>(promise: Promise<T> | T) {
  const result = Promise.resolve(promise).then((value) => ({ value }), (error) => ({ error }));
  pending.push(result);
  return result;
}
async function drain(remove = true) {
  for (let i = 0; i < 20; i++) {
    fixture.writes.splice(0).forEach((finish) => finish());
    if (remove) fixture.removals.splice(0).forEach(({ finish }) => finish());
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
async function native(type: KeypairType = 'sr25519', ecosystem = WalletEcosystem.Substrate) {
  const result = track(service.addAccount(PHRASE, { name: 'Public removal wallet' }, ecosystem, type));
  await drain();
  const outcome = await result;
  if (!('value' in outcome)) throw outcome.error;
  return outcome.value;
}

beforeEach(async () => {
  await cryptoWaitReady();
  fixture.data = {};
  fixture.writes = [];
  fixture.writeKeys = [];
  fixture.removals = [];
  fixture.failRead = fixture.failWrite = fixture.failRemove = fixture.failSelection = false;
  fixture.failKey = '';
  pending = [];
  for (const subject of [keyring.accounts, keyring.addresses, keyring.contracts]) {
    for (const address of Object.keys(subject.subject.value)) subject.removeSubjectOnly(address);
  }
  vi.spyOn(keyring.keyringOption, 'init').mockImplementation(() => {});
  keyring.loadAll({ type: 'sr25519', isDevelopment: false, store: new AccountsStore(),
    password_store: new KeyringStore(),
  });
  keyring.changeMasterPassword(PASSWORD);
  await drain();
  service = Object.create(KeyringService.prototype);
  Object.assign(service, { password: PASSWORD, tonKeyring: new TonKeyringService(service),
    currentAccountStore: new CurrentAccountStore(), currentAccountSubject: new BehaviorSubject(null),
    selectionRevision: 0, selectionRequestRevision: 0,
    accountAccess: { scheduleScan: vi.fn(), flagPreviousMasterPair: vi.fn(), clearPreviousMasterPair: vi.fn(), reset: vi.fn(), cancelScan: vi.fn() }, scheduleLegacyNetworkEnrollment: vi.fn() });
});
afterEach(async () => {
  fixture.failRead = fixture.failWrite = fixture.failRemove = fixture.failSelection = false;
  await drain();
  await Promise.all(pending);
  await BaseExtensionStore.flush().catch(() => undefined);
  vi.restoreAllMocks();
});


const NEW_PASSWORD = 'Public replacement master password';
const change = () => track(service.changeMasterPassword({ oldPassword: PASSWORD, newPassword: NEW_PASSWORD }));

describe('session revocation on lock errors', () => {
  it.each(['keyring', 'scan', 'notification', 'all'] as const)('revokes the session when cleanup fails (%s)', (stage) => {
    const fail = (step: string) => {
      if (stage === step || stage === 'all') throw new Error('sensitive fixture detail');
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const lock = vi.spyOn(keyring, 'lockAll');
    const cache = new Map([['account', 'public fixture passphrase']]);
    const cancelScan = vi.fn(() => fail('scan'));
    const next = vi.fn(() => fail('notification'));
    Object.assign(service, { universalPassphraseCache: cache, accountAccess: { cancelScan }, lockSubject: { next } });
    const revision = service.walletAuthenticationRevision;
    if (stage === 'keyring' || stage === 'all') lock.mockImplementationOnce(() => fail('keyring'));

    expect(service.lockKeyring()).toBe(false);
    expect(service.getPassword()).toBe('');
    expect(cache.size).toBe(0);
    expect(service.walletAuthenticationRevision).toBe(revision + 1);
    expect(service.keyringIsLocked).toBe(true);
    expect(() => service.assertExportPassword(PASSWORD)).toThrow();
    expect(lock).toHaveBeenCalledOnce();
    expect(cancelScan).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
    expect(error.mock.calls.flat().map(String).join(' ')).not.toContain('sensitive fixture detail');
  });

  it('opens no key while the session is locked, even when the keyring kept its master password', async () => {
    const address = await native();
    const pair = keyring.getPair(address);
    expect(service.unlockPair(address)).toBe(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(keyring, 'lockAll').mockImplementationOnce(() => { throw new Error('fixture failure'); });
    expect(service.lockKeyring()).toBe(false);
    // The failure this guards against: the SDK still holds the master password and would open the key, and the key
    // the failed lock left open stays open.
    expect(keyring.keyring.isLocked).toBe(false);
    expect(pair.isLocked).toBe(false);
    expect(service.unlockPair(address)).toBe(false);
    expect(pair.isLocked).toBe(true);
    expect(service.unlockPair(pair)).toBe(false);
    expect(pair.isLocked).toBe(true);
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    expect(service.unlockPair(address)).toBe(true);
    expect(pair.isLocked).toBe(false);
  });

  it('keeps a failed lock closed until a verified unlock and can lock again', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(keyring, 'lockAll').mockImplementationOnce(() => { throw new Error('fixture failure'); });
    expect(service.lockKeyring()).toBe(false);
    expect(service.unlockKeyring({ password: 'public incorrect password' })).toBe(false);
    expect(service.keyringIsLocked).toBe(true);
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    expect(service.keyringIsLocked).toBe(false);
    expect(service.lockKeyring()).toBe(true);
    expect(service.keyringIsLocked).toBe(true);
  });
});

declare const __FEARLESS_TEST_BUDGET__: number;
const storageTimeout = Math.max(60_000, __FEARLESS_TEST_BUDGET__);

describe('key material after a lock', { timeout: storageTimeout }, () => {
  const zeroed = () => keyBytes.arrays.every((bytes) => bytes.every((byte) => byte === 0));

  it('zeroes and drops a phrase wallet\'s secret key and entropy when the wallet locks', async () => {
    keyBytes.arrays = [];
    const address = await native();
    const pair = keyring.getPair(address);
    expect(service.unlockPair(address)).toBe(true);
    expect(pair.isLocked).toBe(false);
    expect(pair.haveEntropy).toBe(true);
    expect(keyBytes.arrays.length).toBeGreaterThan(0);
    expect(zeroed()).toBe(false);
    const publicKey = pair.publicKey.slice();

    expect(service.lockKeyring()).toBe(true);
    expect(pair.isLocked).toBe(true);
    // Each array the pair was created with or decrypted, the recovery-phrase entropy included, is now zero.
    expect(zeroed()).toBe(true);
    // What account lists and imports read on a locked pair to tell a phrase wallet from a key wallet stays the same.
    expect(pair.haveEntropy).toBe(true);
    expect(pair.publicKey).toEqual(publicKey);
    expect(pair.address).toBe(address);

    // The key opens, signs and exports as before, and is cleared again by the next lock.
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    expect(service.unlockPair(address)).toBe(true);
    const message = new TextEncoder().encode('Public lock fixture message');
    expect(pair.verify(message, pair.sign(message), pair.publicKey)).toBe(true);
    expect(service.exportMnemonic({ address, password: PASSWORD, walletEcosystem: WalletEcosystem.Substrate }).seed).toBe(PHRASE);
    expect(zeroed()).toBe(false);
    expect(service.lockKeyring()).toBe(true);
    expect(pair.isLocked).toBe(true);
    expect(zeroed()).toBe(true);
  });

  it('zeroes the key material a decode replaces, and keeps it when the password is wrong', async () => {
    const address = await native();
    const pair = keyring.getPair(address);
    expect(service.unlockPair(address)).toBe(true);
    keyBytes.arrays = [];
    pair.decodePkcs8(PASSWORD);
    const current = [...keyBytes.arrays];
    expect(current.length).toBeGreaterThan(0);
    expect(() => pair.decodePkcs8('Public incorrect password')).toThrow();
    expect(pair.isLocked).toBe(false);
    expect(current.every((bytes) => bytes.some((byte) => byte !== 0))).toBe(true);
    keyBytes.arrays = [];
    pair.decodePkcs8(PASSWORD);
    expect(current.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
    pair.lock();
    expect(zeroed()).toBe(true);
    expect(pair.haveEntropy).toBe(true);
  });
});

describe('key material after a one-off use', { timeout: storageTimeout }, () => {
  const zeroed = () => keyBytes.arrays.every((bytes) => bytes.every((byte) => byte === 0));
  const substrate = WalletEcosystem.Substrate;

  it('wipes a key that an export, a backup or a check opened in a locked wallet, also when it fails', async () => {
    const address = await native();
    const pair = keyring.getPair(address);
    expect(service.lockKeyring()).toBe(true);
    const uses: Array<[string, () => void]> = [
      ['phrase export', () => expect(service.exportMnemonic({ address, password: PASSWORD, walletEcosystem: substrate }).seed).toBe(PHRASE)],
      ['raw seed check', () => expect(service.accountRawSeedAvailable({ address, password: PASSWORD })).toBe(true)],
      ['JSON backup', () => expect(service.backupAccount(address, PASSWORD)?.address).toBe(address)],
      ['wrong password', () => expect(service.exportMnemonic({ address, password: 'Public incorrect password', walletEcosystem: substrate }).seed).toBe('')],
      ['backup that fails once the key is open', () => {
        vi.spyOn(pair, 'toJson').mockImplementationOnce(() => { throw new Error('fixture encoding failure'); });
        expect(() => service.backupAccount(address, PASSWORD)).toThrow('fixture encoding failure');
      }],
    ];

    for (const [use, run] of uses) {
      keyBytes.arrays = [];
      run();
      // Nothing waits for a next lock: the key is closed and every array it decrypted is zero when the use returns.
      expect(pair.isLocked, use).toBe(true);
      expect(zeroed(), use).toBe(true);
    }
    expect(keyBytes.arrays.length).toBeGreaterThan(0);
    expect(pair.haveEntropy).toBe(true);
  });

  it('wipes a key it opened in an unlocked wallet, and leaves a key that was open as it was', async () => {
    const address = await native();
    const pair = keyring.getPair(address);
    expect(pair.isLocked).toBe(true);
    keyBytes.arrays = [];
    expect(service.exportMnemonic({ address, walletEcosystem: substrate }).seed).toBe(PHRASE);
    expect(service.backupAccount(address, PASSWORD)?.address).toBe(address);
    expect(pair.isLocked).toBe(true);
    expect(zeroed()).toBe(true);

    expect(service.unlockPair(address)).toBe(true);
    expect(service.exportMnemonic({ address, walletEcosystem: substrate }).seed).toBe(PHRASE);
    expect(service.backupAccount(address, PASSWORD)?.address).toBe(address);
    expect(pair.isLocked).toBe(false);
    const message = new TextEncoder().encode('Public one-off use fixture message');
    expect(pair.verify(message, pair.sign(message), pair.publicKey)).toBe(true);
    expect(service.lockKeyring()).toBe(true);
    expect(zeroed()).toBe(true);
  });

  it('zeroes the whole plaintext a private-key export decrypts, the recovery-phrase entropy included', async () => {
    const address = await native();
    const entropy = mnemonicToEntropy(PHRASE);
    const holdsEntropy = (bytes: Uint8Array) => bytes.some((_, start) => entropy.every((byte, at) => bytes[start + at] === byte));
    plaintexts.arrays = [];
    expect(service.accountExportPrivateKey({ address, password: PASSWORD }).privateKey).toMatch(/^0x[0-9a-f]{128}$/);
    expect(plaintexts.arrays).toHaveLength(1);
    expect(plaintexts.arrays.some(holdsEntropy)).toBe(false);
    expect(plaintexts.arrays.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
    expect(keyring.getPair(address).isLocked).toBe(true);
  });

  it('wipes the key a JSON file check decrypts', async () => {
    const address = await native();
    const json = service.backupAccount(address, PASSWORD)!;
    const extension = Object.create(FWExtensionBase.prototype) as FWExtensionBase;
    Object.assign(extension, { state: { keyringService: service } });
    keyBytes.arrays = [];
    expect(extension.jsonValid({ file: structuredClone(json), password: PASSWORD, isSubstrate: true })).toEqual({ value: true });
    expect(keyBytes.arrays.length).toBeGreaterThan(0);
    expect(zeroed()).toBe(true);
  });
});

describe('acknowledged master-password change', { timeout: storageTimeout }, () => {
  it('upgrades the legacy verifier on unlock without rewriting keys and remains readable by the installed legacy keyring', async () => {
    const address = await native();
    const before = structuredClone(fixture.data);
    const oldHash = (before['fw:keyring'] as unknown as { passwordHash: string }).passwordHash;
    expect(getRounds(oldHash)).toBe(6);
    service.lockKeyring();
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    const upgrading = track(service.waitForPasswordVerifierUpgrade());
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    expect(fixture.data).toEqual(before);
    await drain();
    expect(await upgrading).toEqual({ value: undefined });
    const nextHash = (fixture.data['fw:keyring'] as unknown as { passwordHash: string }).passwordHash;
    expect(getRounds(nextHash)).toBe(12);
    expect(compareSync(PASSWORD, nextHash)).toBe(true);
    expect(Object.fromEntries(Object.entries(fixture.data).filter(([key]) => key !== 'fw:keyring')))
      .toEqual(Object.fromEntries(Object.entries(before).filter(([key]) => key !== 'fw:keyring')));
    const verifier = new Keyring();
    verifier.setupMasterPassword(nextHash);
    expect(() => verifier.unlockKeyring(PASSWORD)).not.toThrow();
    expect(service.exportMnemonic({ address, password: PASSWORD, walletEcosystem: WalletEcosystem.Substrate }).seed).toBe(PHRASE);
    fixture.writeKeys = [];
    await service.waitForPasswordVerifierUpgrade();
    expect(fixture.writeKeys).toEqual([]);
  });

  it('keeps the original verifier after storage failure and retries only after authenticated unlock', async () => {
    const before = structuredClone(fixture.data);
    fixture.failKey = 'fw:keyring';
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    const failed = track(service.waitForPasswordVerifierUpgrade());
    await drain();
    expect(await failed).toHaveProperty('error');
    expect(fixture.data).toEqual(before);
    expect(service.keyringIsLocked).toBe(true);
    fixture.failKey = '';
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    const retried = track(service.waitForPasswordVerifierUpgrade());
    await drain();
    expect(await retried).toEqual({ value: undefined });
    expect(getRounds((fixture.data['fw:keyring'] as unknown as { passwordHash: string }).passwordHash)).toBe(12);
  });

  it('does not rehash or write after a wrong unlock password', async () => {
    service.lockKeyring();
    const before = structuredClone(fixture.data);
    fixture.writeKeys = [];
    expect(service.unlockKeyring({ password: 'Public incorrect password' })).toBe(false);
    await expect(service.waitForPasswordVerifierUpgrade()).rejects.toThrow('authentication changed');
    expect(fixture.data).toEqual(before);
    expect(fixture.writeKeys).toEqual([]);
  });

  it('never unlocks after a verifier commit completes following manual lock', async () => {
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    const upgrading = track(service.waitForPasswordVerifierUpgrade());
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    service.lockKeyring();
    await drain();
    expect(await upgrading).toHaveProperty('error');
    expect(service.keyringIsLocked).toBe(true);
    expect(service.getPassword()).toBe('');
    expect(getRounds((fixture.data['fw:keyring'] as unknown as { passwordHash: string }).passwordHash)).toBe(12);
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
  });

  it('orders a password rotation after the verifier upgrade and never restores the old password', async () => {
    await native();
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    const upgrading = track(service.waitForPasswordVerifierUpgrade());
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    const changing = change();
    await drain();
    expect(await upgrading).toEqual({ value: undefined });
    expect(await changing).toEqual({ value: true });
    const storedHash = (fixture.data['fw:keyring'] as unknown as { passwordHash: string }).passwordHash;
    expect(getRounds(storedHash)).toBe(12);
    expect(compareSync(NEW_PASSWORD, storedHash)).toBe(true);
    expect(compareSync(PASSWORD, storedHash)).toBe(false);
  });

  it('does not recreate a verifier when reset was requested while its commit was held', async () => {
    expect(service.unlockKeyring({ password: PASSWORD })).toBe(true);
    const upgrading = track(service.waitForPasswordVerifierUpgrade());
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    const resetting = track(service.resetWallet());
    await drain();
    expect(await upgrading).toHaveProperty('error');
    expect(await resetting).toEqual({ value: true });
    expect(fixture.data['fw:keyring']).toBeUndefined();
    expect(service.keyringIsLocked).toBe(false); // No password exists after reset.
  });

  it.each([false, true])('rejects a password request admitted during reset (reset fails: %s)', async fails => {
    await native();
    let entered = false;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const resetting = track(service.resetWallet(async () => {
      entered = true;
      await barrier;
      if (fails) throw new Error('Public reset prerequisite failure');
    }));
    await vi.waitFor(() => expect(entered).toBe(true));
    const changing = change();
    release();
    await drain();
    expect(await resetting).toEqual({ value: !fails });
    expect(await changing).toEqual({ value: false });
    if (fails) expect(service.getPassword()).toBe(PASSWORD);
    else {
      expect(service.hasMasterPassword).toBe(false);
      expect(fixture.data['fw:keyring']).toBeUndefined();
      expect(service.getPassword()).toBe('');
    }
  });

  it.each(['password', 'phrase', 'migration'])('orders retained-account %s recovery after a submitted password change', async kind => {
    await native();
    const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
    const previous = 'Public previous account password';
    const pair = keyring.createFromUri(phrase, { name: 'Retained account', isMasterPassword: kind !== 'migration' }, 'sr25519');
    const json = pair.toJson(previous);
    fixture.data['fw:' + accountStorageKey(pair)] = json as never;
    keyring.keyring.addFromJson(json);
    keyring.accounts.add(new AccountsStore(), pair.address, pair.publicKey, json, pair.type);
    await drain();
    const changing = change();
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    const recovering = track<unknown>(kind === 'migration' ? service.keyringMigrateMasterPassword({ address: pair.address, password: previous }) : kind === 'password'
      ? service.recoverAccountWithPassword({ address: pair.address, walletEcosystem: WalletEcosystem.Substrate, password: previous })
      : service.recoverAccountWithPhrase({ address: pair.address, walletEcosystem: WalletEcosystem.Substrate, phrase }));
    await drain();
    expect(await changing).toEqual({ value: true });
    expect(await recovering).toEqual({ value: kind === 'migration' ? true : { ok: true } });
    const restored = keyring.createFromJson(fixture.data['fw:' + accountStorageKey(pair)]);
    expect(() => restored.decodePkcs8(NEW_PASSWORD)).not.toThrow();
    expect(service.exportMnemonic({ address: pair.address, password: NEW_PASSWORD, walletEcosystem: WalletEcosystem.Substrate }).seed).toBe(phrase);
  });

  it('keeps the live password and pair unchanged until storage acknowledgement', async () => {
    const address = await native();
    const pair = service.getPair(address);
    const changing = change();
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    expect(service.getPassword()).toBe(PASSWORD);
    expect(service.getPair(address)).toBe(pair);
    await drain();
    expect(await changing).toEqual({ value: true });
    expect(service.getPassword()).toBe(NEW_PASSWORD);
  });

  it.each(['fw:keyring', 'fw:account:'])('does not split password and accounts after %s write failure', async failKey => {
    const address = await native();
    const original = structuredClone(fixture.data);
    const pair = service.getPair(address);
    fixture.failKey = failKey;
    const changing = change();
    await drain();
    expect(await changing).not.toEqual({ value: true });
    expect(fixture.data).toEqual(original);
    expect(service.getPassword()).toBe(PASSWORD);
    expect(service.getPair(address)).toBe(pair);
    fixture.failKey = '';
    const retry = change();
    await drain();
    expect(await retry).toEqual({ value: true });
    expect(service.exportMnemonic({ address, password: NEW_PASSWORD, walletEcosystem: WalletEcosystem.Substrate }).seed).toBe(PHRASE);
  });

  it.each([
    ['rejects', async (): Promise<void> => { throw new Error('Public clear failure'); }],
    ['throws', (): Promise<void> => { throw new Error('Public clear failure'); }],
  ])('reports a stored password change as done when the protocol session clear %s', async (_kind, clear) => {
    const address = await native();
    const authenticated = vi.fn();
    Object.assign(service, { clearProtocolSession: vi.fn(clear), authenticatedSubject: { next: authenticated } });
    const changing = change();
    await drain();
    expect(await changing).toEqual({ value: true });
    expect(service.clearProtocolSession).toHaveBeenCalledOnce();
    expect(service.getPassword()).toBe(NEW_PASSWORD);
    expect(authenticated).toHaveBeenCalledOnce();
    expect(service.exportMnemonic({ address, password: NEW_PASSWORD, walletEcosystem: WalletEcosystem.Substrate }).seed).toBe(PHRASE);
  });

  it('preserves latest stored metadata and unknown fields while changing ciphertext', async () => {
    const address = await native();
    const entry = Object.entries(fixture.data).find(([key, record]) => key.startsWith('fw:account:') && record.address === address)!;
    Object.assign(entry[1], { publicUnknownField: { retained: true } });
    entry[1].meta.name = 'Latest retained name';
    const changing = change();
    await drain();
    expect(await changing).toEqual({ value: true });
    expect(fixture.data[entry[0]]).toMatchObject({ publicUnknownField: { retained: true }, meta: { name: 'Latest retained name' } });
    expect(service.exportMnemonic({ address, password: NEW_PASSWORD, walletEcosystem: WalletEcosystem.Substrate }).seed).toBe(PHRASE);
  });

  // The records are stored, so the change is made: the lock leaves the wallet locked under the new password, and
  // nothing that needs an open session starts.
  it('reports a stored password change, with the wallet locked, when the user locks after the write', async () => {
    await native();
    const authenticated = vi.fn();
    Object.assign(service, { authenticatedSubject: { next: authenticated } });
    const changing = change();
    await vi.waitFor(() => expect(fixture.writes.length).toBeGreaterThan(0));
    expect(service.lockKeyring()).toBe(true);
    await drain();
    expect(await changing).toEqual({ value: true });
    expect(service.getPassword()).toBe('');
    expect(service.keyringIsLocked).toBe(true);
    expect(authenticated).not.toHaveBeenCalled();
    const verifier = new Keyring();
    verifier.setupMasterPassword((fixture.data['fw:keyring'] as unknown as { passwordHash: string }).passwordHash);
    expect(() => verifier.unlockKeyring(PASSWORD)).toThrow();
    verifier.unlockKeyring(NEW_PASSWORD);
  });

  // 3.0.6: once the batch is stored the new password is in force, whatever failed in memory afterwards.
  it('locks the wallet when memory cannot follow a stored password change', async () => {
    const address = await native();
    const authenticated = vi.fn();
    Object.assign(service, { authenticatedSubject: { next: authenticated } });
    vi.spyOn(keyring.keyring, 'addFromJson').mockImplementationOnce(() => { throw new Error('Public memory failure'); });
    const changing = change();
    await drain();
    // Reported as made: the new password is in force, and the locked wallet opens with it.
    expect(await changing).toEqual({ value: true });
    expect(authenticated).not.toHaveBeenCalled();
    expect(service.getPassword()).toBe('');
    expect(service.keyringIsLocked).toBe(true);
    const verifier = new Keyring();
    verifier.setupMasterPassword((fixture.data['fw:keyring'] as unknown as { passwordHash: string }).passwordHash);
    expect(() => verifier.unlockKeyring(PASSWORD)).toThrow();
    verifier.unlockKeyring(NEW_PASSWORD);
    const stored = keyring.createFromJson(structuredClone(fixture.data['fw:' + accountStorageKey(service.getPair(address)!)]!));
    expect(() => stored.decodePkcs8(NEW_PASSWORD)).not.toThrow();
    stored.lock();
  });

  it('reports a stored reset, with the wallet locked, when clearing memory fails', async () => {
    await native();
    vi.spyOn(keyring.keyring, 'removePair').mockImplementationOnce(() => { throw new Error('Public memory failure'); });
    const resetting = track(service.resetWallet());
    await drain();
    expect(await resetting).toEqual({ value: true });
    expect(service.getPassword()).toBe('');
    expect(fixture.data['fw:keyring']).toBeUndefined();
    expect(Object.keys(fixture.data).some((key) => key.startsWith('fw:account:'))).toBe(false);
    expect(Object.keys(fixture.data).some((key) => key.startsWith('fw:deletedWallet:'))).toBe(true);
  });

  it.each(['sr25519', 'ed25519', 'ecdsa', 'ethereum'] as KeypairType[])('retains the %s phrase and key through acknowledged rotation', async type => {
    const ecosystem = type === 'ethereum' ? WalletEcosystem.Evm : WalletEcosystem.Substrate;
    const address = await native(type, ecosystem);
    const expected = service.getPair(address)!.publicKey.slice();
    const changing = change();
    await drain();
    expect(await changing).toEqual({ value: true });
    const original = fixture.data['fw:' + accountStorageKey(service.getPair(address)!)];
    expect(original).toBeDefined();
    const restored = keyring.createFromJson(structuredClone(original!));
    try {
      restored.decodePkcs8(NEW_PASSWORD);
      expect(restored.publicKey).toEqual(expected);
      expect(service.exportMnemonic({ address, password: NEW_PASSWORD, walletEcosystem: ecosystem }).seed).toBe(PHRASE);
    } finally { restored.lock(); }
  });

  it('rejects a wrong password without writes or changes', async () => {
    await native();
    const original = structuredClone(fixture.data);
    fixture.writeKeys = [];
    expect(await service.changeMasterPassword({ oldPassword: 'Public wrong password', newPassword: NEW_PASSWORD })).toBe(false);
    expect(fixture.data).toEqual(original);
    expect(fixture.writeKeys).toEqual([]);
  });
});
