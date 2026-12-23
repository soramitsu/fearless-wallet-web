import { describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ lock: vi.fn(), fees: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({ chrome: {} }));
vi.mock('@/consts/global', () => ({ IS_EXTENSION: false }));
vi.mock('@/consts/networks', () => ({ ALL_NETWORKS: 'all' }));
vi.mock('@/router/routes', () => ({ Components: {} }));
vi.mock('@/helpers/only-web', () => ({ setTitle: vi.fn() }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: vi.fn() }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: vi.fn() }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: vi.fn() }));
vi.mock('@/extension/messaging/nfts', () => ({ getNftSubscribe: vi.fn() }));
vi.mock('@/extension/messaging/popup', () => ({ getPopupIds: vi.fn() }));
vi.mock('@/extension/messaging', () => ({
  getAccessStatus: async () => ({ storageRecoveryOnly: true }), lockExtension: fixture.lock,
  soraFeesSubscribe: fixture.fees, pingServiceWorker: vi.fn(), subscribeAccounts: vi.fn(),
  subscribeBalance: vi.fn(), subscribeNetworkMap: vi.fn(), subscribePrice: vi.fn(), subscribeSelectedNetworks: vi.fn(),
}));
import App from '@/App.vue';
import { getNftSubscribe } from '@/extension/messaging/nfts';
import { subscribeAccounts, subscribeBalance, subscribeNetworkMap, subscribePrice } from '@/extension/messaging';

describe('wallet subscription startup', () => {
  it.each([true, false])('retains the latest NFT, chain and price snapshots (early update %s)', async (early) => {
    const context = {
      accountsStore: { setNfts: vi.fn() }, networksStore: { setNetworks: vi.fn() }, updatePrice: vi.fn(),
    };
    const methods = (App as unknown as { methods: Record<string, (this: typeof context) => Promise<void>> }).methods;
    const nft = { '1': {} };
    const network = { name: 'Ethereum' } as never;
    const price = { tokenPriceMap: { eth: 1 } } as never;
    vi.mocked(getNftSubscribe).mockImplementationOnce(async (update) => {
      if (early) update(nft);
      return early ? {} : nft;
    });
    vi.mocked(subscribeNetworkMap).mockImplementationOnce(async (update) => {
      if (early) update({ eth: network });
      return early ? {} : { eth: network };
    });
    vi.mocked(subscribePrice).mockImplementationOnce(async (update) => {
      if (early) update(price);
      return early ? {} as never : price;
    });
    await methods.setupNfts.call(context);
    await methods.setupNetworks.call(context);
    await methods.setupPrice.call(context);
    expect(context.accountsStore.setNfts).toHaveBeenCalledExactlyOnceWith(nft);
    expect(context.networksStore.setNetworks).toHaveBeenCalledExactlyOnceWith({ networks: [network] });
    expect(context.updatePrice).toHaveBeenCalledExactlyOnceWith(price);
  });

  it('does not overwrite a newer wallet and balance with delayed initial replies', async () => {
    const context = { onAccountUpdate: vi.fn(), accountsStore: { setBalance: vi.fn(), setIsBalanceLoading: vi.fn() } };
    const methods = (App as unknown as { methods: {
      setupWallet(this: typeof context): Promise<void>;
      setupBalance(this: typeof context): Promise<void>;
    } }).methods;
    const accounts = [{ address: 'new' }] as never;
    const balance = { accountAddress: 'new', details: [] };
    vi.mocked(subscribeAccounts).mockImplementationOnce(async (update) => {
      update(accounts);
      return [];
    });
    vi.mocked(subscribeBalance).mockImplementationOnce(async (update) => {
      update(balance);
      return { accountAddress: 'old', details: [] };
    });
    await methods.setupWallet.call(context);
    await methods.setupBalance.call(context);
    expect(context.onAccountUpdate).toHaveBeenCalledExactlyOnceWith(accounts);
    expect(context.accountsStore.setBalance).toHaveBeenCalledExactlyOnceWith(balance);
  });
});

describe('web recovery-only application startup', () => {
  it('mounts recovery without running the normal wallet initialization that requires writable state', async () => {
    const context = { setupSWPing: vi.fn(), setupWallet: vi.fn(), setupNetworks: vi.fn(), setupBalance: vi.fn(),
      setupNfts: vi.fn(), setupPrice: vi.fn(), accountsStore: { recordPortfolioLayoutFirstRun: vi.fn() },
      networksStore: { getFiats: vi.fn() }, extensionStore: { fetchFeatures: vi.fn() } };
    await (App as unknown as { created(this: typeof context): Promise<void> }).created.call(context);
    expect(context.setupSWPing).toHaveBeenCalledOnce();
    expect(context.setupWallet).not.toHaveBeenCalled();
    expect(context.setupNetworks).not.toHaveBeenCalled();
    expect(context.setupNfts).not.toHaveBeenCalled();
    expect(context.accountsStore.recordPortfolioLayoutFirstRun).not.toHaveBeenCalled();
    expect(fixture.lock).not.toHaveBeenCalled();
  });
});
