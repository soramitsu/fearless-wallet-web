import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkService } from '@extension-base/services/network-service';
import { readSnapshot } from '../fixtures/legacy-305/generate';
import type { NetworkJson } from '@extension-base/types';

const io = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('axios', () => ({ default: { get: vi.fn() } }));
vi.mock('@extension-base/stores/NetworkMap', () => ({ default: class {
  getSubject() { return { next() {} }; }
  getAndWait() { return io.read(); }
  set(key: string, value: unknown) { void io.write(key, value).catch(() => {}); }
  setAndWait(key: string, value: unknown) { return io.write(key, value); }
  async updateAndWait(key: string, transform: (current: unknown) => unknown, publish?: (value: unknown) => void) {
    const value = transform(await io.read());
    await io.write(key, value);
    publish?.(value);
    return value;
  }
} }));
vi.mock('@extension-base/stores/SelectedNetworkStore', () => ({ default: class {
  async getAndWait() { return {}; }
  set() {}
} }));
vi.mock('@extension-base/services/network-service/handlers/EvmApiHandler', () => ({ EvmApiHandler: class {} }));
vi.mock('@extension-base/services/network-service/handlers/SubstrateApiHandler', () => ({ SubstrateApiHandler: class {
  initApi = vi.fn();
} }));
vi.mock('@extension-base/services/network-service/handlers/TonApiHandler', () => ({ TonApiHandler: class {} }));

const create = () => new NetworkService({ getAllMainAccounts: () => [] } as never, {} as never);
const update = (service: NetworkService): NetworkJson => ({ ...service.networkMap.Bitcoin,
  isManual: true, currentProvider: 'https://personal.invalid', customNodes: [{ name: 'Personal', url: 'https://personal.invalid' }] });

describe('network preference durability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    io.read.mockResolvedValue(undefined);
    io.write.mockResolvedValue(undefined);
    vi.mocked(axios.get).mockRejectedValue(new Error('offline'));
  });

  it.each([true, false])('moves a retired built-in provider after a catalog refresh (manual=%s)', async (isManual) => {
    const before = readSnapshot().find(({ name }) => name === 'Polkadot')!;
    const previous = 'wss://retired.example';
    io.read.mockResolvedValue({ Polkadot: { ...before, nodes: [{ name: 'Old RPC', url: previous }], currentProvider: previous, isManual } });
    vi.mocked(axios.get).mockResolvedValue({ data: [{ ...before, nodes: [{ name: 'New RPC', url: 'wss://new.example' }] }] });
    const service = create();
    await service.initNetworkMap();
    expect(service.networkMap.Polkadot).toMatchObject({ currentProvider: 'wss://new.example', isManual: false });
    expect(io.write).toHaveBeenCalled();
  });

  it('preserves a manually saved custom URL that also appeared in the old catalog', async () => {
    const before = readSnapshot().find(({ name }) => name === 'Polkadot')!;
    const custom = before.nodes[0];
    io.read.mockResolvedValue({ Polkadot: { ...before, currentProvider: custom.url, customNodes: [custom], isManual: true } });
    vi.mocked(axios.get).mockResolvedValue({ data: [{ ...before, nodes: [{ name: 'New RPC', url: 'wss://new.example' }] }] });
    const service = create();
    await service.initNetworkMap();
    expect(service.networkMap.Polkadot).toMatchObject({ currentProvider: custom.url, isManual: true });
  });

  it('does not announce or apply a custom provider until storage acknowledges it', async () => {
    const service = create();
    await service.initNetworkMap();
    const before = structuredClone(service.networkMap.Bitcoin);
    let acknowledge!: () => void;
    io.write.mockReturnValue(new Promise<void>((resolve) => { acknowledge = resolve; }));
    let complete = false;
    const pending = Promise.resolve(service.upsertNetworkMap(update(service))).then(() => { complete = true; });
    await vi.waitFor(() => expect(io.write).toHaveBeenCalled());
    expect(complete).toBe(false);
    expect(service.networkMap.Bitcoin).toEqual(before);
    acknowledge();
    await pending;
    expect(service.networkMap.Bitcoin.currentProvider).toBe('https://personal.invalid');
  });

  it('persists a custom Solana node without opening a Substrate connection', async () => {
    const service = create();
    await service.initNetworkMap();
    const customNode = { name: 'My node', url: 'https://solana.example/rpc' };
    const selection = { currentProvider: customNode.url, customNodes: [customNode], isManual: true };
    await service.upsertNetworkMap({ ...service.networkMap.Solana, ...selection });
    expect(service.networkMap.Solana).toMatchObject(selection);
    expect(io.write).toHaveBeenCalledWith('NetworkMap', expect.objectContaining({ Solana: expect.objectContaining(selection) }));
    expect(service.substrateApiHandler.initApi).not.toHaveBeenCalled();
  });

  it('rejects an edit while the existing settings cannot be read and preserves runtime preferences', async () => {
    io.read.mockRejectedValue(new Error('cache unavailable'));
    const service = create();
    await service.initNetworkMap();
    const before = structuredClone(service.networkMap.Bitcoin);
    await expect(Promise.resolve().then(() => service.upsertNetworkMap(update(service)))).rejects.toThrow();
    expect(service.networkMap.Bitcoin).toEqual(before);
    expect(io.write).not.toHaveBeenCalled();
  });

  it('rejects a failed write without replacing the current provider or custom nodes', async () => {
    const service = create();
    await service.initNetworkMap();
    const before = structuredClone(service.networkMap.Bitcoin);
    io.write.mockRejectedValue(new Error('disk full'));
    await expect(Promise.resolve().then(() => service.upsertNetworkMap(update(service)))).rejects.toThrow('disk full');
    expect(service.networkMap.Bitcoin).toEqual(before);
  });

  it('does not overwrite unrelated saved settings when a previously unread cache becomes available', async () => {
    io.read.mockRejectedValue(new Error('cache unavailable'));
    const service = create();
    await service.initNetworkMap();
    const saved = { ...readSnapshot().find(({ name }) => name === 'Polkadot')!, favorite: ['saved-owner'] };
    io.read.mockResolvedValue({ Polkadot: saved });
    await service.upsertNetworkMap(update(service));
    expect(io.write).toHaveBeenCalled();
    expect(io.write.mock.calls.at(-1)?.[1].Polkadot).toEqual(saved);
  });
});
