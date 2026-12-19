import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvailableNftState, FearlessNft } from '@extension-base/services/nft-service/types';
import NftCollection from '@/screens/wallet&asset/nft/NftCollection.vue';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/extension/messaging/nfts', () => ({ fetchAvailableNftsForContract: request }));
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ back: vi.fn() }) }));
vi.mock('@/screens/wallet&asset/nft/NftItem.vue', () => ({
  default: { props: ['nft'], template: '<div>{{ nft.id }}</div>' },
}));
vi.mock('@/components/Tooltip.vue', () => ({ default: { template: '<div />', methods: { createTooltip() {} } } }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ allNetworks: [{ chainId: '1', ecosystem: 'ethereum' }] }) }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const token = (id: string, ownedBy = ''): FearlessNft => ({
  id, ownedBy, isOwned: !!ownedBy, network: 'Ethereum', meta: {}, type: 'ERC721',
});
const route = reactive({ params: { chainId: '1', contract: '0xabc' } });
const accounts = reactive({
  selectedWallet: { ethereumAddress: 'alice' },
  nfts: { '1': {
    a: { address: '0xabc', network: 'Ethereum', ownedNfts: [token('1', 'alice'), token('2', 'bob')] },
    b: { address: '0xdef', network: 'Ethereum', ownedNfts: [token('8', 'alice')] },
  } },
  availableNfts: {} as AvailableNftState,
  setAvailableNfts(value: AvailableNftState) { Object.assign(this.availableNfts, value); },
});
const open = () => {
  const view = mount(NftCollection, { global: {
    mocks: { $t: (key: string) => key },
    stubs: {
      AboveForm: { template: '<main><slot /></main>' },
      InfiniteScroll: { template: '<div><button id="more" @click="$emit(\'onScroll\')">More</button><slot /></div>' },
      FButton: { template: '<button>Retry</button>' },
    },
  } });
  const more = async () => { await view.get('#more').trigger('click'); await flushPromises(); };
  const ids = (kind = 'nftAvailable') => view.findAll(`[data-testid="${kind}"]`).map((item) => item.text());
  return { view, more, ids };
};
beforeEach(() => {
  route.params.contract = '0xabc';
  accounts.selectedWallet.ethereumAddress = 'alice';
  accounts.availableNfts = {};
  accounts.nfts['1'].a.ownedNfts = [token('1', 'alice'), token('2', 'bob')];
  request.mockReset();
});

