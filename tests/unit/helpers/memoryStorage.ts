/**
 * Wallet storage kept in memory, for `vi.mock('@extension-base/stores/Storage', () => import('./helpers/memoryStorage'))`.
 * Tests have no chrome.storage. `storedItems` is what the wallet stored; clear it before each test.
 */
export const storedItems = new Map<string, unknown>();

export const storage = {
  get: async (keys: string[]) =>
    Object.fromEntries(keys.filter((key) => storedItems.has(key)).map((key) => [key, structuredClone(storedItems.get(key))])),
  set: async (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) storedItems.set(key, structuredClone(value));
  },
};
