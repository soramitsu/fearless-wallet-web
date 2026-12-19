import { Address } from '@ton/core';
import { encodeAddress } from '@polkadot/util-crypto';
import { createPinia, setActivePinia } from 'pinia';
import type { NetworkJson } from '@extension-base/types';
import type { Wallet } from '@/stores';
import BaseApi from '@/util/BaseApi';
import {
  getOwnWalletRecipient,
  getTransactionAddress,
  getTransferWalletRecipient,
  isTransferWalletRecipient,
} from '@/helpers/transfers';

vi.mock('@/extension/messaging', () => ({
  getHistory: vi.fn(),
  toggleFavoriteNetwork: vi.fn(),
}));

vi.mock('@/extension/messaging/price', () => ({
  getFiats: vi.fn(),
}));

const SUBSTRATE_ADDRESS = encodeAddress(new Uint8Array(32).fill(1));
const EVM_ADDRESS = '0x0000000000000000000000000000000000000001';
const BITCOIN_MAINNET = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const BITCOIN_TESTNET = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const SOLANA_ADDRESS = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';

const wallet: Wallet = {
  address: SUBSTRATE_ADDRESS,
  bitcoinAddress: BITCOIN_MAINNET,
  bitcoinTestnetAddress: BITCOIN_TESTNET,
  ethereumAddress: EVM_ADDRESS,
  solanaAddress: SOLANA_ADDRESS,
};

const network = (name: string, chainId: string, ecosystem: string): NetworkJson =>
  ({
    active: true,
    addressPrefix: 42,
    assets: [],
    chain: name,
    chainId,
    currentProvider: ecosystem === 'solana' ? 'rpc' : 'indexer',
    customNodes: [],
    disabled: false,
    ecosystem,
    favorite: [],
    genesisHash: `0x${chainId}`,
    icon: name.toLowerCase(),
    key: name,
    name,
    nodes: [],
    providers: {},
    ss58Format: 42,
    types: { name, url: '' },
  }) as unknown as NetworkJson;

