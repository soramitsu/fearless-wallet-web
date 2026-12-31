import { EXTENSION_PREFIX } from '@extension-base/defaults';
import BaseExtensionStore from '@extension-base/stores/BaseExtension';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import KeyringStoreWeb from '@extension-base/stores/KeyringStoreWeb';
import { reconcileEcdsaAccountRecords, type AccountRecordsReconciliation } from '@extension-base/stores/EcdsaAccountRecords';
import type { TransformStoredRecords } from './StoreMutation';
import type { FWKeyringMeta } from '../types';
import type { KeyringPair$Json } from '@subwallet/keyring/types';
import type { KeyringStore } from '@subwallet/ui-keyring/types';
import { IS_EXTENSION } from '@/consts/global';

type FWKeyringJson = KeyringPair$Json & { meta: FWKeyringMeta };

function snapshotJson(value: FWKeyringJson): string | undefined {
  try { return JSON.stringify(value); }
  catch { return undefined; } // Leave an unrecognized, non-JSON record to the existing loader.
}

export default class AccountsStore
  extends (IS_EXTENSION ? BaseExtensionStore : BaseWebStore)<FWKeyringJson>
  implements KeyringStore
{
  /** Settles once the keyring's latest full read has loaded every stored account, and
   * rejects if storage could not be read. `KeyringService.loadAll()` returns it so the
   * background answers no request before the accounts are in memory. */
  public allLoaded: Promise<void> = Promise.resolve();

  private load?: (key: string, value: FWKeyringJson) => void;
  private loading?: { key: string; nativeJson?: string };

  constructor() {
    super(EXTENSION_PREFIX);
  }

  public set(key: string, value: FWKeyringJson, update?: () => void): void {
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly && this.loading) { update?.(); return; }
    // ui-keyring adds a loaded pair to its observable by writing the input JSON back to the store.
    // A password change can already have committed newer ciphertext after that input was read.
    if (this.loading?.key === key && this.loading.nativeJson !== undefined && snapshotJson(value) === this.loading.nativeJson) {
      if (update) queueMicrotask(update);
      return;
    }
    super.set(key, value, update);
  }

  public setAndWait(key: string, value: FWKeyringJson): Promise<void> {
    return super.setAndWait(key, value);
  }

  public getAndWait(key: string): Promise<FWKeyringJson | undefined> {
    return super.getAndWait(key);
  }

  public mutateRecordsAndWait(keys: string[] | null, transform: TransformStoredRecords, publish?: () => void): Promise<void> {
    return super.mutateRecordsAndWait(keys, transform, publish);
  }

  public updateAndWait(
    key: string,
    transform: (current: FWKeyringJson | undefined) => FWKeyringJson | undefined,
    publish?: (committed: FWKeyringJson) => void,
    trackFailure = true
  ): Promise<FWKeyringJson | undefined> {
    return super.updateAndWait(key, transform, publish, trackFailure);
  }

  public get(key: string, update: (value: FWKeyringJson) => void): void {
    super.get(key, update);
  }

  public allMap(update: (value: Record<string, FWKeyringJson>) => void): Promise<void> {
    return super.allMap(update);
  }

  public replaceAndWait(entries: Record<string, unknown>, keys: string[], trackFailure = true): Promise<void> {
    return super.replaceAndWait(entries, keys, trackFailure);
  }

  public remove(key: string, update?: () => void): void {
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly && this.loading) { update?.(); return; }
    super.remove(key, update);
  }

  // An ECDSA account that 2.x or 3.0.x stored under its account id reaches the keyring once, under its public key;
  // the old record is set aside (EcdsaAccountRecords.ts). A write that fails is retried at the next load and does
  // not fail this one: the keyring already has the right record. Nothing here may keep the wallet from loading.
  public all(update: (key: string, value: FWKeyringJson) => void): Promise<void> {
    this.load = update;
    const archiveWrites: Promise<void>[] = [];
    this.allLoaded = this.allMap((stored) => {
      let reconciled: AccountRecordsReconciliation<FWKeyringJson> = { records: stored, writes: [] };

      try {
        reconciled = reconcileEcdsaAccountRecords(stored);
      } catch {
        console.error('Stored account records could not be reconciled');
      }

      if (IS_EXTENSION || !KeyringStoreWeb.readOnly) {
        for (const { set, remove } of reconciled.writes) {
          archiveWrites.push(this.replaceAndWait(set, remove, false).catch(() => console.error('A reconciled account record could not be saved')));
        }
      }
      try {
        for (const [key, value] of Object.entries(reconciled.records)) {
          const type = value?.encoding?.content?.[1];
          const native = (type === 'sr25519' || type === 'ed25519') && /^account:0x[0-9a-f]{64}$/.test(key);
          this.loading = { key, nativeJson: native ? snapshotJson(value) : undefined };
          update(key, value);
        }
      } finally { this.loading = undefined; }
    }).then(async () => {
      // A request that observes a ready wallet must also see the completed archive and removal.
      // Failed writes leave the legacy record available to retry on the next load.
      await Promise.all(archiveWrites);
    });

    return this.allLoaded;
  }

  /** Reads every stored account again into the keyring, with the loader the keyring passed
   * to its full read. Rejects when the keyring never started one. */
  public reloadAll(): Promise<void> {
    return this.load ? this.all(this.load) : Promise.reject(new Error('Accounts were never loaded'));
  }
}