describe('NFT collection pages', () => {
  it('appends unique items, excludes owned tokens and remembers the last page on return', async () => {
    request.mockResolvedValueOnce({ nfts: [token('1'), token('2'), token('3')], pageKey: 'second' })
      .mockResolvedValueOnce({ nfts: [token('3'), token('4')] });
    const page = open();
    await page.more();
    await page.more();
    expect(request.mock.calls[1][0].pageKey).toBe('second');
    expect(page.ids()).toEqual(['2', '3', '4']);
    expect(page.ids('nftOwned')).toEqual(['1']);
    page.view.unmount();
    const reopened = open();
    await reopened.more();
    expect(request).toHaveBeenCalledTimes(2);
    expect(reopened.ids()).toEqual(['2', '3', '4']);
    reopened.view.unmount();
  });

  it('restarts a completed collection when a previously excluded token is transferred away', async () => {
    const collection = accounts.nfts['1'].a;
    collection.ownedNfts.push(token('7', 'alice'));
    request.mockResolvedValueOnce({ nfts: [token('3')] })
      .mockResolvedValueOnce({ nfts: [token('3'), token('7')] });
    const page = open();
    await page.more();
    collection.ownedNfts = [token('7', 'alice'), token('1', 'alice')];
    await page.more();
    expect(request).toHaveBeenCalledTimes(1);
    page.view.unmount();

    collection.ownedNfts = [token('1', 'alice')];
    const reopened = open();
    await reopened.more();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0].pageKey).toBeUndefined();
    expect(reopened.ids()).toEqual(['3', '7']);
    reopened.view.unmount();
  });

  it('ignores the old cursor and in-flight page on ownership loss without clearing another contract', async () => {
    const collection = accounts.nfts['1'].a;
    collection.ownedNfts.push(token('7', 'alice'));
    let finish!: (value: unknown) => void;
    request.mockResolvedValueOnce({ nfts: [token('9')] })
      .mockResolvedValueOnce({ nfts: [token('3')], pageKey: 'second' })
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ nfts: [token('7')], pageKey: 'second' });
    route.params.contract = '0xdef';
    const page = open();
    await page.more();
    route.params.contract = '0xabc';
    await page.more();
    await page.more();
    expect(request.mock.calls[2][0].pageKey).toBe('second');
    collection.ownedNfts = [token('1', 'alice')];
    await page.more();
    finish({ nfts: [token('old')] });
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls[3][0].pageKey).toBeUndefined();
    expect(page.ids()).toEqual(['7']);
    route.params.contract = '0xdef';
    await page.more();
    expect(request).toHaveBeenCalledTimes(4);
    expect(page.ids()).toEqual(['9']);
    page.view.unmount();
  });

  it('ignores an initial request made before an ownership change and filters newly acquired tokens', async () => {
    let finish!: (value: unknown) => void;
    request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ nfts: [token('1'), token('2'), token('3')] });
    const page = open();
    await page.more();
    accounts.nfts['1'].a.ownedNfts = [token('2', 'alice')];
    await page.more();
    finish({ nfts: [token('old')] });
    await flushPromises();
    expect(page.ids()).toEqual(['1', '3']);
    accounts.nfts['1'].a.ownedNfts.push(token('3', 'alice'));
    await page.more();
    expect(page.ids()).toEqual(['1']);
    expect(request).toHaveBeenCalledTimes(2);
    page.view.unmount();
  });

  it('does not let a late page replace the new contract or its next cursor', async () => {
    let finish!: (value: unknown) => void;
    request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ nfts: [token('9')], pageKey: 'new' })
      .mockResolvedValueOnce({ nfts: [token('10')] });
    const page = open();
    await page.more();
    route.params.contract = '0xdef';
    await flushPromises();
    await page.more();
    finish({ nfts: [token('6')], pageKey: 'old' });
    await flushPromises();
    await page.more();
    expect(request.mock.calls.at(-1)?.[0].pageKey).toBe('new');
    expect(page.ids()).toEqual(['9', '10']);
    page.view.unmount();
  });

  it('starts over for a new wallet even on the same contract', async () => {
    request.mockResolvedValueOnce({ nfts: [token('2')], pageKey: 'alice-cursor' })
      .mockResolvedValueOnce({ nfts: [token('1')] });
    const page = open();
    await page.more();
    accounts.selectedWallet.ethereumAddress = 'bob';
    await flushPromises();
    expect(page.ids()).toEqual([]);
    await page.more();
    expect(request.mock.calls[1][0]).toMatchObject({ address: 'bob', pageKey: undefined });
    expect(page.ids()).toEqual(['1']);
    page.view.unmount();
  });

  it('retries a failed page without losing the items or the cursor', async () => {
    request.mockResolvedValueOnce({ nfts: [token('2')], pageKey: 'retry-me' })
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ nfts: [token('5')] });
    const page = open();
    await page.more();
    await page.more();
    expect(page.ids()).toEqual(['2']);
    await page.view.get('[data-testid="retryNftPage"]').trigger('click');
    await flushPromises();
    expect(request.mock.calls[2][0].pageKey).toBe('retry-me');
    expect(page.ids()).toEqual(['2', '5']);
    page.view.unmount();
  });

  it('stops automatic loading when cursors cycle across several pages', async () => {
    request.mockResolvedValueOnce({ nfts: [], pageKey: 'a' }).mockResolvedValueOnce({ nfts: [], pageKey: 'b' })
      .mockResolvedValueOnce({ nfts: [], pageKey: 'a' }).mockResolvedValueOnce({ nfts: [] });
    const page = open();
    for (let index = 0; index < 4; index++) await page.more();
    expect(request).toHaveBeenCalledTimes(3);
    page.view.unmount();
  });
});
