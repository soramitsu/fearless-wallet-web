import { EXTENSION_PREFIX } from '../defaults';
import { openWebDatabase, WEB_STORE_NAME } from './WebDatabase';
import { assertWebStorageWritable } from './WebStorageMode';
import type { TransformStoredRecords } from './StoreMutation';

const READ_PAGE_SIZE = 256;

export default abstract class BaseWebStore<T> {
  #prefix: string;
  private static writeQueue: Promise<void> = Promise.resolve();
  private static pendingWrites: Promise<void> = Promise.resolve();

  public static async flush(): Promise<void> {
    const pending = BaseWebStore.pendingWrites;
    try {
      await pending;
    } finally {
      // Every concurrent waiter observes this batch's error before it is cleared.
      if (BaseWebStore.pendingWrites === pending) BaseWebStore.pendingWrites = Promise.resolve();
    }
  }

  private enqueueWrite<TResult>(write: () => Promise<TResult>, trackFailure = true): Promise<TResult> {
    const operation = BaseWebStore.writeQueue.then(write);
    BaseWebStore.writeQueue = operation.then(() => {}, () => {});
    if (!trackFailure) return operation;
    BaseWebStore.pendingWrites = Promise.allSettled([BaseWebStore.pendingWrites, operation]).then((results) => {
      const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failure) throw failure.reason;
    });
    void BaseWebStore.pendingWrites.catch(() => {});
    return operation;
  }

  constructor(prefix: string | null) {
    this.#prefix = prefix ? `${prefix}:` : '';
  }

  protected assertWritable(): void {
    if (this.#prefix === `${EXTENSION_PREFIX}:` || this.#prefix.startsWith(`${EXTENSION_PREFIX}:ton:`))
      assertWebStorageWritable();
  }

  private enqueueMutation<TResult>(write: () => Promise<TResult>, trackFailure = true): Promise<TResult> {
    this.assertWritable();
    return this.enqueueWrite(() => { this.assertWritable(); return write(); }, trackFailure);
  }

  public getPrefix(): string {
    return this.#prefix;
  }

  public async all(update: (key: string, value: T) => void): Promise<void> {
    const cb1 = ([key, value]: [string, T]) => update(key, value);
    const cb2 = (map: Record<string, T>) => Object.entries(map).forEach(cb1);

    await this.allMap(cb2);
  }

  public openDatabase(): Promise<IDBDatabase> {
    return openWebDatabase();
  }

  public writeToDB(key: string, value: T): Promise<void> {
    return this.enqueueMutation(async () => {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(WEB_STORE_NAME, 'readwrite');
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Wallet account write failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Wallet account write was aborted.'));
        transaction.objectStore(WEB_STORE_NAME).put(value, key);
      });
    });
  }

  public readFromDB(key: string): Promise<unknown> {
    return key === 'ALL' ? this.getAllItemsWithKeys() : this.getByKey(key);
  }

  public async getByKey(key: string): Promise<T | undefined> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(WEB_STORE_NAME, 'readonly');
      const request = transaction.objectStore(WEB_STORE_NAME).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      transaction.onabort = () => reject(transaction.error ?? new Error('Wallet account read was aborted.'));
    });
  }

  public async getAllItemsWithKeys(scope: 'all' | 'prefix' = 'all'): Promise<{ key: IDBValidKey; value: T }[]> {
    const db = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(WEB_STORE_NAME, 'readonly');
      const objectStore = transaction.objectStore(WEB_STORE_NAME);
      const items: { key: IDBValidKey; value: T }[] = [];

      // Every nonempty prefix ends in ':'. Its successor ';' bounds every possible suffix,
      // including strings that start with U+FFFF. The upper endpoint belongs to another namespace.
      const range = scope === 'prefix' && this.#prefix
        ? IDBKeyRange.bound(this.#prefix, this.#prefix.slice(0, -1) + ';', false, true)
        : undefined;
      const readPage = (pageRange?: IDBKeyRange) => {
        // One readonly transaction fixes the snapshot across pages. IndexedDB delivers
        // these requests in order, with both results sorted by the same primary key.
        const keys = objectStore.getAllKeys(pageRange, READ_PAGE_SIZE);
        const values = objectStore.getAll(pageRange, READ_PAGE_SIZE);
        values.onsuccess = () => {
          const pageKeys = keys.result;
          const pageValues = values.result;
          for (let i = 0; i < pageKeys.length; i++) items.push({ key: pageKeys[i], value: pageValues[i] });
          if (pageKeys.length === READ_PAGE_SIZE) {
            const lastKey = pageKeys[pageKeys.length - 1];
            readPage(range ? IDBKeyRange.bound(lastKey, range.upper, true, true) : IDBKeyRange.lowerBound(lastKey, true));
          }
        };
      };

      transaction.oncomplete = () => resolve(items);
      transaction.onerror = (event) => reject((event.target as IDBRequest).error ?? new Error('Wallet account enumeration failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Wallet account enumeration was aborted.'));
      readPage(range);
    });
  }

  public removeFromDB(key: string): Promise<void> {
    return this.enqueueMutation(async () => {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(WEB_STORE_NAME, 'readwrite');
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Wallet account removal failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Wallet account removal was aborted.'));
        transaction.objectStore(WEB_STORE_NAME).delete(key);
      });
    });
  }

  public async allMap(update: (value: Record<string, T>) => void): Promise<void> {
    const map: Record<string, T> = {};

    const entries = await this.getAllItemsWithKeys('prefix');
    for (const { key, value } of entries) {
      if (typeof key === 'string' && key.startsWith(this.#prefix)) {
        map[key.slice(this.#prefix.length)] = value;
      }
    }

    update(map);
  }

  public get(_key: string, update: (value: T) => void): void {
    const key = `${this.#prefix}${_key}`;

    this.readFromDB(key)
      .then((value) => update(value as T))
      .catch((error) => console.error('Error reading from database:', error));
  }

  public remove(_key: string, update?: () => void): void {
    const key = `${this.#prefix}${_key}`;

    void this.removeFromDB(key).then(() => update?.()).catch(() => {});
  }

  public set(_key: string, value: T, update?: () => void): void {
    const key = `${this.#prefix}${_key}`;

    void this.writeToDB(key, value).then(() => update?.()).catch(() => {});
  }

  public getAndWait(key: string): Promise<T | undefined> {
    return this.enqueueWrite(() => this.getByKey(`${this.#prefix}${key}`), false);
  }

  public getManyAndWait(keys: readonly string[]): Promise<(T | undefined)[]> {
    const names = keys.map(key => this.#prefix + key);
    return this.enqueueWrite(async () => {
      const db = await this.openDatabase();
      return new Promise<(T | undefined)[]>((resolve, reject) => {
        const transaction = db.transaction(WEB_STORE_NAME, 'readonly');
        const store = transaction.objectStore(WEB_STORE_NAME);
        const requests = names.map(name => store.get(name));
        transaction.oncomplete = () => resolve(requests.map(request => request.result));
        transaction.onerror = event => reject((event.target as IDBRequest).error ?? new Error('Wallet storage read failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Wallet storage read was aborted.'));
      });
    }, false);
  }

  public getAllAndWait(): Promise<Record<string, T>> {
    return this.enqueueWrite(async () => {
      let records: Record<string, T> = {};
      await this.allMap((values) => { records = values; });
      return records;
    }, false);
  }

  // Keep the read and write in one transaction. The callback publishes only
  // after commit, while the same queue still excludes password/deletion writes.
  public updateAndWait(
    key: string,
    transform: (current: T | undefined) => T | undefined,
    publish?: (committed: T) => void,
    trackFailure = true
  ): Promise<T | undefined> {
    return this.enqueueMutation(async () => {
      const db = await this.openDatabase();
      return new Promise<T | undefined>((resolve, reject) => {
        const transaction = db.transaction(WEB_STORE_NAME, 'readwrite');
        let next: T | undefined;
        transaction.oncomplete = () => {
          try {
            if (next !== undefined) publish?.(next);
            resolve(next);
          } catch (error) { reject(error); }
        };
        transaction.onerror = () => reject(transaction.error ?? new Error('Wallet metadata write failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Wallet metadata write was aborted.'));
        const store = transaction.objectStore(WEB_STORE_NAME);
        const request = store.get(`${this.#prefix}${key}`);
        request.onsuccess = () => {
          try {
            next = transform(request.result as T | undefined);
            if (next !== undefined) store.put(next, `${this.#prefix}${key}`);
          } catch (error) {
            transaction.abort();
            reject(error);
          }
        };
      });
    }, trackFailure);
  }

  // Read, archive and remove in the same IndexedDB transaction. Publish only
  // after its commit, while the queue still excludes later metadata writes.
  public mutateRecordsAndWait(
    keys: string[] | null,
    transform: TransformStoredRecords,
    publish?: () => void
  ): Promise<void> {
    const requested = keys && [...new Set(keys)];
    return this.enqueueMutation(async () => {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(WEB_STORE_NAME, 'readwrite');
        transaction.oncomplete = () => {
          try { publish?.(); resolve(); } catch (error) { reject(error); }
        };
        transaction.onerror = () => reject(transaction.error ?? new Error('Wallet removal failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Wallet removal was aborted.'));
        const store = transaction.objectStore(WEB_STORE_NAME);
        const current: Record<string, unknown> = {};
        let remaining = requested?.length ?? 0;
        const apply = () => {
          try {
            const { entries, remove } = transform(current);
            Object.entries(entries).forEach(([key, value]) => store.put(value, `${this.#prefix}${key}`));
            remove.forEach((key) => store.delete(`${this.#prefix}${key}`));
          } catch (error) {
            transaction.abort();
            reject(error);
          }
        };
        if (requested === null) {
          const request = store.openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) { apply(); return; }
            if (typeof cursor.key === 'string' && cursor.key.startsWith(this.#prefix))
              current[cursor.key.slice(this.#prefix.length)] = cursor.value;
            cursor.continue();
          };
        } else if (!remaining) apply();
        for (const key of requested ?? []) {
          const request = store.get(`${this.#prefix}${key}`);
          request.onsuccess = () => {
            current[key] = request.result;
            if (--remaining === 0) apply();
          };
        }
      });
    }, false);
  }

  public setAndWait(key: string, value: T): Promise<void> {
    return this.writeToDB(`${this.#prefix}${key}`, value);
  }

  // Stores every entry and removes `keys` in one transaction: all of it lands, or none of it.
  public replaceAndWait(entries: Record<string, unknown>, keys: string[], trackFailure = true): Promise<void> {
    return this.enqueueMutation(async () => {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(WEB_STORE_NAME, 'readwrite');
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error('Wallet account write failed.'));
        transaction.onabort = () => reject(transaction.error ?? new Error('Wallet account write was aborted.'));
        const store = transaction.objectStore(WEB_STORE_NAME);
        Object.entries(entries).forEach(([key, value]) => store.put(value, `${this.#prefix}${key}`));
        keys.forEach((key) => store.delete(`${this.#prefix}${key}`));
      });
    }, trackFailure);
  }
}
