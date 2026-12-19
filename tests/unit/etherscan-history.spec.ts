import axios from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type { HistoryElement } from '@/interfaces';
import { getHistoryValue, getHumanTransferFee } from '@/helpers/history';
import { fetchHistory } from '@/history/fetchingHistory';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

vi.mock('@/extension/messaging', () => ({
  getHistory: vi.fn(),
  toggleFavoriteNetwork: vi.fn(),
}));

vi.mock('@/extension/messaging/price', () => ({
  getFiats: vi.fn(),
}));

const URL = 'https://api.etherscan.io/v2/api?chainid=1';
const ADDRESS = '0x' + '11'.repeat(20);
const TOKEN = '0x' + '33'.repeat(20);

// An Etherscan row; txlist adds isError and txreceipt_status, tokentx has neither.
const row = (status: { isError?: string; txreceipt_status?: string } = {}) => ({
  blockNumber: '16',
  timeStamp: '1700000000',
  hash: '0x' + 'ab'.repeat(32),
  from: ADDRESS,
  to: '0x' + '22'.repeat(20),
  value: '1000000000000000',
  gasPrice: '1000000000',
  gasUsed: '21000',
  contractAddress: '',
  ...status,
});

function explorer(result: ReturnType<typeof row>[]) {
  return vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { status: '1', message: 'OK', result } });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Etherscan history', () => {
  it('lists a transaction that failed on chain as failed', async () => {
    explorer([
      row({ isError: '0', txreceipt_status: '1' }),
      row({ isError: '1', txreceipt_status: '0' }),
      row({ isError: '1', txreceipt_status: '1' }),
      row({ isError: '0', txreceipt_status: '0' }),
      // A receipt from before Byzantium has no status.
      row({ isError: '0', txreceipt_status: '' }),
    ]);

    const history = (await fetchHistory(URL, ADDRESS, 'etherscan', 'Ethereum' as never, 'eth', true)) as HistoryElement[];

    expect(history.map(({ success }) => success)).toEqual([true, false, false, false, true]);
  });

  it('keeps a token transfer, which has no status fields, a success', async () => {
    const token = TOKEN;
    const get = explorer([{ ...row(), contractAddress: token }]);

    const history = (await fetchHistory(URL, ADDRESS, 'etherscan', 'Ethereum' as never, token, false)) as HistoryElement[];

    expect(get.mock.calls[0][1]?.params).toMatchObject({ action: 'tokentx' });
    expect(history.map(({ success }) => success)).toEqual([true]);
  });

  it('keeps a native transfer with no outcome unconfirmed', async () => {
    explorer([row()]);
    const entries = await fetchHistory(URL, ADDRESS, 'etherscan', 'Ethereum', 'eth', true);
    expect(entries).toMatchObject([{ success: null }]);
  });

  it.each([
    { from: TOKEN }, { hash: '0x01' }, { value: '-1' }, { gasUsed: '1e6' },
    { isError: 'false' }, { txreceipt_status: 'pending' }, { timeStamp: '0' },
  ])('rejects invalid or unrelated explorer rows %j', async (fields) => {
    explorer([{ ...row({ isError: '0' }), ...fields }]);
    expect(await fetchHistory(URL, ADDRESS, 'etherscan', 'Ethereum', 'eth', true)).toBeUndefined();
  });

  it('checks the token contract in the response', async () => {
    explorer([{ ...row(), contractAddress: ADDRESS }]);
    expect(await fetchHistory(URL, ADDRESS, 'etherscan', 'Ethereum', TOKEN, false)).toBeUndefined();
  });

  it('keeps private addresses and request errors out of diagnostics', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(axios, 'get').mockRejectedValueOnce(Object.assign(new Error('synthetic'), {
      config: { params: { address: ADDRESS, apikey: 'synthetic-api-key' } },
    }));
    expect(await fetchHistory(URL, ADDRESS, 'etherscan', 'Ethereum', 'eth', true)).toBeUndefined();
    expect(info).not.toHaveBeenCalled();
  });
});

