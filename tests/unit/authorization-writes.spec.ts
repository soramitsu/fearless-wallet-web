import { describe, expect, it } from 'vitest';
import { AuthorizationWrites } from '@extension-base/services/request-service/handlers/authorizationWrites';
import type { AuthUrlInfo, AuthUrls } from '@extension-base/background/types/types';

const a = 'https://first.example';
const b = 'https://second.example';
const c = 'https://third.example';
const d = 'https://fourth.example';

function grant(url: string, account: string): AuthUrlInfo {
  return {
    url, id: url, origin: url, count: 1, isAllowed: true, evmAuthorizedAccount: '',
    authorizedAccounts: [account], allowedAccountsMap: { [account]: true },
  };
}

describe('site authorization write ordering', () => {
  it('queues a revocation issued by a synchronous subscriber after the grant it revokes', async () => {
    const saved: AuthUrls[] = [];
    const published: AuthUrls[] = [];
    let revoke: Promise<AuthUrls>;
    const queue = new AuthorizationWrites({}, async (entries) => { saved.push(entries); }, (entries) => {
      published.push(entries);
      if (published.length === 1) revoke = queue.mutate((sites) => { delete sites[a]; });
    });

    const allow = queue.replace({ [a]: grant(a, 'first') });
    await Promise.all([allow, revoke!]);

    expect(saved).toEqual([{ [a]: grant(a, 'first') }, {}]);
    expect(published.every((sites) => !sites[a])).toBe(true);
    expect(queue.version(a)).toBe(2);
  });

  it('keeps an unpublished grant out of durable storage', async () => {
    const saved: AuthUrls[] = [];
    let fail = true;
    const queue = new AuthorizationWrites({}, async (entries) => { saved.push(entries); }, () => {
      if (fail) throw new Error('notification failed');
    });
    expect(() => queue.replace({ [a]: grant(a, 'first') })).toThrow('notification failed');
    fail = false;
    await queue.mutate((sites) => { sites[b] = grant(b, 'second'); });
    expect(saved).toEqual([{ [b]: grant(b, 'second') }]);
  });

  it('invalidates edits that depend on a failed write and accepts fresh intent while they drain', async () => {
    const saved: AuthUrls[] = [];
    const published: AuthUrls[] = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const queue = new AuthorizationWrites({}, async (entries) => {
      saved.push(entries);
      if (saved.length === 1) throw new Error('storage write failed');
      if (saved.length === 2) { started.resolve(); await release.promise; }
    }, (entries) => published.push(entries));

    const first = queue.replace({ [a]: grant(a, 'first') });
    const independent = queue.mutate((sites) => { sites[d] = grant(d, 'independent'); });
    const bridge = queue.mutate((sites) => { sites[a].count++; sites[b] = grant(b, 'second'); });
    const downstream = queue.mutate((sites) => { sites[b].count++; sites[c] = grant(c, 'third'); });
    const outcomes = Promise.allSettled([first, independent, bridge, downstream]);

    await started.promise;
    const fresh = queue.mutate((sites) => {
      expect(Object.keys(sites)).toEqual([d]);
      sites[c] = grant(c, 'new');
    });
    release.resolve();
    expect((await outcomes).map((result) => result.status)).toEqual(['rejected', 'fulfilled', 'rejected', 'rejected']);
    expect(await fresh).toEqual({ [d]: grant(d, 'independent'), [c]: grant(c, 'new') });
    expect(saved).toHaveLength(3);
    expect(saved[1]).toEqual({ [d]: grant(d, 'independent') });
    expect(saved[2]).toEqual(published.at(-1));
    expect(published.every((sites) => !sites[a] && !sites[b] && !sites[c]?.authorizedAccounts.includes('third'))).toBe(true);
  });

  it('isolates inbound, stored, published and returned account data', async () => {
    const saved: AuthUrls[] = [];
    const published: AuthUrls[] = [];
    const initial = { [a]: grant(a, 'first') };
    const queue = new AuthorizationWrites(initial, async (sites) => { saved.push(sites); }, (sites) => published.push(sites));
    const next = { [a]: grant(a, 'first'), [b]: grant(b, 'second') };
    const pending = queue.replace(next);
    initial[a].isAllowed = false;
    next[b].authorizedAccounts.length = 0;
    published[0][a].allowedAccountsMap.first = false;
    const returned = await pending;
    saved[0][a].authorizedAccounts.length = 0;
    published.at(-1)![b].authorizedAccounts.length = 0;
    returned[a].allowedAccountsMap.first = false;

    const current = await queue.mutate(() => {});
    expect(current).toEqual({ [a]: grant(a, 'first'), [b]: grant(b, 'second') });
    expect(saved).toHaveLength(1);
  });
});
