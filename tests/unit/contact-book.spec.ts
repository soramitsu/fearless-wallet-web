import { Address } from '@ton/core';
import { encodeAddress } from '@polkadot/util-crypto';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import FInput from '@/components/FInput.vue';
import ValidatedInput from '@/components/ValidatedInput.vue';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { encodeIrohaI105Address } from '@/util/iroha';
import EditAddressBook from '@/screens/wallet&asset/EditAddressBook.vue';
import HistoryBook from '@/screens/wallet&asset/HistoryBook.vue';

const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
// SORA Nexus as it will be on data model 5; Taira as it is pinned.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'nexus'));

vi.mock('@extension-base/stores/Storage', () => ({ storage }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => ({ selectedWallet: { address: 'owner', isTon: false } }) }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => networks }));

const networks = {
  allNetworks: [
    { name: 'Bitcoin', ecosystem: 'bitcoin', chainId: 'bitcoin:mainnet' },
    { name: 'Bitcoin Testnet', ecosystem: 'bitcoin', chainId: 'bitcoin:testnet' },
    { name: 'Solana', ecosystem: 'solana', chainId: 'solana:mainnet' },
    { name: 'Taira Testnet', ecosystem: 'iroha', chainId: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId },
    { name: 'SORA Nexus', ecosystem: 'iroha', chainId: UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainId },
    { name: 'Sora', ecosystem: 'substrate', chainId: 'sora', addressPrefix: 69, externalApi: { history: { type: 'soraSubquery' } } },
    { name: 'Polkadot', ecosystem: 'substrate', chainId: 'dot', addressPrefix: 0 },
    { name: 'Ethereum', ecosystem: 'ethereum', chainId: '1' },
    { name: 'Kaia Mainnet', ecosystem: 'ethereum', chainId: '8217' },
  ],
  getNetwork: (name: string) => networks.allNetworks.find((row) => row.name.toLowerCase() === name.toLowerCase()),
  getHistory: vi.fn(),
  fetchHistory: vi.fn(),
};
const btc = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const solana = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const { taira: { i105: taira, publicKeyHex }, nexus: { i105: retiredNexus } } = vectors.vectors[0].expected.iroha;
const nexus = encodeIrohaI105Address(publicKeyHex, 'nexus');
const newerTaira = encodeIrohaI105Address(publicKeyHex, 'taira', 5);
const evm = '0x00000000000000000000000000000000000000ab';
const ss58 = encodeAddress(new Uint8Array(32).fill(1), 42);
const ton = Address.parseRaw('0:' + 'ab'.repeat(32));
const global = {
  mocks: { $t: (key: string) => key },
  components: { FInput, ValidatedInput },
  stubs: {
    FCorners: { template: '<div><slot /></div>' }, Scroll: { template: '<div><slot /></div>' },
    Checkbox: true, FButton: true, Icon: true, Identicon: true,
  },
};
const editor = (network: string, address = '') => mount(EditAddressBook, {
  props: { network, _name: 'Recipient', _address: address }, global,
});
const picker = (network: string) => mount(HistoryBook, { props: { network, assetId: 'asset' }, global });

beforeEach(() => {
  storage.get.mockReset().mockResolvedValue({ addressBook: {} });
  storage.set.mockReset().mockResolvedValue(undefined);
  networks.getHistory.mockReset();
});

