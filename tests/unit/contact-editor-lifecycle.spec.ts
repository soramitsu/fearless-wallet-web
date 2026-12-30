import { Address } from '@ton/core';
import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditAddressBook from '@/screens/wallet&asset/EditAddressBook.vue';

const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@extension-base/stores/Storage', () => ({ storage }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => ({ selectedWallet: wallet }) }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({
  getNetwork: (name: string) => ({ name, ecosystem: 'ethereum', chainId: name === 'Ethereum' ? '1' : '137' }),
}) }));

const wallet = reactive({ address: 'owner', isTon: false });
const alice = { name: 'Alice', address: '0x00000000000000000000000000000000000000ab' };
const bob = { name: 'Bob', address: '0x00000000000000000000000000000000000000cd' };
const editor = (contact = alice, network = 'Ethereum') => mount(EditAddressBook, {
  props: { network, _name: contact.name, _address: contact.address },
  global: {
    mocks: { $t: (value: string) => value },
    stubs: { FInput: true, ValidatedInput: true, Checkbox: true, FButton: true },
  },
});

beforeEach(() => {
  wallet.address = 'owner';
  storage.get.mockReset().mockResolvedValue({});
  storage.set.mockReset().mockResolvedValue(undefined);
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('contact editor lifecycle', () => {
  it.each(['network', 'wallet', 'unmount'])('ignores a late read after a change of %s', async (change) => {
    const read = Promise.withResolvers<object>();
    storage.get.mockReturnValueOnce(read.promise);
    const form = editor();
    await form.setData({ saveForAllNetworks: true });
    const saving = form.vm.updateContact();
    await flushPromises();
    if (change === 'network') await form.setProps({ network: 'Polygon' });
    if (change === 'wallet') {
      wallet.address = 'other';
      wallet.address = 'owner';
    }
    if (change === 'unmount') form.unmount();
    read.resolve({});
    await saving;
    expect(storage.get).toHaveBeenCalledOnce();
    expect(storage.set).not.toHaveBeenCalled();
    expect(form.emitted('toggleEditBook')).toBeUndefined();
    if (change !== 'unmount') {
      expect(form.vm.$data).toMatchObject({ address: '', name: '', saveForAllNetworks: false });
      expect(form.vm.buttonDisabled).toBe(true);
      form.unmount();
    }
  });

  it.each(['success', 'failure'])('ignores a late write %s after opening a different draft', async (result) => {
    const write = Promise.withResolvers<void>();
    storage.set.mockReturnValueOnce(write.promise);
    const form = editor();
    const saving = form.vm.updateContact();
    await flushPromises();
    await form.setProps({ _name: bob.name, _address: bob.address });
    if (result === 'success') write.resolve();
    else write.reject(new Error('quota'));
    await saving;
    expect(storage.set).toHaveBeenCalledExactlyOnceWith({ addressBook: { Ethereum: [alice] } });
    expect(form.emitted('toggleEditBook')).toBeUndefined();
    expect(form.vm.$data).toMatchObject({ ...bob, saving: false, saveFailed: false });
    await form.vm.updateContact();
    expect(storage.set).toHaveBeenLastCalledWith({ addressBook: { Ethereum: [bob] } });
    expect(form.emitted('toggleEditBook')).toHaveLength(1);
    form.unmount();
  });

  it('drops a save queued behind another window if the editor closes', async () => {
    const lock = Promise.withResolvers<void>();
    const request = vi.fn((_name: string, work: () => Promise<void>) => lock.promise.then(work));
    vi.stubGlobal('navigator', { locks: { request } });
    const form = editor();
    const saving = form.vm.updateContact();
    await form.setProps({ isActive: false });
    lock.resolve();
    await saving;
    expect(request).toHaveBeenCalledOnce();
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.set).not.toHaveBeenCalled();
    expect(form.emitted('toggleEditBook')).toBeUndefined();
    form.unmount();
  });

  it('preserves both contacts when two editors save concurrently', async () => {
    const first = editor();
    const second = editor(bob);
    const write = Promise.withResolvers<void>();
    let stored = {};
    storage.get.mockImplementation(async () => stored);
    storage.set.mockImplementation(async (value) => {
      if (storage.set.mock.calls.length === 1) await write.promise;
      stored = value;
    });
    const saves = [first.vm.updateContact(), second.vm.updateContact()];
    await flushPromises();
    write.resolve();
    await Promise.all(saves);
    expect(stored).toEqual({ addressBook: { Ethereum: [alice, bob] } });
    first.unmount();
    second.unmount();
  });

  it('avoids a duplicate after a retry while preserving aliases and malformed legacy records', async () => {
    const legacy = [null, { name: 2, address: bob.address }, { name: alice.name, address: {} }];
    const alias = { name: 'Main', address: alice.address };
    const original = { Ethereum: [...legacy, alias], Polygon: [bob] };
    storage.get.mockResolvedValueOnce({ addressBook: original });
    const form = editor();
    await form.vm.updateContact();
    const saved = { ...original, Ethereum: [...original.Ethereum, alice] };
    expect(storage.set).toHaveBeenCalledExactlyOnceWith({ addressBook: saved });
    form.unmount();
    storage.get.mockResolvedValue({ addressBook: saved });
    const retry = editor({ name: ' Alice ', address: alice.address.replace('ab', 'AB') });
    await retry.vm.updateContact();
    expect(storage.set).toHaveBeenCalledOnce();
    expect(retry.emitted('toggleEditBook')).toHaveLength(1);
    retry.unmount();
  });

  it('retains TON test and bounce flags when a later save uses the raw address', async () => {
    const ton = Address.parseRaw('0:' + 'ab'.repeat(32));
    const recipient = { name: 'Alice', address: ton.toString({ testOnly: true, bounceable: false }) };
    const form = editor(recipient, 'TON Testnet');
    await form.vm.updateContact();
    const saved = { addressBook: { 'TON Testnet': [recipient] } };
    expect(storage.set).toHaveBeenCalledExactlyOnceWith(saved);
    form.unmount();
    storage.get.mockResolvedValue(saved);
    const retry = editor({ ...recipient, address: ton.toRawString() }, 'TON Testnet');
    await retry.vm.updateContact();
    expect(storage.set).toHaveBeenCalledOnce();
    expect(retry.emitted('toggleEditBook')).toHaveLength(1);
    retry.unmount();
  });

  it.each([null, 'bad', [], { Ethereum: 'broken' }, { Ethereum: null }].map((addressBook) => ({ addressBook })))(
    'keeps unreadable storage intact for retry (%j)', async (stored) => {
      storage.get.mockResolvedValueOnce(stored);
      const form = editor();
      await form.vm.updateContact();
      expect(storage.set).not.toHaveBeenCalled();
      expect(form.vm.saveFailed).toBe(true);
      await form.vm.updateContact();
      expect(storage.set).toHaveBeenCalledExactlyOnceWith({ addressBook: { Ethereum: [alice] } });
      form.unmount();
    },
  );
});
