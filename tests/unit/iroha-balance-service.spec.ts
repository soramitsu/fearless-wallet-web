import { getMockAssets } from '@extension-base/background/helpers/assets';
import { APIItemState } from '@extension-base/api/types/networks';
import BalanceService from '@extension-base/services/balance-service';
import IrohaBalanceService, {
  type IrohaBalanceClient,
} from '@extension-base/services/balance-service/IrohaBalanceService';
import { irohaNodeCapabilities, PUBLIC_ROUTE } from '../helpers/irohaRouting';
import type State from '@extension-base/background/handlers/State';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { WalletEcosystem } from '@/interfaces';

type Fixture = {
  vectors: Array<{
    expected: {
      iroha: {
        nexus: { i105: string };
        taira: { i105: string; publicKeyHex: string };
      };
    };
  }>;
};

const fixture = (await import('../../docs/universal-wallet-v2-vectors.json', { assert: { type: 'json' } })) as Fixture;

const TAIRA_ACCOUNT_ID = fixture.vectors[0].expected.iroha.taira.i105;
const NEXUS_ACCOUNT_ID = fixture.vectors[0].expected.iroha.nexus.i105;
const SUBSTRATE_ADDRESS = 'substrate-address';
const TAIRA_CHAIN_ID = 'fc56984b-2be7-431d-840e-21514d1883f0';
const TAIRA_XOR_ASSET_ID = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const TAIRA_VAL_ASSET_ID = '7YWHMfk9JZeLQPBznJqwr8fh9fUo';

const irohaNetwork = (name: string, chainId: string): NetworkJson => {
  const isTaira = name === 'Taira';

  return {
    active: true,
    addressPrefix: 0,
    assets: [
      {
        color: '#1b6f5c',
        icon: 'xor',
        id: isTaira ? TAIRA_XOR_ASSET_ID : '6QkzMtaz7jvBUWnMcuqmR59X4JU2',
        isNative: true,
        isUtility: true,
        name: 'XOR',
        precision: 9,
        priceId: 'XOR',
        providers: [],
        staking: '',
        symbol: 'XOR',
        tonType: 'normal',
        type: 'iroha',
      },
    ],
    chain: name,
    chainId,
    currentProvider: '',
    customNodes: [],
    disabled: false,
    ecosystem: 'iroha',
    favorite: [],
    genesisHash: chainId,
    icon: 'iroha',
    key: name,
    name,
    nodes: [],
    providers: {},
    ss58Format: 0,
    types: { name, url: '' },
  } as unknown as NetworkJson;
};

const routeBody = <TBody>(body: TBody) => ({
  body:
    typeof body === 'object' && body !== null && 'items' in body
      ? { next_cursor: null, ...body }
      : body,
  contentType: 'application/json',
  headers: {},
  status: 200,
});

const createState = (networks: NetworkJson[], balanceMap: Record<string, TokenGroup[]> = {}) => {
  const updateBalanceStore = vi.fn();
  const publishBalance = vi.fn();
  const networkMap = networks.reduce<Record<string, NetworkJson>>((result, network) => {
    result[network.name] = network;

    return result;
  }, {});
  const state = {
    balanceService: {
      balanceMap,
      publishBalance,
      updateBalanceStore,
    },
    networkService: {
      activeNetworkByEcosystem: {
        iroha: networks,
      },
      networkMap,
    },
    timeoutService: {
      lazyNext: (_key: string, callback: () => void) => callback(),
    },
  } as unknown as State;

  return { publishBalance, state, updateBalanceStore };
};

