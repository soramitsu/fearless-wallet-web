import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils';
import { reactive } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckNftResponse } from '@extension-base/services/nft-service/types';
import NftSendForm from '@/screens/wallet&asset/nft/NftSendForm.vue';
const { checkNft, clipboard } = vi.hoisted(() => ({ checkNft: vi.fn(), clipboard: vi.fn() }));
vi.mock('@/extension/messaging/nfts', () => ({ checkNft }));
vi.mock('@/helpers', () => ({ cut: (value: string) => value, readClipboard: clipboard,
  isSameString: (a: string, b: string) => a.toLowerCase() === b.toLowerCase() }));
vi.mock('@/router/routes', () => ({ Components: { Nfts: 'nfts' } }));
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '7', contract: 'contract', chainId: '1' } }), useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({
  t: (key: string) => key,
  locale: { value: 'en-EN' },
  n: (value: number) => new Intl.NumberFormat('en', { minimumFractionDigits: 4, maximumFractionDigits: 12 }).format(value),
}) }));
const token = { id: '7', type: 'ERC721', network: 'Ethereum', meta: {}, isOwned: true, ownedBy: 'owner' };
const collection = reactive({ address: 'contract', network: 'Ethereum', ownedNfts: [token], isSpam: false });
const selectedWallet = reactive({ address: 'wallet-a', ethereumAddress: 'owner' });
const wallets = reactive<{ name: string; address: string; ethereumAddress: string }[]>([]);
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => ({
  selectedWallet, acountsEcosystem: wallets, nfts: { '1': { contract: collection } },
}) }));
const registry = reactive({ name: 'Ethereum', ecosystem: 'ethereum', chainId: '1', assets: [{ symbol: 'eth', isUtility: true, id: 'native-eth' }] });
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ allNetworks: [registry], getNetwork: () => registry }) }));
vi.mock('@/util/BaseApi', () => ({ default: { isEthereumAddress: (to: string) => !!to && to !== 'invalid', isSameAddress: (_: unknown, to: string) => to === 'owner', validateAddress: (to: string) => to !== 'invalid' } }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({ default: { name: 'ConfirmationPasswordPopup', props: ['tx'], template: '<div />' } }));
vi.mock('@/screens/wallet&asset/HistoryBook.vue', () => ({ default: { name: 'HistoryBook', props: ['assetId'], template: '<div />' } }));
vi.mock('@/screens/wallet&asset/EditAddressBook.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/main/WalletInfo.vue', () => ({ default: { template: '<div />' } }));
let wrapper: VueWrapper;
function deferred() { let resolve!: (value: CheckNftResponse) => void; const promise = new Promise<CheckNftResponse>(yes => { resolve = yes; }); return { promise, resolve }; }
async function mountForm() {
  checkNft.mockReset().mockResolvedValue({ fee: '', data: '0x', error: 'incorrectRecipient' });
  collection.ownedNfts = [token];
  collection.isSpam = false;
  selectedWallet.address = 'wallet-a';
  selectedWallet.ethereumAddress = 'owner';
  registry.chainId = '1';
  wallets.length = 0;
  clipboard.mockReset().mockReturnValue('recipient');
  wrapper = shallowMount(NftSendForm, { global: {
    mocks: { $t: (key: string) => key }, renderStubDefaultSlot: true,
    stubs: {
      InfoRow: { props: ['value', 'text'], template: '<span :data-label="text">{{ value }}</span>' },
      WalletInfo: { props: ['name'], template: '<button class="choice" @click="$emit(\'setWallet\')">{{ name }}</button>' },
      RecipientInput: { props: ['value'], template: '<input data-testid="sendToInput" :value="value" @input="$emit(\'update\', $event.target.value)" />' },
      AboveForm: { template: '<div><slot /></div>' }, FButton: { props: ['disabled', 'text'], template: '<button :disabled="disabled">{{ text }}</button>' }, BadgeButton: { template: '<button />' } },
  } });
  await flushPromises();
  return wrapper;
}
const button = () => wrapper.get('[data-testid="proceedBtn"]');
afterEach(() => wrapper?.unmount());
describe('NFT send form fee gating', () => {
  it('blocks sending while a quote is pending or failed, then recovers on a fresh quote', async () => {
    await mountForm();
    const pending = deferred(); checkNft.mockReturnValueOnce(pending.promise);
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click');
    expect(button().attributes('disabled')).toBeDefined();
    pending.resolve({ fee: '', data: '0x', error: 'estimationFailed' }); await flushPromises();
    expect(button().attributes('disabled')).toBeDefined();
    expect(button().text()).toBe('common.estimateFeeError');
    clipboard.mockReturnValue('new-recipient'); checkNft.mockResolvedValueOnce({ fee: '0.001', data: '0x' });
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click'); await flushPromises();
    expect(button().attributes('disabled')).toBeUndefined();
  });
  it('does not enable Send when an old recipient quote resolves', async () => {
    await mountForm();
    const old = deferred(), latest = deferred();
    checkNft.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click');
    clipboard.mockReturnValue('new-recipient'); await wrapper.get('[data-testid="pasteBtn"]').trigger('click');
    old.resolve({ fee: '0.001', data: '0x' }); await flushPromises();
    expect(button().attributes('disabled')).toBeDefined();
    latest.resolve({ fee: '0.002', data: '0x' }); await flushPromises();
    expect(button().attributes('disabled')).toBeUndefined();
    expect(checkNft).toHaveBeenLastCalledWith(expect.objectContaining({ to: 'new-recipient' }));
  });
  it('clears an old insufficient-funds error after a valid replacement quote', async () => {
    await mountForm();
    checkNft.mockResolvedValueOnce({ fee: '1', data: '0x', error: 'insufficientFunds' });
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click'); await flushPromises();
    expect(button().attributes('disabled')).toBeDefined();
    clipboard.mockReturnValue('new-recipient'); checkNft.mockResolvedValueOnce({ fee: '0.001', data: '0x' });
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click'); await flushPromises();
    expect(button().attributes('disabled')).toBeUndefined();
  });
  it('loads recent recipients using the network utility asset', async () => {
    await mountForm();
    await wrapper.get('[data-testid="historyBtn"]').trigger('click');
    expect(wrapper.getComponent({ name: 'HistoryBook' }).props('assetId')).toBe('native-eth');
  });

  it('quotes a typed recipient once the owned token arrives and cancels review on ownership loss', async () => {
    await mountForm();
    collection.ownedNfts = [];
    checkNft.mockResolvedValue({ fee: '0.03', data: '0x' });
    const input = wrapper.get('[data-testid="sendToInput"]');
    await input.setValue('recipient');
    expect(checkNft).not.toHaveBeenCalled();
    collection.ownedNfts = [token];
    await flushPromises();
    expect(button().attributes('disabled')).toBeUndefined();
    await button().trigger('click');
    expect(button().text()).toBe('common.confirm');
    expect(wrapper.get('[data-testid="reviewRecipient"]').text()).toContain('recipient');
    collection.ownedNfts = [];
    await flushPromises();
    expect(button().attributes('disabled')).toBeDefined();
    expect(button().text()).toBe('common.send');
    expect(wrapper.findComponent({ name: 'ConfirmationPasswordPopup' }).exists()).toBe(false);
  });

  it('skips invalid, own and spam transfers and clears the recipient on wallet change', async () => {
    await mountForm();
    const input = wrapper.get('[data-testid="sendToInput"]');
    await input.setValue('invalid');
    await input.setValue('owner');
    collection.isSpam = true;
    await input.setValue('recipient');
    expect(checkNft).not.toHaveBeenCalled();
    selectedWallet.ethereumAddress = 'other';
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('');
    expect(button().attributes('disabled')).toBeDefined();
  });

  it('preserves a typed edit over a late or empty clipboard read', async () => {
    await mountForm();
    let finish!: (value: string) => void;
    clipboard.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const paste = wrapper.get('[data-testid="pasteBtn"]');
    await paste.trigger('click');
    const input = wrapper.get('[data-testid="sendToInput"]');
    await input.setValue('new-recipient');
    finish('old-recipient');
    await flushPromises();
    expect(checkNft).toHaveBeenLastCalledWith(expect.objectContaining({ to: 'new-recipient' }));
    clipboard.mockResolvedValueOnce('   ');
    await paste.trigger('click');
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('new-recipient');
    expect(wrapper.get('[role="alert"]').text()).toBe('assets.pasteFailed');
  });

  it('keeps every digit of the fee in the form and review, including amounts below twelve decimal places', async () => {
    await mountForm();
    const fee = '0.000000000000042001';
    checkNft.mockResolvedValueOnce({ fee, data: '0x' });
    await wrapper.get('[data-testid="sendToInput"]').setValue('recipient');
    await flushPromises();
    expect(wrapper.get('[data-testid="networkFeeValue"]').text()).toBe(fee + ' ETH');
    await button().trigger('click');
    expect(wrapper.get('[data-label="assets.networkFee"]').text()).toBe(fee + ' ETH');
  });

  it('drops the review and quote when switching between wallets with the same Ethereum address', async () => {
    await mountForm();
    checkNft.mockResolvedValueOnce({ fee: '0.01', data: '0x' });
    await wrapper.get('[data-testid="sendToInput"]').setValue('recipient');
    await flushPromises();
    await button().trigger('click');
    expect(button().text()).toBe('common.confirm');
    selectedWallet.address = 'wallet-b';
    await flushPromises();
    expect(button().text()).toBe('common.send');
    expect(button().attributes('disabled')).toBeDefined();
    expect((wrapper.get('[data-testid="sendToInput"]').element as HTMLInputElement).value).toBe('');
    expect(wrapper.get('[data-testid="networkFeeValue"]').text()).toBe('signingReview.feeUnavailable');
  });

  it('ignores a clipboard response from a different wallet that shares this Ethereum address', async () => {
    await mountForm();
    let finish!: (value: string) => void;
    clipboard.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click');
    selectedWallet.address = 'wallet-b';
    finish('old-recipient');
    await flushPromises();
    expect((wrapper.get('[data-testid="sendToInput"]').element as HTMLInputElement).value).toBe('');
    expect(checkNft).not.toHaveBeenCalled();
  });

  it('hides incompatible, conflicting and unpaired NFT wallets, and closes an empty list', async () => {
    await mountForm();
    const account = { name: 'Valid', address: 'wallet-b', ethereumAddress: 'recipient' };
    const mobile = { ...account, address: 'wallet-c', name: 'Other network', isMobile: true, chains: ['137'] };
    const conflict = { ...account, address: 'wallet-d', name: 'Ambiguous', universalWallet: {
      publicAccounts: [{ ecosystem: 'evm', chainId: 'eip155:1', address: 'another' }],
    } };
    wallets.push(account, mobile, conflict, { name: 'Invalid', address: 'wallet-e', ethereumAddress: 'invalid' });
    await flushPromises();
    await wrapper.get('[data-testid="myWalletsBtn"]').trigger('click');
    expect(wrapper.findAll('.choice').map((row) => row.text())).toEqual(['Valid']);
    wallets.splice(0, 1);
    await flushPromises();
    expect(wrapper.find('[data-testid="sendToInput"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="myWalletsBtn"]').exists()).toBe(false);
    expect(checkNft).not.toHaveBeenCalled();
  });

  it('does not offer a different network after the registry replaces the NFT chain', async () => {
    await mountForm();
    wallets.push({ name: 'Recipient', address: 'wallet-c', ethereumAddress: 'recipient' });
    await flushPromises();
    await wrapper.get('[data-testid="myWalletsBtn"]').trigger('click');
    registry.chainId = '137';
    await flushPromises();
    expect(wrapper.find('.choice').exists()).toBe(false);
    await wrapper.get('[data-testid="sendToInput"]').setValue('recipient');
    expect(checkNft).not.toHaveBeenCalled();
    expect(button().attributes('disabled')).toBeDefined();
  });

  it('omits wallets linked to the sender from My Wallets and selects another recipient', async () => {
    await mountForm();
    wallets.push({ name: 'Shared owner', address: 'wallet-b', ethereumAddress: 'OWNER' });
    await flushPromises();
    expect(wrapper.find('[data-testid="myWalletsBtn"]').exists()).toBe(false);
    wallets.push({ name: 'Recipient', address: 'wallet-c', ethereumAddress: 'recipient' });
    await flushPromises();
    await wrapper.get('[data-testid="myWalletsBtn"]').trigger('click');
    expect(wrapper.findAll('.choice').map((row) => row.text())).toEqual(['Recipient']);
    await wrapper.get('.choice').trigger('click');
    expect(checkNft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: 'recipient' }));
  });

  it('retries the same recipient and keeps the submitted transfer fixed after account changes', async () => {
    await mountForm();
    clipboard.mockResolvedValueOnce('  recipient\n');
    checkNft.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ fee: '0.01', data: '0x' });
    await wrapper.get('[data-testid="pasteBtn"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="retryNftFee"]').trigger('click');
    await flushPromises();
    expect(checkNft).toHaveBeenLastCalledWith(expect.objectContaining({ to: 'recipient' }));
    await button().trigger('click');
    await button().trigger('click');
    selectedWallet.address = 'wallet-b';
    selectedWallet.ethereumAddress = 'other';
    await flushPromises();
    expect(wrapper.getComponent({ name: 'ConfirmationPasswordPopup' }).props('tx')).toMatchObject({
      from: 'owner', to: 'recipient', tokenId: '7', network: 'Ethereum',
      walletAddress: 'wallet-a', approvedMaxFee: '0.01', chainId: '1',
    });
  });
});
