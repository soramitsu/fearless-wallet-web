import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NftSettings as Filters } from '@extension-base/services/nft-service/types';
import Switcher from '@/components/Switcher.vue';
import NftSettings from '@/screens/wallet&asset/nft/NftSettings.vue';
import WalletSettings from '@/screens/wallet&asset/wallet/WalletSettings.vue';

const { send, legacy } = vi.hoisted(() => ({ send: vi.fn(), legacy: vi.fn() }));
vi.mock('@/extension/messaging', () => ({ sendMessage: send }));
vi.mock('@/router/routes', () => ({ Components: { Nfts: 'nfts', Currencies: 'currencies' } }));
vi.mock('@/controllers', () => ({
  accountController: { getNftSettings: () => ({}), setNftSettings: legacy },
}));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => ({ selectedWallet: wallet }) }));

const wallet = reactive({ address: 'alice', ethereumAddress: '0xA' });
const alice = { spam: false, airdrop: true };
const mocks = { $t: (key: string) => key };
const open = () => mount(NftSettings, { global: {
  mocks,
  components: { Switcher },
  stubs: {
    teleport: true, Loading: true,
    Popup: { template: '<aside><button id="close" @click="$emit(\'handlerClose\')">Close</button><slot /></aside>' },
    FButton: {
      props: ['text', 'disabled', 'loading'],
      template: '<button :disabled="disabled || loading">{{text}}</button>',
    },
  },
} });
const toggle = (name: string) => `[data-testid="${name}Switcher"] input`;
const save = '[data-testid="saveNftSettings"]';

beforeEach(() => {
  wallet.address = 'alice';
  wallet.ethereumAddress = '0xA';
  send.mockReset().mockResolvedValue(alice);
  legacy.mockClear();
});

describe('NFT filters in the wallet', () => {
  it('only offers NFT settings for one wallet with a linked EVM address', async () => {
    const view = mount(WalletSettings, { props: { activeTabName: 'nfts', hasNftOwner: true },
      global: { mocks, stubs: { CircleButton: { template: '<button />' } } } });
    const button = '[data-testid="nftFilterBtn"]';
    await view.get(button).trigger('click');
    expect(view.emitted('manageNfts')).toHaveLength(1);
    expect(view.emitted('manage')).toBeUndefined();
    await view.setProps({ allWallets: true });
    expect(view.find(button).exists()).toBe(false);
    await view.setProps({ allWallets: false, hasNftOwner: false });
    expect(view.find(button).exists()).toBe(false);
    view.unmount();
  });

  it('loads saved filters for the displayed owner and closing without saving leaves storage alone', async () => {
    const view = open();
    await flushPromises();
    expect(send).toHaveBeenCalledExactlyOnceWith('pri(nft.settings.get)', '0xA');
    expect(view.get(toggle('spam')).attributes('aria-checked')).toBe('false');
    expect(view.get(toggle('airdrop')).attributes('aria-checked')).toBe('true');
    expect(view.get(toggle('spam')).attributes('aria-label')).toBe('nft.spam');
    await view.get(toggle('spam')).setValue(true);
    await view.get('#close').trigger('click');
    expect(view.emitted('handleClose')).toHaveLength(1);
    view.unmount();
    expect(send).toHaveBeenCalledOnce();
    expect(legacy).not.toHaveBeenCalled();
  });

  it('does not write old settings into a new wallet on unmount', async () => {
    const view = open();
    await flushPromises();
    wallet.ethereumAddress = '0xB';
    await flushPromises();
    view.unmount();
    expect(send.mock.calls.filter(([key]) => key === 'pri(nft.settings)')).toEqual([]);
    expect(legacy).not.toHaveBeenCalled();
  });

  it('keeps unread preferences uneditable, supports retry and ignores a late read after switching', async () => {
    const pending = Promise.withResolvers<Filters>();
    send.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(pending.promise);
    const view = open();
    await flushPromises();
    expect(view.find(toggle('spam')).exists()).toBe(false);
    await view.get('[data-testid="retryNftSettings"]').trigger('click');
    wallet.ethereumAddress = '0xB';
    pending.resolve(alice);
    await flushPromises();
    expect(view.emitted('handleClose')).toHaveLength(1);
    expect(view.find(save).exists()).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('keeps failed edits for retry and sends one plain snapshot per save', async () => {
    const view = open();
    await flushPromises();
    const pending = Promise.withResolvers<void>();
    send.mockReturnValueOnce(pending.promise);
    await view.get(toggle('spam')).setValue(true);
    await view.get(save).trigger('click');
    expect(view.get(save).attributes('disabled')).toBeDefined();
    expect(view.get(toggle('airdrop')).attributes('disabled')).toBeDefined();
    expect(view.emitted('handleClose')).toBeUndefined();
    expect(structuredClone(send.mock.calls[1])).toEqual(['pri(nft.settings)', {
      address: '0xA', settings: { airdrop: true, spam: true },
    }]);
    pending.reject(new Error('quota'));
    await flushPromises();
    expect(view.get('[role="alert"]').text()).toContain('migration.skipFailed');
    expect(view.get(toggle('spam')).attributes('aria-checked')).toBe('true');
    send.mockResolvedValueOnce(undefined);
    await view.get(save).trigger('click');
    await flushPromises();
    expect(send.mock.calls[2]).toEqual(send.mock.calls[1]);
    expect(view.emitted('handleClose')).toHaveLength(1);
    view.unmount();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('never retargets or repeats an in-flight save after switching accounts', async () => {
    const view = open();
    await flushPromises();
    const pending = Promise.withResolvers<void>();
    send.mockReturnValueOnce(pending.promise);
    await view.get(toggle('airdrop')).setValue(false);
    await view.get(save).trigger('click');
    wallet.ethereumAddress = '0xB';
    await flushPromises();
    pending.resolve();
    await flushPromises();
    expect(view.emitted('handleClose')).toHaveLength(1);
    view.unmount();
    expect(send.mock.calls.slice(1)).toEqual([['pri(nft.settings)', {
      address: '0xA', settings: { spam: false, airdrop: false },
    }]]);
  });
});
