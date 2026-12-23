import { Address } from '@ton/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import { HistoryService } from '@extension-base/services/history-service';
import type State from '@extension-base/background/handlers/State';
import type { RequestGetHistory } from '@extension-base/background/types/types';
import { getHistory } from '@/extension/messaging/accounts';
import { TON_ID } from '@/consts/currencies';
import { tonHistorySnapshot } from '@/history/accountHistory';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/extension/messaging/index', () => ({ sendMessage: send }));

afterEach(() => {
  send.mockReset();
  vi.restoreAllMocks();
});

describe('TON history messages', () => {
  it('looks up a universal wallet contract and shows test-only addresses in testnet history', async () => {
    const owner = new Address(0, Buffer.alloc(32, 1));
    const recipient = new Address(0, Buffer.alloc(32, 2));
    const getHistory = vi.fn().mockResolvedValue([{
      eventId: 'payment', timestamp: 1710000000,
      actions: [{ type: 'ton-transfer', amount: '1', sender: owner, recipient, success: true }],
    }]);
    const meta = { tonAddress: owner.toString(), tonPublicKeyHex: 'ab'.repeat(32) };
    const state = {
      getTonApiMap: { 'ton testnet': { api: { getHistory } } },
      keyringService: {
        getAllMainAccounts: () => [{ address: 'primary', meta }],
        tonKeyring: { accountSubject: { value: {} }, createContractV4: () => ({ address: owner }) },
      },
    } as unknown as State;
    expect(tonAccount(state, 'primary')?.walletContract.address).toEqual(owner);
    const service = new HistoryService(state);
    const request = { address: 'primary', network: 'TON Testnet' };
    const events = await service.fetchTonAssetsHistory(request);
    expect(getHistory).toHaveBeenCalledWith(owner, 100);
    expect(events[TON_ID][0]).toMatchObject({
      isOutEvent: true,
      to: recipient.toString({ testOnly: true, bounceable: false }),
      from: owner.toString({ testOnly: true, bounceable: false }),
    });
    meta.tonAddress = recipient.toString();
    expect(await service.fetchTonAssetsHistory(request)).toEqual({});
    expect(getHistory).toHaveBeenCalledOnce();
  });

  it('round trips a stale account page and preserves the older popup request and reply', async () => {
    const network = 'TON Mainnet';
    const getEvents = vi.fn().mockResolvedValueOnce([]).mockRejectedValue(new Error('offline'));
    const service = new HistoryService({
      getTonApiMap: { 'ton mainnet': { api: { getHistory: getEvents } } },
      keyringService: { tonKeyring: { accountSubject: { value: { wallet: { walletContract: { address: 'contract' } } } } } },
    } as unknown as State);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    send.mockImplementation(async (_type: string, request: RequestGetHistory) =>
      JSON.parse(JSON.stringify(await service.fetchTonAssetsHistory(request)))
    );
    const first = await getHistory('wallet', network, true);
    const cached = await getHistory('wallet', network, true);
    const legacy = await getHistory('wallet', network);
    expect(send.mock.calls).toEqual([
      ['pri(accounts.getHistory)', { address: 'wallet', network, includeStatus: true }],
      ['pri(accounts.getHistory)', { address: 'wallet', network, includeStatus: true }],
      ['pri(accounts.getHistory)', { address: 'wallet', network }],
    ]);
    expect(first).toMatchObject({ events: { [TON_ID]: [] }, stale: false, fetchedAt: expect.any(Number) });
    expect(tonHistorySnapshot(cached)).toEqual({ ...first, stale: true });
    expect(legacy).toEqual({ [TON_ID]: [] });
    expect(tonHistorySnapshot(legacy)?.events).toEqual(legacy);
  });
});
