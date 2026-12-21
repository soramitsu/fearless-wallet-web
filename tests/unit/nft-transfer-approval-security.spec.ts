import { Interface, SigningKey, Transaction, Wallet, makeError, type TransactionRequest } from 'ethers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NftService } from '@extension-base/services/nft-service';
import ERC721 from '@extension-base/services/evm-contract-service/evm-contracts/ERC721.json';
import ERC1155 from '@extension-base/services/evm-contract-service/evm-contracts/ERC1155.json';
import type State from '@extension-base/background/handlers/State';
import type { RequestNftTransfer } from '@extension-base/background/types/types';

const background = vi.hoisted(() => ({ state: {} }));
// Wallet storage: kept in memory, outside every module instance, and emptied after each test.
const memory = vi.hoisted(() => {
  const items = new Map<string, unknown>();
  const storage = {
    get: async (keys: string[]) =>
      Object.fromEntries(keys.filter((key) => items.has(key)).map((key) => [key, structuredClone(items.get(key))])),
    set: async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) items.set(key, structuredClone(value));
    },
  };
  return { items, storage };
});
vi.mock('@extension-base/background/handlers', () => background);
vi.mock('@extension-base/stores/Storage', () => ({ storage: memory.storage }));
vi.mock('@/extension/background/extension-base/src/background/handlers/utils', () => ({
  getBalanceItem: (items: Record<string, unknown>, network: string) => items[network],
}));

const transfer721 = 'safeTransferFrom(address,address,uint256)';
const transfer1155 = 'safeTransferFrom(address,address,uint256,uint256,bytes)';
// Unfunded synthetic key. Only the in-process provider below sees serialized transactions.
const sender = new Wallet('0x' + '01'.repeat(32));

function fixture(type = 'ERC721') {
  const tx: RequestNftTransfer = {
    type, tokenId: '7', from: sender.address, to: '0x' + '22'.repeat(20), contract: '0x' + '33'.repeat(20),
    network: 'Ethereum', chainId: '1', isMobile: false, walletAddress: 'wallet-A', approvedMaxFee: '0.0005',
  };
  const abi = new Interface(type === 'ERC721' ? ERC721 : ERC1155);
  const wait = vi.fn(async (hash: string) => ({ hash, status: 1 }));
  const submitted: Transaction[] = [];
  // The account's nonces and the receipts the node has. `pending` counts transactions waiting in its pool.
  const chain = { latest: 7, pending: 7, receipts: new Map<string, string>(), lookupsFail: false };
  const send = vi.fn(async (method: string, [raw]: string[]) => {
    if ((method === 'eth_getTransactionCount' || method === 'eth_getTransactionReceipt') && chain.lookupsFail)
      throw new Error('synthetic lookup detail');
    if (method === 'eth_getTransactionCount') return '0x' + chain.latest.toString(16);
    if (method === 'eth_getTransactionReceipt') {
      const status = chain.receipts.get(raw);
      return status ? { transactionHash: raw, status } : null;
    }
    if (method !== 'eth_sendRawTransaction') return null;
    const parsed = Transaction.from(raw);
    submitted.push(parsed);
    return parsed.hash;
  });
  const fees = { gasPrice: 8_000_000_000n, maxFeePerGas: 10_000_000_000n as bigint | null, maxPriorityFeePerGas: 1_000_000_000n as bigint | null };
  const api = {
    send, waitForTransaction: wait,
    getFeeData: vi.fn(async () => fees),
    getNetwork: vi.fn(async () => ({ chainId: 1n })),
    getTransactionCount: vi.fn(async () => chain.pending),
    estimateGas: vi.fn(async (_tx: TransactionRequest) => 50_000n),
  };
  const contract = { interface: abi };
  const keyring = {
    walletAuthenticationRevision: 1, currentAccountRevision: 1, keyringIsLocked: false,
    unlockPair: vi.fn(() => true), getSubstrateAddress: () => 'wallet-B',
    accountExportPrivateKey: vi.fn(() => ({ privateKey: sender.privateKey })),
  };
  const balance = vi.fn(() => [{ symbol: 'eth', balances: { Ethereum: { id: 'native', transferable: '1' } } }]);
  const state = {
    keyringService: keyring, balanceService: { getAccountBalance: balance },
    currentAccount: { address: tx.walletAddress, ethereumAddress: tx.from.toLowerCase() },
    getEvmApi: () => ({ api }),
    evmContractService: { getContract: vi.fn(async () => contract) },
    networkService: { getNetworkJson: () => ({ chainId: '1', assets: [{ symbol: 'eth', id: 'native', isUtility: true }] }) },
  };
  Object.assign(background.state, state);
  const service = new NftService(state as unknown as State);
  const refresh = vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
  const sign = vi.spyOn(SigningKey.prototype, 'sign');
  return { service, tx, state, keyring, balance, fees, api, sign, submitted, abi, refresh, chain };
}

