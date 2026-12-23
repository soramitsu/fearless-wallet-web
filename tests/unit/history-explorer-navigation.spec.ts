import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import productionRegistry from '../../remote-config/production/chains/v13/chains.json';
import tiResponses from '../fixtures/ton/ti-responses-20261011.json';
import type { NetworkJson } from '@extension-base/types';
import { WalletEcosystem } from '@/interfaces';
import { getFormattedHistory } from '@/helpers/history';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/extension/messaging', () => ({ getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));

const tx = '11'.repeat(32);
const block = '22'.repeat(32);
const registry = (name: string) =>
  structuredClone((productionRegistry as unknown as NetworkJson[]).find((entry) => entry.name === name)!);
const bitcoin = (explorers: unknown[]) => ({
  name: 'Bitcoin', chainId: 'bitcoin:mainnet', ecosystem: 'bitcoin', assets: [],
  externalApi: { history: { type: 'bitcoin' }, explorers },
} as unknown as NetworkJson);
const btcExplorer = { type: 'blockstream', types: ['tx'], url: 'https://blockstream.info/{type}/{value}' };

function render(network: NetworkJson, row: Record<string, unknown>) {
  useNetworksStore().allNetworks = [network];
  const historyElement = {
    address: 'wallet', timestamp: '1710000000', success: true,
    transfer: { from: 'other', to: 'wallet', amount: '100', fee: null }, ...row,
  };
  return mount(HistoryDetailsForm, {
    props: { assetId: 'asset', historyElement },
    global: {
      mocks: { $n: String, $t: (key: string) => key, $route: { params: { selectedNetwork: network.name } } },
      stubs: {
        AboveForm: { template: '<div><slot /></div>' },
        Scroll: { template: '<div><slot /></div>' },
        FButton: { props: ['text'], template: '<button>{{ text }}</button>' },
        Icon: true, Identicon: true, Tooltip: true,
      },
    },
  });
}

describe('history transaction explorer navigation', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    const wallet = useAccountsStore().selectedWallet;
    Object.assign(wallet, {
      address: 'wallet', walletEcosystem: WalletEcosystem.Substrate, hasEthereum: true, bitcoinAddress: 'bc1wallet',
    });
    vi.spyOn(window, 'open').mockImplementation(() => null);
  });
  afterEach(() => vi.restoreAllMocks());

  it('opens the nested SubQuery extrinsic hash instead of a blank path or block', async () => {
    const details = render(registry('Polkadot AssetHub'), {
      transfer: undefined, blockHash: '0x' + block, extrinsic: { method: 'bond', hash: '0x' + tx },
    });
    expect(details.get('button').text()).toBe('accounts.subscan');
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toBe('https://assethub-polkadot.subscan.io/extrinsic/0x' + tx);
    details.unmount();
  });

  it('retains the GiantSquid transaction hash without inventing a zero fee', async () => {
    const page = getFormattedHistory([{
      id: 'account-transfer', direction: 'From',
      transfer: {
        id: 'transfer', extrinsicHash: '0x' + tx, blockNumber: 5, timestamp: '2026-01-01T00:00:00Z',
        from: { id: 'wallet' }, to: { id: 'other' }, amount: '100', success: true,
      },
    }], 'giantsquid');
    const details = render(registry('Khala'), page.nodes[0]);
    expect(details.find('[data-testid="feeLabel"]').exists()).toBe(false);
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toBe('https://khala.subscan.io/extrinsic/0x' + tx);
    details.unmount();
  });

  it('keeps the transaction hash stored in blockHash by legacy EVM history adapters', async () => {
    const details = render(registry('Ethereum'), { blockHash: '0x' + tx });
    expect(details.get('button').text()).toBe('ux.openExplorer');
    expect(details.text()).not.toContain('historyDetails.blockHash');
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toBe('https://www.okx.com/web3/explorer/eth/tx/0x' + tx + '?channelID=flessw');
    details.unmount();
  });

  it('prefers an explicit transaction ID over a distinct EVM block hash', async () => {
    const details = render(registry('Ethereum'), { extrinsicHash: '0x' + tx, blockHash: '0x' + block });
    expect(details.text()).toContain('historyDetails.blockHash');
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toContain('/tx/0x' + tx);
    details.unmount();
  });

  it.each([true, null])('uses a universal wallet transaction ID for Bitcoin with success %s', async (success) => {
    const details = render(bitcoin([btcExplorer]), { success, extrinsicHash: tx, blockHash: success ? block : undefined });
    expect(useNetworksStore().networks).toHaveLength(0);
    if (success === null) expect(details.text()).toContain('assets.transactionUnconfirmed');
    expect(details.get('button').text()).toBe('ux.openExplorer');
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toBe('https://blockstream.info/tx/' + tx);
    details.unmount();
  });

  it('uses the first supported transaction explorer and never an account-only template', async () => {
    const details = render(bitcoin([
      { ...btcExplorer, types: ['account'] },
      { ...btcExplorer, url: 'https://invalid.example/tx/' },
      { ...btcExplorer, url: 'http://invalid.example/tx/{value}' },
      { ...btcExplorer, url: 'https://blockstream.info/tx/{value}' },
    ]), { extrinsicHash: tx });
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toBe('https://blockstream.info/tx/' + tx);
    details.unmount();
  });

  it('offers no transaction link for a Bitcoin block without a transaction ID', () => {
    const details = render(bitcoin([btcExplorer]), { blockHash: block });
    expect(details.find('button').exists()).toBe(false);
    expect(details.text()).toContain('historyDetails.blockHash');
    details.unmount();
  });

  it('remains readable if the registry removes the selected network', async () => {
    const details = render(registry('Polkadot'), { extrinsicHash: '0x' + tx });
    useNetworksStore().allNetworks = [];
    await details.vm.$nextTick();
    expect(details.find('button').exists()).toBe(false);
    expect(details.get('[data-testid="amountValue"]').text()).toBe('—');
    details.unmount();
  });

  it.each([
    ['TON Mainnet', tx, 'https://tonviewer.com/transaction/' + tx],
    ['TON Testnet', tiResponses.deployed.txsPage1.body.txs[1].txId,
      'https://testnet.tonviewer.com/transaction/6259a742b5b9550e3e2205e3fbeebe8806df2e48a5517fa9593f1bbc411244e8'],
  ])('opens a %s transaction on its own network', async (name, eventId, url) => {
    useAccountsStore().selectedWallet.isTon = true;
    const details = render(registry(name), { eventId, method: 'transfer', amount: '10', isOutEvent: false });
    expect(details.get('button').text()).toBe('accounts.tonviewer');
    await details.get('button').trigger('click');
    expect(vi.mocked(window.open).mock.calls[0][0]).toBe(url);
    details.unmount();
  });
});
