import { describe, expect, it, vi } from 'vitest';
import { createSwap } from '@extension-base/api/substrate/sora/swap';
import type { Asset } from '@/sora/types';
import { SoraClient, XOR, VAL } from '@/sora/client';
import { SORA_NETWORK_NAME } from '@/consts/sora';

vi.mock('@extension-base/api/substrate', () => ({ getAssetOptions: (id: string) => id }));
vi.mock('@extension-base/api/substrate/sora', () => ({
  getSoraAsset: ({ tokenBalance }: { tokenBalance: { asset: Asset } }) => tokenBalance.asset,
}));

function fixture(decimalsA: number, decimalsB: number, quoteA: string, quoteB: string) {
  const assetA: Asset = { address: XOR, symbol: 'A', name: 'Asset A', decimals: decimalsA, isMintable: false };
  const assetB: Asset = { address: VAL, symbol: 'B', name: 'Asset B', decimals: decimalsB, isMintable: false };
  const client = new SoraClient();
  vi.spyOn(client.assets, 'getAssetInfo').mockImplementation(async (address) => address === XOR ? assetA : assetB);
  const send = vi.fn(async (_method: string, params: unknown[]) => ({
    amount: params[0] === 0 ? quoteA : quoteB,
    route: [XOR, VAL],
  }));
  client.provider = { send } as never;
  const state = {
    currentAccount: { address: 'selected-account' },
    balanceService: {
      getAccountBalance: () => [assetA, assetB].map((asset) => ({
        groupId: asset.address,
        asset,
        balances: [{ id: asset.address, name: SORA_NETWORK_NAME }],
      })),
    },
    networkService: {
      assetsMap: [assetA, assetB].map((asset) => ({ currencyId: asset.address, symbol: asset.symbol })),
    },
  };
  return { client, state, send };
}

describe('SORA swap quote limits use the asset scale shown in confirmation', () => {
  it.each([false, true])('quotes units of B for one A and vice versa (exact output: %s)', async (isExchangeB) => {
    const output = isExchangeB ? '2000000' : '8000000000000000000';
    const { client, state } = fixture(6, 18, output, output);
    const result = await createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '2', amountB: '8', isExchangeB, slippage: 0.5,
    }, client, state as never);
    expect(result.AToB).toBe('4');
    expect(result.BToA).toBe('0.25');
  });

  it('retains fractional rates when both tokens are indivisible', async () => {
    const { client, state } = fixture(0, 0, '1', '1');
    const result = await createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '8', isExchangeB: false, slippage: 0,
    }, client, state as never);
    expect(result.AToB).toBe('0.125');
    expect(result.BToA).toBe('8');
  });

  it.each([false, true])('refuses to round the requested amount down (exact output: %s)', async (isExchangeB) => {
    const { client, state, send } = fixture(6, 6, '1000000', '1000000');
    await expect(createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1.0000001', amountB: '1.0000001', isExchangeB, slippage: 0.5,
    }, client, state as never)).rejects.toThrow(/precision/);
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a registry address that differs from the SORA asset used to build the call', async () => {
    const { client, state, send } = fixture(18, 18, '1000000000000000000', '0');
    const rows = state.balanceService.getAccountBalance();
    rows[0].balances[0].id = '0x' + '01'.repeat(32);
    state.balanceService.getAccountBalance = () => rows;
    await expect(createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1', isExchangeB: false, slippage: 0.5,
    }, client, state as never)).rejects.toThrow(/asset identity/);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([6, 8, 18])('shows the minimum receive amount for a %i-decimal output asset', async (decimals) => {
    const unit = 10n ** BigInt(decimals);
    const { client, state, send } = fixture(18, decimals, String(2n * unit), String(19n * unit / 10n));
    const quote = await createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1', isExchangeB: false, slippage: 0.5,
    }, client, state as never);

    expect(quote.amountA).toBe('1');
    expect(quote.amountB).toBe('2');
    expect(quote.minMaxValue).toBe('1.99');
    expect(quote.swapOptions.swapDexId).toBe(0);
    expect(quote.route).toBe('A > B');
    expect(send.mock.calls[0][1][3]).toBe('1000000000000000000');
  });

  it.each([6, 8, 18])('shows the maximum spend amount for a %i-decimal input asset', async (decimals) => {
    const unit = 10n ** BigInt(decimals);
    const { client, state, send } = fixture(decimals, 18, String(15n * unit / 10n), String(16n * unit / 10n));
    const quote = await createSwap({
      assetAId: XOR, assetBId: VAL, amountB: '2', isExchangeB: true, slippage: 0.5,
    }, client, state as never);

    expect(quote.amountA).toBe('1.5');
    expect(quote.amountB).toBe('2');
    expect(quote.minMaxValue).toBe('1.5075');
    expect(quote.swapOptions.swapDexId).toBe(0);
    expect(quote.route).toBe('A > B');
    expect(send.mock.calls[0][1][3]).toBe('2000000000000000000');
  });

  it('shows whole-token minimums for an indivisible output asset', async () => {
    const { client, state } = fixture(18, 0, '200', '190');
    const quote = await createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1', isExchangeB: false, slippage: 0.5,
    }, client, state as never);

    expect(quote.amountB).toBe('200');
    expect(quote.minMaxValue).toBe('199');
  });

  it('shows whole-token maximums for an indivisible input asset', async () => {
    const { client, state } = fixture(0, 18, '200', '210');
    const quote = await createSwap({
      assetAId: XOR, assetBId: VAL, amountB: '2', isExchangeB: true, slippage: 0.5,
    }, client, state as never);

    expect(quote.amountA).toBe('200');
    expect(quote.minMaxValue).toBe('201');
  });
});

describe('SORA market selection', () => {
  it.each([true, false])('uses the available market if a sibling RPC fails (fixed output: %s)', async (output) => {
    const { client, state, send } = fixture(18, 18, '0', '2000000000000000000');
    send.mockRejectedValueOnce(new Error('Unavailable market'));
    const result = await createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1', amountB: '1', isExchangeB: output, slippage: 0.5,
    }, client, state as never);
    expect(result.swapOptions.swapDexId).toBe(1);
    expect(output ? result.amountA : result.amountB).toBe('2');
  });

  it.each([false, true])('compares the registered DEXes in exact units (fixed output: %s)', async (output) => {
    const { client, state, send } = fixture(18, 18, '0', '0');
    client.dex.ids = new Map([['base 3', 3], ['base 0', 0], ['base 2', 2]]);
    const intermediate = '0x' + '23'.repeat(32);
    send.mockImplementation(async (_, params) => ({
      amount: params[0] === 3 ? '1000000000000000001' : params[0] === 2 ? '999999999999999999' : '1000000000000000000',
      route: [XOR, intermediate, VAL],
    }));
    const quote = await createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1', amountB: '1', isExchangeB: output, slippage: 0.5,
    }, client, state as never);
    expect(quote.swapOptions.swapDexId).toBe(output ? 2 : 3);
    expect(quote.route).toBe(`A > ${intermediate} > B`);
    expect(send.mock.calls.map(([, params]) => params[0])).toEqual([0, 2, 3]);
  });

  it('does not manufacture a zero quote if every market is empty or offline', async () => {
    const { client, state, send } = fixture(18, 18, '0', '0');
    send.mockRejectedValueOnce(new Error('Unavailable market'));
    await expect(createSwap({
      assetAId: XOR, assetBId: VAL, amountA: '1', isExchangeB: false, slippage: 0.5,
    }, client, state as never)).rejects.toThrow('No SORA quote');
  });
});
