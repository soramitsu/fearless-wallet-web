import { base58Encode, encodeAddress } from '@polkadot/util-crypto';
import { Address } from '@ton/core';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import { EVM_ADDRESS, SUBSTRATE_ADDRESS, TON_ADDRESS } from '../fixtures/legacy-305/generate';
import type { NetworkJson } from '@extension-base/types';
import type { SelectedWallet } from '@/stores/accounts/types';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { receiveAddressForNetwork } from '@/helpers/receiveAddress';
import { WalletEcosystem } from '@/interfaces';
import { encodeIrohaI105Address } from '@/util/iroha';
import { buildUniversalWalletKeyringMeta, validateUniversalWalletKeyringMeta } from '@/util/universalWalletKeyringMeta';

vi.mock('@/extension/messaging', () => ({ getHistory: vi.fn(), toggleFavoriteNetwork: vi.fn() }));
vi.mock('@/extension/messaging/price', () => ({ getFiats: vi.fn() }));

const wallet = {
  address: SUBSTRATE_ADDRESS, ethereumAddress: '', walletEcosystem: WalletEcosystem.Substrate,
  name: 'Main', isSubstrate: true, isTon: false, hasEthereum: false,
} satisfies SelectedWallet;
const solana = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const mainnetBtc = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const testnetBtc = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const network = (ecosystem: NetworkJson['ecosystem'], chainId = 'chain') =>
  ({ ecosystem, chainId, name: 'Registry chain', addressPrefix: 2 }) as NetworkJson;
const accountWith = (ecosystem: WalletEcosystem, address: string, chainId?: string) => {
  const universalWallet = buildUniversalWalletKeyringMeta({ address: wallet.address, meta: wallet });
  universalWallet.publicAccounts.push({ accountId: ecosystem, ecosystem, address, chainId, isDefault: true });
  return { ...wallet, universalWallet };
};

