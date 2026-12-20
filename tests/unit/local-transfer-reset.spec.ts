import { SigningKey, Transaction, VoidSigner, Wallet, type TransactionLike } from 'ethers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BitcoinEsploraClient } from '@extension-base/services/bitcoin-indexer-service';
import { SOLANA_GENESIS_HASHES, SolanaRpcClient } from '@extension-base/services/solana-rpc-service';
import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { makeEVMTransfer } from '@extension-base/api/evm/transfer';
import { signAndSendExtrinsic } from '@extension-base/api/substrate/shared/signAndSendExtrinsic';
import type State from '@extension-base/background/handlers/State';
import { CrossChainSendLedger } from '@/cross-chain/sendLedger';

const fixture = vi.hoisted(() => ({ state: {} }));
vi.mock('@extension-base/background/handlers', () => ({ state: fixture.state }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
// No EVM send of these tests is in doubt: an empty journal, and records are not kept.
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) } }));

// No earlier Substrate send of the fixture account is in doubt.
const noSendsInDoubt = () => new CrossChainSendLedger({ load: async () => undefined, save: async () => undefined });

// Polkadot's genesis, which the fixture nodes report.
const CHAIN_ID = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const genesisHash = { toHex: () => `0x${CHAIN_ID}` };

let state: State;
const reset = () => Object.assign(state.keyringService, { isResetting: false, walletResetRevision: 1 });
beforeEach(() => {
  vi.useFakeTimers();
  state = { keyringService: { isResetting: false, walletResetRevision: 0, getPair: vi.fn(() => ({})) },
    balanceService: { evmBalanceService: { fetchBalance: vi.fn() } } } as unknown as State;
  Object.assign(fixture.state, state);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('local transfer reset ownership', () => {
  it('checks the absolute session deadline and preserves external signing without a local password', () => {
    Object.assign(state.keyringService, { keyringIsLocked: false, walletAuthenticationRevision: 0 });
    const guard = captureWalletResetGuard(state);
    expect(() => guard()).not.toThrow();
    Object.defineProperty(state.keyringService, 'keyringIsLocked', { configurable: true, get: () => {
      Object.assign(state.keyringService, { walletAuthenticationRevision: 1 });
      return true;
    } });
    expect(() => guard()).toThrow('Wallet changed during transfer');
  });

  it.each(['locked', 're-unlocked', 'password changed'])('does not acquire a key if the wallet is %s during nonce population', async boundary => {
    Object.assign(state.keyringService, { keyringIsLocked: false, walletAuthenticationRevision: 0 });
    const sender = new Wallet('0x' + '11'.repeat(32));
    const send = vi.fn();
    const provider = { send,
      estimateGas: async () => 21000n, getBlock: async () => ({ baseFeePerGas: 0n }),
      getFeeData: async () => ({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gasPrice: 1n }),
    };
    Object.assign(provider, { provider });
    Object.assign(state, { getEvmApi: () => ({ api: provider }) });
    Object.assign(fixture.state, state);
    let resolve!: (value: TransactionLike<string>) => void;
    let populated: TransactionLike<string>;
    const populate = vi.spyOn(VoidSigner.prototype, 'populateTransaction').mockImplementation(tx => {
      populated = { ...tx, chainId: 1n, nonce: 7, type: 2 } as TransactionLike<string>;
      return new Promise(done => { resolve = done; });
    });
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const acquireKey = vi.fn(() => sender.privateKey);
    const sending = makeEVMTransfer({ from: sender.address, to: '0x' + '22'.repeat(20), networkKey: 'Ethereum', approvedChainId: 1n,
      amount: '1', acquireKey, approvedMaxFee: '1', balance: { isUtility: true, id: 'ETH' } as never }, state);
    await vi.waitFor(() => expect(populate).toHaveBeenCalledOnce());
    expect(acquireKey).not.toHaveBeenCalled();
    Object.assign(state.keyringService, {
      keyringIsLocked: boundary === 'locked', walletAuthenticationRevision: boundary === 're-unlocked' ? 2 : 1,
    });
    resolve(populated!);
    await expect(sending).rejects.toThrow('Wallet changed during transfer');
    expect(acquireKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['bitcoin', 'solana'])('does not retry %s broadcast against another endpoint after reset', async kind => {
    const assertCurrent = captureWalletResetGuard(state);
    const fetchFn = vi.fn(async () => { reset(); return new Response('Public unavailable endpoint', { status: 503 }); });
    const operation = kind === 'bitcoin'
      ? new BitcoinEsploraClient({ fetchFn }).broadcastTransaction('0102', '11'.repeat(32), assertCurrent)
      : new SolanaRpcClient({ fetchFn }).sendRawTransaction(Buffer.from([
        1, ...new Uint8Array(64).fill(7), ...[1, 0, 1, 2], ...new Uint8Array(32).fill(1),
        ...new Uint8Array(32), ...new Uint8Array(32).fill(9), ...[1, 1, 1, 0, 0],
      ]).toString('base64'), {}, assertCurrent);
    await expect(operation).rejects.toThrow('Wallet changed during transfer');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('stops before posting a Solana transaction if reset occurs during cluster verification', async () => {
    const assertCurrent = captureWalletResetGuard(state);
    const requests: string[] = [];
    const fetchFn = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const { id, method } = JSON.parse(String(init?.body));
      requests.push(method);
      if (method === 'getGenesisHash') reset();
      return Response.json({ id, jsonrpc: '2.0', result: method === 'getGenesisHash' ? SOLANA_GENESIS_HASHES.mainnet : '5'.repeat(88) });
    });
    const client = new SolanaRpcClient({
      expectedGenesisHash: SOLANA_GENESIS_HASHES.mainnet,
      rpcUrl: 'https://reset-during-verification.example',
      fetchFn,
    });

    await expect(client.sendRawTransaction('AQIDBA==', {}, assertCurrent)).rejects.toThrow('Wallet changed during transfer');
    expect(requests).toEqual(['getGenesisHash']);
  });

  it('submits an ordinary EVM transfer as a verified signed envelope when no reset occurs', async () => {
    const sender = new Wallet('0x' + '11'.repeat(32));
    const recipient = '0x' + '22'.repeat(20);
    const send = vi.fn(async (_method: string, [signed]: string[]) => Transaction.from(signed).hash);
    const provider = { send,
      estimateGas: async () => 21000n, getBlock: async () => ({ baseFeePerGas: 0n }),
      getFeeData: async () => ({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gasPrice: 1n }),
    };
    Object.assign(provider, { provider });
    Object.assign(state, { getEvmApi: () => ({ api: provider }) });
    Object.assign(fixture.state, state);
    const populate = vi.spyOn(VoidSigner.prototype, 'populateTransaction').mockImplementation(async tx =>
      ({ ...tx, chainId: 1n, nonce: 7, type: 2 } as TransactionLike<string>));
    const acquireKey = vi.fn(() => sender.privateKey);
    const sign = vi.spyOn(SigningKey.prototype, 'sign');
    const callback = vi.fn();
    await makeEVMTransfer({ from: sender.address, to: recipient, networkKey: 'Ethereum', approvedChainId: 1n, amount: '1', acquireKey, approvedMaxFee: '1',
      balance: { isUtility: true, id: 'ETH' } as never, callback }, state);
    expect(populate).toHaveBeenCalledBefore(acquireKey);
    expect(acquireKey).toHaveBeenCalledOnce();
    expect(acquireKey).toHaveBeenCalledBefore(sign);
    expect(sign).toHaveBeenCalledOnce();
    expect(sign).toHaveBeenCalledBefore(send);
    expect(send.mock.calls[0][0]).toBe('eth_sendRawTransaction');
    const signed = Transaction.from(send.mock.calls[0][1][0]);
    expect(signed.from).toBe(sender.address);
    expect(signed.to?.toLowerCase()).toBe(recipient);
    expect(signed.value).toBe(10n ** 18n);
    expect(signed.nonce).toBe(7);
    expect(signed.chainId).toBe(1n);
    expect(signed.gasLimit).toBe(21000n);
    expect(callback).toHaveBeenCalledWith({ status: true });
  });

  it('does not yield between the final EVM guard and the actual cryptographic signature', async () => {
    const sender = new Wallet('0x' + '11'.repeat(32));
    const provider = { send: vi.fn(async (_method: string, [signed]: string[]) => Transaction.from(signed).hash),
      estimateGas: async () => 21000n, getBlock: async () => ({ baseFeePerGas: 0n }),
      getFeeData: async () => ({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gasPrice: 1n }),
    };
    Object.assign(provider, { provider });
    Object.assign(state, { getEvmApi: () => ({ api: provider }) });
    Object.assign(fixture.state, state);
    let populated = false;
    let scheduled = false;
    vi.spyOn(VoidSigner.prototype, 'populateTransaction').mockImplementation(async tx => {
      populated = true;
      return { ...tx, from: sender.address, nonce: 7, chainId: 1n, type: 2 } as TransactionLike<string>;
    });
    const sign = SigningKey.prototype.sign;
    const revisions: number[] = [];
    vi.spyOn(SigningKey.prototype, 'sign').mockImplementation(function (digest) {
      revisions.push(state.keyringService.walletResetRevision);
      return sign.call(this, digest);
    });
    const finalGuard = () => {
      if (populated && !scheduled) { scheduled = true; queueMicrotask(reset); }
    };
    const acquireKey = vi.fn(() => sender.privateKey);
    await makeEVMTransfer({ from: sender.address, to: '0x' + '22'.repeat(20), networkKey: 'Ethereum', approvedChainId: 1n,
      amount: '1', acquireKey, approvedMaxFee: '1', balance: { isUtility: true, id: 'ETH' } as never,
      finalGuard }, state).catch(() => undefined);
    expect(scheduled).toBe(true);
    expect(acquireKey).toHaveBeenCalledOnce();
    expect(revisions).toEqual([0]);
  });

  it('revalidates the caller guard after the nonce lookup and before signing', async () => {
    let nonceRead = false;
    const finalGuard = vi.fn(() => { if (nonceRead) throw new Error('Public changed reviewed route'); });
    const api = { genesisHash, registry: {}, rpc: { system: { accountNextIndex: async () => { nonceRead = true; return 0; } } } };
    const extrinsic = { registry: api.registry, signAsync: vi.fn(), send: vi.fn() };
    await expect(signAndSendExtrinsic({ address: 'public address', apiProps: { api } as never, chainId: CHAIN_ID,
      extrinsic: extrinsic as never, isMobile: false, errorMessage: 'Public fixture', finalGuard }, state, noSendsInDoubt()))
      .rejects.toThrow('Public changed reviewed route');
    expect(extrinsic.signAsync).not.toHaveBeenCalled();
    expect(extrinsic.send).not.toHaveBeenCalled();
  });

  it.each(['initial capture', 'fee lookup', 'nonce population', 'key acquisition', 'signature'])('does not send EVM bytes after reset during %s', async boundary => {
    const send = vi.fn(async (_method: string, [signed]: string[]) => Transaction.from(signed).hash);
    const provider = { send,
      estimateGas: vi.fn(async () => 21000n), getBlock: vi.fn(async () => ({ baseFeePerGas: 0n })),
      getFeeData: vi.fn(async () => {
        if (boundary === 'fee lookup') reset();
        return { maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gasPrice: 1n };
      }),
    };
    Object.assign(provider, { provider });
    Object.assign(state, { getEvmApi: () => ({ api: provider }) });
    Object.assign(fixture.state, state);
    const legacySend = vi.spyOn(Wallet.prototype, 'sendTransaction').mockResolvedValue({} as never);
    const populate = vi.spyOn(VoidSigner.prototype, 'populateTransaction').mockImplementation(async tx => {
      if (boundary === 'nonce population') reset();
      return { ...tx, type: 2, nonce: 7 } as never;
    });
    const acquireKey = vi.fn(() => {
      if (boundary === 'key acquisition') reset();
      return '0x' + '11'.repeat(32);
    });
    const originalSign = SigningKey.prototype.sign;
    const sign = vi.spyOn(SigningKey.prototype, 'sign').mockImplementation(function (digest) {
      if (boundary === 'signature') reset();
      return originalSign.call(this, digest);
    });
    if (boundary === 'initial capture') Object.assign(state.keyringService, { isResetting: true });
    await expect(makeEVMTransfer({ from: new Wallet('0x' + '11'.repeat(32)).address, to: '0x' + '22'.repeat(20), networkKey: 'Ethereum', approvedChainId: 1n,
      amount: '1', acquireKey, approvedMaxFee: '1', balance: { isUtility: true, id: 'ETH' } as never }, state))
      .rejects.toThrow('Wallet changed during transfer');
    expect(legacySend).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    if (boundary === 'initial capture') expect(provider.getFeeData).not.toHaveBeenCalled();
    expect(populate).toHaveBeenCalledTimes(['initial capture', 'fee lookup'].includes(boundary) ? 0 : 1);
    expect(acquireKey).toHaveBeenCalledTimes(['key acquisition', 'signature'].includes(boundary) ? 1 : 0);
    expect(sign).toHaveBeenCalledTimes(boundary === 'signature' ? 1 : 0);
  });

  it.each(['nonce lookup', 'signer callback', 'signature completion'])('does not sign or submit Substrate after reset during %s', async boundary => {
    const sign = vi.fn(() => ({ signature: '0x0102' }));
    const registry = { createType: vi.fn(() => ({ sign })) };
    const extrinsic = {
      registry,
      signAsync: vi.fn(async (_address, { signer }) => {
        if (boundary === 'signer callback') reset();
        await signer.signPayload({ version: 4 });
        if (boundary === 'signature completion') reset();
      }),
      send: vi.fn(async () => vi.fn()),
    };
    const api = { genesisHash, registry, rpc: { system: { accountNextIndex: async () => {
      if (boundary === 'nonce lookup') reset();
      return 0;
    } } } };
    await expect(signAndSendExtrinsic({ address: 'public address', apiProps: { api } as never, chainId: CHAIN_ID,
      extrinsic: extrinsic as never, isMobile: false, errorMessage: 'Public fixture' }, state, noSendsInDoubt()))
      .rejects.toThrow('Wallet changed during transfer');
    expect(extrinsic.send).not.toHaveBeenCalled();
    if (boundary !== 'signature completion') expect(sign).not.toHaveBeenCalled();
  });
});