/** A page that shows the result at once. */
const SEEN = { onScreen: Promise.resolve() };
const journal = () => (memory.items.get('evmInDoubtSends') ?? []) as Array<{ hashes: string[]; nonce: number }>;
const rawSends = (api: { send: { mock: { calls: [string, string[]][] } } }) =>
  api.send.mock.calls.filter(([method]) => method === 'eth_sendRawTransaction').map(([, [raw]]) => Transaction.from(raw));

/** An ERC1155 send whose outcome stays unknown: the node does not answer, or its receipt never comes. */
async function unknownErc1155(mode: 'broadcast' | 'receipt') {
  const fixtureParts = fixture('ERC1155');
  const { service, tx, api, chain } = fixtureParts;
  if (mode === 'broadcast') api.send.mockImplementationOnce(async () => { throw new Error('connection lost'); });
  else api.waitForTransaction.mockReturnValueOnce(new Promise(() => {}));
  const sending = service.sendNft(tx);
  await vi.advanceTimersByTimeAsync(90_000);
  const [first] = rawSends(api);
  expect(await sending).toStrictEqual({
    status: false, outcome: 'unknown', transactionHash: first.hash, errors: [{ message: 'evm_broadcast_ambiguous' }],
  });
  expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);
  // The unit waits in the network's pool, unseen: the next free nonce is 8.
  chain.pending = 8;
  return { ...fixtureParts, first };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  memory.items.clear();
});

