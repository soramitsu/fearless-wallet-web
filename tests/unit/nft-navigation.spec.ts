import { flushPromises, mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NftCollection from '@/screens/wallet&asset/nft/NftCollection.vue';
import NftCollectionList from '@/screens/wallet&asset/nft/NftCollectionList.vue';
import NftDetails from '@/screens/wallet&asset/nft/NftDetails.vue';
import Icon from '@/components/Icon.vue';

const { push, copy, refresh } = vi.hoisted(() => ({ push: vi.fn(), copy: vi.fn(), refresh: vi.fn() }));
vi.mock('@/extension/messaging/nfts', () => ({ fetchNfts: refresh, fetchAvailableNftsForContract: vi.fn() }));
vi.mock('@/router', () => ({ default: { push } }));
vi.mock('@/router/routes', () => ({ Components: { Nfts: 'nfts', NftDetails: 'details' } }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '2', contract: '0xabc', chainId: '1' } }),
  useRouter: () => ({ push, back: vi.fn() }),
}));
vi.mock('@/helpers', () => ({
  cut: (value: string) => value, setClipboard: copy,
  isSameString: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
}));
vi.mock('@/screens/wallet&asset/nft/NftSettings.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/wallet&asset/nft/PortfolioNftNetworkSection.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({
  allNetworks: [network], getNetwork: () => network,
}) }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const network = { chainId: '1', ecosystem: 'ethereum', name: 'Ethereum' };
const owned = { id: '1', network: 'Ethereum', meta: {}, type: 'ERC721', ownedBy: 'alice', isOwned: true };
const available = { ...owned, id: '2', ownedBy: '', isOwned: false };
const accounts = reactive({
  selectedNetwork: 'all', selectedWallet: { ethereumAddress: 'alice' },
  nfts: { '1': { a: { address: '0xabc', network: 'Ethereum', ownedNfts: [owned] } } },
  availableNfts: { 'alice:1:0xabc': { collection: [available] } },
});
const container = { template: '<div><slot /></div>' };
const global = {
  components: { Icon }, mocks: { $t: (key: string) => key },
  stubs: {
    AboveForm: container, InfiniteScroll: container, FCorners: container, Scroll: container,
    InfoRow: true, Tooltip: true, FButton: { template: '<button />' },
  },
};
const openList = () => mount({
  components: { NftCollectionList },
  data: () => ({ visible: true }),
  template: '<KeepAlive><NftCollectionList v-if="visible" :showAssetsManagementForm="false" filterValue="" /></KeepAlive>',
}, { global });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  accounts.selectedWallet.ethereumAddress = 'alice';
});

describe('NFT navigation and metadata', () => {
  it('copies from a card without opening it and reports clipboard denial', async () => {
    const view = mount(NftCollection, { global });
    copy.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await view.get('[data-testid="export"] use').trigger('click');
    await flushPromises();
    expect(push).not.toHaveBeenCalled();
    expect(JSON.parse(copy.mock.calls[0][0])).toMatchObject({ collection: '0xabc', owned: '', 'token Id': '2' });
    expect(view.get('[role="status"]').text()).toBe('ux.retry');
    await view.get('[data-testid="export"]').trigger('click');
    await flushPromises();
    expect(view.get('[role="status"]').text()).toBe('common.copied');
    await view.get('[data-testid="nftAvailable"] img').trigger('click');
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'details', params: { id: '2', contract: '0xabc', chainId: '1' } });
    view.unmount();
  });

  it('does not claim ownership of another available token in copied details', async () => {
    const view = mount(NftDetails, { global });
    copy.mockResolvedValueOnce(true);
    await view.get('[data-testid="copyMetadataBtn"]').trigger('click');
    await flushPromises();
    expect(JSON.parse(copy.mock.calls[0][0])).toMatchObject({ owned: '', 'token Id': '2', network: 'Ethereum' });
    expect(view.find('[data-testid="sendBtn"]').exists()).toBe(false);
    expect(view.get('[role="status"]').text()).toBe('common.copied');
    view.unmount();
  });

  it('refreshes a reactivated list and cancels stale wallet refreshes', async () => {
    vi.useFakeTimers();
    refresh.mockResolvedValue(undefined);
    const view = openList();
    expect(refresh).toHaveBeenCalledExactlyOnceWith('alice');
    accounts.selectedWallet.ethereumAddress = 'bob';
    await nextTick();
    await view.setData({ visible: false });
    accounts.selectedWallet.ethereumAddress = 'carol';
    await vi.advanceTimersByTimeAsync(2500);
    expect(refresh).toHaveBeenCalledTimes(1);
    await view.setData({ visible: true });
    expect(refresh).toHaveBeenLastCalledWith('carol');
    accounts.selectedWallet.ethereumAddress = 'dave';
    await nextTick();
    accounts.selectedWallet.ethereumAddress = 'elaine';
    await vi.advanceTimersByTimeAsync(2500);
    expect(refresh.mock.calls.map(([address]) => address)).toEqual(['alice', 'carol', 'elaine']);
    view.unmount();
  });

  it('refreshes on browser return only when the list is active and cancels hidden reads', async () => {
    vi.useFakeTimers();
    refresh.mockResolvedValue(undefined);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const setVisibility = (value: DocumentVisibilityState) => {
      visibility.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const view = openList();
    expect(refresh).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(refresh).toHaveBeenCalledExactlyOnceWith('alice');
    accounts.selectedWallet.ethereumAddress = 'bob';
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(2500);
    expect(refresh).toHaveBeenCalledTimes(1);
    accounts.selectedWallet.ethereumAddress = 'carol';
    setVisibility('visible');
    setVisibility('visible');
    expect(refresh.mock.calls.map(([address]) => address)).toEqual(['alice', 'carol']);
    await view.setData({ visible: false });
    setVisibility('hidden');
    setVisibility('visible');
    expect(refresh).toHaveBeenCalledTimes(2);
    await view.setData({ visible: true });
    expect(refresh).toHaveBeenCalledTimes(3);
    view.unmount();
    setVisibility('hidden');
    setVisibility('visible');
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
