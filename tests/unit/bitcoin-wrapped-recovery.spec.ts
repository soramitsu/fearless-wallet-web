import { flushPromises, mount } from '@vue/test-utils';
import * as bitcoin from 'bitcoinjs-lib';

import BitcoinRecovery from '@/screens/wallet&asset/asset/BitcoinRecovery.vue';
import { isBip49Path, isBitcoinScanAddress } from '@/util/bitcoin';
import { deriveBitcoinReceiveAddress, getBitcoinReceivePath } from '@/util/bitcoinKeyring';
import { includesWrappedBitcoin, setBitcoinRecovery } from '@/util/bitcoinRecovery';
import { buildBitcoinP2wpkhTransaction, estimateBitcoinTransactionVSize } from '@/util/bitcoinTransaction';

const { get, set, refresh } = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), refresh: vi.fn() }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get, set } }));
vi.mock('@/extension/messaging/balance', () => ({ fetchBalance: refresh }));

// https://bips.dev/49/#test-vectors
const mnemonicOrSeed = 'abandon '.repeat(11) + 'about';
const network = 'testnet' as const;
const derivationPath = getBitcoinReceivePath(network, 0, 0, 49);
const address = '2Mww8dCYPUpKHofjgcXcBCEGmniw9CoaiD2';
const primary = deriveBitcoinReceiveAddress({ mnemonicOrSeed, network });
const mainnet = deriveBitcoinReceiveAddress({ mnemonicOrSeed });
const input = { txid: '33'.repeat(32), vout: 0, address, derivationPath, value: 15_000 };
const payment = { mnemonicOrSeed, network, feeSat: 300, outputs: [{ address: primary, value: 14_700 }] };

describe('wrapped SegWit recovery', () => {
  beforeEach(() => {
    const settings: Record<string, unknown> = {};
    get.mockReset().mockImplementation(async () => settings);
    set.mockReset().mockImplementation(async (value: object) => Object.assign(settings, value));
    refresh.mockReset().mockResolvedValue([{ bitcoinRecoveryIncluded: true }]);
  });

  it('matches the BIP49 testnet address and refuses the wrong network, account or branch', () => {
    expect(derivationPath).toBe("m/49'/1'/0'/0/0");
    expect(deriveBitcoinReceiveAddress({ mnemonicOrSeed, network, path: derivationPath })).toBe(address);
    expect(isBitcoinScanAddress(address, network)).toBe(true);
    expect(isBitcoinScanAddress(address.toLowerCase(), network)).toBe(false);
    expect(isBitcoinScanAddress(address, 'mainnet')).toBe(false);
    expect(() => deriveBitcoinReceiveAddress({ mnemonicOrSeed, path: derivationPath })).toThrow();
    for (const path of ["m/49'/1'/1'/0/0", "m/49'/1'/0'/2/1", "m/49'/1'/0'/0/2147483648"]) {
      expect(isBip49Path(path, network)).toBe(false);
    }
  });

  it('checks the actual redeem script and prices each wrapped input separately', () => {
    const scriptPubKey = Buffer.from(bitcoin.address.toOutputScript(address, bitcoin.networks.testnet)).toString('hex');
    const result = buildBitcoinP2wpkhTransaction({ ...payment, inputs: [{ ...input, scriptPubKey }] });
    const tx = bitcoin.Transaction.fromHex(result.txHex);
    expect(tx.getId()).toBe(result.txid);
    expect(tx.virtualSize()).toBe(result.vsize);
    expect(Buffer.from(tx.ins[0].script).toString('hex')).toMatch(/^160014[0-9a-f]{40}$/u);
    expect(estimateBitcoinTransactionVSize([input, { ...input, derivationPath: undefined }], ['p2wpkh']))
      .toBe(estimateBitcoinTransactionVSize(2, ['p2wpkh']) + 23);
    expect(() => buildBitcoinP2wpkhTransaction({ ...payment, inputs: [{ ...input, scriptPubKey: '00' }] }))
      .toThrow('utxo_script_mismatch');
    for (const invalid of [primary, address.toLowerCase(), undefined]) {
      expect(() => buildBitcoinP2wpkhTransaction({ ...payment, inputs: [{ ...input, address: invalid }] }))
        .toThrow('utxo_address_mismatch');
    }
  });

  it('scopes explicit permission to one wallet and network and defaults to native on read failure', async () => {
    expect(await includesWrappedBitcoin(primary)).toBe(false);
    await setBitcoinRecovery(primary, true);
    expect(await includesWrappedBitcoin(primary.toUpperCase())).toBe(true);
    expect(await includesWrappedBitcoin(mainnet)).toBe(false);
    expect(await includesWrappedBitcoin(deriveBitcoinReceiveAddress({ mnemonicOrSeed, network, passphrase: 'alternate' }))).toBe(false);
    expect(JSON.stringify(set.mock.calls)).not.toContain(primary);
    get.mockRejectedValueOnce(new Error('unavailable'));
    expect(await includesWrappedBitcoin(primary)).toBe(false);
    await setBitcoinRecovery(primary, false);
    expect(await includesWrappedBitcoin(primary)).toBe(false);
  });

  it('refreshes only after persisting a choice and rolls back an unsuccessful change', async () => {
    const wrapper = mount(BitcoinRecovery, {
      props: { address: primary, account: 'account1', network: 'Bitcoin Testnet' }, global: { mocks: { $t: (key: string) => key } },
    });
    await flushPromises();
    const checkbox = wrapper.get('input');
    expect(checkbox.element.checked).toBe(false);
    await checkbox.setValue(true);
    await flushPromises();
    expect(await includesWrappedBitcoin(primary)).toBe(true);
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining({
      address: 'account1', networks: ['Bitcoin Testnet'], bitcoinRecoveryScan: true,
    }));
    set.mockRejectedValueOnce(new Error('unavailable'));
    await checkbox.setValue(false);
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).toContain('bitcoinRecoveryError');
    expect(checkbox.element.checked).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    await checkbox.setValue(false);
    await flushPromises();
    expect(await includesWrappedBitcoin(primary)).toBe(false);
    expect(wrapper.emitted('changed')).toHaveLength(2);
    wrapper.unmount();
  });
});
