import { APIItemState } from '@extension-base/api/types/networks';
import { getMockAssets } from '@extension-base/background/helpers/assets';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, effectScope, isReactive, nextTick, watch } from 'vue';
import { networkMap305, readSnapshot } from '../fixtures/legacy-305/generate';
import type { BalanceJson, TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import { WalletEcosystem } from '@/interfaces';
import { usePortfolio } from '@/portfolio/usePortfolio';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';
import { mergeUniversalWalletRegistryNetworks } from '@/util/universalWalletRegistryNetworks';

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/extension/messaging', () => ({ getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn(), sendMessage: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));

const ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const networkMap = networkMap305(readSnapshot());
mergeUniversalWalletRegistryNetworks(networkMap, undefined);
const networks = Object.values(networkMap).map((network) => ({ ...network, favorite: [], active: true })) as NetworkJson[];
const prices: Record<string, number> = {};

/** One balance message from the background: every registry asset of a Substrate wallet, read, some funded. */
function message(funded: string): BalanceJson {
  const details = getMockAssets(networkMap, WalletEcosystem.Substrate);

  details.forEach(({ balances }, index) =>
    balances.forEach((balance) => {
      const total = index % 5 === 0 ? funded : '0';

      Object.assign(balance, { state: APIItemState.READY, total, transferable: total, timestamp: Date.now() });
      if (balance.priceId) prices[balance.priceId] = 2;
    })
  );

  return { details };
}

describe('balances in the popup store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    const networksStore = useNetworksStore();
    const accountsStore = useAccountsStore();

    networksStore.setNetworks({ networks });
    networksStore.setPrices({ tokenPriceMap: prices, tokenPriceChange: {} });
    accountsStore.setAccounts({ accounts: [{ address: ADDRESS, name: 'Wallet', active: true, walletEcosystem: WalletEcosystem.Substrate }] as never });
    accountsStore.setSelectedWallet({ address: ADDRESS, name: 'Wallet', walletEcosystem: WalletEcosystem.Substrate } as never);
  });

  it('drops the old Bitcoin receive address on a wallet switch and ignores late snapshots', () => {
    const store = useAccountsStore();
    const previous = {
      accountAddress: ADDRESS,
      details: [{ balances: [{ name: 'Bitcoin', bitcoinNextReceiveAddress: 'wallet-a-next' }] }] as unknown as TokenGroup[],
      scanStates: { Bitcoin: { lastAttempt: 1, stale: false, coverage: 'complete' as const } },
      discovery: { total: 10, checked: 1, unreachable: 0, running: true },
    };
    store.setBalance(previous);
    store.setSelectedWallet({ address: ADDRESS, name: 'Renamed' } as never);
    expect(store.balances).toBe(previous.details);
    store.setSelectedWallet({ address: 'wallet-b' } as never);
    expect(store.balances).toEqual([]);
    expect(store.networkScanStates).toEqual({});
    expect(store.discoveryProgress).toBeNull();
    store.setBalance(previous);
    expect(store.balances).toEqual([]);
    expect(store.isBalanceLoading).toBe(true);
    const current = { accountAddress: 'wallet-b', ...message('12') };
    store.setBalance(current);
    expect(store.isBalanceLoading).toBe(false);
    store.setBalance(previous);
    expect(store.balances).toBe(current.details);
  });

  it('holds an early balance until its account is selected and discards it on an unrelated switch', () => {
    const store = useAccountsStore();
    const first = { accountAddress: ADDRESS, ...message('11') };
    const second = { accountAddress: 'wallet-b', ...message('22') };
    store.setBalance(first);
    store.setBalance(second);
    expect(store.balances).toBe(first.details);
    store.setSelectedWallet({ address: 'wallet-b' } as never);
    expect(store.balances).toBe(second.details);
    expect(store.isBalanceLoading).toBe(false);
    store.setBalance(first);
    store.setSelectedWallet({ address: 'wallet-c' } as never);
    store.setSelectedWallet({ address: ADDRESS } as never);
    expect(store.balances).toEqual([]);
    expect(store.isBalanceLoading).toBe(true);
  });

  it('keeps each message as it arrived instead of proxying every balance', () => {
    const accountsStore = useAccountsStore();
    const sent = message('10000000000');

    accountsStore.setBalance(sent);

    expect(accountsStore.balances).toBe(sent.details);
    expect(isReactive(accountsStore.balances)).toBe(false);
    expect(isReactive(accountsStore.balances[0])).toBe(false);
    expect(isReactive(accountsStore.balances[0].balances[0])).toBe(false);
  }, 60_000);

  it('updates everything that reads the balances when the next message arrives', async () => {
    const accountsStore = useAccountsStore();
    const scope = effectScope();
    const seen: string[] = [];

    accountsStore.setBalance(message('0'));
    const portfolio = scope.run(() => usePortfolio())!;
    const count = computed(() => (accountsStore.balances as TokenGroup[]).length);
    scope.run(() => watch(() => portfolio.summary.value.total, (total) => seen.push(total)));
    const before = portfolio.summary.value.total;

    accountsStore.setBalance(message('10000000000'));
    await nextTick();

    expect(before).toBe('0');
    expect(portfolio.summary.value.total).not.toBe('0');
    expect(seen).toEqual([portfolio.summary.value.total]);
    expect(count.value).toBeGreaterThan(100);
    scope.stop();
  }, 60_000);
});
