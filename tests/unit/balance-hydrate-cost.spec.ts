import { APIItemState } from '@extension-base/api/types/networks';
import BalanceService from '@extension-base/services/balance-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { networkMap305, readSnapshot } from '../fixtures/legacy-305/generate';
import type { BalanceItem } from '@extension-base/api/evm/types';
import type State from '@extension-base/background/handlers/State';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { RelayChainName } from '@/interfaces';
import { WalletEcosystem } from '@/interfaces';
import { isSameString } from '@/helpers';
import { mergeUniversalWalletRegistryNetworks } from '@/util/universalWalletRegistryNetworks';

const storageMock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));

vi.mock('@extension-base/stores/Storage', () => ({ storage: storageMock }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: vi.fn() }));
vi.mock('@/stores/accounts', () => ({ useAccountsStore: vi.fn() }));

// The reviewed chains/v13 snapshot plus the Bitcoin, Solana and Iroha networks the runtime adds.
const networkMap = networkMap305(readSnapshot());
mergeUniversalWalletRegistryNetworks(networkMap, undefined);

const WALLETS = ['5HydrateWalletOne', '5HydrateWalletTwo', '5HydrateWalletThree'];
const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F';
// Not in the registry.
const FOUND = '0x1111111111111111111111111111111111111111';

type Internals = {
  getStorageAssetKey: (chain: string, item: Partial<BalanceItem>) => string;
  asRegistryBalanceIfListed: <T>(item: T) => T;
  withRegistryPriceId: <T>(item: T) => T;
  findIndexerAssetGroup: (address: string, groupId: string, relayChain?: string) => TokenGroup | undefined;
};

let registryReads = 0;

function startBackground(): BalanceService {
  const networkService = {
    networkMap,
    get networkValues() {
      registryReads += 1;
      return Object.values(networkMap);
    },
  };
  const service = new BalanceService({
    keyringService: { getAllMainAccounts: () => WALLETS.map((address) => ({ address })), getSubstrateAddress: (address: string) => address },
    networkService,
    timeoutService: { lazyNext: vi.fn() },
  } as unknown as State);

  WALLETS.forEach((address) => service.generateDefaultBalance(address, WalletEcosystem.Substrate));

  return service;
}

/** The restore as it was before it indexed the balances: each saved row searched every balance and the registry. */
async function referenceHydrate(service: BalanceService, addresses: string[]): Promise<void> {
  const self = service as unknown as Internals;
  const { assetBalances } = await storageMock.get(['assetBalances', 'networkScanStates']);

  addresses.forEach((address) => {
    const cached = assetBalances?.[address];
    if (!cached) return;
    if (!service.balanceMap[address]) service.balanceMap[address] = [];

    Object.entries(cached as Record<string, BalanceItem & { chain: string }>).forEach(([storedKey, cachedItem]) => {
      if (!cachedItem?.id || !cachedItem.chain || cachedItem.state !== APIItemState.READY) return;
      if (storedKey !== self.getStorageAssetKey(cachedItem.chain, cachedItem)) return;

      const item = self.withRegistryPriceId(self.asRegistryBalanceIfListed(cachedItem));
      const matches = (balance: BalanceItem) =>
        isSameString(balance.name, item.chain) && self.getStorageAssetKey(item.chain, balance) === storedKey;
      const group = service.balanceMap[address].find(({ balances }) => balances.some(matches));
      const existing = group?.balances.findIndex(matches) ?? -1;

      if (group && existing >= 0) {
        group.balances[existing] = { ...group.balances[existing], ...item };
        if ('priceId' in item) group.priceId = item.priceId;
        return;
      }

      const sameAssetGroup = self.findIndexerAssetGroup(address, item.id, item.relayChain);

      if (sameAssetGroup) {
        sameAssetGroup.balances.push({ ...item });
        return;
      }

      service.balanceMap[address].push({
        balances: [{ ...item }],
        groupId: item.id,
        icon: item.assetIcon ?? item.icon,
        mainNetwork: item.chain,
        priceId: item.priceId,
        providers: [],
        relayChain: item.relayChain as RelayChainName,
        symbol: item.symbol,
        tokenName: item.tokenName || item.symbol,
      });
    });
  });
}

