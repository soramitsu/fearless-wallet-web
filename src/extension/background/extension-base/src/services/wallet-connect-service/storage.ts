import { chrome } from '@extension-base/utils/crossenv';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import AccountsStore from '@extension-base/stores/Accounts';
import { SDK_KEYCHAIN, WALLET_CONNECT_RECORD, hasStoredWalletConnectData } from './protocol/store';
import { VAULT_KEY } from './protocol/vault';
import { IS_EXTENSION } from '@/consts/global';

class WebSdkStore extends BaseWebStore<unknown> {}

export default class WalletConnectStorage {
  private readonly webStore = new WebSdkStore('fwWalletConnectSdk');

  async getKeys(): Promise<string[]> {
    if (!IS_EXTENSION) return Object.keys(await this.webStore.getAllAndWait());
    const values = (await chrome.storage.local.get(null)) as unknown as Record<string, unknown>;
    return Object.keys(values);
  }

  async getEntries<T = unknown>(): Promise<[string, T][]> {
    if (!IS_EXTENSION) return Object.entries(await this.webStore.getAllAndWait()) as [string, T][];
    const values = (await chrome.storage.local.get(null)) as unknown as Record<string, T>;
    return Object.entries(values);
  }

  async getItem<T = unknown>(key: string): Promise<T | undefined> {
    if (!IS_EXTENSION) return await this.webStore.getAndWait(key) as T | undefined;
    const values = await chrome.storage.local.get(key);
    return values[key] as T | undefined;
  }

  async getItems(keys: readonly string[]): Promise<unknown[]> {
    if (!IS_EXTENSION) return this.webStore.getManyAndWait(keys);
    const names = [...keys];
    const values = await chrome.storage.local.get(names);
    return names.map(name => Object.hasOwn(values, name) ? values[name] : undefined);
  }

  setItem<T = unknown>(key: string, value: T): Promise<void> {
    if (!IS_EXTENSION) return this.webStore.setAndWait(key, value);
    return chrome.storage.local.set({ [key]: value });
  }

  removeItem(key: string): Promise<void> {
    if (!IS_EXTENSION) return this.webStore.replaceAndWait({}, [key]);
    return chrome.storage.local.remove(key);
  }
}

/** Whether the WalletConnect client has anything to restore: a session, pairing or proposal, or SDK 2.x records. */
export async function hasWalletConnectData(): Promise<boolean> {
  const store = new WalletConnectStorage();
  return await store.getItem(WALLET_CONNECT_RECORD) !== undefined || await store.getItem(SDK_KEYCHAIN) !== undefined ||
    await hasStoredWalletConnectData(store) || await new AccountsStore().getAndWait(VAULT_KEY) !== undefined;
}
