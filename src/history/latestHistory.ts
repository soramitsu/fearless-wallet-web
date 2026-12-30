// Only overlapping reads compete. Keep separate scopes for each Pinia store or background service.
const pending = new WeakMap<object, Map<string, symbol>>();

export async function readLatestHistory<T>(
  owner: object,
  wallet: string,
  network: string,
  asset: string | null,
  read: () => Promise<T>
): Promise<T | undefined> {
  const requests = pending.get(owner) ?? new Map<string, symbol>();
  pending.set(owner, requests);
  // TON and SORA return a page for all assets, so they share one slot per wallet and network.
  const key = JSON.stringify([wallet, network.toLowerCase(), asset]);
  const request = Symbol();
  requests.set(key, request);
  try {
    const result = await read();
    return requests.get(key) === request ? result : undefined;
  } finally {
    if (requests.get(key) === request) requests.delete(key);
  }
}
