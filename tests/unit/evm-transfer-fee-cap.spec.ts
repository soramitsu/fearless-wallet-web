import { SigningKey, Transaction, VoidSigner, Wallet, parseUnits, type TransactionLike } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEVMTransfer, maximumEvmNetworkFee } from '@extension-base/api/evm/transfer';
import type State from '@extension-base/background/handlers/State';

const fixture = vi.hoisted(() => ({ state: {} }));
vi.mock('@extension-base/background/handlers', () => ({ state: fixture.state }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
// No EVM send of these tests is in doubt: an empty journal, and records are not kept.
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) } }));

// Unfunded public key; the provider is a stub and nothing reaches a network.
const sender = new Wallet('0x' + '11'.repeat(32));
const recipient = '0x' + '22'.repeat(20);
const gwei = (value: string) => parseUnits(value, 'gwei');
let state: State;
let rpcSend: ReturnType<typeof vi.fn>;

// The node quotes and then sends at `feeData`. `legacy` is a network without EIP-1559 fees.
function node(feeData: { maxFeePerGas: bigint | null; maxPriorityFeePerGas: bigint | null; gasPrice: bigint | null }, legacy = false) {
  // The node takes the transaction: eth_sendRawTransaction answers with its hash.
  rpcSend = vi.fn(async (_method: string, [signed]: string[]) => Transaction.from(signed).hash);
  const provider = {
    send: rpcSend,
    estimateGas: async () => 21000n,
    getBlock: async () => ({ baseFeePerGas: legacy ? null : gwei('4') }),
    getFeeData: async () => feeData,
  };
  Object.assign(provider, { provider });
  state = {
    keyringService: { isResetting: false, walletResetRevision: 0 },
    balanceService: { evmBalanceService: { fetchBalance: vi.fn() } },
    getEvmApi: () => ({ api: provider }),
  } as unknown as State;
  Object.assign(fixture.state, state);
  vi.spyOn(VoidSigner.prototype, 'populateTransaction').mockImplementation(async (tx) =>
    (legacy
      ? { ...tx, chainId: 1n, nonce: 7, type: 0, gasPrice: feeData.gasPrice, maxFeePerGas: null, maxPriorityFeePerGas: null }
      : { ...tx, chainId: 1n, nonce: 7, type: 2 }) as TransactionLike<string>
  );
}