describe('NFT transfer authority', () => {
  it.each(['ERC721', 'ERC1155'])('sends only the requested %s token without granting collection access', async (type) => {
    const { service, tx, api, submitted, abi, refresh } = fixture(type);
    const result = await service.sendNft(tx);
    expect(api.send).toHaveBeenCalledOnce();
    expect(submitted).toHaveLength(1);
    const [sent] = submitted;
    expect(result).toMatchObject({ status: true, hash: sent.hash });
    expect(sent.from).toBe(tx.from);
    expect(sent.to).toBe(tx.contract);
    expect(sent.value).toBe(0n);
    expect(sent.chainId).toBe(1n);
    const call = abi.parseTransaction({ data: sent.data })!;
    expect(call.signature).toBe(type === 'ERC721' ? transfer721 : transfer1155);
    expect([...call.args]).toEqual([tx.from, tx.to, 7n, ...(type === 'ERC1155' ? [1n, '0x'] : [])]);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(tx.from, true);
  });

  it('quotes the selected wallet when the EVM address is also linked to another primary account', async () => {
    const { service, tx, balance } = fixture();
    await service.checkSend(tx);
    expect(balance).toHaveBeenCalledWith(tx.walletAddress);
  });

  it.each(['', '1e5', '0.0010000000000000001', '-0.1', undefined])('requires a reviewed decimal fee ceiling (%s)', async (fee) => {
    const { service, tx, keyring } = fixture();
    const result = await service.sendNft({ ...tx, approvedMaxFee: fee as string });
    expect(result).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_approval_required' }] });
    expect(keyring.unlockPair).not.toHaveBeenCalled();
  });

  it('refuses an increase of one wei before retrieving a key', async () => {
    const { service, tx, keyring } = fixture();
    const result = await service.sendNft({ ...tx, approvedMaxFee: '0.000499999999999999' });
    expect(result).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_changed' }] });
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'EIP-1559'])('caps the final %s transaction even if preparation changes gas after the estimate', async (mode) => {
    const { service, tx, api, fees, sign, keyring } = fixture();
    if (mode === 'legacy') Object.assign(fees, { maxFeePerGas: null, maxPriorityFeePerGas: null, gasPrice: 10_000_000_000n });
    api.estimateGas.mockResolvedValueOnce(50_000n).mockResolvedValue(50_001n);
    expect(await service.sendNft(tx)).toMatchObject({ status: false, errors: [{ message: 'transfer_fee_changed' }] });
    expect(keyring.unlockPair).not.toHaveBeenCalled();
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('reports a confirmed send whose page never showed the result, and sends no second unit', async () => {
    const { service, tx, api, chain } = fixture('ERC1155');
    await service.sendNft(tx, { onScreen: new Promise(() => {}) });

    const [first] = rawSends(api);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);
    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    chain.pending = 8;

    let show!: () => void;
    await expect(service.sendNft(tx, { onScreen: new Promise((resolve) => { show = resolve; }) })).resolves.toEqual({ status: true, hash: first.hash, errors: [] });
    expect(rawSends(api)).toHaveLength(1);
    expect(journal()).toHaveLength(1);
    show();
    await vi.waitFor(() => expect(journal()).toEqual([]));
  });

  it('does not export a key after an unsuccessful unlock', async () => {
    const { service, tx, keyring } = fixture();
    keyring.unlockPair.mockReturnValueOnce(false);
    expect((await service.sendNft(tx)).status).toBe(false);
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
  });

  it.each([
    'transfer_fee_changed', 'transfer_fee_approval_required', 'transfer_fee_unavailable',
    'legacy_password_required', 'previous_password_required', 'ton_seed_needs_previous_password',
  ])('preserves %s without the underlying keyring error', async (message) => {
    const { service, tx, keyring } = fixture();
    keyring.unlockPair.mockImplementationOnce(() => { throw new Error(message, { cause: 'synthetic private detail' }); });
    await expect(service.sendNft(tx)).resolves.toStrictEqual({
      status: false, errors: [{ message, code: 'invalidParam' }],
    });
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
  });

  it('keeps key export diagnostics and inherited and accessor messages out of NFT responses', async () => {
    const { service, tx, keyring, sign, api } = fixture();
    const read = vi.fn(() => 'previous_password_required');
    for (const error of [
      new Error('synthetic private detail'), new Error('constructor'), Object.create(new Error('legacy_password_required')),
      Object.defineProperty(new Error(), 'message', { get: read }),
    ]) {
      keyring.accountExportPrivateKey.mockImplementationOnce(() => { throw error; });
      await expect(service.sendNft(tx)).resolves.toStrictEqual({
        status: false, errors: [{ message: 'transfer_failed', code: 'invalidParam' }],
      });
    }
    expect(read).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('keeps the public estimation failure without logging provider details', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { service, tx, api, keyring } = fixture();
    api.estimateGas.mockRejectedValueOnce(new Error('synthetic private detail'));
    await expect(service.sendNft(tx)).resolves.toStrictEqual({
      status: false, errors: [{ message: 'estimationFailed', code: 'invalidParam' }],
    });
    expect(info).not.toHaveBeenCalled();
    expect(keyring.unlockPair).not.toHaveBeenCalled();
  });

  it.each(['self', 'zero'])('blocks the %s recipient before any fee or key lookup', async (kind) => {
    const { service, tx, api, keyring } = fixture();
    const to = kind === 'self' ? tx.from.toLowerCase() : '0x' + '00'.repeat(20);
    expect((await service.checkSend({ ...tx, to })).error).toBe('incorrectRecipient');
    expect((await service.sendNft({ ...tx, to })).status).toBe(false);
    expect(api.estimateGas).not.toHaveBeenCalled();
    expect(keyring.unlockPair).not.toHaveBeenCalled();
  });

  it('stops before unlocking if the selection changes while estimating', async () => {
    const { service, state, tx, keyring, api } = fixture();
    api.estimateGas.mockImplementationOnce(async () => {
      state.currentAccount.address = 'wallet-B';
      return 50_000n;
    });
    expect(await service.sendNft(tx)).toMatchObject({ status: false, errors: [{ message: 'wallet_changed' }] });
    expect(keyring.unlockPair).not.toHaveBeenCalled();
  });

  it('does not unlock when a different primary wallet now shares the sender', async () => {
    const { service, tx, keyring, state } = fixture();
    state.currentAccount.address = 'wallet-B';
    expect((await service.sendNft(tx)).status).toBe(false);
    expect(keyring.unlockPair).not.toHaveBeenCalled();
  });

  it.each(['reselect', 'lock', 'removed', 'authenticate'])('cancels after %s during nonce lookup', async (event) => {
    const { service, tx, keyring, api, sign } = fixture();
    api.getTransactionCount.mockImplementationOnce(async () => {
      if (event === 'reselect') keyring.currentAccountRevision++;
      if (event === 'lock') keyring.keyringIsLocked = true;
      if (event === 'removed') service.deleteSavedNfts(tx.from);
      if (event === 'authenticate') keyring.walletAuthenticationRevision++;
      return 7;
    });
    expect((await service.sendNft(tx)).status).toBe(false);
    expect(api.getTransactionCount).toHaveBeenCalledOnce();
    expect(keyring.unlockPair).not.toHaveBeenCalled();
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('refuses an RPC network different from the reviewed chain', async () => {
    const { service, tx, api, keyring } = fixture();
    api.getNetwork.mockResolvedValue({ chainId: 137n });
    expect((await service.sendNft(tx)).status).toBe(false);
    expect(keyring.unlockPair).not.toHaveBeenCalled();
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('rejects a changed registry chain before unlocking even when the provider identity is stable', async () => {
    const { service, tx, state, api, keyring } = fixture();
    api.getTransactionCount.mockImplementationOnce(async () => {
      const prior = state.networkService.getNetworkJson();
      state.networkService.getNetworkJson = () => ({ ...prior, chainId: '2' });
      return 7;
    });
    expect(await service.sendNft(tx)).toMatchObject({ status: false, errors: [{ message: 'wallet_changed' }] });
    expect(keyring.unlockPair).not.toHaveBeenCalled();
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('rechecks the session after unlock and before export', async () => {
    const { service, tx, keyring, sign, api } = fixture();
    keyring.unlockPair.mockImplementationOnce(() => {
      keyring.walletAuthenticationRevision++;
      return true;
    });
    expect(await service.sendNft(tx)).toMatchObject({ status: false, errors: [{ message: 'wallet_changed' }] });
    expect(keyring.unlockPair).toHaveBeenCalledOnce();
    expect(keyring.accountExportPrivateKey).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('does not send another signed transaction after a node refusal', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, tx, api, sign } = fixture();
    api.send.mockRejectedValueOnce(makeError('rejected', 'UNKNOWN_ERROR', { error: { message: 'insufficient funds' } }));
    expect(await service.sendNft(tx)).toMatchObject({ status: false, errors: [{ message: 'transfer_failed' }] });
    expect(console.warn).not.toHaveBeenCalled();
    expect(sign).toHaveBeenCalledOnce();
    expect(api.send).toHaveBeenCalledOnce();
  });

  it('keeps a locally computed hash after an ambiguous broadcast and never resubmits', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, tx, api, sign } = fixture();
    api.send.mockRejectedValueOnce(new Error('connection lost'));
    const sending = service.sendNft(tx);
    await vi.advanceTimersByTimeAsync(60_000);
    const hash = Transaction.from(api.send.mock.calls[0][1][0]).hash;
    expect(await sending).toStrictEqual({
      status: false, outcome: 'unknown', transactionHash: hash, errors: [{ message: 'evm_broadcast_ambiguous' }],
    });
    expect(console.warn).not.toHaveBeenCalled();
    expect(sign).toHaveBeenCalledOnce();
    expect(api.waitForTransaction).not.toHaveBeenCalled();
    expect(api.send.mock.calls.filter(([method]) => method === 'eth_sendRawTransaction')).toHaveLength(1);
  });

  it.each(['broadcast', 'receipt'] as const)('signs an ERC1155 retry after an unanswered %s with the earlier nonce', async (mode) => {
    vi.useFakeTimers();
    const { service, tx, api, first } = await unknownErc1155(mode);
    const retry = service.sendNft(tx, SEEN);
    await vi.advanceTimersByTimeAsync(90_000);
    const sent = rawSends(api);
    expect(sent).toHaveLength(2);
    // Both carry nonce 7: the network can include only one of them, so at most one unit moves.
    expect(sent[1].nonce).toBe(first.nonce);
    expect(await retry).toStrictEqual({ status: true, hash: sent[1].hash, errors: [] });
    expect(journal()).toEqual([]);
  });

  it('does not sign an ERC1155 retry whose earlier send was included, and reports that send', async () => {
    vi.useFakeTimers();
    const { service, tx, api, sign, chain, first, keyring, refresh } = await unknownErc1155('receipt');
    chain.receipts.set(first.hash!, '0x1');
    chain.latest = 8;
    const retry = service.sendNft(tx, SEEN);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await retry).toStrictEqual({ status: true, hash: first.hash, errors: [] });
    expect(sign).toHaveBeenCalledOnce();
    expect(keyring.accountExportPrivateKey).toHaveBeenCalledOnce();
    expect(rawSends(api)).toHaveLength(1);
    expect(api.waitForTransaction).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledExactlyOnceWith(tx.from, true);
    expect(journal()).toEqual([]);
  });

  it('signs nothing for an ERC1155 retry when the earlier send cannot be looked up', async () => {
    vi.useFakeTimers();
    const { service, tx, api, sign, chain, first, keyring } = await unknownErc1155('broadcast');
    chain.lookupsFail = true;
    const retry = service.sendNft(tx, SEEN);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await retry).toStrictEqual({
      status: false, outcome: 'unknown', transactionHash: first.hash, errors: [{ message: 'evm_previous_send_pending' }],
    });
    expect(sign).toHaveBeenCalledOnce();
    expect(keyring.accountExportPrivateKey).toHaveBeenCalledOnce();
    expect(rawSends(api)).toHaveLength(1);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);
  });

  it('keeps the earlier ERC1155 send through a background restart', async () => {
    vi.useFakeTimers();
    const { tx, api, first, state } = await unknownErc1155('receipt');
    // A replacement worker: fresh modules, fresh stores, nothing in memory. Only wallet storage remains.
    vi.resetModules();
    const { NftService: RestartedService } = await import('@extension-base/services/nft-service');
    const restarted = new RestartedService(state as unknown as State);
    vi.spyOn(restarted, 'getNftForActiveNetworks').mockResolvedValue();
    const retry = restarted.sendNft(tx, SEEN);
    await vi.advanceTimersByTimeAsync(90_000);
    const sent = rawSends(api);
    expect(sent).toHaveLength(2);
    expect(sent[1].nonce).toBe(first.nonce);
    expect((await retry).status).toBe(true);
  });

  it('refuses another NFT transfer of the account while the earlier send is unresolved, and sends it once that one failed', async () => {
    vi.useFakeTimers();
    const { service, tx, api, sign, chain, first } = await unknownErc1155('broadcast');
    const refused = service.sendNft({ ...tx, tokenId: '8' }, SEEN);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await refused).toStrictEqual({ status: false, errors: [{ message: 'evm_previous_send_pending' }] });
    expect(sign).toHaveBeenCalledOnce();
    expect(rawSends(api)).toHaveLength(1);
    expect(journal()).toEqual([expect.objectContaining({ hashes: [first.hash], nonce: 7 })]);

    chain.receipts.set(first.hash!, '0x0');
    chain.latest = 8;
    const other = service.sendNft({ ...tx, tokenId: '8' }, SEEN);
    await vi.advanceTimersByTimeAsync(90_000);
    expect((await other).status).toBe(true);
    const sent = rawSends(api);
    expect(sent).toHaveLength(2);
    expect(sent[1].nonce).toBe(8);
    expect(journal()).toEqual([]);
  });

  it('waits for a receipt and does not restart discovery after wallet removal', async () => {
    const { service, tx, api, submitted, refresh } = fixture();
    const pending = Promise.withResolvers<{ status: number; hash: string }>();
    api.waitForTransaction.mockReturnValueOnce(pending.promise);
    let settled = false;
    const result = service.sendNft(tx).finally(() => { settled = true; });
    await vi.waitFor(() => expect(api.waitForTransaction).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    service.deleteSavedNfts(tx.from);
    pending.resolve({ status: 1, hash: submitted[0].hash! });
    expect((await result).status).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shares an identical ERC1155 send while confirmation is pending but permits a later deliberate transfer', async () => {
    const { service, tx, api, submitted } = fixture('ERC1155');
    const pending = Promise.withResolvers<{ status: number; hash: string }>();
    api.waitForTransaction.mockReturnValueOnce(pending.promise);
    const first = service.sendNft(tx);
    await vi.waitFor(() => expect(api.waitForTransaction).toHaveBeenCalledOnce());
    const repeated = service.sendNft({ ...tx, from: tx.from.toLowerCase() });
    pending.resolve({ status: 1, hash: submitted[0].hash! });
    expect(await repeated).toEqual(await first);
    expect(submitted).toHaveLength(1);
    await service.sendNft(tx);
    expect(submitted).toHaveLength(2);
  });

  it('reports a reverted receipt as failed with the submitted hash', async () => {
    const { service, tx, api, submitted, refresh } = fixture();
    api.waitForTransaction.mockImplementationOnce(async hash => ({ hash, status: 0 }));
    const result = await service.sendNft(tx);
    expect(result.status).toBe(false);
    expect(result.hash).toBe(submitted[0].hash);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each(['offline', 'unrelated', 'stalled', 'missing'])('retains the hash without claiming success for an %s receipt', async (mode) => {
    vi.useFakeTimers();
    const { service, tx, api, submitted, refresh } = fixture();
    if (mode === 'offline') api.waitForTransaction.mockRejectedValueOnce(new Error('offline'));
    if (mode === 'unrelated') api.waitForTransaction.mockResolvedValueOnce({ hash: '0xdead', status: 1 });
    if (mode === 'stalled') api.waitForTransaction.mockReturnValueOnce(new Promise(() => {}));
    if (mode === 'missing') api.waitForTransaction.mockResolvedValueOnce(null as never);
    const sent = service.sendNft(tx);
    await vi.advanceTimersByTimeAsync(90_000);
    const result = await sent;
    expect(result).toMatchObject({ status: false, outcome: 'unknown', transactionHash: submitted[0]?.hash });
    expect(refresh).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledOnce();
  });

  it('times out a stalled estimate without resuming the send when the provider comes back', async () => {
    vi.useFakeTimers();
    const { service, tx, keyring, api } = fixture();
    const pending = Promise.withResolvers<bigint>();
    api.estimateGas.mockReturnValueOnce(pending.promise);
    let settled = false;
    const result = service.sendNft(tx).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    const expired = settled;
    pending.resolve(50_000n);
    expect((await result).status).toBe(false);
    expect(expired).toBe(true);
    expect(keyring.unlockPair).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });
});