describe('saved transfer recipients', () => {
  it.each([
    ['Bitcoin', btc], ['Solana', solana], ['Taira Testnet', taira],
    ['Ethereum', evm], ['Kaia Mainnet', evm], ['TON Mainnet', ton.toRawString()],
  ])('accepts the full %s address and returns it unchanged when picked', async (network, address) => {
    const form = editor(network);
    const input = form.get<HTMLInputElement>('.validate-input input');
    expect(input.element.maxLength).toBeGreaterThanOrEqual(address.length);
    await input.setValue(address);
    expect(form.vm.buttonDisabled).toBe(false);
    await form.vm.updateContact();
    expect(storage.set).toHaveBeenCalledWith({ addressBook: { [network]: [{ address, name: 'Recipient' }] } });
    storage.get.mockResolvedValue(storage.set.mock.calls[0][0]);
    form.unmount();
    const view = picker(network);
    await flushPromises();
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([[address]]);
    view.unmount();
  });

  it.each([
    ['Bitcoin Testnet', btc], ['Solana', evm], ['Ethereum', ss58], ['Polkadot', evm], ['Kaia Mainnet', ss58],
    ['TON Mainnet', ton.toString({ testOnly: true })], ['TON Mainnet', ton.toRawString() + 'xx'],
    ['TON Mainnet', '256:' + 'ab'.repeat(32)], ['TON Mainnet', '-129:' + 'ab'.repeat(32)],
  ])('refuses an incompatible %s contact (%s)', async (network, address) => {
    const form = editor(network, address);
    await form.vm.updateContact();
    expect(form.vm.buttonDisabled).toBe(true);
    expect(storage.set).not.toHaveBeenCalled();
    form.unmount();
  });

  it.each([
    ['SORA Nexus', 'from before the network changed format', retiredNexus],
    ['Taira Testnet', 'in the format the network will move to', newerTaira],
  ])('keeps a saved %s contact %s, unchanged, but saves no new one', async (network, _case, address) => {
    storage.get.mockResolvedValue({ addressBook: { [network]: [{ name: 'Old friend', address }] } });
    const view = picker(network);
    await flushPromises();
    expect(view.findAll('[data-testid="name"]').map((row) => row.text())).toEqual(['Old friend']);
    // The Send screen gets the address as it was saved, never one converted for the user.
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([[address]]);
    view.unmount();

    const form = editor(network, address);
    await form.vm.updateContact();
    expect(form.vm.buttonDisabled).toBe(true);
    expect(storage.set).not.toHaveBeenCalled();
    form.unmount();
  });

  it('never lists a contact of the other Iroha network', async () => {
    storage.get.mockResolvedValue({ addressBook: {
      'Taira Testnet': [{ name: 'Mainnet', address: nexus }, { name: 'Old', address: retiredNexus }],
      'SORA Nexus': [{ name: 'Testnet', address: taira }, { name: 'New', address: newerTaira }],
    } });
    for (const network of ['Taira Testnet', 'SORA Nexus']) {
      const view = picker(network);
      await flushPromises();
      expect(view.findAll('[data-testid="name"]')).toEqual([]);
      view.unmount();
    }
  });

  it('shows only usable shared contacts and re-encodes SS58 for the destination', async () => {
    storage.get.mockResolvedValue({ addressBook: {
      all: [{ name: 'ETH', address: evm }, { name: 'DOT', address: ss58 }],
      polkadot: [{ name: 'DOT', address: ss58 }, { name: 'Local', address: encodeAddress(new Uint8Array(32).fill(2)) }],
    } });
    const view = picker('Polkadot');
    await flushPromises();
    const names = () => view.findAll('[data-testid="name"]').map((row) => row.text());
    expect(names()).toEqual(['DOT', 'Local']);
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([[encodeAddress(ss58, 0)]]);
    await view.setProps({ network: 'Ethereum' });
    expect(names()).toEqual(['ETH']);
    view.unmount();
  });

  it('keeps valid contacts when a saved row is malformed', async () => {
    storage.get.mockResolvedValue({ addressBook: {
      Ethereum: [null, { name: 4, address: evm }, { name: 'Bad', address: {} }, { name: 'OK', address: evm }],
      all: 'malformed',
    } });
    const view = picker('Ethereum');
    await flushPromises();
    expect(view.findAll('[data-testid="name"]').map((row) => row.text())).toEqual(['OK']);
    view.unmount();
  });

  it('keeps recent recipients available during a storage failure and can retry', async () => {
    const owner = '0x' + '1'.repeat(40);
    networks.getHistory.mockReturnValue({ nodes: [{ address: owner, transfer: { from: owner, to: evm } }] });
    storage.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      addressBook: { Ethereum: [{ name: 'Saved', address: evm }] },
    });
    const view = picker('Ethereum');
    await flushPromises();
    expect(view.find('[data-testid="recentLabel"]').exists()).toBe(true);
    await view.get('[data-testid="retryContacts"]').trigger('click');
    await flushPromises();
    expect(view.get('[data-testid="name"]').text()).toBe('Saved');
    expect(view.find('[data-testid="recentLabel"]').exists()).toBe(false);
    expect(view.find('[data-testid="retryContacts"]').exists()).toBe(false);
    view.unmount();
  });

  it.each([
    ['Ethereum', evm, evm.replace('ab', 'AB'), '0x' + '1'.repeat(40)],
    ['Bitcoin', btc, btc.toUpperCase(), '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'],
    ['TON Mainnet', ton.toString({ bounceable: false }), ton.toRawString(), '0:' + 'cd'.repeat(32)],
  ])('deduplicates %s aliases while retaining the saved address and different names', async (network, address, alias, owner) => {
    const row = (to: string) => ({ address: owner, transfer: { from: owner, to }, method: 'transfer', isOutEvent: true, from: owner, to, success: true });
    networks.getHistory.mockReturnValue({ nodes: [row(alias), row(address)] });
    storage.get.mockResolvedValue({ addressBook: {
      [network]: [{ name: 'Payee', address }],
      all: [{ name: 'Payee', address: alias }, { name: 'Second name', address }],
    } });
    const view = picker(network);
    await flushPromises();
    expect(view.find('[data-testid="recentLabel"]').exists()).toBe(false);
    expect(view.findAll('[data-testid="name"]').map((el) => el.text())).toEqual(['Payee', 'Second name']);
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([[address]]);
    view.unmount();
  });

  it('only offers distinct valid outgoing recipients from completed transfers', async () => {
    const owner = '0x' + '1'.repeat(40);
    const row = (to: unknown, from = owner, success: boolean | null = true) => ({ address: owner, transfer: { from, to }, success });
    networks.getHistory.mockReturnValue({ nodes: [
      row(ss58), row({}), row('0x' + '2'.repeat(40), evm), row('0x' + '3'.repeat(40), owner, null),
      row(evm), row(evm.replace('ab', 'AB')),
    ] });
    const view = picker('Ethereum');
    await flushPromises();
    expect(view.findAll('.row')).toHaveLength(1);
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([[evm]]);
    view.unmount();
  });

  it('checks SORA transfer direction across SS58 aliases and both provider formats', async () => {
    const owner = encodeAddress(new Uint8Array(32).fill(2));
    const transfer = { method: 'transfer', address: owner, execution: { success: true } };
    networks.getHistory.mockReturnValue({ nodes: [
      { ...transfer, data: { from: encodeAddress(owner, 69), to: ss58 } },
      { ...transfer, dataFrom: owner, dataTo: encodeAddress(ss58, 69) },
      { ...transfer, dataFrom: ss58, dataTo: encodeAddress(new Uint8Array(32).fill(3)) },
      { ...transfer, dataFrom: owner, dataTo: encodeAddress(new Uint8Array(32).fill(4)), execution: { success: false } },
      { ...transfer, dataFrom: owner, dataTo: encodeAddress(owner, 69) },
    ] });
    const view = picker('Sora');
    await flushPromises();
    expect(view.findAll('.row')).toHaveLength(1);
    await view.get('.row').trigger('click');
    expect(view.emitted('setRecipient')).toEqual([[encodeAddress(ss58, 69)]]);
    view.unmount();
  });

  it('allows one pending save, snapshots the input, and waits for storage before closing', async () => {
    const form = editor('Ethereum', evm);
    let finish!: () => void;
    storage.set.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const saving = form.vm.updateContact();
    const repeated = form.vm.updateContact();
    await form.setData({ name: 'Changed', address: 'different' });
    await flushPromises();
    expect(form.emitted('toggleEditBook')).toBeUndefined();
    expect(storage.set).toHaveBeenCalledTimes(1);
    expect(storage.set).toHaveBeenCalledWith({ addressBook: { Ethereum: [{ name: 'Recipient', address: evm }] } });
    finish();
    await Promise.all([saving, repeated]);
    expect(form.emitted('toggleEditBook')).toHaveLength(1);
    form.unmount();
  });

  it('keeps the editor open after a failed save and can retry with an uninitialized address book', async () => {
    const form = editor('Ethereum', evm);
    storage.set.mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    await form.vm.updateContact();
    expect(form.emitted('toggleEditBook')).toBeUndefined();
    expect(form.get('[role="alert"]:not(.error-descriptions)').text()).toBe('assets.contactSaveFailed');
    storage.get.mockResolvedValue({});
    await form.vm.updateContact();
    expect(form.emitted('toggleEditBook')).toHaveLength(1);
    form.unmount();
  });
});
