import { afterEach, describe, expect, it, vi } from 'vitest';
import { storage } from '@extension-base/stores/Storage';
import { NftService } from '@extension-base/services/nft-service';
import type State from '@extension-base/background/handlers/State';
import type { NftState } from '@extension-base/services/nft-service/types';

const { clients } = vi.hoisted(() => ({ clients: new Map<string, { chainId: string; timespan: Record<string, number>; fetchNftsForWallet: ReturnType<typeof vi.fn> }>() }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) } }));
vi.mock('@extension-base/api/evm/transfer', () => ({ calcEvmFees: vi.fn() }));
vi.mock('@/extension/background/extension-base/src/background/handlers/utils', () => ({ getBalanceItem: vi.fn() }));
vi.mock('@extension-base/services/nft-service/handlers/AlchemyNftSdk', () => ({ default: class {
  chainId: string;
  timespan = {};
  fetchNftsForWallet = vi.fn(async () => ({}));
  constructor(_network: string, chainId: string) { this.chainId = chainId; clients.set(chainId, this); }
} }));

const owner = '0x' + '11'.repeat(20);
const snapshot = (name: string): NftState => ({ contract: { address: 'contract', network: 'Ethereum', name, ownedNfts: [] } });
function deferred<T>() { let resolve!: (value: T) => void, reject!: (reason: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture() {
  clients.clear();
  const state = { currentAccount: { ethereumAddress: owner }, networkService: { networkMap: {} }, keyringService: { getEthereumAddress: () => owner } };
  const service = new NftService(state as unknown as State);
  return { service, state, sdk: clients.get('1')! };
}
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('NFT refresh ownership', () => {
  it('keeps a user preference changed while startup storage is still loading', async () => {
    const pending = deferred<{ nftSettings: Record<string, { airdrop: boolean; spam: boolean }> }>();
    vi.mocked(storage.get).mockReturnValueOnce(pending.promise as never);
    const { service } = fixture();
    vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    const write = service.changeSettings({ address: owner, settings: { airdrop: true, spam: true } });
    pending.resolve({ nftSettings: { [owner]: { airdrop: false, spam: true }, other: { airdrop: true, spam: true } } });
    await write;
    expect(service.hideSettings[owner].airdrop).toBe(true);
    expect(service.hideSettings.other.airdrop).toBe(true);
    await vi.waitFor(() => expect(storage.set).toHaveBeenLastCalledWith({ nftSettings: {
      [owner]: { airdrop: true, spam: true }, other: { airdrop: true, spam: true },
    } }));
  });
  it('copies preferences instead of retaining a mutable caller object', async () => {
    const { service } = fixture();
    vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    const settings = { airdrop: true, spam: true };
    const write = service.changeSettings({ address: owner, settings });
    settings.airdrop = false;
    await write;
    expect(service.hideSettings[owner].airdrop).toBe(true);
  });
  it('keeps the newest forced refresh when responses arrive out of order', async () => {
    const { service, sdk } = fixture();
    const first = deferred<NftState>();
    sdk.fetchNftsForWallet.mockReturnValueOnce(first.promise).mockResolvedValueOnce(snapshot('new'));
    const old = service.getNftForActiveNetworks(owner, true);
    await vi.waitFor(() => expect(sdk.fetchNftsForWallet).toHaveBeenCalledOnce());
    await service.getNftForActiveNetworks(owner, true);
    first.resolve(snapshot('old'));
    await old;
    expect(service.nftMap[owner]['1'].contract.name).toBe('new');
  });
  it('does not mark a newer success stale after an older request fails', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { service, sdk } = fixture();
    const first = deferred<NftState>();
    sdk.fetchNftsForWallet.mockReturnValueOnce(first.promise).mockResolvedValueOnce(snapshot('new'));
    const old = service.getNftForActiveNetworks(owner, true);
    await vi.waitFor(() => expect(sdk.fetchNftsForWallet).toHaveBeenCalledOnce());
    await service.getNftForActiveNetworks(owner, true);
    first.reject(new Error('old failure'));
    await old;
    expect(service.nftMap[owner]['1'].contract.syncStale).toBe(false);
  });
  it('does not recreate data after its wallet is removed', async () => {
    const { service, sdk } = fixture();
    const pending = deferred<NftState>();
    sdk.fetchNftsForWallet.mockReturnValueOnce(pending.promise);
    const request = service.getNftForActiveNetworks(owner, true);
    await vi.waitFor(() => expect(sdk.fetchNftsForWallet).toHaveBeenCalledOnce());
    service.deleteSavedNfts('substrate-owner');
    pending.resolve(snapshot('removed'));
    await request;
    expect(service.nftMap[owner]).toBeUndefined();
    expect(sdk.timespan[owner]).toBeUndefined();
  });
  it('returns only after all eligible networks have settled', async () => {
    const { service, sdk } = fixture();
    const pending = deferred<NftState>();
    sdk.fetchNftsForWallet.mockReturnValueOnce(pending.promise);
    let completed = false;
    const request = service.fetchNfts(owner).then(() => { completed = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(completed).toBe(false);
    pending.resolve(snapshot('done'));
    await request;
    expect(service.nftMap[owner]['1'].contract.name).toBe('done');
  });
  it('clears the published view when no EVM account is selected', () => {
    const { service, state } = fixture();
    const emit = vi.fn(); service.nftSubject.subscribe(emit);
    state.currentAccount.ethereumAddress = '';
    service.publishNfts();
    expect(emit).toHaveBeenCalledExactlyOnceWith({});
  });
  it('refreshes the settings owner instead of a different selected account', async () => {
    const { service } = fixture();
    const refresh = vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    await service.changeSettings({ address: 'other-owner', settings: { airdrop: true, spam: true } });
    expect(refresh).toHaveBeenCalledExactlyOnceWith('other-owner', true);
  });
  it('keeps account results separate and publishes only the selected wallet', async () => {
    const { service, sdk } = fixture();
    const emit = vi.fn(); service.nftSubject.subscribe(emit);
    sdk.fetchNftsForWallet.mockResolvedValue(snapshot('other'));
    await service.getNftForActiveNetworks('other-owner', true);
    expect(service.nftMap['other-owner']['1'].contract.name).toBe('other');
    expect(emit).not.toHaveBeenCalled();
  });
  it('preserves a cached snapshot and marks it stale when its current refresh fails', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { service, sdk } = fixture();
    sdk.fetchNftsForWallet.mockResolvedValueOnce(snapshot('cached')).mockRejectedValueOnce(new Error('offline'));
    await service.getNftForActiveNetworks(owner, true);
    await service.getNftForActiveNetworks(owner, true);
    expect(service.nftMap[owner]['1'].contract).toMatchObject({ name: 'cached', syncStale: true });
  });
  it('throttles fresh results and keeps test networks opt-in', async () => {
    const { service, sdk } = fixture();
    await service.getNftForActiveNetworks(owner);
    await service.getNftForActiveNetworks(owner);
    expect(sdk.fetchNftsForWallet).toHaveBeenCalledOnce();
    expect(clients.get('11155111')!.fetchNftsForWallet).not.toHaveBeenCalled();
  });
});

describe('NFT filter persistence', () => {
  it('keeps eligible holdings stale while a filter change is offline and hides only known spam', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { service, sdk } = fixture();
    const holdings = { ...snapshot('owned'), flagged: { ...snapshot('spam').contract, isSpam: true } };
    sdk.fetchNftsForWallet.mockResolvedValue(holdings);
    await service.fetchNfts(owner);
    sdk.fetchNftsForWallet.mockRejectedValue(new Error('offline'));
    await service.changeSettings({ address: owner, settings: { spam: false, airdrop: false } });
    await service.fetchNfts(owner);
    expect(service.nftMap[owner]['1'].contract).toMatchObject({ name: 'owned', syncStale: true });

    sdk.fetchNftsForWallet.mockResolvedValue(holdings);
    await service.fetchNfts(owner);
    expect(service.nftMap[owner]['1'].flagged.isSpam).toBe(true);
    sdk.fetchNftsForWallet.mockRejectedValue(new Error('offline'));
    await service.changeSettings({ address: owner, settings: { spam: true, airdrop: false } });
    await service.fetchNfts(owner);
    expect(service.nftMap[owner]['1'].flagged).toBeUndefined();
    expect(service.nftMap[owner]['1'].contract).toMatchObject({ name: 'owned', syncStale: true });
    // Only the provider can distinguish an airdrop from another token in the same collection.
    await service.changeSettings({ address: owner, settings: { spam: true, airdrop: true } });
    await service.fetchNfts(owner);
    expect(service.nftMap[owner]?.['1']?.contract).toBeUndefined();
  });

  it('shows previously filtered collections after opting out without mutating the provider result', async () => {
    const { service, sdk } = fixture();
    const holdings = snapshot('flagged');
    holdings.contract.isSpam = true;
    sdk.fetchNftsForWallet.mockResolvedValue(holdings);
    await service.fetchNfts(owner);
    expect(service.nftMap[owner]['1']).toEqual({});
    await service.changeSettings({ address: owner, settings: { spam: false, airdrop: false } });
    await service.fetchNfts(owner);
    expect(service.nftMap[owner]['1'].contract).toMatchObject({ name: 'flagged', isSpam: true });
    expect(holdings.contract).not.toHaveProperty('lastSyncedAt');
  });

  it('preserves the original keys for saved owners and skips equivalent writes', async () => {
    const saved = { '0xAbC': { spam: true, airdrop: true }, '0xDeF': { spam: true, airdrop: false } };
    vi.mocked(storage.get).mockResolvedValueOnce({ nftSettings: saved } as never);
    const { service } = fixture();
    const refresh = vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    await service.changeSettings({ address: '0xabc', settings: saved['0xAbC'] });
    expect(storage.set).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    const settings = { spam: false, airdrop: false };
    await service.changeSettings({ address: '0xaBC', settings });
    expect(storage.set).toHaveBeenCalledExactlyOnceWith({ nftSettings: { ...saved, '0xAbC': settings } });
    expect(await service.getSettings('0xabc')).toEqual(settings);
  });

  it('waits for saved filters before the first scan and shares the same settings across address casing', async () => {
    const saved = deferred<{ nftSettings: Record<string, { spam: boolean; airdrop: boolean }> }>();
    vi.mocked(storage.get).mockReturnValueOnce(saved.promise as never);
    const { service, sdk } = fixture();
    const scan = service.fetchNfts('0xaBc');
    await Promise.resolve();
    const startedEarly = sdk.fetchNftsForWallet.mock.calls.length;
    saved.resolve({ nftSettings: { '0xAbC': { spam: true, airdrop: true } } });
    await scan;
    expect(startedEarly).toBe(0);
    expect(service.excludeFilters('0xabc').sort()).toEqual(['AIRDROPS', 'SPAM']);
    expect(service.excludeFilters(owner)).toEqual(['SPAM']);
    const settings = await service.getSettings('0xABC');
    settings.spam = false;
    expect(await service.getSettings('0xabc')).toEqual({ spam: true, airdrop: true });
  });

  it('only applies a change after storage accepts it, and allows a failed save to be retried', async () => {
    const saving = deferred<void>();
    vi.mocked(storage.set).mockReturnValueOnce(saving.promise);
    const { service } = fixture();
    const refresh = vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    const payload = { address: owner, settings: { spam: false, airdrop: true } };
    const result = Promise.resolve(service.changeSettings(payload)).then(() => 'saved', () => 'failed');
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledOnce());
    const startedEarly = refresh.mock.calls.length;
    saving.reject(new Error('quota'));
    expect(await result).toBe('failed');
    expect(startedEarly).toBe(0);
    expect(service.excludeFilters(owner)).toEqual(['SPAM']);
    await service.changeSettings(payload);
    expect(service.excludeFilters(owner)).toEqual(['AIRDROPS']);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(owner, true);
  });

  it('recovers from a failed settings read without replacing other wallets', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const saved = { other: { spam: true, airdrop: true } };
    vi.mocked(storage.get).mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce({ nftSettings: saved } as never);
    const { service } = fixture();
    await vi.waitFor(() => expect(console.info).toHaveBeenCalled());
    vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    const settings = { spam: false, airdrop: false };
    await service.changeSettings({ address: owner, settings });
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledWith({ nftSettings: { ...saved, [owner]: settings } }));
  });

  it('serializes changes and preserves the latest saved values across wallets', async () => {
    const pending = deferred<void>();
    vi.mocked(storage.set).mockReturnValueOnce(pending.promise);
    const { service } = fixture();
    vi.spyOn(service, 'getNftForActiveNetworks').mockResolvedValue();
    const first = { spam: false, airdrop: true };
    const second = { spam: true, airdrop: true };
    const a = service.changeSettings({ address: owner, settings: first });
    const b = service.changeSettings({ address: 'other', settings: second });
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledOnce());
    pending.resolve();
    await Promise.all([a, b]);
    expect(vi.mocked(storage.set).mock.calls.map(([value]) => value)).toEqual([
      { nftSettings: { [owner]: first } },
      { nftSettings: { [owner]: first, other: second } },
    ]);
  });
});

