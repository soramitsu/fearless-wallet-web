import { describe, expect, it, vi } from 'vitest';
import { EipService } from '@extension-base/services/eip-service';
import { siteError } from '@extension-base/utils/siteErrors';
import { makeError } from 'ethers';
import { captureConsole } from '../helpers/consoleOutput';
import type State from '@extension-base/background/handlers/State';
import { APP_VERSION } from '@/consts/global';

const request = { method: 'eth_getBalance', params: ['0x1234', 'latest'] };
const url = 'https://dapp.example';

function createService() {
  const send = vi.fn();
  const api: Record<string, { api: { _send: typeof send } | undefined }> = {
    ethereum: { api: { _send: send } },
  };
  const state = {
    getAuthInfo: vi.fn().mockResolvedValue({ currentEvmNetworkKey: 'Ethereum' }),
    requestService: { getEvmNetworkInfo: vi.fn().mockReturnValue({ name: 'Ethereum', chainId: 1 }) },
    networkService: { evmApiHandler: { api } },
  };

  return { service: new EipService(state as unknown as State), send, api, state };
}

describe('EIP service RPC request settlement', () => {
  it.each(['1', '137', '9007199254740993'])('returns decimal network %s without numeric precision loss', async (chainId) => {
    const { service, state } = createService();
    state.requestService.getEvmNetworkInfo.mockReturnValue({ name: 'Ethereum', chainId: chainId as unknown as number });
    await expect(service.handleEvmRequest('network', url, { method: 'net_version' })).resolves.toBe(chainId);
  });

  it('returns the wallet client version independently of the selected network', async () => {
    const { service } = createService();
    await expect(service.handleEvmRequest('version', url, { method: 'web3_clientVersion' })).resolves.toBe(`Fearless Wallet v${APP_VERSION}`);
  });

  it.each(['eth_accounts', 'wallet_getPermissions'])('settles %s when authorization storage rejects', async (method) => {
    const { service, state } = createService();
    const failure = new Error('Authorization storage unavailable');
    state.getAuthInfo.mockRejectedValue(failure);
    await expect(service.handleEvmRequest('request-1', url, { method })).rejects.toBe(failure);
  });

  it.each([undefined, {}, { evmAuthorizedAccount: '' }])('returns no accounts for an unshared site: %j', async (authorization) => {
    const { service, state } = createService();
    state.getAuthInfo.mockResolvedValue(authorization);
    await expect(service.handleEvmRequest('request-1', url, { method: 'eth_accounts' })).resolves.toEqual([]);
    await expect(service.handleEvmRequest('request-2', url, { method: 'wallet_getPermissions' })).resolves.toEqual([]);
  });

  it('reports the account permission only for an explicitly allowed site', async () => {
    const { service, state } = createService();
    state.getAuthInfo.mockResolvedValue({ isAllowed: true, evmAuthorizedAccount: '0x1234' });
    await expect(service.handleEvmRequest('permissions', url, { method: 'wallet_getPermissions' })).resolves.toMatchObject([
      { invoker: url, parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: ['0x1234'] }] },
    ]);
  });

  it('reads the latest authorization after a grant is revoked', async () => {
    const { service, state } = createService();
    state.getAuthInfo.mockResolvedValueOnce({ isAllowed: true, evmAuthorizedAccount: '0x1234' }).mockResolvedValueOnce(undefined);
    await expect(service.handleEvmRequest('request-1', url, { method: 'eth_accounts' })).resolves.toEqual(['0x1234']);
    await expect(service.handleEvmRequest('request-2', url, { method: 'eth_accounts' })).resolves.toEqual([]);
  });

  it.each([false, undefined, null, 'false', 'true', 1])(
    'does not disclose a retained account without an explicit grant: %j',
    async (isAllowed) => {
      const { service, state } = createService();
      state.getAuthInfo.mockResolvedValue({ isAllowed, evmAuthorizedAccount: '0x1234' });
      await expect(service.handleEvmRequest('accounts', url, { method: 'eth_accounts' })).resolves.toEqual([]);
      await expect(service.handleEvmRequest('permissions', url, { method: 'wallet_getPermissions' })).resolves.toEqual([]);
    }
  );

  it('prints one fixed line when an EVM send throws an ethers error carrying the transaction', async () => {
    const lines = captureConsole();
    const { service } = createService();
    // Public test values, standing for the account, the recipient and the amount of a refused send.
    const transaction = { from: `0x${'11'.repeat(20)}`, to: `0x${'22'.repeat(20)}`, value: 1_250_500_000_000_000_000n, nonce: 7 };
    const error = makeError('insufficient funds for intrinsic transaction cost', 'INSUFFICIENT_FUNDS', { transaction } as never);
    vi.spyOn(service, 'evmSendTransaction').mockImplementation(() => { throw error; });

    expect(error.message).toContain(transaction.to);
    await expect(service.handleEvmRequest('send', url, { method: 'eth_sendTransaction', params: [transaction] })).resolves.toBeUndefined();
    expect(lines).toEqual([['error', 'The EVM request failed']]);
  });

  it('returns successful JSON-RPC results to the dApp with the original request payload', async () => {
    const { service, send } = createService();
    send.mockResolvedValue([{ id: 'request-1', jsonrpc: '2.0', result: '0x42' }]);

    await expect(service.handleEvmRequest('request-1', url, request)).resolves.toBe('0x42');
    expect(send).toHaveBeenCalledWith({ id: 'request-1', jsonrpc: '2.0', ...request });
  });

  // The site's node can be the user's own, which answers these for whoever asks.
  it.each([
    'admin_addPeer', 'admin_nodeInfo', 'personal_listAccounts', 'personal_newAccount', 'personal_unlockAccount', 'personal_sendTransaction',
    'miner_start', 'debug_setHead', 'debug_traceTransaction', 'txpool_content', 'clique_propose', 'engine_newPayloadV3', 'trace_filter',
    'evm_mine', 'hardhat_impersonateAccount', 'anvil_setBalance', 'parity_setMinGasPrice', 'net_peerCount',
    'eth_signTransaction', 'eth_coinbase', 'eth_mining', 'eth_submitWork', 'eth_getWork', 'eth_subscribe', 'eth_unsubscribe',
    'wallet_sendCalls', 'wallet_getCapabilities', 'wallet_watchAsset', 'ETH_CALL', 'eth_call ', '', 'constructor', '__proto__',
    ['eth_call'], undefined, null, 1,
  ])('refuses %j with 4200, and the node hears nothing of it', async (method) => {
    const { service, send, state } = createService();
    const reply = vi.fn();
    const activateDappNetwork = vi.fn();
    Object.assign(state, { activateDappNetwork, subscriptionService: { createSubscription: () => reply, cancelSubscription: vi.fn() } });
    const refused = { code: 4200, message: 'Unsupported EVM method' };

    const error = await service.handleEvmRequest('call', url, { method: method as string, params: [] }).catch((reason: unknown) => reason);
    expect(siteError(error)).toEqual(refused);
    await service.handleEvmSend('send', url, { onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port, {
      id: 1, jsonrpc: '2.0', method: method as string, params: [],
    });
    await vi.waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith({ error: refused }));
    expect(send).not.toHaveBeenCalled();
    expect(activateDappNetwork).not.toHaveBeenCalled();
  });

  it.each([
    'eth_blockNumber', 'eth_call', 'eth_estimateGas', 'eth_feeHistory', 'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_getBlockByNumber',
    'eth_getCode', 'eth_getLogs', 'eth_getStorageAt', 'eth_getTransactionByHash', 'eth_getTransactionCount', 'eth_getTransactionReceipt',
    'eth_newFilter', 'eth_getFilterChanges', 'eth_uninstallFilter', 'eth_sendRawTransaction', 'eth_syncing', 'net_listening', 'web3_sha3',
  ])('asks the node for %s', async (method) => {
    const { service, send } = createService();
    send.mockResolvedValue([{ id: 'call', jsonrpc: '2.0', result: '0x1' }]);

    await expect(service.handleEvmRequest('call', url, { method, params: ['0x'] })).resolves.toBe('0x1');
    expect(send).toHaveBeenCalledExactlyOnceWith({ id: 'call', jsonrpc: '2.0', method, params: ['0x'] });
  });

  it('asks the node for the method and the parameters a page names in evm(provider.send), once', async () => {
    const { service, send, state } = createService();
    const reply = vi.fn();
    const cancelSubscription = vi.fn();
    Object.assign(state, { subscriptionService: { createSubscription: () => reply, cancelSubscription } });
    send.mockResolvedValue([{ id: 'send', jsonrpc: '2.0', result: '0x42' }]);

    await service.handleEvmSend('send', url, { onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port, {
      id: 1, jsonrpc: '2.0', ...request,
    });
    await vi.waitFor(() => expect(cancelSubscription).toHaveBeenCalledOnce());

    expect(send).toHaveBeenCalledExactlyOnceWith({ id: 'send', jsonrpc: '2.0', ...request });
    expect(reply).toHaveBeenCalledExactlyOnceWith({ error: null, result: '0x42' });
  });

  it('propagates asynchronous transport failures instead of leaving the dApp request pending', async () => {
    const { service, send } = createService();
    const error = new Error('RPC connection closed');
    send.mockRejectedValue(error);

    await expect(service.handleEvmRequest('request-1', url, request)).rejects.toBe(error);
  });

  it('preserves JSON-RPC error codes, messages and data', async () => {
    const { service, send } = createService();
    const error = { code: -32000, message: 'execution reverted', data: '0x08c379a0' };
    send.mockResolvedValue([{ id: 'request-1', jsonrpc: '2.0', error }]);

    await expect(service.handleEvmRequest('request-1', url, request)).rejects.toEqual(error);
  });

  it.each([null, false, 0, ''])('preserves valid falsy RPC results: %j', async (result) => {
    const { service, send } = createService();
    send.mockResolvedValue([{ id: 'request-1', jsonrpc: '2.0', result }]);

    await expect(service.handleEvmRequest('request-1', url, request)).resolves.toBe(result);
  });

  it.each(
    [undefined, null, [], [null], ['invalid'], [{ id: 'request-1', jsonrpc: '2.0' }]].map((response) => ({ response }))
  )('rejects malformed RPC responses: $response', async ({ response }) => {
    const { service, send } = createService();
    send.mockResolvedValue(response);

    await expect(service.handleEvmRequest('request-1', url, request)).rejects.toThrow('Invalid EVM RPC response');
  });

  it.each(['provider', 'network'])('rejects explicitly when the %s is unavailable', async (missing) => {
    const { service, send, api } = createService();
    if (missing === 'provider') api.ethereum.api = undefined;
    else delete api.ethereum;

    await expect(service.handleEvmRequest('request-1', url, request)).rejects.toThrow('EVM provider is unavailable');
    expect(send).not.toHaveBeenCalled();
  });

  // A site's network is connected for it, not made the wallet's selection, so a restarted wallet has it off.
  it('connects the network of a site the wallet is connected to when it is off, then answers', async () => {
    const { service, send, api, state } = createService();
    delete api.ethereum;
    state.getAuthInfo.mockResolvedValue({ isAllowed: true, currentEvmNetworkKey: 'Ethereum' });
    const activateDappNetwork = vi.fn(async () => {
      api.ethereum = { api: { _send: send } };
    });
    Object.assign(state, { activateDappNetwork });
    send.mockResolvedValue([{ id: 'request-1', jsonrpc: '2.0', result: '0x42' }]);

    await expect(service.handleEvmRequest('request-1', url, request)).resolves.toBe('0x42');
    expect(activateDappNetwork).toHaveBeenCalledExactlyOnceWith('Ethereum');
  });

  it('connects no network for a site the wallet is not connected to', async () => {
    const { service, api, state } = createService();
    delete api.ethereum;
    const activateDappNetwork = vi.fn();
    Object.assign(state, { activateDappNetwork });

    await expect(service.handleEvmRequest('request-1', url, request)).rejects.toThrow('EVM provider is unavailable');
    expect(activateDappNetwork).not.toHaveBeenCalled();
  });
});
