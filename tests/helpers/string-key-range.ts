import { vi } from 'vitest';

// The wallet transaction fixtures use string keys and Node has no native IDBKeyRange.
export function stubStringKeyRange(): void {
  vi.stubGlobal('IDBKeyRange', {
    bound(lower: string, upper: string, lowerOpen = false, upperOpen = false) {
      return {
        lower, upper,
        includes(key: IDBValidKey) {
          return typeof key === 'string' && (lowerOpen ? key > lower : key >= lower) &&
            (upperOpen ? key < upper : key <= upper);
        },
      };
    },
    lowerBound(lower: string, open = false) {
      return { lower, includes: (key: string) => open ? key > lower : key >= lower };
    },
  });
}

// Model getAllKeys/getAll in primary-key order, against the same snapshot.
export function bulkReads(records: Record<string, unknown>) {
  const pageKeys = (range: IDBKeyRange | undefined, count: number) =>
    Object.keys(records).sort().filter(key => !range || range.includes(key)).slice(0, count);
  return {
    getAllKeys: vi.fn((range: IDBKeyRange | undefined, count: number) => ({ result: pageKeys(range, count) })),
    getAll: vi.fn((range: IDBKeyRange | undefined, count: number) => {
      const request = {
        result: pageKeys(range, count).map(key => structuredClone(records[key])),
        onsuccess: undefined as (() => void) | undefined,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    }),
  };
}
