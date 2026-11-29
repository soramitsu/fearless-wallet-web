import { vi } from 'vitest';

// The wallet transaction fixtures use string keys and Node has no native IDBKeyRange.
export function stubStringKeyRange(): void {
  vi.stubGlobal('IDBKeyRange', {
    bound(lower: string, upper: string, lowerOpen = false, upperOpen = false) {
      return {
        includes(key: IDBValidKey) {
          return typeof key === 'string' && (lowerOpen ? key > lower : key >= lower) &&
            (upperOpen ? key < upper : key <= upper);
        },
      };
    },
  });
}