describe('NFT scan lifetime', () => {
  it('joins an ongoing scan even when the same EVM owner uses a different address case', async () => {
    const { service, sdk, state } = fixture();
    state.currentAccount.ethereumAddress = '0xAbC';
    const pending = deferred<NftState>();
    sdk.fetchNftsForWallet.mockReturnValueOnce(pending.promise);
    const first = service.fetchNfts('0xABC');
    await vi.waitFor(() => expect(sdk.fetchNftsForWallet).toHaveBeenCalledOnce());
    let done = false;
    const other = service.fetchNfts('0xabc').then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const finishedEarly = done;
    pending.resolve(snapshot('current'));
    await Promise.all([first, other]);
    expect(finishedEarly).toBe(false);
    expect(sdk.fetchNftsForWallet).toHaveBeenCalledOnce();
    const emit = vi.fn();
    service.nftSubject.subscribe(emit);
    service.publishNfts();
    expect(emit.mock.calls[0][0]['1'].contract.name).toBe('current');
  });

  it('retries failed networks immediately and leaves fresh ones alone', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { service, sdk } = fixture();
    sdk.fetchNftsForWallet.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(snapshot('online'));
    await service.fetchNfts(owner);
    await service.fetchNfts(owner);
    expect(sdk.fetchNftsForWallet).toHaveBeenCalledTimes(2);
    expect(clients.get('137')!.fetchNftsForWallet).toHaveBeenCalledOnce();
    expect(service.nftMap[owner]['1'].contract.name).toBe('online');
  });

  it('does not start a scan after deletion while the settings read was pending', async () => {
    const pending = deferred<Record<string, never>>();
    vi.mocked(storage.get).mockReturnValueOnce(pending.promise as never);
    const { service, sdk } = fixture();
    const request = service.fetchNfts(owner);
    service.deleteSavedNfts('substrate-owner');
    pending.resolve({});
    await request;
    expect(sdk.fetchNftsForWallet).not.toHaveBeenCalled();
    expect(service.nftMap[owner]).toBeUndefined();
  });
});
