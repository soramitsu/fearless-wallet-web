// An in-memory stand-in for chrome.storage.local, for the TON pending-send journal. Each call starts empty.
export function memoryStorageBackend(initial: Record<string, unknown> = {}) {
  let data: Record<string, unknown> = structuredClone(initial);

  return {
    get: async (keys: string[]) =>
      Object.fromEntries(keys.filter((key) => Object.hasOwn(data, key)).map((key) => [key, structuredClone(data[key])])),
    set: async (value: Record<string, unknown>) => {
      data = { ...data, ...structuredClone(value) };
    },
    snapshot: () => structuredClone(data),
  };
}

/**
 * `vi.mock('@extension-base/api/ton/pendingSends', tonPendingSendsWithMemoryDefault)`: the real module, whose default
 * store keeps its journal in memory instead of chrome.storage, which tests do not have.
 */
export async function tonPendingSendsWithMemoryDefault(
  importOriginal: <T>() => Promise<T>
): Promise<typeof import('@extension-base/api/ton/pendingSends')> {
  const actual = await importOriginal<typeof import('@extension-base/api/ton/pendingSends')>();
  const store = actual.createStorageTonPendingSendStore(memoryStorageBackend() as never);

  return { ...actual, getDefaultTonPendingSendStore: () => store };
}
