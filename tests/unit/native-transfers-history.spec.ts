import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import axios from 'axios';
import { encodeAddress } from '@polkadot/util-crypto';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkJson } from '@extension-base/types';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { SelectedWallet } from '@/stores/accounts/types';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';
import { accountExplorer, nativeTransferSource, fetchNativeTransfers } from '@/history/nativeTransfers';

vi.mock('@/extension/messaging', () => ({}));
vi.mock('@/extension/messaging/price', () => ({}));

const catalog: NetworkJson[] = JSON.parse(
  readFileSync(resolve(__dirname, '../../remote-config/production/chains/v13/chains.json'), 'utf8')
);
const chain = (name: string) => catalog.find((n) => n.name === name)!;
const key = new Uint8Array(32).fill(1);
const hash = '0x' + 'ab'.repeat(32);
const millis = 1704067200000;
const address = (prefix: number) => encodeAddress(key, prefix);
const other = (prefix: number) => encodeAddress(new Uint8Array(32).fill(2), prefix);
const source = (name: string) => nativeTransferSource(chain(name))!;
const policy = { adapter: 'fetch', timeout: 10000, fetchOptions: { credentials: 'omit', redirect: 'error' } };

function result(name: string, overrides = {}) {
  const { genesis, prefix, token } = source(name);
  const item = {
    fromId: address(prefix),
    toId: other(prefix),
    tokenId: token,
    amount: '9007199254740993',
    timestamp: '2024-01-01T00:00:00',
    blockNumber: '321',
    eventIndex: 4,
    extrinsic: hash,
    ...overrides,
  };
  return { data: { data: { _metadata: { genesisHash: '0x' + genesis }, transfers: { nodes: [item] } } } };
}
beforeEach(() => {
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('native transfer providers', () => {
  it('requires an exact genesis, address prefix, ecosystem and no explicit history service', () => {
    const acala = chain('Acala');
    expect(
      catalog
        .filter(nativeTransferSource)
        .map((n) => n.name)
        .sort()
    ).toEqual(['Acala', 'Heima', 'Karura', 'NeuroWeb Parachain']);
    expect(nativeTransferSource({ ...acala, chainId: 'acala' })).toBeUndefined();
    expect(nativeTransferSource({ ...acala, addressPrefix: 42 })).toBeUndefined();
    expect(nativeTransferSource({ ...acala, ecosystem: 'ethereumBased' })).toBeUndefined();
    expect(nativeTransferSource({ ...acala, externalApi: chain('Astar').externalApi })).toBeUndefined();
  });

  it.each(['Acala', 'Karura'])('reads exact base units and UTC events from %s', async (name) => {
    const provider = source(name);
    const owner = address(provider.prefix);
    const post = vi.spyOn(axios, 'post').mockResolvedValue(result(name));
    const page = await fetchNativeTransfers(provider, owner);
    expect(post).toHaveBeenCalledWith(
      provider.url,
      {
        query: expect.stringContaining('fromId: {equalTo: $address}'),
        variables: { address: owner, token: provider.token },
      },
      policy
    );
    expect(page.nodes[0]).toMatchObject({
      address: owner,
      timestamp: '1704067200',
      extrinsicHash: hash,
      blockHeight: 321,
      transfer: { amount: '9007199254740993', from: owner, to: other(provider.prefix), fee: null },
    });
    expect(page.nodes[0].success).toBeUndefined();
    post.mockResolvedValue(result(name, { extrinsic: null }));
    expect((await fetchNativeTransfers(provider, owner)).nodes[0].extrinsicHash).toBeUndefined();
  });

  it.each([
    { tokenId: 'USD' },
    { fromId: other(10) },
    { amount: 17 },
    { amount: '-1' },
    { amount: '1.3' },
    { amount: '1e99999' },
    { timestamp: 'invalid' },
    { extrinsic: '0x123' },
    { toId: address(42) },
  ])('rejects malformed, foreign or imprecise data %j', async (changes) => {
    vi.spyOn(axios, 'post').mockResolvedValue(result('Acala', changes));
    await expect(fetchNativeTransfers(source('Acala'), address(10))).rejects.toThrow();
  });

  it('keeps chain and wallet data separate and rejects partial GraphQL errors', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue(result('Karura'));
    await expect(fetchNativeTransfers(source('Acala'), address(42))).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
    await expect(fetchNativeTransfers(source('Acala'), address(10))).rejects.toThrow();
    post.mockResolvedValue({ data: { ...result('Acala').data, errors: [{ message: 'delayed' }] } });
    await expect(fetchNativeTransfers(source('Acala'), address(10))).rejects.toThrow();
  });

  it('normalizes Heima scientific notation losslessly without fabricating a fee, hash or finality', async () => {
    const row = {
      from: other(31),
      to: address(31),
      isNativeAsset: true,
      balance: '1.7691E+22',
      indexer: { blockHeight: 1, eventIndex: 2, blockTime: millis, blockHash: hash },
    };
    const get = vi.spyOn(axios, 'get').mockResolvedValue({
      data: {
        items: [row, { ...row, isFinalized: false }, { ...row, isNativeAsset: false }],
        total: 3,
        page: 0,
      },
    });
    const page = await fetchNativeTransfers(source('Heima'), address(31));
    expect(get).toHaveBeenCalledWith(
      'https://litentry-api.statescan.io/accounts/' + address(31) + '/transfers?page=0&page_size=100',
      policy
    );
    expect(page.nodes).toHaveLength(1);
    expect(page.nodes[0]).toMatchObject({
      blockHash: hash,
      transfer: { amount: '17691000000000000000000', fee: null },
    });
    expect(page.nodes[0].extrinsicHash).toBeUndefined();
    expect(page.nodes[0].success).toBeUndefined();
  });

  it('requires a cached NeuroWeb account and uses only its own successful native transfers', async () => {
    const provider = source('NeuroWeb Parachain');
    const owner = address(101);
    const transfer = { from: other(101), to: owner, asset: 'NEURO', decimals: 12, amount: '100', kind: 'native' };
    const tx = {
      status: 'success',
      timestampMs: millis,
      blockNumber: 9,
      extrinsicHash: hash,
      extrinsicIndex: 3,
      transfers: [transfer, { ...transfer, kind: 'asset' }, { ...transfer, to: other(101) }],
    };
    const data = { cached: true, address: owner, transactions: [tx, { ...tx, status: 'failed' }] };
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data });
    const page = await fetchNativeTransfers(provider, owner);
    expect(get).toHaveBeenCalledWith('https://neuroweb.ai/api/explorer/' + owner, policy);
    expect(page.nodes).toHaveLength(1);
    expect(page.nodes[0]).toMatchObject({ extrinsicHash: hash, success: true, transfer: { amount: '100', to: owner } });
    get.mockResolvedValue({ data: { ...data, cached: false } });
    await expect(fetchNativeTransfers(provider, owner)).rejects.toThrow();
    get.mockResolvedValue({ data: { ...data, address: other(101) } });
    await expect(fetchNativeTransfers(provider, owner)).rejects.toThrow();
  });

  it('offers only validated Heima and Polkadex accounts to the reviewed explorer origins', () => {
    expect(accountExplorer(chain('Heima'), address(31))).toBe('https://heima.statescan.io/#/accounts/' + address(31));
    expect(accountExplorer(chain('Polkadex Main Network'), address(88))).toBe(
      'https://explorer.polkadex.ee/account/' + address(88)
    );
    expect(accountExplorer(chain('Heima'), address(88))).toBe('');
    expect(accountExplorer(chain('Heima'), '../unsafe')).toBe('');
    expect(accountExplorer(chain('Acala'), address(10))).toBe('');
  });

  it('stores the requested utility asset only and retains its cache on a provider error', async () => {
    const store = useNetworksStore();
    const accounts = useAccountsStore();
    store.allNetworks = [chain('Acala')];
    accounts.selectedWallet = { address: address(42), isSubstrate: true } as SelectedWallet;
    accounts.balances = [
      {
        groupId: 'aca',
        symbol: 'aca',
        balances: [{ id: 'aca', name: 'Acala', isNative: true, isUtility: true, precision: 12 }],
      },
    ] as TokenGroup[];
    const post = vi.spyOn(axios, 'post').mockResolvedValue(result('Acala'));
    await store.fetchHistory({ networkName: 'Acala', assetId: 'usd' });
    expect(post).not.toHaveBeenCalled();
    await store.fetchHistory({ networkName: 'Acala', assetId: 'aca' });
    expect(store.getHistory('aca', 'acala').nodes[0].address).toBe(address(10));
    post.mockRejectedValue(new Error('offline'));
    await expect(store.fetchHistory({ networkName: 'Acala', assetId: 'aca' })).rejects.toThrow();
    expect(store.getHistory('aca', 'acala').nodes).toHaveLength(1);
  });
});