describe('EVM history amounts', () => {
  it.each([
    ['reverted send', true, false, false, '-', 0.000021],
    ['reverted receipt', false, false, false, '', 0],
    ['send to self', true, true, true, '-', 0.000021],
  ] as const)('shows only the balance change for a %s and preserves the attempted value in details',
    async (_case, outgoing, self, success, signTransfer, value) => {
      setActivePinia(createPinia());
      const name = 'Ethereum';
      const owner = '0x' + 'aB'.repeat(20);
      const other = '0x' + 'cd'.repeat(20);
      useNetworksStore().allNetworks = [
        { name, ecosystem: 'ethereum', externalApi: { history: { type: 'etherscan', url: URL } } } as NetworkJson,
      ];
      useAccountsStore().balances = [
        { groupId: 'eth', balances: [{ name, id: 'eth', precision: 18, isUtility: true }] } as TokenGroup,
      ];
      explorer([{
        ...row({ txreceipt_status: success ? '1' : '0' }),
        from: outgoing ? owner : other,
        to: self || !outgoing ? owner.toLowerCase() : other,
      }]);
      const [entry] = (await fetchHistory(URL, owner, 'etherscan', name, 'eth', true)) as HistoryElement[];
      expect(getHistoryValue(entry, 'eth', name, owner, true)).toEqual({ signTransfer, value });
      expect(getHistoryValue(entry, 'eth', name, owner)).toEqual({ signTransfer: outgoing ? '-' : '+', value: 0.001 });
      expect(entry.success).toBe(success);
    }
  );

  it.each([true, false, null])('keeps an unknown outgoing fee unknown with status %s', (success) => {
    setActivePinia(createPinia());
    const name = 'Rootstock';
    useNetworksStore().allNetworks = [
      { name, ecosystem: 'ethereum', externalApi: { history: { type: 'blockscout', url: URL } } } as NetworkJson,
    ];
    useAccountsStore().balances = [
      { groupId: 'rbtc', balances: [{ name, id: 'rbtc', precision: 18, isUtility: true }] } as TokenGroup,
    ];
    const entry = {
      success, transfer: { amount: '1000000000000000000', fee: null, from: ADDRESS, to: '0x' + '22'.repeat(20) },
    } as HistoryElement;
    expect(getHistoryValue(entry, 'rbtc', name, ADDRESS, true).value).toBeNull();
    expect(getHistoryValue(entry, 'rbtc', name, ADDRESS).value).toBe(1);
  });

  it('shows no token balance change for a self-transfer even when the transaction paid gas', async () => {
    setActivePinia(createPinia());
    const name = 'Ethereum';
    const id = '0x' + '33'.repeat(20);
    useNetworksStore().allNetworks = [
      { name, ecosystem: 'ethereum', externalApi: { history: { type: 'etherscan', url: URL } } } as NetworkJson,
    ];
    useAccountsStore().balances = [{ groupId: 'usdc', balances: [{ name, id, precision: 6, isUtility: false }] } as TokenGroup];
    explorer([{ ...row(), contractAddress: id, to: ADDRESS, value: '1000000' }]);
    const [entry] = (await fetchHistory(URL, ADDRESS, 'etherscan', name, id, false)) as HistoryElement[];
    expect(getHistoryValue(entry, id, name, ADDRESS, true)).toEqual({ signTransfer: '', value: 0 });
    expect(getHistoryValue(entry, id, name, ADDRESS).value).toBe(1);
  });

  it.each([
    ['eth', 'eth', true, 18, 0.001021],
    ['usdc', 'usdc', false, 6, 1],
    ['usdc', '0x' + '33'.repeat(20), false, 6, 1],
  ] as const)(
    'adds gas only for native transfers and resolves %s by %s',
    async (groupId, assetId, native, precision, total) => {
      setActivePinia(createPinia());
      const name = 'Ethereum';
      const id = native ? 'eth' : '0x' + '33'.repeat(20);
      useNetworksStore().allNetworks = [
        { name, ecosystem: 'ethereum', externalApi: { history: { type: 'etherscan', url: URL } } } as NetworkJson,
      ];
      useAccountsStore().balances = [{ groupId, balances: [{ name, id, precision, isUtility: native }] } as TokenGroup];
      explorer([{
        ...row(native ? { isError: '0' } : {}), contractAddress: native ? '' : id,
        value: native ? '1000000000000000' : '1000000',
      }]);
      const [entry] = (await fetchHistory(URL, ADDRESS, 'etherscan', name, id, native)) as HistoryElement[];

      expect(getHumanTransferFee(entry, name)).toBe(0.000021);
      expect(getHistoryValue(entry, assetId, name, ADDRESS, true)).toEqual({ signTransfer: '-', value: total });
      expect(getHistoryValue(entry, assetId, name, ADDRESS).value).toBe(native ? 0.001 : 1);
    }
  );

  it.each(['blockscout', 'vicscan'] as const)('preserves single-unit changes for %s until formatting', (type) => {
    setActivePinia(createPinia());
    const name = 'Rootstock';
    const asset = { name, id: 'rbtc', precision: 18, isUtility: true };
    useNetworksStore().allNetworks = [
      { name, ecosystem: 'ethereum', assets: [asset], externalApi: { history: { type, url: URL } } } as NetworkJson,
    ];
    useAccountsStore().balances = [{ groupId: 'rbtc', balances: [asset] } as TokenGroup];
    const read = (from: string, to: string, success: boolean | null, fee: string | null) => {
      const entry = { success, transfer: { amount: '3', fee, from, to } } as HistoryElement;
      return getHistoryValue(entry, 'rbtc', name, ADDRESS, true);
    };
    expect(read(ADDRESS, TOKEN, true, '1')).toEqual({ signTransfer: '-', value: 4e-18 });
    expect(read(ADDRESS, TOKEN, false, '1')).toEqual({ signTransfer: '-', value: 1e-18 });
    expect(read(ADDRESS, ADDRESS, true, '1')).toEqual({ signTransfer: '-', value: 1e-18 });
    expect(read(TOKEN, ADDRESS, true, null)).toEqual({ signTransfer: '+', value: 3e-18 });
    expect(read(TOKEN, TOKEN, true, '1').value).toBeNull();
    expect(read(ADDRESS, TOKEN, null, '1').value).toBeNull();
    expect(read(ADDRESS, TOKEN, true, '-1').value).toBeNull();
  });

  it('keeps OKLink amounts and fees in display units', () => {
    setActivePinia(createPinia());
    const name = 'X1';
    useNetworksStore().allNetworks = [
      { name, ecosystem: 'ethereum', externalApi: { history: { type: 'oklink', url: URL } } } as NetworkJson,
    ];
    useAccountsStore().balances = [
      { groupId: 'okb', balances: [{ name, id: 'okb', precision: 18, isUtility: true }] } as TokenGroup,
    ];
    const entry = {
      transfer: { amount: '1.25', fee: '0.0001', from: ADDRESS, to: '0x' + '22'.repeat(20) },
    } as HistoryElement;

    expect(getHistoryValue(entry, 'okb', name, ADDRESS, true).value).toBe(1.2501);
    expect(getHistoryValue(entry, 'okb', name, ADDRESS).value).toBe(1.25);
  });
});