describe('IrohaBalanceService', () => {
  it('fetches Taira assets through Torii and updates the local balance map', async () => {
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { publishBalance, state, updateBalanceStore } = createState([taira]);
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            {
              account_id: TAIRA_ACCOUNT_ID,
              asset: TAIRA_XOR_ASSET_ID,
              quantity: '340282366920938463463374607431768211455',
              scope: 'global',
            },
          ],
        })
      ),
      getAssetDefinitions: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            {
              id: TAIRA_XOR_ASSET_ID,
              metadata: { symbol: 'XOR' },
              name: 'SORA XOR',
              spec: { scale: 9 },
            },
          ],
        })
      ),
    };
    const clientFactory = vi.fn(() => client);
    const service = new IrohaBalanceService(state, clientFactory);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        irohaAddress: TAIRA_ACCOUNT_ID,
        networks: ['taira'],
      })
    ).resolves.toEqual([
      {
        assetId: TAIRA_XOR_ASSET_ID,
        balance: '340282366920938463463374607431768211455',
        network: 'Taira',
      },
    ]);

    expect(clientFactory).toHaveBeenCalledWith(taira, 'taira');
    expect(client.getAccountAssets).toHaveBeenCalledWith(TAIRA_ACCOUNT_ID, { cursor: undefined, limit: 100 });
    expect(client.getAssetDefinitions).toHaveBeenCalledWith({ cursor: undefined, limit: 100 });
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      free: '340282366920938463463374607431768211455',
      precision: 9,
      relayChain: 'iroha',
      state: APIItemState.READY,
      symbol: 'XOR',
      total: '340282366920938463463374607431768211455',
      type: 'iroha',
    });
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Taira',
      expect.objectContaining({ total: '340282366920938463463374607431768211455' }),
      SUBSTRATE_ADDRESS
    );
    expect(publishBalance).toHaveBeenCalled();
  });

  it('joins account asset and definition pages through Torii cursors', async () => {
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const getAccountAssets = vi
      .fn()
      .mockResolvedValueOnce(
        routeBody({
          next_cursor: 'page-2',
          items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '1.5', scope: 'global' }],
        })
      )
      .mockResolvedValueOnce(
        routeBody({
          items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '2.25', scope: 'dataspace:7' }],
        })
      );
    const getAssetDefinitions = vi
      .fn()
      .mockResolvedValueOnce(
        routeBody({ next_cursor: 'defs-2', items: [{ id: '5HFTUK41MFWnFdeHo5XySHC7PQun', name: 'Kina', spec: { scale: 2 } }] })
      )
      .mockResolvedValueOnce(routeBody({ items: [{ id: TAIRA_XOR_ASSET_ID, name: 'XOR', spec: { scale: 9 } }] }));
    const client: IrohaBalanceClient = {
      getAccountAssets: getAccountAssets as IrohaBalanceClient['getAccountAssets'],
      getAssetDefinitions: getAssetDefinitions as IrohaBalanceClient['getAssetDefinitions'],
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '3.75', network: 'Taira' }]);

    expect(getAccountAssets).toHaveBeenNthCalledWith(2, TAIRA_ACCOUNT_ID, { cursor: 'page-2', limit: 100 });
    expect(getAssetDefinitions).toHaveBeenNthCalledWith(2, { cursor: 'defs-2', limit: 100 });
  });

  it.each([
    ['missing', null],
    ['mismatched', 8],
  ] as const)('fails a zero-balance Taira read closed when the native Torii scale is %s', async (_label, scale) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(routeBody({ items: [] })),
      getAssetDefinitions: vi
        .fn()
        .mockResolvedValue(routeBody({ items: [{ id: TAIRA_XOR_ASSET_ID, name: 'XOR', spec: { scale } }] })),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([]);

    expect(client.getAssetDefinitions).toHaveBeenCalled();
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      id: TAIRA_XOR_ASSET_ID,
      state: APIItemState.ERROR,
    });
    // Nothing was read, so the balance is unknown, not a guessed 0.
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      total: undefined, transferable: undefined, free: undefined, timestamp: undefined,
    });
    warn.mockRestore();
  });

  // Seeded groups are named after their network, not "iroha": reads went into a second group, the seeded one stayed
  // pending, and a failed read did not find the amount read before.
  it('reads into the group seeded for the network and keeps its earlier amount when a read fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const seeded = getMockAssets({ Taira: taira }, WalletEcosystem.Iroha);
    const { state } = createState([taira], { [SUBSTRATE_ADDRESS]: seeded });
    const getAccountAssets = vi.fn().mockResolvedValue(routeBody({
      items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '2.5', scope: 'global' }],
    }));
    const client: IrohaBalanceClient = {
      getAccountAssets,
      getAssetDefinitions: vi.fn().mockResolvedValue(routeBody({ items: [{ id: TAIRA_XOR_ASSET_ID, name: 'XOR', spec: { scale: 9 } }] })),
    };
    const service = new IrohaBalanceService(state, vi.fn(() => client));
    const read = () => service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] });

    await read();
    const groups = state.balanceService.balanceMap[SUBSTRATE_ADDRESS];
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ groupId: TAIRA_XOR_ASSET_ID, relayChain: 'iroha' });
    expect(groups[0].balances).toEqual([expect.objectContaining({ state: APIItemState.READY, total: '2.5' })]);

    getAccountAssets.mockRejectedValueOnce(new Error('Torii is unavailable'));
    await expect(read()).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '2.5', network: 'Taira' }]);
    expect(groups).toHaveLength(1);
    expect(groups[0].balances).toEqual([expect.objectContaining({ state: APIItemState.ERROR, total: '2.5' })]);
    warn.mockRestore();
  });

  it('fails closed when account asset pages do not end within the page bound', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const getAccountAssets = vi.fn().mockResolvedValue(
      routeBody({
        next_cursor: 'more',
        items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '1', scope: 'global' }],
      })
    );
    const getAssetDefinitions = vi.fn();
    const client: IrohaBalanceClient = {
      getAccountAssets: getAccountAssets as IrohaBalanceClient['getAccountAssets'],
      getAssetDefinitions: getAssetDefinitions as IrohaBalanceClient['getAssetDefinitions'],
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([]);

    expect(getAccountAssets).toHaveBeenCalledTimes(10);
    expect(getAccountAssets).toHaveBeenNthCalledWith(1, TAIRA_ACCOUNT_ID, { cursor: undefined, limit: 100 });
    expect(getAccountAssets).toHaveBeenNthCalledWith(2, TAIRA_ACCOUNT_ID, { cursor: 'more', limit: 100 });
    expect(getAssetDefinitions).not.toHaveBeenCalled();
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0].state).toBe(APIItemState.ERROR);
    warn.mockRestore();
  });

  it('fails closed when definition pages do not end within the page bound', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const getAssetDefinitions = vi.fn().mockResolvedValue(
      routeBody({ next_cursor: 'more', items: [{ id: TAIRA_XOR_ASSET_ID, name: 'XOR', spec: { scale: 9 } }] })
    );
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '123', scope: 'global' }],
        })
      ),
      getAssetDefinitions: getAssetDefinitions as IrohaBalanceClient['getAssetDefinitions'],
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([]);

    expect(getAssetDefinitions).toHaveBeenCalledTimes(20);
    expect(getAssetDefinitions).toHaveBeenLastCalledWith({ cursor: 'more', limit: 100 });
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0].state).toBe(APIItemState.ERROR);
    warn.mockRestore();
  });

  it('adds scoped Torii quantities exactly without floating-point rounding', async () => {
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            { account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '0.1', scope: 'global' },
            { account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '0.2', scope: 'dataspace:1' },
          ],
        })
      ),
      getAssetDefinitions: vi.fn().mockResolvedValue(
        routeBody({ items: [{ id: TAIRA_XOR_ASSET_ID, metadata: { symbol: 'XOR' }, spec: { scale: 9 } }] })
      ),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '0.3', network: 'Taira' }]);
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      state: APIItemState.READY,
      total: '0.3',
    });
  });

  it('normalizes an exact scoped sum before enforcing the Iroha Numeric bound', async () => {
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const maximum = (1n << 511n) - 1n;
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            {
              account_id: TAIRA_ACCOUNT_ID,
              asset: TAIRA_XOR_ASSET_ID,
              quantity: (maximum - 1n).toString(),
              scope: 'global',
            },
            { account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '0.1', scope: 'dataspace:1' },
            { account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '0.9', scope: 'dataspace:2' },
          ],
        })
      ),
      getAssetDefinitions: vi.fn().mockResolvedValue(
        routeBody({ items: [{ id: TAIRA_XOR_ASSET_ID, metadata: { symbol: 'XOR' }, spec: { scale: 9 } }] })
      ),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: maximum.toString(), network: 'Taira' }]);
  });

  it('fails every malformed or compatibility account-asset row closed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const canonical = {
      account_id: TAIRA_ACCOUNT_ID,
      asset: TAIRA_XOR_ASSET_ID,
      quantity: '1',
      scope: 'global',
    };
    const malformed = [
      { ...canonical, account_id: NEXUS_ACCOUNT_ID },
      { asset: TAIRA_XOR_ASSET_ID, quantity: '1', scope: 'global' },
      { ...canonical, accountId: TAIRA_ACCOUNT_ID },
      { ...canonical, asset_id: TAIRA_XOR_ASSET_ID },
      { ...canonical, assetName: 'XOR' },
      { ...canonical, asset: 'not-canonical' },
      { ...canonical, value: '1' },
      { account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '1' },
      { ...canonical, scope: 'dataspace:01' },
      { ...canonical, quantity: ' 1' },
      { ...canonical, quantity: '1.0' },
      { ...canonical, quantity: '1e0' },
      { ...canonical, quantity: (1n << 511n).toString() },
    ];

    try {
      for (const item of malformed) {
        const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
        const { state } = createState([taira]);
        const client: IrohaBalanceClient = {
          getAccountAssets: vi.fn().mockResolvedValue(routeBody({ items: [item] })),
          getAssetDefinitions: vi.fn(),
        };
        const service = new IrohaBalanceService(
          state,
          vi.fn(() => client)
        );

        await expect(
          service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
        ).resolves.toEqual([]);
        expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0].state).toBe(APIItemState.ERROR);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('fails closed when Torii repeats an asset and scope in one snapshot', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const duplicate = {
      account_id: TAIRA_ACCOUNT_ID,
      asset: TAIRA_XOR_ASSET_ID,
      quantity: '1',
      scope: 'global',
    };
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(routeBody({ items: [duplicate, duplicate] })),
      getAssetDefinitions: vi.fn(),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([]);
    expect(client.getAssetDefinitions).not.toHaveBeenCalled();
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0].state).toBe(APIItemState.ERROR);
    warn.mockRestore();
  });

  it('fails closed when Torii returns a non-canonical Taira definition id', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '1', scope: 'global' }],
        })
      ),
      getAssetDefinitions: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            { id: TAIRA_XOR_ASSET_ID, spec: { scale: 9 } },
            { id: 'xor#universal', spec: { scale: 9 } },
          ],
        })
      ),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([]);
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0].state).toBe(APIItemState.ERROR);
    warn.mockRestore();
  });

  it('fails closed when individually valid scoped quantities overflow Iroha Numeric when added', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state } = createState([taira]);
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            {
              account_id: TAIRA_ACCOUNT_ID,
              asset: TAIRA_XOR_ASSET_ID,
              quantity: ((1n << 511n) - 1n).toString(),
              scope: 'global',
            },
            { account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '1', scope: 'dataspace:1' },
          ],
        })
      ),
      getAssetDefinitions: vi.fn(),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([]);
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0].state).toBe(APIItemState.ERROR);
    warn.mockRestore();
  });

  it('refreshes a token group restored from the balance cache to the network asset icon and price', async () => {
    const xorIcon = 'https://raw.githubusercontent.com/soramitsu/fearless-wallet-web/master/remote-config/production/icons/tokens/coloured/XOR.svg';
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    taira.assets[0] = { ...taira.assets[0], icon: xorIcon, priceId: '' };
    const cachedGroup = {
      balances: [{ id: TAIRA_XOR_ASSET_ID, name: 'Taira', state: APIItemState.READY, symbol: 'XOR', total: '7' }],
      groupId: TAIRA_XOR_ASSET_ID,
      icon: 'xor',
      mainNetwork: 'Taira',
      priceId: 'xor',
      providers: [],
      relayChain: 'iroha',
      symbol: 'XOR',
      tokenName: 'XOR',
    } as TokenGroup;
    const { state } = createState([taira], { [SUBSTRATE_ADDRESS]: [cachedGroup] });
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValue(
        routeBody({
          items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '9', scope: 'global' }],
        })
      ),
      getAssetDefinitions: vi.fn().mockResolvedValue(
        routeBody({ items: [{ id: TAIRA_XOR_ASSET_ID, name: 'XOR', spec: { scale: 9 } }] })
      ),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] });

    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS]).toEqual([cachedGroup]);
    expect(cachedGroup).toMatchObject({ icon: xorIcon, priceId: undefined });
  });

  it('keeps cached balances stale when definition retrieval fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const existingGroup = {
      balances: [{ id: TAIRA_XOR_ASSET_ID, name: 'Taira', state: APIItemState.READY, symbol: 'XOR', total: '7' }],
      groupId: TAIRA_XOR_ASSET_ID,
      icon: 'xor',
      mainNetwork: 'Taira',
      priceId: 'XOR',
      providers: [],
      relayChain: 'iroha',
      symbol: 'XOR',
      tokenName: 'XOR',
    } as TokenGroup;
    const { state } = createState([taira], { [SUBSTRATE_ADDRESS]: [existingGroup] });
    const client: IrohaBalanceClient = {
      getAccountAssets: vi
        .fn()
        .mockResolvedValue(
          routeBody({
            items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '9', scope: 'global' }],
          })
        ),
      getAssetDefinitions: vi.fn().mockRejectedValue(new Error('definitions_down')),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '7', network: 'Taira' }]);

    expect(existingGroup.balances[0]).toMatchObject({ state: APIItemState.ERROR, total: '7' });
    warn.mockRestore();
  });

  it('fails an incomplete definition snapshot closed and keeps the prior balance stale', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const existingGroup = {
      balances: [{ id: TAIRA_XOR_ASSET_ID, name: 'Taira', state: APIItemState.READY, symbol: 'XOR', total: '7' }],
      groupId: TAIRA_XOR_ASSET_ID,
      icon: 'xor',
      mainNetwork: 'Taira',
      priceId: 'XOR',
      providers: [],
      relayChain: 'iroha',
      symbol: 'XOR',
      tokenName: 'XOR',
    } as TokenGroup;
    const repeatedPage = Array.from({ length: 200 }, (_, index) => ({ id: `other-${index}#wonderland` }));
    const { state } = createState([taira], { [SUBSTRATE_ADDRESS]: [existingGroup] });
    // Malformed definition ids fail the snapshot on the first page, before any further cursor walk.
    const getAssetDefinitions = vi.fn().mockResolvedValue(routeBody({ next_cursor: 'more', items: repeatedPage }));
    const client: IrohaBalanceClient = {
      getAccountAssets: vi
        .fn()
        .mockResolvedValue(
          routeBody({
            items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity: '9', scope: 'global' }],
          })
        ),
      getAssetDefinitions,
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '7', network: 'Taira' }]);

    expect(getAssetDefinitions).toHaveBeenCalledTimes(1);
    expect(existingGroup.balances[0]).toMatchObject({ state: APIItemState.ERROR, total: '7' });
    warn.mockRestore();
  });

  it('keeps cached Iroha balances when Torii balance reads fail', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const existingGroup = {
      balances: [
        {
          id: TAIRA_XOR_ASSET_ID,
          name: 'Taira',
          state: APIItemState.READY,
          symbol: 'XOR',
          total: '7',
        },
      ],
      groupId: TAIRA_XOR_ASSET_ID,
      icon: 'xor',
      mainNetwork: 'Taira',
      priceId: 'XOR',
      providers: [],
      relayChain: 'iroha',
      symbol: 'XOR',
      tokenName: 'XOR',
    } as TokenGroup;
    const { state, updateBalanceStore } = createState([taira], { [SUBSTRATE_ADDRESS]: [existingGroup] });
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockRejectedValue(new Error('torii_down')),
      getAssetDefinitions: vi.fn(),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        irohaAddress: TAIRA_ACCOUNT_ID,
        networks: ['taira'],
      })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '7', network: 'Taira' }]);

    expect(existingGroup.balances[0].state).toBe(APIItemState.ERROR);
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Taira',
      expect.objectContaining({ state: APIItemState.ERROR, total: '7' }),
      SUBSTRATE_ADDRESS
    );

    warn.mockRestore();
  });

  it('does not zero cached assets when a 2xx fanout read is incomplete', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const existingGroup = {
      balances: [
        {
          id: '7YWHMfk9JZeLQPBznJqwr8fh9fUo',
          name: 'Taira',
          state: APIItemState.READY,
          symbol: 'VAL',
          total: '19',
        },
      ],
      groupId: '7YWHMfk9JZeLQPBznJqwr8fh9fUo',
      icon: 'iroha',
      mainNetwork: 'Taira',
      providers: [],
      relayChain: 'iroha',
      symbol: 'VAL',
      tokenName: 'VAL',
    } as TokenGroup;
    const { state, updateBalanceStore } = createState([taira], { [SUBSTRATE_ADDRESS]: [existingGroup] });
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockRejectedValue(new Error('iroha_torii_partial_response')),
      getAssetDefinitions: vi.fn(),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await expect(
      service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] })
    ).resolves.toEqual([{ assetId: '7YWHMfk9JZeLQPBznJqwr8fh9fUo', balance: '19', network: 'Taira' }]);

    expect(existingGroup.balances[0]).toMatchObject({ state: APIItemState.ERROR, total: '19' });
    expect(updateBalanceStore).not.toHaveBeenCalledWith(
      'Taira',
      expect.objectContaining({ id: '7YWHMfk9JZeLQPBznJqwr8fh9fUo', total: '0' }),
      SUBSTRATE_ADDRESS
    );
    warn.mockRestore();
  });

  it('zeros a formerly held asset definition when a later complete page omits it', async () => {
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state, updateBalanceStore } = createState([taira]);
    const getAccountAssets = vi
      .fn()
      .mockResolvedValueOnce(
        routeBody({
          items: [{ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_VAL_ASSET_ID, quantity: '19', scope: 'global' }],
        })
      )
      .mockResolvedValueOnce(routeBody({ items: [] }));
    const client: IrohaBalanceClient = {
      getAccountAssets: getAccountAssets as IrohaBalanceClient['getAccountAssets'],
      getAssetDefinitions: vi.fn().mockResolvedValue(
        routeBody({
          items: [
            { id: TAIRA_VAL_ASSET_ID, metadata: { symbol: 'VAL' }, spec: { scale: 6 } },
            { id: TAIRA_XOR_ASSET_ID, metadata: { symbol: 'XOR' }, spec: { scale: 9 } },
          ],
        })
      ),
    };
    const service = new IrohaBalanceService(
      state,
      vi.fn(() => client)
    );

    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] });
    await service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID, networks: ['taira'] });

    const token = state.balanceService.balanceMap[SUBSTRATE_ADDRESS].find(
      ({ groupId }) => groupId === TAIRA_VAL_ASSET_ID
    )
      ?.balances[0];
    expect(token).toMatchObject({
      id: TAIRA_VAL_ASSET_ID,
      state: APIItemState.READY,
      total: '0',
      transferable: '0',
    });
    expect(updateBalanceStore).toHaveBeenCalledWith(
      'Taira',
      expect.objectContaining({ id: TAIRA_VAL_ASSET_ID, state: APIItemState.READY, total: '0' }),
      SUBSTRATE_ADDRESS
    );
  });

  it('reads Minamoto XOR at nine decimals without using Taira balances', async () => {
    const nexus = irohaNetwork('Minamoto', 'sora:nexus:global');
    const { state } = createState([nexus]);
    const asset = nexus.assets[0].id;
    const client = {
      getAccountAssets: vi.fn().mockResolvedValue(routeBody({ items: [
        { asset, account_id: NEXUS_ACCOUNT_ID, quantity: '1.123456789', scope: 'global' },
      ] })),
      getAssetDefinitions: vi.fn().mockResolvedValue(routeBody({ items: [
        { id: asset, name: 'XOR', alias: 'xor#universal', spec: { scale: 9 } },
      ] })),
    };
    const service = new IrohaBalanceService(state, () => client);
    const balances = await service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: NEXUS_ACCOUNT_ID });
    expect(balances).toEqual([expect.objectContaining({ assetId: asset, balance: '1.123456789' })]);
    expect(client.getAccountAssets).toHaveBeenCalledWith(NEXUS_ACCOUNT_ID, expect.anything());
  });

  it.each([
    ['its wallet accounts', true],
    ['its first Iroha fields only', false],
  ])('reads the live Taira account of a wallet that 4.2.13 saved with %s', async (_label, asMember) => {
    const network = irohaNetwork('Taira', UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId);
    const { state } = createState([network]);
    const saved = 'testQﾌｹﾛ3ﾁwMﾘJPTﾉyk5ﾗDﾅｴxｳW9RﾐdEDjZyﾇ3ｼﾘﾂLfbﾘijｺcxyヱr8Sc8ﾖnjujf4KGWM1';
    const { publicKeyHex } = fixture.vectors[0].expected.iroha.taira;
    const publicAccounts = asMember ? [{ ecosystem: 'iroha', chainId: network.chainId, address: saved, publicKeyHex }] : [];
    const meta = { irohaAddress: saved, irohaPublicKeyHex: publicKeyHex, universalWallet: { publicAccounts } };
    Object.assign(state, { keyringService: { getAllMainAccounts: () => [{ address: SUBSTRATE_ADDRESS, meta }] } });
    const assetId = network.assets[0].id;
    const client = {
      getAccountAssets: vi.fn().mockResolvedValue(routeBody({ items: [
        { asset: assetId, account_id: TAIRA_ACCOUNT_ID, quantity: '2.5', scope: 'global' },
      ] })),
      getAssetDefinitions: vi.fn().mockResolvedValue(routeBody({ items: [{ id: assetId, name: 'XOR', spec: { scale: 9 } }] })),
    };

    await expect(new IrohaBalanceService(state, () => client).fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: saved }))
      .resolves.toMatchObject([{ assetId, balance: '2.5' }]);
    expect(client.getAccountAssets).toHaveBeenCalledWith(TAIRA_ACCOUNT_ID, expect.anything());
  });

  it('uses a legacy public key only when no dedicated Minamoto account exists', async () => {
    const network = irohaNetwork('Minamoto', 'sora:nexus:global');
    const { state } = createState([network]);
    const members: { ecosystem: string; chainId: string; address: string; publicKeyHex: string }[] = [];
    const meta = { irohaPublicKeyHex: fixture.vectors[0].expected.iroha.taira.publicKeyHex, universalWallet: { publicAccounts: members } };
    Object.assign(state, { keyringService: { getAllMainAccounts: () => [{ address: SUBSTRATE_ADDRESS, meta }] } });
    const assetId = network.assets[0].id;
    const client = {
      getAccountAssets: vi.fn().mockResolvedValue(routeBody({ items: [] })),
      getAssetDefinitions: vi.fn().mockResolvedValue(routeBody({ items: [
        { id: assetId, name: 'XOR', alias: 'xor#universal', spec: { scale: 9 } },
      ] })),
    };
    const service = new IrohaBalanceService(state, () => client);
    const refresh = () => service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: TAIRA_ACCOUNT_ID });
    await expect(refresh()).resolves.toMatchObject([{ assetId, balance: '0' }]);
    expect(client.getAccountAssets).toHaveBeenCalledWith(NEXUS_ACCOUNT_ID, expect.anything());
    members.push({ ecosystem: 'iroha', chainId: network.chainId, address: NEXUS_ACCOUNT_ID, publicKeyHex: '11'.repeat(32) });
    await expect(refresh()).resolves.toEqual([]);
    members[0].publicKeyHex = meta.irohaPublicKeyHex;
    members.push({ ...members[0] });
    await expect(refresh()).resolves.toEqual([]);
    expect(client.getAccountAssets).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['genesis', UNIVERSAL_WALLET_IROHA_NETWORKS.taira.networkId, 753, {}],
    ['prefix', UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.networkId, 369, {}],
    ['data model', UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.networkId, 753, { data_model_version: 5 }],
  ] as const)('checks the Minamoto %s before sending an account address with the default client', async (_, id, prefix, node) => {
    const network = irohaNetwork('Minamoto', 'sora:nexus:global');
    network.currentProvider = 'stale';
    network.providers = { stale: 'https://stale.example' };
    const assetId = network.assets[0].id;
    const cached = {
      groupId: assetId,
      relayChain: 'iroha',
      balances: [{ id: assetId, name: network.name, symbol: 'XOR', total: '7', state: APIItemState.READY }],
    } as TokenGroup;
    const { state } = createState([network], { [SUBSTRATE_ADDRESS]: [cached] });
    const fetchFn = vi.fn(async (url: string | URL, _init?: RequestInit) => new Response(JSON.stringify(
      String(url).endsWith('/v1/node/capabilities') ? { ...irohaNodeCapabilities('nexus'), ...node } : { network_id: id, network_prefix: prefix }
    ), { headers: { 'content-type': 'application/json' } }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', fetchFn);
    try {
      const service = new IrohaBalanceService(state);
      await expect(service.fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: NEXUS_ACCOUNT_ID }))
        .resolves.toEqual([{ assetId, balance: '7', network: 'Minamoto' }]);
      expect(fetchFn.mock.calls.map(([url]) => String(url)).sort()).toEqual([
        'https://minamoto.sora.org/v1/accounts/capabilities', 'https://minamoto.sora.org/v1/node/capabilities',
      ]);
      expect(fetchFn.mock.calls.every(([, init]) => init?.method === 'GET' && init.redirect === 'error')).toBe(true);
      expect(warn).toHaveBeenCalledWith('Failed to fetch Iroha balance, keeping cached balances');
      expect(cached.balances[0]).toMatchObject({ state: APIItemState.ERROR, total: '7' });
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });

  it.each([['Taira', 'taira', TAIRA_ACCOUNT_ID], ['Minamoto', 'nexus', NEXUS_ACCOUNT_ID]] as const)(
    'reads %s balances from a node with a transaction schema this build cannot sign for',
    async (name, key, account) => {
      const { chainId, chainDiscriminant, nativeAsset, networkId } = UNIVERSAL_WALLET_IROHA_NETWORKS[key];
      const network = irohaNetwork(name, chainId);
      const { state } = createState([network]);
      const node = { ...irohaNodeCapabilities(key), signed_transaction_schema_hash_hex: '00'.repeat(16) };
      const answers: Record<string, unknown> = {
        '/v1/accounts/capabilities': { network_id: networkId, network_prefix: chainDiscriminant },
        '/v1/node/capabilities': node,
        [`/v1/accounts/${account}/assets`]: {
          items: [{ account_id: account, asset: nativeAsset.id, quantity: '7', scope: 'global' }], next_cursor: null,
        },
        '/v1/assets/definitions': {
          items: [{ id: nativeAsset.id, name: 'XOR', spec: { scale: nativeAsset.decimals } }], next_cursor: null,
        },
      };
      vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => new Response(
        JSON.stringify(answers[decodeURIComponent(new URL(String(url)).pathname)]),
        { headers: { 'content-type': 'application/json', ...PUBLIC_ROUTE } }
      )));
      try {
        await expect(new IrohaBalanceService(state).fetchBalance({ address: SUBSTRATE_ADDRESS, irohaAddress: account }))
          .resolves.toEqual([{ assetId: nativeAsset.id, balance: '7', network: name }]);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it('uses the Nexus client path by default and fails closed when Minamoto is unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const nexus = irohaNetwork('Nexus', 'sora:nexus:global');
    const { state } = createState([nexus]);
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockRejectedValue(new Error('minamoto_unavailable')),
      getAssetDefinitions: vi.fn(),
    };
    const clientFactory = vi.fn(() => client);
    const service = new IrohaBalanceService(state, clientFactory);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        irohaAddress: NEXUS_ACCOUNT_ID,
        networks: ['nexus'],
      })
    ).resolves.toEqual([]);

    expect(clientFactory).toHaveBeenCalledWith(nexus, 'nexus');
    expect(state.balanceService.balanceMap[SUBSTRATE_ADDRESS][0].balances[0]).toMatchObject({
      state: APIItemState.ERROR,
      type: 'iroha',
    });

    warn.mockRestore();
  });

  it('rejects Iroha network descriptors without an exact registry chain id', async () => {
    const unknown = irohaNetwork('Taira', 'taira-like-but-unknown');
    const { state } = createState([unknown]);
    const clientFactory = vi.fn();
    const service = new IrohaBalanceService(state, clientFactory);

    await expect(
      service.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        irohaAddress: TAIRA_ACCOUNT_ID,
        networks: ['Taira'],
      })
    ).rejects.toThrow('unsupported_iroha_chain_id:taira-like-but-unknown');
    expect(clientFactory).not.toHaveBeenCalled();
  });
});

