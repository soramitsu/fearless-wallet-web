const { connect, port } = vi.hoisted(() => {
  const listeners = {
    disconnect: [] as Array<() => void>,
    message: [] as Array<(data: unknown) => void>,
  };
  const port = {
    listeners,
    postMessage: vi.fn(),
    onDisconnect: { addListener: (listener: () => void) => listeners.disconnect.push(listener) },
    onMessage: { addListener: (listener: (data: unknown) => void) => listeners.message.push(listener) },
  };

  return { connect: vi.fn(() => port), port };
});

vi.mock('@extension-base/utils/crossenv', () => ({ chrome: { runtime: { connect } } }));

import type { RequestSwap } from '@extension-base/background/types/types';
import {
  getPolkamarktSnapshot,
  makeCrossChain,
  makePool,
  makeSwap,
  makeTransfer,
  mutateDemeter,
  mutatePolkamarkt,
  sendMessage,
} from '@/extension/messaging';
import { getTransactionFailurePresentation, getTransactionOutcome } from '@/helpers/transactionFailure';
import { watchWalletLock } from '@/bootstrap/walletLock';

const send = sendMessage as unknown as (message: string, request?: unknown, subscriber?: unknown) => Promise<unknown>;
const lastRequestId = () => (port.postMessage.mock.lastCall?.[0] as { id: string }).id;
const disconnect = () => port.listeners.disconnect.at(-1)?.();
const reply = (data: unknown) => port.listeners.message.at(-1)?.(data);

