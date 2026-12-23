import { WalletConnectClient as WalletConnect } from '@extension-base/services/wallet-connect-service/protocol/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { WalletConnectDAppService } from '@extension-base/services/wallet-connect-service/dapp';
import { hasStoredWalletConnectData, SDK_RECORDS, WALLET_CONNECT_RECORD } from '@extension-base/services/wallet-connect-service/protocol/store';
import type State from '@extension-base/background/handlers/State';

const fixture = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/consts/global', async (original) => ({ ...(await original<Record<string, unknown>>()), IS_EXTENSION: true }));
vi.mock('@extension-base/utils/crossenv', () => ({ chrome: {
  runtime: { getURL: (path: string) => path, lastError: undefined },
  storage: { local: {
    get: (keys: string | string[] | null, callback?: (value: Record<string, unknown>) => void) => {
      const wanted = keys === null ? Object.keys(fixture.data) : [keys].flat();
      const value = structuredClone(Object.fromEntries(wanted.filter((key) => key in fixture.data)
        .map((key) => [key, fixture.data[key]])));
      if (!callback) return Promise.resolve(value);
      callback(value);
    },
    set: (data: Record<string, unknown>, callback?: () => void) => {
      Object.assign(fixture.data, structuredClone(data));
      callback?.();
      return Promise.resolve();
    },
  } },
} }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/background/handlers', () => ({ state: {}, extension: {}, handlers: vi.fn() }));

const client = { on: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), session: { values: [] } };
// A worker's state: its WalletConnect client is started once per state.
let state: State;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  fixture.data = {};
  state = {
    networkService: { networkValues: [{ name: 'Public Substrate', ecosystem: 'substrate', chainId: '11'.repeat(32) }] },
    keyringService: { isResetting: false, walletResetRevision: 0, currentAccountRevision: 0, getAddresses: () => [], getAllAccounts: () => [] },
  } as unknown as State;
  vi.restoreAllMocks();
  vi.spyOn(WalletConnect, 'init').mockResolvedValue(client as unknown as WalletConnect);
});

it('does not start the WalletConnect client when a worker starts with nothing stored', async () => {
  new WalletConnectDAppService(state);
  await settled();

  expect(WalletConnect.init).not.toHaveBeenCalled();
});

it('checks the same historical records through batch and single-key storage adapters', async () => {
  const records = new Map<string, unknown>([[SDK_RECORDS[0], []], [SDK_RECORDS[1], { length: 1 }]]);
  const readKeys: string[] = [];
  const getItems = vi.fn(async (keys: readonly string[]) => keys.map(key => records.get(key)));
  const adapter = {
    async getItem<T>(key: string) { readKeys.push(key); return records.get(key) as T | undefined; },
    setItem: vi.fn(),
  };
  await expect(hasStoredWalletConnectData({ ...adapter, getItems })).resolves.toBe(false);
  expect(readKeys).toEqual([WALLET_CONNECT_RECORD]);
  expect(getItems).toHaveBeenCalledExactlyOnceWith(SDK_RECORDS);
  records.set(SDK_RECORDS[4], [{ id: 'public-history' }]);
  await expect(hasStoredWalletConnectData({ ...adapter, getItems })).resolves.toBe(true);
  readKeys.length = 0;
  await expect(hasStoredWalletConnectData(adapter)).resolves.toBe(true);
  expect(readKeys).toEqual([WALLET_CONNECT_RECORD, ...SDK_RECORDS]);
});

it.each([['wc@2:client:0.3//session'], ['wc@2:core:0.3//pairing']])(
  'restores the stored mobile connection (%s) when a worker starts',
  async (key) => {
    fixture.data[key] = [{ topic: 'public-mobile-session' }];

    new WalletConnectDAppService(state);

    await vi.waitFor(() => expect(WalletConnect.init).toHaveBeenCalledOnce());
  }
);

it('starts the WalletConnect client for the first mobile pairing', async () => {
  client.connect.mockResolvedValue({ uri: 'wc:public-first-pairing', approval: () => new Promise(() => undefined) });
  const service = new WalletConnectDAppService(state);
  await settled();

  await expect(service.initPairing('public-first-attempt')).resolves.toBe('wc:public-first-pairing');
  expect(WalletConnect.init).toHaveBeenCalledOnce();
});
