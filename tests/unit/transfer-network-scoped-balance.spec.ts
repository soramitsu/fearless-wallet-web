import { APIItemState } from '@extension-base/api/types/networks';
import BalanceService from '@extension-base/services/balance-service';
import { makeTransfer } from '@extension-base/api/substrate/transfer';
import { getSoraAsset } from '@extension-base/api/substrate/sora';
import { getBalanceItem } from '@extension-base/background/handlers/utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BalanceItem } from '@extension-base/api/evm/types';
import type { TokenGroup } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';

const mocks = vi.hoisted(() => ({ signAndSendExtrinsic: vi.fn() }));

vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } }));
vi.mock('@extension-base/api/substrate/shared/signAndSendExtrinsic', () => ({
  signAndSendExtrinsic: mocks.signAndSendExtrinsic,
}));
vi.mock('@extension-base/api/substrate', () => ({
  getAssetOptions: () => ({}),
  getPrecisionValue: (amount: string) => amount,
}));

const DOT = '887a17c7-1370-4de0-97dd-5422e294fa75';
const DAI = '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1';
const ADDRESS = 'substrate-wallet';
const ASSET_HUB_CHAIN_ID = '68d56f15f85d3136970ec16946040bc1752654e906147f7e43e9d539d7c3de2f';

const group = (id: string, network: string, relayChain: string, transferable: string): TokenGroup =>
  ({
    groupId: id,
    mainNetwork: network,
    symbol: 'dot',
    tokenName: 'Polkadot',
    relayChain,
    icon: 'dot',
    providers: [],
    balances: [
      {
        state: APIItemState.READY,
        name: network.toLowerCase(),
        id,
        symbol: 'dot',
        precision: 10,
        type: 'normal',
        icon: network,
        transferable,
        total: transferable,
      } as BalanceItem,
    ],
  }) as TokenGroup;

function serviceWith(groups: TokenGroup[]) {
  const service = new BalanceService({ networkService: { networkValues: [] } } as unknown as State);

  service.balanceMap[ADDRESS] = groups;

  return service;
}

describe('background token lookup with a shared registry id', () => {
  beforeEach(() => mocks.signAndSendExtrinsic.mockReset());

  it('selects the group of the requested network and keeps the legacy first match without one', () => {
    const service = serviceWith([
      group(DOT, 'Polkadot', 'polkadot', '2'),
      group(DOT, 'Polkadot AssetHub', 'polkadot', '0.5'),
      group(DAI, 'Arbitrum One', 'ethereum', '1'),
      group(DAI, 'OP Mainnet', 'ethereum', '25'),
    ]);

    expect(service.getTokenBalance(ADDRESS, DOT, 'polkadot', 'Polkadot AssetHub').balances[0].name).toBe(
      'polkadot assethub'
    );
    expect(service.getTokenBalance(ADDRESS, DAI, 'ethereum', 'op mainnet').balances[0].transferable).toBe('25');
    expect(service.getTokenBalance(ADDRESS, DAI, 'ethereum', 'Arbitrum One').balances[0].transferable).toBe('1');

    // Callers that do not know the network keep the previous behaviour.
    expect(service.getTokenBalance(ADDRESS, DOT, 'polkadot').balances[0].name).toBe('polkadot');
    // An unknown network falls back instead of failing.
    expect(service.getTokenBalance(ADDRESS, DAI, 'ethereum', 'Optimism').balances[0].name).toBe('arbitrum one');
  });

  // local-selection supplement: the group search and the row search must agree on the asset.
  it('returns the requested asset\'s row, never a shadowing or other-network row', () => {
    const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
    const bridged = '0x0000000000000000000000000000000000000bad';
    const shadowed = group(USDT, 'Ethereum', 'ethereum', '5');
    shadowed.balances.unshift({ ...shadowed.balances[0], id: bridged, precision: 18, transferable: '900' });
    const elsewhere = group(DAI, 'Arbitrum One', 'ethereum', '1');
    elsewhere.balances.push({ ...elsewhere.balances[0], id: bridged, name: 'op mainnet', precision: 6 });
    const service = serviceWith([shadowed, elsewhere]);

    const usdt = service.getTokenBalance(ADDRESS, USDT, 'ethereum', 'Ethereum');
    expect(getBalanceItem(usdt.balances, 'Ethereum', USDT)).toMatchObject({ id: USDT, precision: 10, transferable: '5' });

    // No group holds DAI on OP Mainnet. The fallback group's OP Mainnet row is another asset and is not used.
    const dai = service.getTokenBalance(ADDRESS, DAI, 'ethereum', 'OP Mainnet');
    expect(getBalanceItem(dai.balances, 'OP Mainnet', DAI)).toBeUndefined();
  });

  it('builds a SORA asset from the requested asset\'s row', () => {
    const xor = { name: 'SORA Mainnet', id: 'xor', currencyId: '0x0200000000', symbol: 'XOR', precision: 18 } as BalanceItem;
    const other = { ...xor, id: 'other', currencyId: '0x02bad', precision: 6 } as BalanceItem;
    const tokenBalance = { balances: [other, xor] } as unknown as TokenGroup;

    expect(getSoraAsset({ assetId: 'xor', network: 'SORA Mainnet', tokenBalance })).toMatchObject({
      address: '0x0200000000', decimals: 18,
    });
  });

  it('builds a Polkadot AssetHub DOT transfer from the AssetHub balance', async () => {
    const relayTransfer = vi.fn(() => 'polkadot-extrinsic');
    const assetHubExtrinsic = { paymentInfo: vi.fn(async () => ({ partialFee: '1234' })) };
    const assetHubTransfer = vi.fn(() => assetHubExtrinsic);
    const service = serviceWith([group(DOT, 'Polkadot', 'polkadot', '2'), group(DOT, 'Polkadot AssetHub', 'polkadot', '0.5')]);
    const state = {
      balanceService: service,
      keyringService: { getSubstrateAddress: () => ADDRESS },
      networkService: {
        assetsMap: {},
        networksGithub: [{ name: 'Polkadot AssetHub', assets: [{ precision: 10 }] }],
        getNetworkJson: (name: string) => (name === 'Polkadot AssetHub' ? { chainId: ASSET_HUB_CHAIN_ID } : undefined),
      },
      getSubstrateApiMap: {
        polkadot: { api: { isReady: Promise.resolve(), tx: { balances: { transferAllowDeath: relayTransfer } } } },
        'polkadot assethub': {
          api: { isReady: Promise.resolve(), tx: { balances: { transferAllowDeath: assetHubTransfer } } },
        },
      },
    } as unknown as State;

    await makeTransfer({
      amount: '0.25',
      approvedMaxFee: '0.0000001234',
      assetId: DOT,
      from: ADDRESS,
      isMobile: false,
      networkKey: 'Polkadot AssetHub',
      state,
      to: 'recipient',
    });

    expect(assetHubTransfer).toHaveBeenCalledWith('recipient', '0.25');
    expect(relayTransfer).not.toHaveBeenCalled();
    expect(mocks.signAndSendExtrinsic).toHaveBeenCalledWith(
      expect.objectContaining({ extrinsic: assetHubExtrinsic, chainId: ASSET_HUB_CHAIN_ID }),
      state
    );
  });
});