describe('extension messaging', () => {
  it('fails a request when its background goes away, instead of leaving it pending forever', async () => {
    const request = send('pri(accounts.checkTransfer)', { networkKey: 'Ethereum' });

    disconnect();

    await expect(request).rejects.toThrow('Wallet background disconnected');
    // The popup connects again for the requests that follow.
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('answers a request sent over the new connection', async () => {
    const request = send('pri(accounts.checkTransfer)', { networkKey: 'Ethereum' });

    reply({ id: lastRequestId(), response: { estimateFee: '0.0000021' } });

    await expect(request).resolves.toEqual({ estimateFee: '0.0000021' });
  });

  it('leaves a subscription to the code that manages it', async () => {
    const settled = vi.fn();

    void send('pri(balance.subscribe)', {}, vi.fn()).then(settled, settled);
    disconnect();
    await Promise.resolve();

    expect(settled).not.toHaveBeenCalled();
  });

  describe.each([['transfer', makeTransfer], ['cross-chain', makeCrossChain]] as const)('%s result', (_, sendFunds) => {
    it('settles a disconnected request as unconfirmed and releases its callback', async () => {
      const callback = vi.fn();
      const pending = sendFunds({} as never, callback);
      const id = lastRequestId();
      disconnect();
      // A disconnected send must settle without another message or a long timeout.
      const outcome = await Promise.race([pending, new Promise<null>((resolve) => setTimeout(() => resolve(null), 30))]);
      expect(outcome).toMatchObject({ status: false, outcome: 'unknown' });
      expect(getTransactionOutcome(outcome)).toBe('unconfirmed');
      expect(getTransactionFailurePresentation(outcome).key).toBe('assets.transactionStatusUnknownDetails');
      expect(callback).toHaveBeenCalledExactlyOnceWith(outcome);

      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      reply({ id, subscription: { status: true } });
      warning.mockRestore();
      expect(callback).toHaveBeenCalledOnce();
    });

    it('keeps a callback result when the worker disappears before its final reply', async () => {
      const callback = vi.fn();
      const pending = sendFunds({} as never, callback);
      const failure = { status: false, errors: [{ message: 'transfer_fee_changed' }] };
      reply({ id: lastRequestId(), subscription: failure });
      disconnect();
      const outcome = await Promise.race([pending, new Promise<null>((resolve) => setTimeout(() => resolve(null), 30))]);
      expect(outcome).toEqual(failure);
      expect(callback).toHaveBeenCalledExactlyOnceWith(failure);
    });

    it('delivers the final result if the callback was lost and discards late updates', async () => {
      const callback = vi.fn();
      const pending = sendFunds({} as never, callback);
      const id = lastRequestId();
      const failure = { status: false, errors: [{ message: 'transfer_fee_changed' }] };
      reply({ id, response: failure });
      await expect(pending).resolves.toEqual(failure);
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      reply({ id, subscription: { status: true } });
      warning.mockRestore();
      expect(callback).toHaveBeenCalledExactlyOnceWith(failure);
    });

    it('returns exactly the callback outcome even when a success acknowledgement follows a failure', async () => {
      const callback = vi.fn();
      const pending = sendFunds({} as never, callback);
      const id = lastRequestId();
      const failure = { status: false, errors: [{ message: 'transfer_fee_changed' }] };
      reply({ id, subscription: failure });
      reply({ id, response: { status: true } });
      await expect(pending).resolves.toEqual(failure);
      expect(callback).toHaveBeenCalledExactlyOnceWith(failure);
    });
  });

  it('keeps swap progress separate from the result and releases the callback at settlement', async () => {
    const progress = vi.fn();
    const result = makeSwap({} as RequestSwap, progress);
    const id = lastRequestId();
    reply({ id, subscription: 'quote' });
    reply({ id, subscription: 'inBlock' });
    reply({ id, response: { status: true } });
    await expect(result).resolves.toEqual({ status: true });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reply({ id, subscription: 'retracted' });
    warning.mockRestore();
    expect(progress.mock.calls.flat()).toEqual(['quote', 'inBlock']);
  });

  describe.each([['liquidity', makePool], ['farming', mutateDemeter]] as const)('%s confirmations', (_, submit) => {
    it('marks the result unconfirmed when the background disappears', async () => {
      const result = submit({} as never);
      disconnect();
      const outcome = await result;
      expect(getTransactionOutcome(outcome)).toBe('unconfirmed');
      expect(getTransactionFailurePresentation(outcome).key).toBe('assets.transactionStatusUnknownDetails');
    });
    it('keeps explicit rejection separate from lost confirmation', async () => {
      const result = submit({} as never);
      reply({ id: lastRequestId(), response: { status: false, errors: [{ message: 'fee changed' }] } });
      expect(getTransactionOutcome(await result)).toBe('failed');
    });
  });

  describe('Polkamarkt confirmations', () => {
    const claim = { action: 'claimMarket', marketId: '7', disclaimerAccepted: true } as const;

    it('reports a lost reply as unknown without resending the mutation', async () => {
      const posted = port.postMessage.mock.calls.length;
      const result = mutatePolkamarkt(claim);
      expect(port.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: 'pri(defi.polkamarkt.mutate)', request: claim })
      );
      disconnect();
      await expect(result).resolves.toEqual({ status: false, outcome: 'unknown' });
      expect(port.postMessage.mock.calls).toHaveLength(posted + 1);
    });

    it('preserves an explicit rejection even if the port then disconnects', async () => {
      const result = mutatePolkamarkt(claim);
      const response = { status: false, error: 'Market not resolved' };
      reply({ id: lastRequestId(), response });
      disconnect();
      await expect(result).resolves.toEqual(response);
    });

    it('keeps ordinary message errors and interrupted reads as errors', async () => {
      const mutation = mutatePolkamarkt(claim);
      reply({ id: lastRequestId(), error: 'Request rejected' });
      await expect(mutation).rejects.toThrow('Request rejected');
      const read = getPolkamarktSnapshot('7');
      disconnect();
      await expect(read).rejects.toThrow('Wallet background disconnected');
    });
  });

  it('reports lost swap confirmation as unknown when the worker disconnects', async () => {
    const result = makeSwap({} as RequestSwap);
    reply({ id: lastRequestId(), subscription: 'broadcast' });
    disconnect();
    await expect(result).resolves.toMatchObject({
      status: false, outcome: 'unknown', errors: [{ message: 'sora_broadcast_ambiguous' }],
    });
  });

  it('discards an open wallet after its acknowledged lock subscription loses the worker', async () => {
    const discardView = vi.fn();
    const stop = watchWalletLock(discardView);
    const subscriptionId = lastRequestId();
    reply({ id: subscriptionId, response: false });
    await Promise.resolve();
    expect(discardView).not.toHaveBeenCalled();

    disconnect();
    expect(discardView).toHaveBeenCalledOnce();
    // A reconnect or late lock notification must not initiate another reload.
    disconnect();
    reply({ id: subscriptionId, subscription: true });
    expect(discardView).toHaveBeenCalledOnce();
    stop();
  });

  it('does not reload repeatedly when a worker never answers its initial connection', () => {
    disconnect();
    const discardView = vi.fn();
    const stop = watchWalletLock(discardView);
    disconnect();
    disconnect();
    expect(discardView).not.toHaveBeenCalled();
    stop();
  });

  it('stops observing worker disconnects when the wallet watcher unmounts', () => {
    const discardView = vi.fn();
    const stop = watchWalletLock(discardView);
    reply({ id: lastRequestId(), response: true });
    stop();
    disconnect();
    expect(discardView).not.toHaveBeenCalled();
  });
});
