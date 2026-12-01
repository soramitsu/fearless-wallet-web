import type { AuthUrlInfo, AuthUrls } from '@extension-base/background/types/types';

type Changes = Record<string, AuthUrlInfo | undefined>;
type Write = {
  changes: Changes;
  invalidated: boolean;
  result?: Promise<AuthUrls>;
};

// A pending write may remove authority, but only a committed write may add it.
// Keep failed revocations in this process even when physical storage is unavailable.
const restrict = (current: AuthUrlInfo | undefined, next: AuthUrlInfo | undefined): AuthUrlInfo | undefined => {
  if (!current || !next) return undefined;
  const result = { ...current };
  result.isAllowed = current.isAllowed === true && next.isAllowed === true && current.id === next.id;
  const nextAccounts = new Set(next.authorizedAccounts);
  result.authorizedAccounts = current.authorizedAccounts.filter((account) => nextAccounts.has(account));
  if (
    current.evmAuthorizedAccount?.toLowerCase() !== next.evmAuthorizedAccount?.toLowerCase() ||
    current.currentEvmNetworkKey?.toLowerCase() !== next.currentEvmNetworkKey?.toLowerCase()
  )
    result.evmAuthorizedAccount = '';
  if (current.solanaAuthorizedAccount !== next.solanaAuthorizedAccount) result.solanaAuthorizedAccount = '';
  if (current.irohaAuthorizedAccount !== next.irohaAuthorizedAccount) result.irohaAuthorizedAccount = '';
  if (current.allowedAccountsMap) {
    result.allowedAccountsMap = { ...current.allowedAccountsMap };
    for (const account of Object.keys(result.allowedAccountsMap))
      result.allowedAccountsMap[account] =
        current.allowedAccountsMap[account] === true && next.allowedAccountsMap?.[account] === true;
  }
  return result;
};

function apply(entries: AuthUrls, changes: Changes, veto = false): void {
  for (const [origin, value] of Object.entries(changes)) {
    const next = veto ? restrict(entries[origin], value) : value;
    if (next) entries[origin] = next;
    else delete entries[origin];
  }
}

/** Serializes detached per-origin intents without carrying a failed grant into an unrelated write. */
export class AuthorizationWrites {
  private base: AuthUrls;
  private intent: AuthUrls;
  private pending: Write[] = [];
  private dirty = false;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly versions = new Map<string, number>();

  constructor(
    initial: AuthUrls,
    private readonly persist: (entries: AuthUrls) => Promise<void>,
    private readonly publish: (entries: AuthUrls) => void
  ) {
    this.base = structuredClone(initial);
    this.intent = this.base;
  }

  version(origin: string): number {
    return this.versions.get(origin) ?? 0;
  }

  mutate(update: (entries: AuthUrls) => void): Promise<AuthUrls> {
    const next = structuredClone(this.intent);
    update(next);
    return this.replace(next);
  }

  replace(next: AuthUrls, force = false): Promise<AuthUrls> {
    const changes: Changes = {};
    for (const origin of new Set([...Object.keys(this.intent), ...Object.keys(next)])) {
      if (force || JSON.stringify(this.intent[origin]) !== JSON.stringify(next[origin]))
        changes[origin] = structuredClone(next[origin]);
    }
    const origins = Object.keys(changes);
    if (!origins.length && !force && !this.dirty)
      return Promise.all(this.pending.map((write) => write.result)).then(() => structuredClone(this.intent));

    const write: Write = { changes, invalidated: false };
    for (const origin of origins) this.versions.set(origin, this.version(origin) + 1);
    this.pending.push(write);
    let published = false;
    const result = this.tail.then(async () => {
      try {
        if (write.invalidated) throw new Error('A preceding site authorization write failed; retry the change');
        if (!published) throw new Error('Site authorization could not be published');
        const snapshot = { ...this.base };
        apply(snapshot, changes);
        await this.persist(structuredClone(snapshot));
        this.base = snapshot;
        this.dirty = false;
      } catch (error) {
        if (!write.invalidated) this.invalidateDependents(changes);
        apply(this.base, changes, true);
        this.dirty = true;
        throw error;
      } finally {
        this.pending.shift();
        this.refresh();
      }
      return structuredClone(this.base);
    });
    write.result = result;
    this.tail = result.catch(() => undefined);
    // Subscribers can enqueue another change synchronously when they see this veto.
    this.refresh();
    published = true;
    return result;
  }

  private invalidateDependents(changes: Changes): void {
    // The failed write is at the head. A later edit to any affected origin can carry
    // the failed grant into every origin in that edit. Propagate once, in FIFO order.
    const affected = new Set(Object.keys(changes));
    for (let i = 1; i < this.pending.length; i++) {
      const write = this.pending[i];
      if (write.invalidated) continue;
      const origins = Object.keys(write.changes);
      if (origins.some((origin) => affected.has(origin))) {
        write.invalidated = true;
        for (const origin of origins) affected.add(origin);
      }
    }
  }

  private refresh(): void {
    // Records shared by these internal maps are immutable. Detach at the public boundaries.
    this.intent = { ...this.base };
    const effective = { ...this.base };
    for (const write of this.pending) {
      if (!write.invalidated) apply(this.intent, write.changes);
      apply(effective, write.changes, true);
    }
    this.publish(structuredClone(effective));
  }
}
