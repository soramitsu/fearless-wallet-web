// Locking answers every signing request a site is waiting on, even when updating the toolbar icon or one
// network's cancellation fails. Before this, an icon failure inside the sweep removed the request it was answering
// without answering it, and left every later request and the TON Connect prompt pending until the page closed.
import { describe, expect, it, vi } from 'vitest';
import { RequestService } from '@extension-base/services/request-service';
import EvmRequestHandler from '@extension-base/services/request-service/handlers/EvmRequestHandler';
import SolanaRequestHandler from '@extension-base/services/request-service/handlers/SolanaRequestHandler';
import TonRequestHandler from '@extension-base/services/request-service/handlers/TonRequestHandler';

vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/background/handlers', () => ({ state: {}, extension: {}, handlers: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({
  chrome: { runtime: { getURL: (path: string) => `chrome-extension://fixture/${path}` } },
}));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));

const LOCKED = 'Wallet locked. Request approval again after unlocking.';
const url = 'https://wallet-fixture.invalid';

function sweep({ iconFails, substrateFails }: { iconFails: boolean; substrateFails: boolean }) {
  let armed = false;
  const tonConnect = { cancelPending: vi.fn() };
  const substrate = {
    getSignRequest: () => undefined,
    cancelPending: vi.fn(() => {
      if (substrateFails) throw new Error('substrate cancellation failed');
    }),
  };
  const requests = Object.assign(Object.create(RequestService.prototype) as object, {
    state: { tonConnectService: tonConnect },
    keyringService: { isResetting: false },
    authRequestHandler: { getSigningAuthorizationRevision: () => 1, getEvmAuthorizationSnapshot: () => undefined },
    popupOpen: vi.fn(),
    popupHandler: {
      updateIcon: vi.fn(() => {
        if (armed && iconFails) throw new Error('icon update failed');
      }),
    },
  }) as unknown as RequestService;
  const evm = new EvmRequestHandler(requests);
  const solana = new SolanaRequestHandler(requests);
  const ton = new TonRequestHandler(requests);

  Object.assign(requests, {
    substrateRequestHandler: substrate,
    evmRequestHandler: evm,
    solanaRequestHandler: solana,
    tonRequestHandler: ton,
  });

  const settled = (promise: Promise<unknown>) =>
    promise.then(
      () => 'resolved',
      (error: Error) => error.message
    );
  const answers = [
    settled(evm.confirmSign('e', url, 'eth_sendTransaction', [], {} as never)),
    settled(
      evm.onWCSign({ topic: 'fixture', id: 42, params: { request: { method: 'eth_sendTransaction' } } } as never)
    ),
    settled(
      (solana as unknown as { confirmSign: (payload: unknown, id: string) => Promise<unknown> }).confirmSign(
        { method: 'signAndSendTransaction', url, account: { address: 'fixture' } },
        'l'
      )
    ),
    settled(ton.queue({ method: 'sendTransaction' } as never, {}, undefined, 't')),
  ];

  return {
    evm,
    solana,
    ton,
    substrate,
    tonConnect,
    answers,
    lock: () => {
      armed = true;
      requests.cancelSigningRequests();
    },
  };
}

describe('the lock sweep', () => {
  it.each([
    { iconFails: false, substrateFails: false },
    { iconFails: true, substrateFails: false },
    { iconFails: false, substrateFails: true },
    { iconFails: true, substrateFails: true },
  ])('answers every waiting request (%o)', async (faults) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fixture = sweep(faults);

    await vi.waitFor(() => expect(fixture.evm.numEvmSignRequest + fixture.evm.allWcSignRequests.length).toBe(2));
    expect(fixture.solana.numSolanaSignRequest).toBe(1);
    expect(fixture.ton.numTonSignRequest).toBe(1);

    fixture.lock();

    expect(await Promise.all(fixture.answers)).toEqual([LOCKED, LOCKED, LOCKED, LOCKED]);
    expect(fixture.evm.numEvmSignRequest + fixture.evm.allWcSignRequests.length).toBe(0);
    expect(fixture.solana.numSolanaSignRequest).toBe(0);
    expect(fixture.ton.numTonSignRequest).toBe(0);
    expect(fixture.substrate.cancelPending).toHaveBeenCalledOnce();
    expect(fixture.tonConnect.cancelPending).toHaveBeenCalledExactlyOnceWith(new Error(LOCKED));
    // Failures are reported with fixed messages only.
    const logged = errors.mock.calls.map((call) => call.join(' '));
    expect(logged.filter((line) => line === 'Could not update the wallet icon')).toHaveLength(faults.iconFails ? 4 : 0);
    expect(logged.filter((line) => line === 'Could not cancel a signing request on lock')).toHaveLength(
      faults.substrateFails ? 1 : 0
    );
    errors.mockRestore();
  });

  it('keeps answering after the icon fails while a request is queued', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const requests = Object.assign(Object.create(RequestService.prototype) as object, {
      state: {},
      popupOpen: vi.fn(),
      popupHandler: {
        updateIcon: () => {
          throw new Error('icon update failed');
        },
      },
    }) as unknown as RequestService;
    const ton = new TonRequestHandler(requests);
    const answer = ton.queue({ method: 'sendTransaction' } as never, {}, undefined, 'queued').catch(
      (error: Error) => error.message
    );

    expect(ton.numTonSignRequest).toBe(1);
    ton.getTonSignRequest('queued')!.reject(new Error('Rejected'));
    expect(await answer).toBe('Rejected');
    expect(ton.numTonSignRequest).toBe(0);
    errors.mockRestore();
  });
});
