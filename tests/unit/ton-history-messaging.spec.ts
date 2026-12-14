import { Address } from '@ton/core';
import { describe, expect, it, vi } from 'vitest';
import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import { HistoryService } from '@extension-base/services/history-service';
import type State from '@extension-base/background/handlers/State';
import { TON_ID } from '@/consts/currencies';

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
});
