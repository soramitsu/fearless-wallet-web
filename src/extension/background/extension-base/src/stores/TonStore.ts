import { EXTENSION_PREFIX } from '@extension-base/defaults';
import SubscribableStore from '@extension-base/stores/SubscribableStore';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import { readWalletRecords, writeWalletRecords } from '@extension-base/stores/WalletStorage';
import { chrome } from '@extension-base/utils/crossenv';
import type { FWKeyringMeta } from '@extension-base/types';
import { IS_EXTENSION } from '@/consts/global';

export interface TonStoreAccount {
  name: string;
  address: string;
  cipherSeed: string;
  pendingCipherSeed?: string;
  meta?: FWKeyringMeta;
  publicKeyHex: string;
}

class TonStore extends SubscribableStore<TonStoreAccount> {
  hasUnreadableRecords = false;
  public loaded: Promise<void> = Promise.resolve();
  constructor() {
    super(EXTENSION_PREFIX ? `${EXTENSION_PREFIX}:ton` : null);
  }

  public all(update: (key: string, value: TonStoreAccount) => void): Promise<void> {
    this.loaded = super.all(update);
    return this.loaded;
  }

  getPrefix(): string {
    return EXTENSION_PREFIX ? `${EXTENSION_PREFIX}:ton:` : '';
  }

  async readAll(): Promise<TonStoreAccount[]> {
    const prefix = this.getPrefix();
    const accounts: TonStoreAccount[] = [];
    let unreadable = false;
    const collect = (key: IDBValidKey, value: unknown) => {
      if (typeof key !== 'string' || !key.startsWith(prefix)) return;
      const record = value as TonStoreAccount;
      if (!record || key !== prefix + record.address || !/^[a-f0-9]{64}$/i.test(record.publicKeyHex)) {
        unreadable = true;
        console.warn('Stored TON account could not be loaded; recovery data is retained.', key.slice(prefix.length));
      } else {
        accounts.push(record);
      }
    };

    if (this instanceof BaseWebStore) {
      for (const { key, value } of await this.getAllItemsWithKeys('prefix')) collect(key, value);
    } else {
      for (const [key, value] of Object.entries(await readWalletRecords())) collect(key, value);
    }
    this.hasUnreadableRecords = unreadable;
    return accounts;
  }

  async saveMany(accounts: TonStoreAccount[]): Promise<void> {
    if (!accounts.length) return;

    await writeWalletRecords(
      Object.fromEntries(accounts.map((account) => [this.getPrefix() + account.address, account]))
    );
  }

  async removeAccount(address: string): Promise<void> {
    if (!IS_EXTENSION) {
      const webStore = new (class extends BaseWebStore<TonStoreAccount> {})(null);

      return webStore.removeFromDB(this.getPrefix() + address);
    }

    return new Promise((resolve, reject) => {
      chrome.storage.local.remove(this.getPrefix() + address, () => {
        if (chrome.runtime.lastError) return reject(new Error('Unable to remove TON account'));

        resolve();
      });
    });
  }
}

export const tonStore = new TonStore();