describe('transfer wallet recipient formatting', () => {
  beforeEach(async () => {
    setActivePinia(createPinia());
    const { useNetworksStore } = await import('@/stores/networks');

    useNetworksStore().allNetworks = [
      network('Bitcoin', 'bitcoin:mainnet', 'bitcoin'),
      network('Bitcoin Testnet', 'bitcoin:testnet', 'bitcoin'),
      network('Solana', 'solana:mainnet', 'solana'),
      network('TON Mainnet', '-239', 'ton'),
      network('Polygon', '137', 'ethereum'),
      network('Optimism', '10', 'ethereum'),
      network('Kaia Mainnet', '8217', 'ethereum'),
      network('Ethereum', '1', 'ethereum'),
      network('Polkadot', 'dot', 'substrate'),
    ];
  });

  it('matches the registry for EVM networks beyond the built-in routes', () => {
    const network = 'Kaia Mainnet';
    const ethereumAddress = '0x52908400098527886E0F7030069857D2E4169EE7';
    const sender = { ...wallet, ethereumAddress };
    expect(getTransactionAddress(sender, network)).toBe(ethereumAddress);
    expect(getTransferWalletRecipient(sender, network)).toBe(ethereumAddress);
    expect(BaseApi.validateAddress(ethereumAddress, network)).toBe(true);
    expect(BaseApi.validateAddressByNetwork(ethereumAddress, network)).toBe(true);
    expect(BaseApi.validateAddress(encodeAddress(new Uint8Array(32)), network)).toBe(false);
    expect(BaseApi.isSameAddress(sender, ethereumAddress.toLowerCase(), network)).toBe(true);
  });

  it('skips missing, mismatched and conflicting receiving addresses', () => {
    const sender = { ...wallet, address: encodeAddress(new Uint8Array(32)) };
    expect(getTransferWalletRecipient({ ...sender, solanaAddress: undefined }, 'Solana')).toBe('');
    expect(getTransferWalletRecipient({ ...sender, bitcoinAddress: BITCOIN_TESTNET }, 'Bitcoin')).toBe('');
    expect(getTransferWalletRecipient(sender, 'Unknown')).toBe('');
    const conflict = { ...sender, universalWallet: { publicAccounts: [
      { ecosystem: 'evm', chainId: 'eip155:1', address: '0x' + '2'.repeat(40) },
    ] } } as unknown as Wallet;
    expect(getTransferWalletRecipient(conflict, 'Ethereum')).toBe('');
    expect(isTransferWalletRecipient(conflict, sender.ethereumAddress, 'Ethereum')).toBe(false);
  });

  it('selects the dedicated TON account of a universal wallet and recognizes raw aliases', () => {
    const ton = Address.parseRaw('0:' + 'cd'.repeat(32));
    const universal = { ...wallet, tonAddress: ton.toString({ bounceable: false }) };
    expect(getOwnWalletRecipient([universal], wallet.address, 'TON Mainnet')).toBe(universal.tonAddress);
    expect(isTransferWalletRecipient(universal, ton.toRawString(), 'TON Mainnet')).toBe(true);
    expect(getTransferWalletRecipient({ ...universal, tonAddress: ton.toString({ testOnly: true }) }, 'TON Mainnet')).toBe('');
  });

  it('ignores malformed wallet metadata and respects mobile chain limits', () => {
    for (const publicAccounts of [[null], {}]) {
      const malformed = { ...wallet, universalWallet: { publicAccounts } } as unknown as Wallet;
      expect(getTransferWalletRecipient(malformed, 'Ethereum')).toBe('');
    }
    const mobile = { ...wallet, isMobile: true, chains: ['dot'] };
    expect(getTransferWalletRecipient(mobile, 'Ethereum')).toBe('');
    expect(getTransferWalletRecipient(mobile, 'Polkadot')).toBe(SUBSTRATE_ADDRESS);
  });

  it('matches a mobile EVM network by its entire ID', () => {
    const mobile = { ...wallet, isMobile: true, chains: ['1'] };
    expect(getTransferWalletRecipient(mobile, 'Ethereum')).toBe(EVM_ADDRESS);
    expect(getTransferWalletRecipient(mobile, 'Polygon')).toBe('');
    expect(getTransferWalletRecipient(mobile, 'Optimism')).toBe('');
    expect(getTransferWalletRecipient(mobile, 'Kaia Mainnet')).toBe('');
  });

  it('uses BIP84 receive addresses when selecting a wallet recipient on Bitcoin networks', () => {
    expect(getTransferWalletRecipient(wallet, 'Bitcoin')).toBe(BITCOIN_MAINNET);
    expect(getTransferWalletRecipient(wallet, 'Bitcoin Testnet')).toBe(BITCOIN_TESTNET);

    expect(isTransferWalletRecipient(wallet, BITCOIN_MAINNET, 'Bitcoin')).toBe(true);
    expect(isTransferWalletRecipient(wallet, BITCOIN_TESTNET, 'Bitcoin')).toBe(false);
    expect(isTransferWalletRecipient(wallet, BITCOIN_TESTNET, 'Bitcoin Testnet')).toBe(true);
    expect(isTransferWalletRecipient(wallet, BITCOIN_MAINNET, 'Bitcoin Testnet')).toBe(false);
  });

  it('uses the Solana public key when selecting a wallet recipient on Solana networks', () => {
    expect(getTransferWalletRecipient(wallet, 'Solana')).toBe(SOLANA_ADDRESS);
    expect(isTransferWalletRecipient(wallet, SOLANA_ADDRESS, 'Solana')).toBe(true);
    expect(isTransferWalletRecipient(wallet, SUBSTRATE_ADDRESS, 'Solana')).toBe(false);
  });

  it('recognizes the sender across valid EVM checksum, SegWit case and SS58 prefix variants', () => {
    const ethereumAddress = '0x52908400098527886E0F7030069857D2E4169EE7';
    const address = encodeAddress(new Uint8Array(32).fill(2));
    const sender = { ...wallet, ethereumAddress, address };
    for (const [name, recipient] of [
      ['Ethereum', ethereumAddress.toLowerCase()],
      ['Bitcoin', BITCOIN_MAINNET.toUpperCase()],
      ['Polkadot', encodeAddress(address, 0)],
    ]) {
      expect(BaseApi.validateAddress(recipient, name), name).toBe(true);
      expect(BaseApi.isSameAddress(sender, recipient, name), name).toBe(true);
      expect(isTransferWalletRecipient(sender, recipient, name), name).toBe(true);
    }
  });

  it('does not fold case for Base58 or select an account with a missing address', () => {
    const bitcoinAddress = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
    expect(BaseApi.isSameAddress({ ...wallet, bitcoinAddress }, bitcoinAddress.toLowerCase(), 'Bitcoin')).toBe(false);
    expect(BaseApi.isSameAddress(wallet, SOLANA_ADDRESS.toLowerCase(), 'Solana')).toBe(false);
    expect(isTransferWalletRecipient({ ...wallet, ethereumAddress: '' }, '', 'Ethereum')).toBe(false);
  });

  it('keeps transaction source addressing on the stored account key for non-EVM transfer plumbing', () => {
    expect(getTransactionAddress(wallet, 'Bitcoin')).toBe(SUBSTRATE_ADDRESS);
    expect(getTransactionAddress(wallet, 'Bitcoin Testnet')).toBe(SUBSTRATE_ADDRESS);
    expect(getTransactionAddress(wallet, 'Solana')).toBe(SUBSTRATE_ADDRESS);
  });
});