/** What a worker saved: every registry balance of every wallet, and the rows a restore must place or leave out. */
function savedBalances(): Record<string, Record<string, BalanceItem & { chain: string }>> {
  const writer = startBackground();
  const keyOf = (chain: string, item: Partial<BalanceItem>) => (writer as unknown as Internals).getStorageAssetKey(chain, item);
  const saved: Record<string, Record<string, BalanceItem & { chain: string }>> = {};

  WALLETS.forEach((address, walletIndex) => {
    const rows: Record<string, BalanceItem & { chain: string }> = {};
    const save = (chain: string, item: Partial<BalanceItem>) => {
      rows[keyOf(chain, item)] = { chain, ...item } as BalanceItem & { chain: string };
    };

    writer.balanceMap[address].forEach(({ balances }) =>
      balances.forEach((balance, index) => {
        const total = String((index + walletIndex) % 3);
        // Saved under the network's registry name, which differs from the balance's lower-case name only in case.
        const chain = networkMap[Object.keys(networkMap).find((name) => isSameString(name, balance.name)) ?? balance.name]?.name ?? balance.name;

        save(chain, { ...balance, state: APIItemState.READY, total, transferable: total, timestamp: 1 + index, priceId: 'stale-price-id' });
      })
    );
    // A token found through the token lists that the registry lists today, one it does not list, and rows to skip.
    save('Ethereum', { id: DAI.toLowerCase(), name: 'Ethereum', symbol: 'DAI', precision: 18, type: 'erc20', icon: '', total: '7', state: APIItemState.READY, assetMetadataTrust: 'unverified', assetMetadataSource: 'tokenList', tokenName: 'Dai' });
    save('Ethereum', { id: FOUND, name: 'Ethereum', symbol: 'FND', precision: 18, type: 'erc20', icon: '', total: '5', state: APIItemState.READY, assetMetadataTrust: 'unverified', assetMetadataSource: 'tokenList', tokenName: 'Found' });
    save('Retired Network', { id: 'retired-asset', name: 'retired network', symbol: 'OLD', precision: 10, icon: '', total: '3', state: APIItemState.READY });
    save('Polkadot', { id: 'pending-asset', name: 'polkadot', symbol: 'PEND', precision: 10, icon: '', total: '1', state: APIItemState.PENDING });
    rows['ecosystem:chain:moved-key'] = { chain: 'Polkadot', id: 'moved', name: 'polkadot', symbol: 'MOV', precision: 10, icon: '', total: '1', state: APIItemState.READY } as BalanceItem & { chain: string };
    saved[address] = rows;
  });

  return saved;
}

describe('restoring saved balances when the worker starts or wakes', () => {
  beforeEach(() => {
    storageMock.get.mockReset();
    storageMock.set.mockReset();
    storageMock.get.mockResolvedValue({ assetBalances: savedBalances(), networkScanStates: { [WALLETS[0]]: { polkadot: { lastAttempt: 1 } } } });
  });

  it('places every saved row exactly where the search over every balance placed it', async () => {
    const reference = startBackground();
    const restored = startBackground();

    await referenceHydrate(reference, WALLETS);
    await restored.hydrateBalanceStorage(WALLETS);

    expect(restored.balanceMap).toEqual(reference.balanceMap);
    expect(restored.networkScanStates[WALLETS[0]]).toEqual({ polkadot: { lastAttempt: 1 } });
    // The restore did something: registry rows carry their saved amounts and the registry's price id, the listed
    // token became the registry's DAI, the unlisted one stays found, and a retired network's row is kept as its own group.
    const balances = restored.balanceMap[WALLETS[1]].flatMap(({ balances: rows }) => rows);
    const dai = balances.filter(({ id, name }) => isSameString(id, DAI) && isSameString(name, 'ethereum'));
    expect(dai).toHaveLength(1);
    expect(dai[0]).toMatchObject({ total: '7', assetMetadataSource: 'registry', assetMetadataTrust: 'verified', state: APIItemState.READY });
    expect(balances.find(({ id }) => id === FOUND)).toMatchObject({ assetMetadataSource: 'tokenList', total: '5' });
    expect(balances.find(({ id }) => id === 'retired-asset')).toMatchObject({ total: '3' });
    expect(balances.some(({ id }) => id === 'pending-asset' || id === 'moved')).toBe(false);
    expect(balances.every(({ priceId }) => priceId !== 'stale-price-id')).toBe(true);
    // The reference search is the slow part; a busy machine needs more than the default 5 s for it.
  }, 60_000);

  it('reads the registry once per restore instead of once per balance compared', async () => {
    const restored = startBackground();

    registryReads = 0;
    await restored.hydrateBalanceStorage(WALLETS);

    // The search over every balance read it 16,020 times for five wallets of this registry (9,690 for these three).
    expect(registryReads).toBe(1);
  });
});
