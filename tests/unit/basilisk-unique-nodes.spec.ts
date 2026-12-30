import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import axios from 'axios';
import { NetworkService, productionRegistryNetwork } from '@extension-base/services/network-service';
import { withDwellirApiKey } from '@extension-base/services/network-service/nodeUrlPolicy';
import { migrateRetiredBuiltinProviders } from '@extension-base/services/network-service/retiredProviders';
import type { KeyringService } from '@extension-base/services';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';

// On 2026-12-30 every public node of these two networks was down while both chains kept producing blocks. Dwellir's
// keyed host is the only one that answers, so it must stay in the list, first.
const NETWORKS = [
  {
    name: 'Basilisk',
    genesis: 'a85cfb9b9fd4d622a5b28289a02347af987d8f73fa3108450e2b4a11c1ce5755',
    dwellir: 'wss://api-basilisk.n.dwellir.com',
    retired: 'wss://api-basilisk.dwellir.com',
    own: ['wss://rpc.basilisk.cloud'],
  },
  {
    name: 'UNIQUE',
    genesis: '84322d9cddbf35088f1e54e9a85c967a41a56a4f43445768125e61af166c7d31',
    dwellir: 'wss://api-unique.n.dwellir.com',
    retired: 'wss://api-unique.dwellir.com',
    own: [
      'wss://ws.unique.network',
      'wss://eu-ws.unique.network',
      'wss://asia-ws.unique.network',
      'wss://us-ws.unique.network',
    ],
  },
];

vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()),
  IS_PRODUCTION: true,
}));
vi.mock('axios', () => ({ default: { get: vi.fn() } }));
vi.mock('@extension-base/stores/NetworkMap', () => ({
  default: class {
    getAndWait = vi.fn().mockResolvedValue(undefined);
    updateAndWait = vi.fn().mockResolvedValue(undefined);
    get(_key: string, callback: (value: unknown) => void) {
      callback(undefined);
    }

    set = vi.fn();
  },
}));
vi.mock('@extension-base/stores/SelectedNetworkStore', () => ({
  default: class {
    getAndWait = vi.fn().mockResolvedValue({});
    get(_key: string, callback: (value: unknown) => void) {
      callback({});
    }

    set = vi.fn();
  },
}));
vi.mock('@extension-base/services/network-service/handlers/EvmApiHandler', () => ({ EvmApiHandler: class {} }));
vi.mock('@extension-base/services/network-service/handlers/SubstrateApiHandler', () => ({ SubstrateApiHandler: class {} }));
vi.mock('@extension-base/services/network-service/handlers/TonApiHandler', () => ({ TonApiHandler: class {} }));

const registry = (path: string): NetworkJson[] =>
  JSON.parse(readFileSync(resolve(__dirname, '../../remote-config', path), 'utf8'));
const PRODUCTION = 'production/chains/v13/chains.json';
const DEVELOPMENT = 'development/chains/v13/chains_dev.json';
const urls = (network?: NetworkJson) => network?.nodes.map(({ url }) => url);

describe.each(NETWORKS)('$name nodes in the owned registries', ({ name, genesis, dwellir, retired, own }) => {
  const network = (path = PRODUCTION) => registry(path).find(({ chainId }) => chainId === genesis)!;

  it.each([PRODUCTION, DEVELOPMENT])('lists Dwellir first and the project\'s own nodes after it in %s', (path) => {
    expect(network(path).name).toBe(name);
    expect(network(path).disabled).toBe(false);
    expect(urls(network(path))).toEqual([dwellir, ...own]);
  });

  it('keeps every node through the production node filter and the retired-provider repair', () => {
    const current = network();

    expect(urls(productionRegistryNetwork(current, true))).toEqual([dwellir, ...own]);
    expect(migrateRetiredBuiltinProviders(current)).toBe(current);
  });

  it('moves a saved choice of the retired Dwellir host to the working one', () => {
    const saved = { ...network(), isManual: true, currentProvider: retired };
    expect(migrateRetiredBuiltinProviders(saved).currentProvider).toBe(dwellir);
  });

  it('connects a production build to Dwellir, and sends the key only there', async () => {
    vi.mocked(axios.get).mockResolvedValue({ data: registry(PRODUCTION) });
    const service = new NetworkService({ getAllMainAccounts: () => [] } as unknown as KeyringService, {} as State);
    await service.initNetworkMap();

    expect(service.networkMap[name].currentProvider).toBe(dwellir);
    expect(withDwellirApiKey(dwellir, 'key')).toBe(`${dwellir}/key`);
    for (const url of own) expect(withDwellirApiKey(url, 'key')).toBe(url);
  });
});
