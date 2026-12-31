import { Address } from '@ton/core';
import { TonApiClient } from '@ton-api/client';
import { RegistryNodeTonProvider } from '@extension-base/services/ton-provider';

const OWNER = '0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8';
const HOLDER = Address.parse(OWNER);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throttled = () => json({ error: 'rate limit: free tier' }, 429);
const account = { address: OWNER, balance: 1593484656317208, last_activity: 1, status: 'active', get_methods: [], is_wallet: true };
const jetton = (seed: string, verification: string) => ({
  balance: '7000000', wallet_address: { address: `0:${seed.repeat(64)}`, is_scam: false, is_wallet: false },
  jetton: { address: `0:${seed.repeat(64)}`, name: `Token ${seed}`, symbol: `T${seed}`, decimals: 6, image: 'https://example.org/t.png', verification, score: 1 },
});

// The real client, so its error shape and its decoder are tested too. Only the network is a stand-in.
async function provider(answer: (path: string) => Response) {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));

    return pathname.endsWith('/masterchain-head') ? json({ global_id: -239, seqno: 1 }) : answer(pathname);
  });
  const client = new TonApiClient({ baseUrl: 'https://tonapi.io', fetch } as never);
  const node = new RegistryNodeTonProvider('https://tonapi.io', 'mainnet', client);
  await node.verify();
  fetch.mockClear();

  return { fetch, node };
}

describe('TON reads from the registry node', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('asks again after the node refused a burst of requests, and shows the real balance', async () => {
    const answers = [throttled(), throttled(), json(account)];
    const { fetch, node } = await provider(() => answers.shift()!);
    const balance = node.getAccountBalance(HOLDER);

    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8_001);

    await expect(balance).resolves.toEqual({ balance: 1593484656317208n, hasActivity: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('gives up after two more refusals with an error, never a zero', async () => {
    const { fetch, node } = await provider(throttled);
    const balance = node.getAccountBalance(HOLDER);
    const outcome = expect(balance).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    await outcome;

    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a read that failed for another reason', async () => {
    const { fetch, node } = await provider(() => json({ error: 'down' }, 500));

    await expect(node.getAccountBalance(HOLDER)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([[true, true], [false, false], [undefined, false]])('reads whether a recipient needs a memo (%s)', async (memo_required, needed) => {
    const { node } = await provider(() => json({ ...account, memo_required }));

    await expect(node.recipientRequiresMemo(HOLDER)).resolves.toBe(needed);
  });

  it('lists a jetton with the graylist label tonapi.io added, as unverified', async () => {
    const { node } = await provider(() => json({ balances: [jetton('a', 'whitelist'), jetton('b', 'graylist'), jetton('c', 'a-later-label')] }));
    const { complete, holdings } = await node.getJettonBalances(HOLDER, 'usd');

    expect(complete).toBe(true);
    expect(holdings.map(({ balance, symbol, verified }) => [symbol, balance, verified])).toEqual([
      ['Ta', 7_000_000n, true], ['Tb', 7_000_000n, false], ['Tc', 7_000_000n, false],
    ]);
  });
});
