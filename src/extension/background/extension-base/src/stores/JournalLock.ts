// One queue per storage backend and stored key, shared by every store object over them.
const queues = new WeakMap<object, Map<string, Promise<unknown>>>();

/**
 * Runs one read-modify-write of a stored journal after every earlier one on the same backend and key has settled.
 * A queue kept by each store object is not enough: two objects can read the same old value, and the later write then
 * drops the other's record or brings back one it removed. A lost pending send record lets the wallet sign another
 * payment. Web Locks extend the order to other tabs and to a replacement worker on the same storage.
 */
export function withJournalLock<T>(backend: object, key: string, work: () => Promise<T>): Promise<T> {
  let byKey = queues.get(backend);

  if (!byKey) queues.set(backend, (byKey = new Map()));

  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  const next = (byKey.get(key) ?? Promise.resolve()).then(() =>
    locks?.request ? locks.request(`fearless-journal-${key}`, work) : work()
  );

  byKey.set(key, next.catch(() => undefined));

  return next;
}
