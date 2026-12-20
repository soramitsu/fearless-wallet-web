import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EipService } from '@extension-base/services/eip-service';
import { CRON_GET_API_MAP_STATUS } from '@extension-base/const/intervals';
import type State from '@extension-base/background/handlers/State';

const url = 'https://dapp.example';

function fixture() {
  const getBlock = vi.fn().mockResolvedValue({ number: 1 });
  const suspended = new BehaviorSubject(false);
  const handles = new Map<string, () => void>();
  const sent: unknown[] = [];
  const grant = { isAllowed: true, evmAuthorizedAccount: '0x1234', currentEvmNetworkKey: 'Ethereum' };
  const state = {
    getAuthInfo: vi.fn(async () => ({ ...grant })),
    keyringService: { currentAccountSubject: new BehaviorSubject(null) },
    requestService: {
      authRequestHandler: {
        mayPublishAccount: (site: string, field: keyof typeof grant, address: string) =>
          site === url && grant.isAllowed && grant[field] === address,
      },
      getEvmNetworkInfo: vi.fn().mockReturnValue({ name: 'Ethereum', chainId: 1 }),
      subscribeAuthorizeUrlSubject: new Subject(),
    },
    subscriptionService: {
      createSubscription: () => (data: unknown) => sent.push(data),
      setUnsubscriptionHandle: (id: string, cleanup: () => void) => handles.set(id, cleanup),
      cancelSubscription: (id: string) => handles.get(id)?.(),
    },
    networkService: {
      evmApiHandler: { api: { ethereum: { api: { getBlock, on: vi.fn(), removeListener: vi.fn() } } } },
      suspendedSubject: suspended,
      get suspended() { return suspended.value; },
    },
  };
  const port = { onDisconnect: { addListener: vi.fn() }, postMessage: vi.fn() };
  const service = new EipService(state as unknown as State);
  const subscribe = (id: string) => service.evmSubscribeEvents(url, id, port as unknown as chrome.runtime.Port);
  return { service, subscribe, getBlock, suspended, handles, sent, grant, state };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

// Each check asks the site's node for its latest block. A quiet wallet (WorkerSleepService) asks nothing.
describe("a site's EVM event subscription checking its network", () => {
  it('suppresses an address when permission changes between the lookup and the callback', async () => {
    const { subscribe, sent, grant, state } = fixture();
    await subscribe('events');
    grant.evmAuthorizedAccount = '0x5678';
    state.keyringService.currentAccountSubject.next(null);
    grant.isAllowed = false;
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([]);
    state.requestService.subscribeAuthorizeUrlSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ type: 'accountsChanged', payload: [] }]);
  });

  it('discards a late empty result after a newer grant has been published', async () => {
    const { subscribe, sent, grant, state } = fixture();
    await subscribe('events');
    let resolve!: (value: typeof grant) => void;
    state.getAuthInfo.mockReturnValueOnce(new Promise<typeof grant>((done) => { resolve = done; }));
    state.keyringService.currentAccountSubject.next(null);
    grant.evmAuthorizedAccount = '0x5678';
    state.keyringService.currentAccountSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    resolve({ ...grant, isAllowed: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ type: 'accountsChanged', payload: ['0x5678'] }]);
  });

  it('tells the site about a new chain before a new account granted with it', async () => {
    const { subscribe, sent, grant, state } = fixture();
    await subscribe('events');
    await vi.advanceTimersByTimeAsync(0);
    grant.evmAuthorizedAccount = '0x5678';
    state.requestService.getEvmNetworkInfo.mockReturnValue({ name: 'Ethereum', chainId: 56 });
    state.requestService.subscribeAuthorizeUrlSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([
      { type: 'chainChanged', payload: '0x38' },
      { type: 'accountsChanged', payload: ['0x5678'] },
    ]);
  });

  it('does not hold a revocation behind a chain lookup that has not answered', async () => {
    const { subscribe, sent, grant, state } = fixture();
    await subscribe('events');
    await vi.advanceTimersByTimeAsync(0);
    // The chain lookup starts first and never answers.
    state.getAuthInfo.mockReturnValueOnce(new Promise(() => undefined));
    grant.isAllowed = false;
    state.requestService.subscribeAuthorizeUrlSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ type: 'accountsChanged', payload: [] }]);
  });

  it('tries a failed chain lookup again and still tells the site the chain changed', async () => {
    const { subscribe, sent, state } = fixture();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await subscribe('events');
    await vi.advanceTimersByTimeAsync(0);
    state.requestService.getEvmNetworkInfo.mockReturnValue({ name: 'Ethereum', chainId: 56 });
    state.requestService.getEvmNetworkInfo.mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    state.requestService.subscribeAuthorizeUrlSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(CRON_GET_API_MAP_STATUS);
    expect(sent).toEqual([
      { type: 'chainChanged', payload: '0x38' },
      { type: 'connect', payload: { chainId: '0x38' } },
    ]);
    expect(error).toHaveBeenCalledWith('[EVM events] Could not read the site network');
    error.mockRestore();
  });

  it('holds a new account behind a failed chain lookup until the retry has told the site the chain', async () => {
    const { subscribe, sent, grant, state } = fixture();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await subscribe('events');
    await vi.advanceTimersByTimeAsync(0);
    grant.evmAuthorizedAccount = '0x5678';
    state.requestService.getEvmNetworkInfo.mockReturnValue({ name: 'Ethereum', chainId: 56 });
    state.requestService.getEvmNetworkInfo.mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    state.requestService.subscribeAuthorizeUrlSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(CRON_GET_API_MAP_STATUS);
    expect(sent.filter(({ type }) => type !== 'connect')).toEqual([
      { type: 'chainChanged', payload: '0x38' },
      { type: 'accountsChanged', payload: ['0x5678'] },
    ]);
    error.mockRestore();
  });

  it('still revokes at once while a failed chain lookup holds back new accounts', async () => {
    const { subscribe, sent, grant, state } = fixture();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await subscribe('events');
    await vi.advanceTimersByTimeAsync(0);
    state.requestService.getEvmNetworkInfo.mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    grant.isAllowed = false;
    state.requestService.subscribeAuthorizeUrlSubject.next(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ type: 'accountsChanged', payload: [] }]);
    error.mockRestore();
  });

  it('checks every few seconds while the wallet is connected', async () => {
    const { subscribe, getBlock, sent } = fixture();
    await subscribe('events');

    await vi.advanceTimersByTimeAsync(3 * CRON_GET_API_MAP_STATUS);

    expect(getBlock).toHaveBeenCalledTimes(3);
    expect(sent).toContainEqual({ type: 'connect', payload: { chainId: '0x01' } });
  });

  it('stops checking while the wallet is quiet and starts again when it reconnects', async () => {
    const { subscribe, getBlock, suspended } = fixture();
    await subscribe('first');
    await subscribe('second');
    await vi.advanceTimersByTimeAsync(CRON_GET_API_MAP_STATUS);
    expect(getBlock).toHaveBeenCalledTimes(2);

    suspended.next(true);
    await vi.advanceTimersByTimeAsync(20 * CRON_GET_API_MAP_STATUS);
    expect(getBlock).toHaveBeenCalledTimes(2);

    suspended.next(false);
    await vi.advanceTimersByTimeAsync(CRON_GET_API_MAP_STATUS);
    expect(getBlock).toHaveBeenCalledTimes(4);
  });

  it('starts no check for a subscription made while quiet until the wallet reconnects', async () => {
    const { subscribe, getBlock, suspended } = fixture();
    suspended.next(true);
    await subscribe('events');

    await vi.advanceTimersByTimeAsync(10 * CRON_GET_API_MAP_STATUS);
    expect(getBlock).not.toHaveBeenCalled();

    suspended.next(false);
    await vi.advanceTimersByTimeAsync(CRON_GET_API_MAP_STATUS);
    expect(getBlock).toHaveBeenCalledOnce();
  });

  it('never starts the check of a subscription that ended', async () => {
    const { subscribe, getBlock, suspended, handles } = fixture();
    await subscribe('events');
    handles.get('events')!();

    suspended.next(true);
    suspended.next(false);
    await vi.advanceTimersByTimeAsync(10 * CRON_GET_API_MAP_STATUS);

    expect(getBlock).not.toHaveBeenCalled();
  });
});