describe('BalanceService Iroha routing', () => {
  it('routes Iroha wallet balance refreshes to IrohaBalanceService', async () => {
    const state = { networkService: {}, timeoutService: {} } as unknown as State;
    const balanceService = new BalanceService(state);
    const fetchBalance = vi.fn().mockResolvedValue([{ assetId: TAIRA_XOR_ASSET_ID, balance: '1', network: 'Taira' }]);

    balanceService.irohaBalanceService = { fetchBalance } as never;

    await expect(
      balanceService.fetchBalance({
        address: SUBSTRATE_ADDRESS,
        ethereumAddress: '',
        irohaAddress: TAIRA_ACCOUNT_ID,
        irohaNetworks: ['taira'],
        walletEcosystem: WalletEcosystem.Iroha,
      })
    ).resolves.toEqual([{ assetId: TAIRA_XOR_ASSET_ID, balance: '1', network: 'Taira' }]);

    expect(fetchBalance).toHaveBeenCalledWith({
      address: SUBSTRATE_ADDRESS,
      irohaAddress: TAIRA_ACCOUNT_ID,
      networks: ['taira'],
    });
  });
});

describe('IrohaBalanceService funds probe (Universal Wallet password)', () => {
  it('counts any asset as funded, no assets as empty, and failures as unchecked', async () => {
    const taira = irohaNetwork('Taira', TAIRA_CHAIN_ID);
    const { state, updateBalanceStore } = createState([taira]);
    const asset = (quantity: string) => ({ account_id: TAIRA_ACCOUNT_ID, asset: TAIRA_XOR_ASSET_ID, quantity, scope: 'global' });
    const client: IrohaBalanceClient = {
      getAccountAssets: vi.fn().mockResolvedValueOnce(routeBody({ items: [asset('0.5')] })),
      getAssetDefinitions: vi.fn(),
    };
    const service = new IrohaBalanceService(state, vi.fn(() => client));

    await expect(service.probeAddressFunds(TAIRA_ACCOUNT_ID)).resolves.toBe('funded');
    vi.mocked(client.getAccountAssets).mockResolvedValueOnce(routeBody({ next_cursor: null, items: [asset('0')] }));
    await expect(service.probeAddressFunds(TAIRA_ACCOUNT_ID)).resolves.toBe('empty');
    vi.mocked(client.getAccountAssets).mockResolvedValueOnce(routeBody({ next_cursor: null, items: [] }));
    await expect(service.probeAddressFunds(TAIRA_ACCOUNT_ID)).resolves.toBe('empty');
    vi.mocked(client.getAccountAssets).mockRejectedValueOnce(new Error('torii unavailable'));
    await expect(service.probeAddressFunds(TAIRA_ACCOUNT_ID)).resolves.toBe('unknown');
    // A Nexus address is not a Taira account: nothing is asked.
    await expect(service.probeAddressFunds(fixture.vectors[0].expected.iroha.nexus.i105)).resolves.toBe('unknown');
    expect(client.getAccountAssets).toHaveBeenCalledTimes(4);
    expect(updateBalanceStore).not.toHaveBeenCalled();
  });
});
