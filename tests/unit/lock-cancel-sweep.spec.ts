// Locking answers every signing request a site is waiting on, even when updating the toolbar icon or one
// network's cancellation fails. Before this, an icon failure inside the sweep removed the request it was answering
// without answering it, and left every later request and the TON Connect prompt pending until the page closed.
import { describe, expect, it, vi } from 'vitest';
import { RequestService } from '@extension-base/services/request-service';
import EvmRequestHandler from '@extension-base/services/request-service/handlers/EvmRequestHandler';
import SolanaRequestHandler from '@extension-base/services/request-service/handlers/SolanaRequestHandler';
import TonRequestHandler from '@extension-base/services/request-service/handlers/TonRequestHandler';
import { AuthRequestHandler } from '@extension-base/services/request-service/handlers/AuthRequestHandler';
import { ConnectWCRequestHandler } from '@extension-base/services/request-service/handlers/ConnectWCRequestHandler';
import { MetadataRequestHandler } from '@extension-base/services/request-service/handlers/MetadataRequestHandler';
import { NotSupportWCRequestHandler } from '@extension-base/services/request-service/handlers/NotSupportWCRequestHandler';

vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/background/handlers', () => ({ state: {}, extension: {}, handlers: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({
  chrome: { runtime: { getURL: (path: string) => `chrome-extension://fixture/${path}` } },
}));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: vi.fn(async () => false) }));
vi.mock('@extension-base/stores/Authorize', () => ({
  default: class {
    getAndWait = async () => ({});
    setAndWait = async () => undefined;
  },
}));
vi.mock('@extension-base/stores/Metadata', () => ({ default: class { allMap = async () => undefined; } }));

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
    requests,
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
  it('answers the entire queue and later requests when publishing a removal throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { evm, solana, ton, answers, lock } = sweep({ iconFails: false, substrateFails: false });
    const second = evm.confirmSign('second', url, 'personal_sign', [], {} as never).catch((error: Error) => error.message);
    const fail = () => {
      throw new Error('private queue details');
    };
    vi.spyOn(evm.signEvmSubject, 'next').mockImplementationOnce(fail);
    vi.spyOn(evm.signWcSubject, 'next').mockImplementationOnce(fail);
    vi.spyOn(solana.signSolanaSubject, 'next').mockImplementationOnce(fail);
    vi.spyOn(ton.signTonSubject, 'next').mockImplementationOnce(fail);

    lock();

    expect(evm.numEvmSignRequest + evm.numWcSignRequest + solana.numSolanaSignRequest + ton.numTonSignRequest).toBe(0);
    expect(await Promise.all([...answers, second])).toEqual(Array(5).fill(LOCKED));
    expect(errors.mock.calls).toEqual(Array(4).fill(['Could not update the request queue']));
    errors.mockRestore();

    const later = evm.confirmSign('e', url, 'personal_sign', [], {} as never);
    lock();
    await expect(later).rejects.toThrow(LOCKED);
    expect(evm.signEvmSubject.value).toEqual({});
  });

  it('leaves nothing to approve when a new request cannot be published', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { evm, solana, ton, requests, lock } = sweep({ iconFails: false, substrateFails: false });
    const count = () => evm.numEvmSignRequest + evm.numWcSignRequest + solana.numSolanaSignRequest + ton.numTonSignRequest;
    const add = [
      () => evm.confirmSign('new-e', url, 'eth_sendTransaction', [], {} as never),
      () => evm.onWCSign({ topic: 'fixture', id: 43, params: { request: { method: 'eth_sendTransaction' } } } as never),
      () =>
        (solana as unknown as { confirmSign: (payload: unknown, id: string) => Promise<unknown> }).confirmSign(
          { method: 'signAndSendTransaction', url, account: { address: 'fixture' } },
          'new-l'
        ),
      () => ton.queue({ method: 'sendTransaction' } as never, {}, undefined, 'new-t'),
    ];

    lock();
    expect(count()).toBe(0);
    vi.mocked(requests.popupOpen).mockImplementation(() => {
      throw new Error('popup failed');
    });

    for (const request of add) {
      await expect(request()).rejects.toThrow('popup failed');
      expect(count()).toBe(0);
    }
    expect(evm.signEvmSubject.value).toEqual({});
    expect(evm.signWcSubject.value).toEqual([]);
    expect(solana.signSolanaSubject.value).toEqual({});
    expect(ton.signTonSubject.value).toEqual({});
    errors.mockRestore();
  });

  it.each(['queue', 'popup'])('forgets a site’s connection or metadata request when the %s cannot show it', async (failing) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { requests } = sweep({ iconFails: false, substrateFails: false });
    const auth = new AuthRequestHandler(requests, { keyringService: { isResetting: false }, networkService: {} } as never);
    const metadata = new MetadataRequestHandler(requests);
    const connect = () => auth.authorizeUrl(url, { origin: url, accountAuthType: 'evm' } as never);
    const inject = () => metadata.injectMetadata(url, { genesisHash: `0x${'11'.repeat(32)}` } as never);
    const fail = () => {
      throw new Error('cannot be shown');
    };
    const failOnce = (subject: object) => {
      if (failing === 'queue') vi.spyOn(subject as { next: () => void }, 'next').mockImplementationOnce(fail);
      else vi.mocked(requests.popupOpen).mockImplementationOnce(fail);
    };

    failOnce(auth.authSubject);
    await expect(connect()).rejects.toThrow('cannot be shown');
    failOnce(metadata.metaSubject);
    await expect(inject()).rejects.toThrow('cannot be shown');

    expect([auth.numAuthRequests, metadata.numMetaRequests]).toEqual([0, 0]);
    expect([auth.authSubject.value, metadata.metaSubject.value]).toEqual([[], []]);

    // The site can ask again.
    const answer = connect().catch((error: Error) => error.message);

    await vi.waitFor(() => expect(auth.authSubject.value).toHaveLength(1));
    void auth.resetWallet();
    await expect(answer).resolves.toBe('Reset wallet');
    errors.mockRestore();
  });

  it('answers every prompt on a wallet reset even when none of the queues can publish', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { evm, solana, ton, requests, answers } = sweep({ iconFails: false, substrateFails: false });
    const auth = new AuthRequestHandler(requests, { keyringService: { isResetting: false }, networkService: {} } as never);
    const metadata = new MetadataRequestHandler(requests);
    const connect = new ConnectWCRequestHandler(requests);
    const unsupported = new NotSupportWCRequestHandler(requests);

    Object.assign(requests, {
      authRequestHandler: auth,
      metadataRequestHandler: metadata,
      connectWCRequestHandler: connect,
      notSupportWCRequestHandler: unsupported,
      substrateRequestHandler: { resetWallet: vi.fn(), getSignRequest: () => undefined },
    });

    const reason = (error: Error) => error.message;
    const sites = ['https://one.invalid', 'https://two.invalid'].map((site) =>
      auth.authorizeUrl(site, { origin: site, accountAuthType: 'evm' } as never).catch(reason)
    );
    await vi.waitFor(() => expect(auth.numAuthRequests).toBe(2));
    const metas = ['11', '22'].map((byte) =>
      metadata.injectMetadata(url, { genesisHash: `0x${byte.repeat(32)}` } as never).catch(reason)
    );
    ['a', 'b'].forEach((id) => {
      connect.addConnectWCRequest({ id } as never);
      unsupported.addNotSupportWCRequest({ id } as never);
    });

    const subjects = [
      auth.authSubject, metadata.metaSubject, connect.connectWCSubject, unsupported.notSupportWCSubject,
      evm.signEvmSubject, evm.signWcSubject, solana.signSolanaSubject, ton.signTonSubject,
    ];
    subjects.forEach((subject) =>
      vi.spyOn(subject as unknown as { next: () => void }, 'next').mockImplementation(() => {
        throw new Error('private queue details');
      })
    );

    await requests.resetWallet();

    expect(await Promise.all([...sites, ...metas, ...answers])).toEqual(Array(8).fill('Reset wallet'));
    expect([
      auth.numAuthRequests, metadata.numMetaRequests, connect.numConnectWCRequests, unsupported.numNotSupportWCRequests,
      evm.numEvmSignRequest, evm.numWcSignRequest, solana.numSolanaSignRequest, ton.numTonSignRequest,
    ]).toEqual(Array(8).fill(0));
    expect(new Set(errors.mock.calls.flat())).toEqual(new Set(['Could not update the request queue']));
    errors.mockRestore();
  });

  it('delivers a completed transaction even when publishing the result throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { evm, lock } = sweep({ iconFails: false, substrateFails: false });
    const result = evm.confirmSign('sent', url, 'eth_sendTransaction', [], {} as never);
    const request = evm.claimEvmSignRequest('sent');
    evm.markEvmSubmitting(request);
    lock();
    vi.spyOn(evm.signEvmSubject, 'next').mockImplementationOnce(() => {
      throw new Error('private queue details');
    });
    const sent = { id: 'sent', payload: '0x1234' } as const;
    request.resolve(sent);
    evm.releaseEvmSignRequest(request);
    await expect(result).resolves.toEqual(sent);
    expect(evm.numEvmSignRequest).toBe(0);
    errors.mockRestore();
  });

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
    expect(fixture.tonConnect.cancelPending).toHaveBeenCalledOnce();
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