const send = (approvedMaxFee: string) => {
  const callback = vi.fn();
  const acquireKey = vi.fn(() => sender.privateKey);
  const sending = makeEVMTransfer(
    {
      from: sender.address,
      to: recipient,
      networkKey: 'Ethereum',
      approvedChainId: 1n,
      amount: '0.01',
      acquireKey,
      balance: { isUtility: true, id: 'ETH' } as never,
      callback,
      approvedMaxFee,
    },
    state
  );

  return { sending, callback, acquireKey };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the reviewed EVM network fee is a ceiling', () => {
  it.each([
    { from: recipient },
    { chainId: 2n },
    { to: '0x' + '33'.repeat(20) },
    { to: null },
    { value: 2n },
    { data: '0x01' },
    { gasLimit: 20999n },
    { gasLimit: 0n },
    { accessList: [{ address: recipient, storageKeys: [] }] },
    { authorizationList: [] },
    { signature: { r: '0x01', s: '0x01', v: 27 } },
    { type: null },
    { type: 3 },
    { type: 4 },
    // This fails when ethers computes the unsigned digest, after the call and cap checks.
    { maxPriorityFeePerGas: gwei('11') },
  ])('refuses a populated call changed in place before acquiring a key, case %#', async changed => {
    node({ maxFeePerGas: gwei('10'), maxPriorityFeePerGas: gwei('1'), gasPrice: null });
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    vi.mocked(VoidSigner.prototype.populateTransaction).mockImplementationOnce(async tx =>
      Object.assign(tx, { type: 2, nonce: 7 }, changed) as TransactionLike<string>);
    const { sending, callback, acquireKey } = send('1');

    await sending;

    expect(VoidSigner.prototype.populateTransaction).toHaveBeenCalledOnce();
    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(rpcSend).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: false }));
  });

  it('binds the selected owner even when the populated call drops from', async () => {
    node({ maxFeePerGas: gwei('10'), maxPriorityFeePerGas: gwei('1'), gasPrice: null });
    vi.mocked(VoidSigner.prototype.populateTransaction).mockImplementationOnce(async tx =>
      ({ ...tx, from: undefined, type: 2, nonce: 7 }) as TransactionLike<string>);
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const callback = vi.fn();
    const acquireKey = vi.fn(() => sender.privateKey);

    await makeEVMTransfer({
      networkKey: 'Ethereum', from: recipient, to: sender.address, approvedChainId: 1n, amount: '0.01',
      acquireKey, balance: { isUtility: true, id: 'ETH' } as never, approvedMaxFee: '1', callback,
    }, state);
    expect(acquireKey).toHaveBeenCalledOnce();
    expect(sign).not.toHaveBeenCalled();
    expect(rpcSend).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: false }));
  });

  it.each([undefined, '', 'invalid', '-1'])('denies an invalid fee ceiling of %j before population or key access', async cap => {
    node({ maxFeePerGas: gwei('10'), maxPriorityFeePerGas: gwei('1'), gasPrice: null });
    const { sending, callback, acquireKey } = send(cap as string);

    await sending;

    expect(VoidSigner.prototype.populateTransaction).not.toHaveBeenCalled();
    expect(acquireKey).not.toHaveBeenCalled();
    expect(rpcSend).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: false }));
  });

  it('sends when the fee the node asks for now is within the reviewed fee', async () => {
    node({ maxFeePerGas: gwei('10'), maxPriorityFeePerGas: gwei('1'), gasPrice: null });
    // 21000 gas at 10 gwei.
    const { sending, callback, acquireKey } = send('0.00021');

    await sending;

    expect(acquireKey).toHaveBeenCalledOnce();
    expect(rpcSend).toHaveBeenCalledOnce();
    expect(rpcSend.mock.calls[0][0]).toBe('eth_sendRawTransaction');
    expect(Transaction.from(rpcSend.mock.calls[0][1][0]).maxFeePerGas).toBe(gwei('10'));
    expect(callback).toHaveBeenCalledWith({ status: true });
  });

  it('refuses before key acquisition when the node now asks for more than was reviewed', async () => {
    node({ maxFeePerGas: gwei('10'), maxPriorityFeePerGas: gwei('1'), gasPrice: null });
    const { sending, callback, acquireKey } = send('0.000209999');

    await sending;

    expect(acquireKey).not.toHaveBeenCalled();
    expect(rpcSend).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith({
      status: false,
      errors: [expect.objectContaining({ message: 'transfer_fee_changed' })],
    });
  });

  it('caps a legacy-fee network by its gas price', async () => {
    node({ maxFeePerGas: null, maxPriorityFeePerGas: null, gasPrice: gwei('5') }, true);

    const allowed = send('0.000105');
    await allowed.sending;
    expect(allowed.acquireKey).toHaveBeenCalledOnce();
    expect(rpcSend).toHaveBeenCalledOnce();

    node({ maxFeePerGas: null, maxPriorityFeePerGas: null, gasPrice: gwei('5') }, true);
    const { sending, callback, acquireKey } = send('0.0001');
    await sending;
    expect(acquireKey).not.toHaveBeenCalled();
    expect(rpcSend).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ status: false }));
  });

  it('prices the most a transaction can pay', () => {
    expect(maximumEvmNetworkFee({ gasLimit: 21000n, gasPrice: null, maxFeePerGas: gwei('3') })).toBe(gwei('63000'));
    expect(maximumEvmNetworkFee({ gasLimit: 21000n, gasPrice: gwei('2'), maxFeePerGas: null })).toBe(gwei('42000'));
    expect(() => maximumEvmNetworkFee({ gasLimit: 0n, gasPrice: gwei('2'), maxFeePerGas: null })).toThrow('transfer_fee_unavailable');
    expect(() => maximumEvmNetworkFee({ gasLimit: 21000n, gasPrice: null, maxFeePerGas: null })).toThrow('transfer_fee_unavailable');
  });
});
