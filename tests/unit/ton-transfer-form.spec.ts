import { Address } from '@ton/core';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkJson } from '@extension-base/types';
import TransferForm from '@/screens/wallet&asset/TransferForm.vue';
import { WalletEcosystem } from '@/interfaces';
import { getOwnWalletRecipient, getTransferWalletRecipient } from '@/helpers/transfers';

vi.mock('@/extension/messaging', () => ({ checkTransfer: vi.fn(), checkCrossChain: vi.fn(), checkScamAddress: vi.fn() }));
vi.mock('@/screens/wallet&asset/ConfirmationPasswordPopup.vue', () => ({ default: { template: '<div />' } }));

const computed = (TransferForm as unknown as {
  computed: Record<string, (this: Record<string, unknown>) => unknown>;
}).computed;
const owner = new Address(0, Buffer.alloc(32, 1));
const recipient = new Address(0, Buffer.alloc(32, 2));
const wallet = {
  address: 'primary', ethereumAddress: '', tonAddress: owner.toString({ bounceable: false }), walletEcosystem: WalletEcosystem.Substrate,
};

function form(syncedNetwork: string, syncedRecipient: string) {
  const context = {
    isTransfer: true, isTonNetwork: true, isTonTransfer: true, syncedNetwork, syncedRecipient, transactionAddress: wallet.address,
    accountsStore: { selectedWallet: wallet, accounts: [wallet] }, tonMemo: '',
  };
  const isSameAddress = computed.isSameAddress.call(context);
  const isValidRecipientAddress = computed.isValidRecipientAddress.call({ ...context, isSameAddress });
  return { ...context, isSameAddress, isValidRecipientAddress };
}

// Own-wallet recipients come from the network registry.
const tonNetwork = (name: string, chainId: string) =>
  ({ name, chainId, ecosystem: 'ton', disabled: false, active: true, assets: [], favorite: [], nodes: [] }) as unknown as NetworkJson;

describe('TON recipient review', () => {
  beforeEach(async () => {
    setActivePinia(createPinia());
    const { useNetworksStore } = await import('@/stores/networks');
    useNetworksStore().allNetworks = [tonNetwork('TON Mainnet', '-239'), tonNetwork('TON Testnet', '-3')];
  });

  const testnetAddress = recipient.toString({ testOnly: true, bounceable: false });
  it('keeps the primary account and the reviewed TON sender together', () => {
    const context = form('TON Testnet', testnetAddress);
    expect(context.isValidRecipientAddress).toBe(true);
    expect(computed.isValidAddressByNetwork.call(context)).toBe(true);
    expect(computed.tx.call(context)).toMatchObject({
      networkKey: 'TON Testnet', from: wallet.address, tonSender: wallet.tonAddress, to: testnetAddress,
    });
  });

  it.each(['', 'invalid', testnetAddress, owner.toRawString(), owner.toString({ bounceable: true }),
    `ton://transfer/${recipient.toString()}?text=104729`])(
    'rejects empty, malformed, test-only and self addresses, and links whose memo would be lost, on mainnet (%s)', (address) => {
      expect(form('TON Mainnet', address).isValidRecipientAddress).toBe(false);
    }
  );

  it('selects a real TON address for both universal and dedicated recipients', () => {
    const dedicated = { address: recipient.toString(), ethereumAddress: '', walletEcosystem: WalletEcosystem.Ton };
    expect(getOwnWalletRecipient([wallet], wallet.address, 'TON Mainnet')).toBe(wallet.tonAddress);
    expect(getTransferWalletRecipient(dedicated, 'TON Testnet')).toBe(testnetAddress);
    expect(getTransferWalletRecipient({ ...wallet, tonAddress: undefined }, 'TON Mainnet')).toBe('');
    expect(form('TON Testnet', owner.toString({ testOnly: true })).isSameAddress).toBe(true);
  });
});