describe('the receiving address for a network', () => {
  it('encodes the wallet’s public key with the chain’s SS58 prefix', () => {
    expect(receiveAddressForNetwork(wallet, undefined, network('substrate'))).toBe(encodeAddress(SUBSTRATE_ADDRESS, 2));
    expect(receiveAddressForNetwork({ ...wallet, address: 'incorrect' }, undefined, network('substrate'))).toBe('');
  });

  it('withholds a conflicting Substrate member but allows the selected key with another SS58 prefix', () => {
    const target = network('substrate', 'kusama');
    const account = accountWith(WalletEcosystem.Substrate, encodeAddress(new Uint8Array(32).fill(42), 2), 'kusama');
    expect(validateUniversalWalletKeyringMeta(account.universalWallet)).toEqual([]);
    expect(receiveAddressForNetwork(wallet, account, target)).toBe('');

    const member = account.universalWallet.publicAccounts.find(({ chainId }) => chainId === 'kusama')!;
    member.address = encodeAddress(wallet.address, 0);
    expect(receiveAddressForNetwork(wallet, account, target)).toBe(encodeAddress(wallet.address, 2));
  });

  it('resolves EVM networks by registry ecosystem and supports standalone and universal accounts', () => {
    expect(receiveAddressForNetwork(wallet, accountWith(WalletEcosystem.Evm, EVM_ADDRESS), network('ethereumBased'))).toBe(EVM_ADDRESS);
    const evm = { ...wallet, address: EVM_ADDRESS, walletEcosystem: WalletEcosystem.Evm };
    expect(receiveAddressForNetwork(evm, undefined, network('ethereum'))).toBe(EVM_ADDRESS);
    expect(receiveAddressForNetwork(evm, undefined, network('substrate'))).toBe('');
  });

  it('uses a Solana account and rejects an incompatible wallet or stale field', () => {
    expect(receiveAddressForNetwork(wallet, accountWith(WalletEcosystem.Solana, solana), network('solana'))).toBe(solana);
    expect(receiveAddressForNetwork({ ...wallet, solanaAddress: SUBSTRATE_ADDRESS }, undefined, network('solana'))).toBe('');
    expect(receiveAddressForNetwork(wallet, undefined, network('ethereum'))).toBe('');
  });

  const defaults = { ...wallet, ethereumAddress: EVM_ADDRESS, hasEthereum: true, solanaAddress: solana, tonAddress: TON_ADDRESS };
  const devnetSolana = base58Encode(new Uint8Array(32).fill(42));
  const testnetTon = Address.parseRaw(`0:${'12'.repeat(32)}`).toString({ testOnly: true, bounceable: false });
  it.each([
    [WalletEcosystem.Evm, 'eip155:8453', network('ethereumBased', '8453'), `0x${'12'.repeat(20)}`],
    [WalletEcosystem.Solana, 'solana:devnet', network('solana', 'solana:devnet'), devnetSolana],
    [WalletEcosystem.Ton, 'ton:testnet', network('ton', '-3'), testnetTon],
    [WalletEcosystem.Ton, 'ton:testnet', network('ton', 'ton:testnet'), testnetTon],
  ] as const)('withholds a conflicting %s member on %s when the wallet tracks a different address (#%#)', (ecosystem, chainId, target, address) => {
    const universalWallet = buildUniversalWalletKeyringMeta({ address: defaults.address, meta: defaults });
    universalWallet.publicAccounts.push({ accountId: 'custom', ecosystem, chainId, address, isDefault: false });
    expect(validateUniversalWalletKeyringMeta(universalWallet)).toEqual([]);
    expect(receiveAddressForNetwork(defaults, { ...defaults, universalWallet }, target)).toBe('');
  });

  it.each(['56', 'eip155:56', '056', '0x38'])('recognizes the same EVM chain as %s', (id) => {
    const account = accountWith(WalletEcosystem.Evm, EVM_ADDRESS, 'eip155:56');
    expect(receiveAddressForNetwork(wallet, account, network('ethereum', id))).toBe(EVM_ADDRESS);
    expect(receiveAddressForNetwork({ ...wallet, ethereumAddress: `0x${'12'.repeat(20)}` }, account, network('ethereum', id))).toBe('');
  });

  it('resolves the unique chain default regardless of descriptor order and rejects ambiguity', () => {
    const account = accountWith(WalletEcosystem.Evm, EVM_ADDRESS, 'eip155:1');
    const members = account.universalWallet.publicAccounts;
    const custom = {
      accountId: 'extra', ecosystem: WalletEcosystem.Evm, chainId: '1', address: `0x${'12'.repeat(20)}`, isDefault: false,
    };
    members.unshift(custom);
    expect(receiveAddressForNetwork(wallet, account, network('ethereum', '1'))).toBe(EVM_ADDRESS);
    members.reverse();
    expect(receiveAddressForNetwork(wallet, account, network('ethereum', '1'))).toBe(EVM_ADDRESS);
    custom.isDefault = true;
    expect(receiveAddressForNetwork(wallet, account, network('ethereum', '1'))).toBe('');
  });

  it('does not substitute the default when a dedicated EVM address is invalid', () => {
    const account = accountWith(WalletEcosystem.Evm, 'invalid', 'eip155:8453');
    expect(receiveAddressForNetwork(defaults, account, network('ethereumBased', '8453'))).toBe('');
  });

  it('requires a Bitcoin address for the selected network', () => {
    const bitcoin = { ...wallet, bitcoinAddress: mainnetBtc };
    expect(receiveAddressForNetwork(bitcoin, undefined, network('bitcoin', 'bitcoin:mainnet'))).toBe(mainnetBtc);
    expect(receiveAddressForNetwork(bitcoin, undefined, network('bitcoin', 'bitcoin:testnet'))).toBe('');
    const account = accountWith(WalletEcosystem.Bitcoin, testnetBtc, 'bitcoin:testnet');
    expect(receiveAddressForNetwork(bitcoin, account, network('bitcoin', 'bitcoin:testnet'))).toBe(testnetBtc);
  });

  it('prefers the dedicated Bitcoin member over an earlier unscoped address for the same network', () => {
    const account = accountWith(WalletEcosystem.Bitcoin, 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl');
    account.universalWallet.publicAccounts.push({
      accountId: 'bitcoin-testnet', ecosystem: WalletEcosystem.Bitcoin, address: testnetBtc, chainId: 'bitcoin:testnet', isDefault: false,
    });
    expect(receiveAddressForNetwork(wallet, account, network('bitcoin', 'bitcoin:testnet'))).toBe(testnetBtc);
    expect(receiveAddressForNetwork({ ...wallet, bitcoinTestnetAddress: 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl' },
      account, network('bitcoin', 'bitcoin:testnet'))).toBe('');
  });

  it('uses the TON member of a universal wallet and sets the test-only flag on testnet', () => {
    const account = accountWith(WalletEcosystem.Ton, TON_ADDRESS);
    expect(receiveAddressForNetwork(wallet, account, network('ton', '-239'))).toBe(TON_ADDRESS);
    const testnet = receiveAddressForNetwork(wallet, account, network('ton', '-3'));
    expect(Address.parseFriendly(testnet)).toMatchObject({ isTestOnly: true, isBounceable: false });
    expect(Address.parse(testnet).equals(Address.parse(TON_ADDRESS))).toBe(true);
    expect(receiveAddressForNetwork(wallet, accountWith(WalletEcosystem.Ton, testnet), network('ton', '-239'))).toBe('');
  });

  it('converts raw TON addresses only if the entire input parses', () => {
    const raw = Address.parse(TON_ADDRESS).toRawString();
    const receive = (address: string) => receiveAddressForNetwork(wallet, accountWith(WalletEcosystem.Ton, address), network('ton', '-239'));
    expect(receive(raw.toUpperCase())).toBe(TON_ADDRESS);
    expect(receive(`${raw}:extra`)).toBe('');
    expect(receive(`0extra:${raw.split(':')[1]}`)).toBe('');
    expect(receive(`256:${raw.split(':')[1]}`)).toBe('');
  });

  it('shows the live Taira address of an account that 4.2.13 saved in the format of data model 5', () => {
    const { publicKeyHex, i105 } = vectors.vectors[0].expected.iroha.taira;
    const saved = 'testQﾌｹﾛ3ﾁwMﾘJPTﾉyk5ﾗDﾅｴxｳW9RﾐdEDjZyﾇ3ｼﾘﾂLfbﾘijｺcxyヱr8Sc8ﾖnjujf4KGWM1';
    const taira = network('iroha', UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId);
    const account = accountWith(WalletEcosystem.Iroha, saved, taira.chainId);
    const member = account.universalWallet.publicAccounts.at(-1)!;

    // On its own the saved address names no key, so there is nothing to show.
    expect(receiveAddressForNetwork(wallet, account, taira)).toBe('');
    expect(receiveAddressForNetwork({ ...wallet, irohaAddress: saved, irohaPublicKeyHex: publicKeyHex }, undefined, taira)).toBe(i105);
    member.publicKeyHex = publicKeyHex;
    expect(receiveAddressForNetwork(wallet, account, taira)).toBe(i105);
    member.publicKeyHex = '11'.repeat(32);
    expect(receiveAddressForNetwork(wallet, account, taira)).toBe('');
  });

  it('uses the requested Iroha discriminant and rejects unrecognized chains', () => {
    const key = '01'.repeat(32);
    const nexus = network('iroha', UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainId);
    const taira = network('iroha', UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId);
    const tairaAddress = encodeIrohaI105Address(key, 'taira');
    const account = accountWith(WalletEcosystem.Iroha, tairaAddress, taira.chainId);
    expect(receiveAddressForNetwork(wallet, account, taira)).toBe(tairaAddress);
    expect(receiveAddressForNetwork(wallet, account, nexus)).toBe('');
    const invalid = accountWith(WalletEcosystem.Iroha, tairaAddress, nexus.chainId);
    expect(receiveAddressForNetwork({ ...wallet, irohaPublicKeyHex: key }, invalid, nexus)).toBe('');
    expect(receiveAddressForNetwork({ ...wallet, irohaPublicKeyHex: key }, account, nexus)).toBe(encodeIrohaI105Address(key, 'nexus'));
    expect(receiveAddressForNetwork({ ...wallet, irohaPublicKeyHex: key }, account, network('iroha', 'unrecognized'))).toBe('');
  });
});
