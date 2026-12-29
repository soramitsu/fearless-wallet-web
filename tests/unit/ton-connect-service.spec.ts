import { NOTHING_TO_TELL, type Shown } from '@extension-base/utils/onceShown';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const phishing = vi.hoisted(() => ({ denied: vi.fn(async () => false) }));
const surface = vi.hoisted(() => ({ extension: true }));

vi.mock('@polkadot/phishing', () => ({ checkIfDenied: phishing.denied }));
vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()),
  get IS_EXTENSION() { return surface.extension; },
}));

vi.mock('@extension-base/api/ton/pendingSends', async (importOriginal) =>
  (await import('./helpers/tonPendingSends')).tonPendingSendsWithMemoryDefault(importOriginal));

import { Address, Cell, beginCell, contractAddress, loadMessage, loadMessageRelaxed, loadStateInit, storeMessage } from '@ton/core';
import { keyPairFromSeed, signVerify } from '@ton/crypto';
import { WalletContractV4 } from '@ton/ton';
import { TonConnectService, type TonConnectEvent } from '@extension-base/services/ton-connect-service';
import { handleTonSwapWeb } from '@extension-base/services/ton-connect-service/tonSwapWeb';
import { sendTonConnectTransaction, signTonData, signTonProof, tonConnectAccounts } from '@extension-base/services/ton-connect-service/signer';
import TonRequestHandler from '@extension-base/services/request-service/handlers/TonRequestHandler';
import { createStorageTonPendingSendStore, TonTransactionStatusUnknownError } from '@extension-base/api/ton/pendingSends';
import { TonProviderError } from '@extension-base/services/ton-provider';
import { fetchTonConnectManifest, type TonConnectManifest } from '@extension-base/services/ton-connect-service/manifest';
import { readTonConnectSessions, type TonConnectSessionsRecord } from '@extension-base/services/ton-connect-service/store';
import { memoryStorageBackend } from './helpers/tonPendingSends';
import { DappSigningPausedError } from '@/util/dappSigningKillSwitch';
import { CURRENT_WALLET_SECURITY_GENERATION } from '@/util/walletSecurity';
import { signDataSigningHash, tonProofSigningHash } from '@/util/tonConnect/protocol';
import { createTonWalletContractV4R2, deriveTonAccount } from '@/util/tonKeyring';

const NOW = 1_800_000_000;
const ORIGIN = 'https://app.example';
const keyPair = keyPairFromSeed(Buffer.alloc(32, 3));
const wallet = WalletContractV4.create({ workchain: 0, publicKey: keyPair.publicKey });
const ADDRESS = wallet.address.toString();
const RECIPIENT = Address.parse('EQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG');
const manifest = { url: ORIGIN, name: 'Example dApp', iconUrl: `${ORIGIN}/icon.png` };

type Item = Record<string, unknown> & { name: string };

function memoryStore() {
  let record: TonConnectSessionsRecord = { version: 1, sessions: {} };

  return {
    readSessions: async () => structuredClone(record),
    mutateSessions: async (change: (record: TonConnectSessionsRecord) => void) => {
      const next = structuredClone(record);

      change(next);
      record = next;

      return structuredClone(record);
    },
  };
}

function setup(options: { signingAllowed?: boolean; deployed?: boolean; manifest?: TonConnectManifest } = {}) {
  const sent: Cell[] = [];
  const provider = {
    getWalletState: vi.fn(async () => ({ seqno: 7, deployed: options.deployed ?? false })),
    sendMessage: vi.fn(async (cell: Cell) => {
      sent.push(cell);
    }),
  };
  const tonAccounts: Record<string, unknown> = {
    [ADDRESS]: { address: ADDRESS, name: 'TON one', publicKey: keyPair.publicKey, walletContract: wallet },
  };
  const requestService: Record<string, unknown> = {
    popupOpen: vi.fn(),
    updateIcon: vi.fn(),
    hasSigningRequest: () => false,
  };
  const state = {
    currentAccount: { address: ADDRESS },
    dappSigningKillSwitchService: { isSigningAllowed: async () => options.signingAllowed ?? true },
    keyringService: {
      keyringIsLocked: false,
      isResetting: false,
      walletResetRevision: 0,
      walletAuthenticationRevision: 0,
      getAllAccounts: () => [],
      tonKeyring: {
        getAccounts: () =>
          Object.keys(tonAccounts).map((address) => ({
            address,
            walletEcosystem: 'ton',
            meta: { name: 'TON one', walletSecurityGeneration: CURRENT_WALLET_SECURITY_GENERATION },
          })),
        accountSubject: {
          get value() {
            return tonAccounts;
          },
        },
        decodeMnemonicVerified: vi.fn(async () => Array(24).fill('word').join(' ')),
        mnemonicToKeyPair: vi.fn(async () => ({ publicKey: keyPair.publicKey, secretKey: Buffer.from(keyPair.secretKey) })),
      },
    },
    networkService: { networkValues: [{ name: 'TON Mainnet' }], tonApiHandler: { initApi: vi.fn() } },
    getTonApiMap: { 'ton mainnet': { api: { broadcaster: async () => provider } } },
    requestService,
  };

  requestService.tonRequestHandler = new TonRequestHandler(requestService as never);

  const store = memoryStore();
  const service = new TonConnectService(state as never, async () => options.manifest ?? manifest, () => NOW, store);

  return { service, state, provider, sent, tonAccounts, store, handler: requestService.tonRequestHandler as TonRequestHandler };
}

async function connectWithProof(service: TonConnectService, origin = ORIGIN) {
  const event = service.connect(origin, 2, {
    manifestUrl: `${origin}/tonconnect-manifest.json`,
    items: [{ name: 'ton_addr' }, { name: 'ton_proof', payload: 'server-nonce' }],
  });

  await vi.waitFor(() => expect(service.connectRequestsSubject.value).toHaveLength(1));

  const [request] = service.connectRequestsSubject.value;

  return { event, request };
}

const items = (event: TonConnectEvent): Item[] => (event.event === 'connect' ? (event.payload.items as Item[]) : []);

describe('TON Connect service: connect', () => {
  beforeEach(() => phishing.denied.mockResolvedValue(false));

  describe('TONSwap manifest deadline', () => {
    const origin = 'https://test.tonswap.org';
    const url = origin + '/tonconnect-manifest.json';
    const request = { manifestUrl: url, items: [{ name: 'ton_addr', network: '-3' }] };

    function delayedManifest(delay: number) {
      const { state, store } = setup();
      const service = new TonConnectService(state as never, undefined, () => NOW, store);
      const fetch = vi.fn((_input: unknown, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            const body = { name: 'TONSWAP Testnet', url: origin, iconUrl: origin + '/tonswap-icon-180.png' };
            const response = new Response(JSON.stringify(body));
            Object.defineProperty(response, 'url', { value: url });
            resolve(response);
          }, delay);
          init.signal!.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('abort'));
          });
        })
      );

      vi.stubGlobal('fetch', fetch);
      return { service, fetch, popup: state.requestService.popupOpen };
    }

    beforeEach(() => {
      vi.useFakeTimers();
      return () => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      };
    });

    it('opens one verified prompt after a slow direct response without resending the request', async () => {
      const { service, fetch, popup } = delayedManifest(57_000);
      const pending = service.connect(origin, 2, request);
      await vi.advanceTimersByTimeAsync(56_999);
      expect(popup).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledOnce();
      expect(popup).toHaveBeenCalledOnce();
      const [approval] = service.connectRequestsSubject.value;
      expect(approval.manifest.verifiedSource).toBe(url);
      expect(service.rejectConnect(approval.id)).toBe(true);
      await expect(pending).resolves.toHaveProperty('event', 'connect_error');
    });

    it.each([
      [origin, url, 90_000],
      [ORIGIN, url, 10_000],
      [origin, url + '?alternate', 10_000],
    ] as const)('bounds a stalled request from %s for %s at %i ms', async (page, manifestUrl, limit) => {
      const { service, fetch, popup } = delayedManifest(100_000);
      const pending = service.connect(page, 2, { ...request, manifestUrl });
      await vi.advanceTimersByTimeAsync(limit - 1);
      const signal = fetch.mock.calls[0][1].signal!;
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      await expect(pending).resolves.toMatchObject({ event: 'connect_error', payload: { code: 2 } });
      expect(fetch).toHaveBeenCalledOnce();
      expect(popup).not.toHaveBeenCalled();
    });

    it('does not show a late prompt if the page closed during the read', async () => {
      const { service, popup, fetch } = delayedManifest(15_000);
      const page = new AbortController();
      const pending = service.connect(origin, 2, request, page.signal);
      page.abort();
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(pending).resolves.toHaveProperty('event', 'connect_error');
      expect(fetch).toHaveBeenCalledOnce();
      expect(popup).not.toHaveBeenCalled();
    });
  });

  it('asks the person, then replies with the wallet address and a proof bound to the page domain', async () => {
    const { service } = setup();
    const { event, request } = await connectWithProof(service);

    expect(request).toMatchObject({ origin: ORIGIN, proofDomain: 'app.example', manifestMatchesOrigin: true, defaultAddress: ADDRESS });
    expect(await service.approveConnect(request.id, ADDRESS)).toBe(true);

    const reply = await event;

    expect(reply.event).toBe('connect');
    if (reply.event !== 'connect') return;
    expect(reply.payload.device).toMatchObject({ appName: 'Fearless', maxProtocolVersion: 2 });

    const [address, proof] = items(reply) as [Item, Item & { proof: Record<string, unknown> }];

    expect(address).toMatchObject({ name: 'ton_addr', address: wallet.address.toRawString(), network: '-239' });
    expect(address.publicKey).toBe(Buffer.from(keyPair.publicKey).toString('hex'));

    const init = loadStateInit(Cell.fromBase64(address.walletStateInit as string).beginParse());

    expect(contractAddress(0, init).equals(wallet.address)).toBe(true);
    expect(proof.proof).toMatchObject({ timestamp: NOW, domain: { lengthBytes: 11, value: 'app.example' }, payload: 'server-nonce' });

    const hash = tonProofSigningHash({ address: wallet.address, domain: 'app.example', timestamp: NOW, payload: 'server-nonce' });

    expect(signVerify(Buffer.from(hash), Buffer.from(proof.proof.signature as string, 'base64'), keyPair.publicKey)).toBe(true);
    expect(service.connectRequestsSubject.value).toHaveLength(0);
  });

  it('restores a connected page with only its address and refuses an unknown one with code 100', async () => {
    const { service } = setup();
    const { event, request } = await connectWithProof(service);

    await service.approveConnect(request.id, ADDRESS);
    await event;

    const restored = await service.restoreConnection(ORIGIN);

    expect(items(restored).map(({ name }) => name)).toEqual(['ton_addr']);
    expect(await service.restoreConnection('https://other.example')).toMatchObject({ event: 'connect_error', payload: { code: 100 } });
  });

  it('reconnects a connected page without a prompt unless it asks for a new proof', async () => {
    const { service } = setup();
    const first = await connectWithProof(service);

    await service.approveConnect(first.request.id, ADDRESS);
    await first.event;

    const silent = await service.connect(ORIGIN, 2, { manifestUrl: `${ORIGIN}/m.json`, items: [{ name: 'ton_addr' }] });

    expect(silent.event).toBe('connect');
    expect(service.connectRequestsSubject.value).toHaveLength(0);

    const again = await connectWithProof(service);

    expect(again.request.proofDomain).toBe('app.example');
    service.rejectConnect(again.request.id);
    expect(await again.event).toMatchObject({ event: 'connect_error', payload: { code: 300 } });
  });

  it('answers a declined prompt with code 300 and an unsupported item with a per-item error', async () => {
    const { service } = setup();
    const declined = await connectWithProof(service);

    expect(service.rejectConnect(declined.request.id)).toBe(true);
    expect(await declined.event).toMatchObject({ event: 'connect_error', payload: { code: 300 } });

    const pending = service.connect(ORIGIN, 2, {
      manifestUrl: `${ORIGIN}/m.json`,
      items: [{ name: 'ton_addr' }, { name: 'future_item' }],
    });

    await vi.waitFor(() => expect(service.connectRequestsSubject.value).toHaveLength(1));
    await service.approveConnect(service.connectRequestsSubject.value[0].id, ADDRESS);
    expect(items(await pending)[1]).toEqual({ name: 'future_item', error: { code: 400, message: expect.any(String) } });
  });

  it.each([
    ['an insecure page', 'http://app.example', { manifestUrl: 'https://a.b/m.json', items: [{ name: 'ton_addr' }] }, 1],
    ['a proof for a name without a dot', 'http://localhost:5173', { manifestUrl: 'https://a.b/m.json', items: [{ name: 'ton_addr' }, { name: 'ton_proof', payload: 'x' }] }, 1],
    ['a request without an address', ORIGIN, { manifestUrl: 'https://a.b/m.json', items: [{ name: 'ton_proof', payload: 'x' }] }, 1],
  ])('refuses %s before any prompt', async (_, origin, request, code) => {
    const { service } = setup();

    expect(await service.connect(origin, 2, request)).toMatchObject({ event: 'connect_error', payload: { code } });
    expect(service.connectRequestsSubject.value).toHaveLength(0);
  });

  it('ends a prompt as declined when the page closes', async () => {
    const { service } = setup();
    const controller = new AbortController();
    const event = service.connect(ORIGIN, 2, { manifestUrl: `${ORIGIN}/m.json`, items: [{ name: 'ton_addr' }] }, controller.signal);

    await vi.waitFor(() => expect(service.connectRequestsSubject.value).toHaveLength(1));
    controller.abort();
    expect(await event).toMatchObject({ event: 'connect_error', payload: { code: 300 } });
  });

  it('signs no proof while TON dApp signing is paused, and a flagged site gets no connection', async () => {
    const paused = setup({ signingAllowed: false });
    const pausedConnect = await connectWithProof(paused.service);

    await expect(paused.service.approveConnect(pausedConnect.request.id, ADDRESS)).rejects.toBeInstanceOf(DappSigningPausedError);
    expect(await pausedConnect.event).toMatchObject({ event: 'connect_error', payload: { code: 300 } });
    expect(paused.state.keyringService.tonKeyring.decodeMnemonicVerified).not.toHaveBeenCalled();

    phishing.denied.mockResolvedValue(true);

    const flagged = setup();
    const flaggedConnect = await connectWithProof(flagged.service);

    expect(await flagged.service.approveConnect(flaggedConnect.request.id, ADDRESS)).toBe(false);
    expect(await flaggedConnect.event).toMatchObject({ event: 'connect_error' });
    expect(await flagged.service.restoreConnection(ORIGIN)).toMatchObject({ event: 'connect_error', payload: { code: 100 } });
  });

  it('signs one proof when the same prompt is approved twice at once', async () => {
    const { service, state } = setup();
    const { event, request } = await connectWithProof(service);
    const results = await Promise.allSettled([service.approveConnect(request.id, ADDRESS), service.approveConnect(request.id, ADDRESS)]);

    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect(state.keyringService.tonKeyring.decodeMnemonicVerified).toHaveBeenCalledOnce();
    expect((await event).event).toBe('connect');
  });

  it('declines all prompts on lock even if the updated queue cannot be published', async () => {
    const { service } = setup();
    const pending = [ORIGIN, 'https://other.example'].map((origin) =>
      service.connect(origin, 2, { manifestUrl: manifest.url, items: [{ name: 'ton_addr' }] })
    );
    await vi.waitFor(() => expect(service.numConnectRequests).toBe(2));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(service.connectRequestsSubject, 'next').mockImplementationOnce(() => {
      throw new Error('private queue details');
    });
    service.cancelPending();
    expect(service.numConnectRequests).toBe(0);
    for (const event of await Promise.all(pending))
      expect(event).toMatchObject({ event: 'connect_error', payload: { code: 300, message: 'The user declined the connection' } });
    errors.mockRestore();
  });

  it('answers the page and keeps no prompt when the prompt cannot be shown', async () => {
    const { service, state } = setup();
    vi.spyOn(state.requestService as { popupOpen: () => void }, 'popupOpen').mockImplementationOnce(() => {
      throw new Error('popup failed');
    });
    expect(await service.connect(ORIGIN, 2, { manifestUrl: manifest.url, items: [{ name: 'ton_addr' }] })).toMatchObject({
      event: 'connect_error', payload: { code: 0 },
    });
    expect(service.numConnectRequests).toBe(0);
    expect(service.connectRequestsSubject.value).toHaveLength(0);
  });

  it('signs nothing and connects nothing when the prompt is cancelled while its approval checks the site', async () => {
    const { service, state } = setup();
    const { event, request } = await connectWithProof(service);

    phishing.denied.mockImplementationOnce(async () => {
      service.cancelPending();

      return false;
    });
    expect(await service.approveConnect(request.id, ADDRESS)).toBe(false);
    expect(state.keyringService.tonKeyring.decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(await event).toMatchObject({ event: 'connect_error', payload: { code: 300, message: 'The user declined the connection' } });
    expect(await service.restoreConnection(ORIGIN)).toMatchObject({ event: 'connect_error', payload: { code: 100 } });
  });

  it('leaves no session behind when the wallet is reset while a proof is being signed', async () => {
    const { service, state } = setup();
    const { event, request } = await connectWithProof(service);
    let reset: Promise<void> | undefined;
    const sign = state.keyringService.tonKeyring.mnemonicToKeyPair.getMockImplementation()!;

    state.keyringService.tonKeyring.mnemonicToKeyPair.mockImplementationOnce(async (...args: Parameters<typeof sign>) => {
      reset = service.resetWallet();

      return sign(...args);
    });
    expect(await service.approveConnect(request.id, ADDRESS)).toBe(false);
    await reset;
    expect(await event).toMatchObject({ event: 'connect_error', payload: { code: 300, message: 'The user declined the connection' } });
    expect(await service.listSessions()).toEqual([]);
  });

  it('does not bring back a session the person disconnected while the page was reconnecting', async () => {
    const { service, store } = setup();
    const first = await connectWithProof(service);

    await service.approveConnect(first.request.id, ADDRESS);
    await first.event;

    const read = store.readSessions;

    // The disconnect lands after the reconnect read the session and before it saves it.
    store.readSessions = async () => {
      const record = await read();

      store.readSessions = read;
      await service.disconnectSession(ORIGIN);

      return record;
    };

    const reply = service.connect(ORIGIN, 2, { manifestUrl: `${ORIGIN}/m.json`, items: [{ name: 'ton_addr' }] });

    // Not reconnected silently: the page is asked about as a new one.
    await vi.waitFor(() => expect(service.connectRequestsSubject.value).toHaveLength(1));
    expect((await read()).sessions).toEqual({});
    service.rejectConnect(service.connectRequestsSubject.value[0].id);
    expect(await reply).toMatchObject({ event: 'connect_error', payload: { code: 300 } });
    expect(await service.restoreConnection(ORIGIN)).toMatchObject({ event: 'connect_error', payload: { code: 100 } });
  });
});

describe('TON Connect service: requests', () => {
  beforeEach(() => phishing.denied.mockResolvedValue(false));

  async function connected(options?: Parameters<typeof setup>[0]) {
    const context = setup(options);
    const pending = context.service.connect(ORIGIN, 2, { manifestUrl: `${ORIGIN}/m.json`, items: [{ name: 'ton_addr' }] });

    await vi.waitFor(() => expect(context.service.connectRequestsSubject.value).toHaveLength(1));
    await context.service.approveConnect(context.service.connectRequestsSubject.value[0].id, ADDRESS);
    await pending;

    return context;
  }

  async function approveQueued(context: Awaited<ReturnType<typeof connected>>) {
    await vi.waitFor(() => expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1));

    const [id] = Object.keys(context.handler.signTonSubject.value);
    const queued = context.handler.getTonSignRequest(id)!;

    queued.resolve(await context.service.approveSigning(queued, () => undefined, () => NOTHING_TO_TELL));

    return context.handler.signTonSubject;
  }

  it('signs and sends a reviewed transaction with send mode 3, expiring at its valid_until', async () => {
    const context = await connected();
    const destination = RECIPIENT.toString({ bounceable: false, urlSafe: true });
    const comment = beginCell().storeUint(0, 32).storeStringTail('gm').endCell().toBoc().toString('base64');
    const response = context.service.send(ORIGIN, {
      id: '0',
      method: 'sendTransaction',
      params: [JSON.stringify({ valid_until: NOW + 120, network: '-239', messages: [{ address: destination, amount: '1500000000', payload: comment }] })],
    });

    await vi.waitFor(() => expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1));

    const [shown] = Object.values(context.handler.signTonSubject.value);

    expect(shown).toMatchObject({
      method: 'sendTransaction',
      url: ORIGIN,
      appName: 'Example dApp',
      validUntil: NOW + 120,
      messages: [{ to: destination, bounce: false, amount: '1500000000', kind: 'comment', comment: 'gm' }],
    });
    expect(shown).not.toHaveProperty('transaction');

    await approveQueued(context);

    const reply = await response;

    expect(reply).toEqual({ id: '0', result: context.sent[0].toBoc().toString('base64') });

    const external = loadMessage(context.sent[0].beginParse());

    expect(external.info.type).toBe('external-in');
    expect(external.info.dest?.toString()).toBe(wallet.address.toString());
    expect(external.init).toBeTruthy();

    const body = external.body.beginParse();
    const signature = body.loadBuffer(64);
    const signed = body.asCell();

    expect(signVerify(signed.hash(), signature, keyPair.publicKey)).toBe(true);
    expect(body.loadUint(32)).toBe(wallet.walletId);
    expect(body.loadUint(32)).toBe(NOW + 120);
    expect(body.loadUint(32)).toBe(7);
    expect(body.loadUint(8)).toBe(0);
    expect(body.loadUint(8)).toBe(3);

    const internal = loadMessageRelaxed(body.loadRef().beginParse());

    expect(internal.info.type).toBe('internal');
    if (internal.info.type !== 'internal') return;
    expect(internal.info.dest.equals(RECIPIENT)).toBe(true);
    expect(internal.info.value.coins).toBe(1_500_000_000n);
    expect(internal.info.bounce).toBe(false);
  });

  // The dApp has the signed message, and a deleted account counts its messages from 0 again: one that is still valid pays twice.
  it.each([
    ['a far future', NOW + 20 * 365 * 86_400, NOW + 300],
    ['a day', NOW + 86_400, NOW + 300],
    ['a second too long', NOW + 301, NOW + 300],
    ['milliseconds', (NOW + 86_400) * 1_000, NOW + 300],
    ['nothing', undefined, NOW + 300],
    ['five minutes', NOW + 300, NOW + 300],
    ['a shorter time', NOW + 299, NOW + 299],
    ['one second', NOW + 1, NOW + 1],
  ])('signs a message that is valid for five minutes at most: the dApp asks for %s', async (_name, asked, signed) => {
    for (const seqno of [0, 7]) {
      const context = await connected();
      context.provider.getWalletState.mockResolvedValue({ seqno, deployed: seqno > 0 });
      const response = context.service.send(ORIGIN, {
        id: '1',
        method: 'sendTransaction',
        params: [JSON.stringify({ valid_until: asked, messages: [{ address: RECIPIENT.toString(), amount: '1' }] })],
      });

      await approveQueued(context);
      expect(await response).toHaveProperty('result');
      const body = loadMessage(context.sent[0].beginParse()).body.beginParse();

      body.skip(512 + 32); // signature, wallet id
      expect(body.loadUint(32)).toBe(signed);
      expect(body.loadUint(32)).toBe(seqno);
    }
  });

  it('sends no state init from a deployed wallet', async () => {
    const context = await connected({ deployed: true });
    const response = context.service.send(ORIGIN, {
      id: '1',
      method: 'sendTransaction',
      params: [JSON.stringify({ messages: [{ address: RECIPIENT.toString(), amount: '1' }] })],
    });

    await approveQueued(context);
    await response;
    expect(loadMessage(context.sent[0].beginParse()).init).toBeFalsy();
  });

  it('signs text with the page domain as the reference verifier expects', async () => {
    const context = await connected();
    const response = context.service.send(ORIGIN, {
      id: '3',
      method: 'signData',
      params: [JSON.stringify({ type: 'text', text: 'Log in to Example', network: '-239' })],
    });

    await approveQueued(context);

    const reply = (await response) as { id: string; result: Record<string, unknown> };

    expect(reply.result).toMatchObject({
      address: wallet.address.toRawString(),
      domain: 'app.example',
      timestamp: NOW,
      payload: { type: 'text', text: 'Log in to Example', network: '-239' },
    });

    const hash = signDataSigningHash({ address: wallet.address, domain: 'app.example', timestamp: NOW, data: { type: 'text', text: 'Log in to Example' } });

    expect(signVerify(Buffer.from(hash), Buffer.from(reply.result.signature as string, 'base64'), keyPair.publicKey)).toBe(true);
  });

  it('answers a rejected request with code 300 and refuses a request id that does not rise', async () => {
    const context = await connected();
    const response = context.service.send(ORIGIN, {
      id: '5',
      method: 'signData',
      params: [JSON.stringify({ type: 'text', text: 'x' })],
    });

    await vi.waitFor(() => expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1));
    context.handler.getTonSignRequest(Object.keys(context.handler.signTonSubject.value)[0])!.reject(new Error('Cancelled'));
    expect(await response).toMatchObject({ id: '5', error: { code: 300 } });
    expect(await context.service.send(ORIGIN, { id: '5', method: 'disconnect', params: [] })).toMatchObject({ id: '5', error: { code: 1 } });
    expect(await context.service.send(ORIGIN, { id: '6', method: 'signMessage', params: ['{}'] })).toMatchObject({ id: '6', error: { code: 400 } });
  });

  it.each([
    ['a provider’s error', new TonProviderError('ton_provider_request_failed', 'https://node.example/fixture-key answered 403', 403), 'ton_provider_request_failed'],
    ['an error with the node’s URL', new Error('fetch https://node.example/fixture-key failed'), 'Internal JSON-RPC error'],
    ['a payment that may have gone out', new Error('ton_previous_send_pending'), 'ton_previous_send_pending'],
  ])('tells the page only the wallet’s own words about %s', async (_label, error, message) => {
    const context = await connected();
    const response = context.service.send(ORIGIN, { id: '5', method: 'signData', params: [JSON.stringify({ type: 'text', text: 'x' })] });

    await vi.waitFor(() => expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1));
    context.handler.getTonSignRequest(Object.keys(context.handler.signTonSubject.value)[0])!.reject(error);
    expect(await response).toEqual({ id: '5', error: { code: 0, message } });
  });

  it('answers a request the lock ended as a rejection', async () => {
    const context = await connected();
    const response = context.service.send(ORIGIN, { id: '5', method: 'signData', params: [JSON.stringify({ type: 'text', text: 'x' })] });

    await vi.waitFor(() => expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1));
    context.handler.cancelPending(new Error('Wallet locked. Request approval again after unlocking.'));
    expect(await response).toEqual({ id: '5', error: { code: 300, message: 'The user declined the request' } });
  });

  it.each([
    ['the same id', '5'],
    ['an older id', '4'],
  ])('lets one of two concurrent requests reach the review when the second carries %s', async (_, secondId) => {
    const context = await connected();
    const request = (id: string) => ({ id, method: 'signData', params: [JSON.stringify({ type: 'text', text: 'x' })] });
    const first = context.service.send(ORIGIN, request('5'));
    const second = context.service.send(ORIGIN, request(secondId));

    await vi.waitFor(() => expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(1);
    expect(await second).toMatchObject({ id: secondId, error: { code: 1 } });
    context.handler.getTonSignRequest(Object.keys(context.handler.signTonSubject.value)[0])!.reject(new Error('Cancelled'));
    expect(await first).toMatchObject({ id: '5', error: { code: 300 } });
    expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(0);
  });

  it('answers a page that is not connected with code 100', async () => {
    const { service } = setup();

    expect(await service.send(ORIGIN, { id: '1', method: 'sendTransaction', params: ['{}'] })).toMatchObject({ id: '1', error: { code: 100 } });
  });

  it('ends the session on the page’s disconnect without an event back to it', async () => {
    const context = await connected();
    const events: TonConnectEvent[] = [];

    context.service.subscribe(ORIGIN, true, (event) => events.push(event));
    expect(await context.service.send(ORIGIN, { id: '9', method: 'disconnect', params: [] })).toEqual({ id: '9', result: {} });
    expect(await context.service.restoreConnection(ORIGIN)).toMatchObject({ event: 'connect_error', payload: { code: 100 } });
    expect(events).toEqual([]);
  });

  it('tells the page when the person disconnects it or removes its wallet', async () => {
    const context = await connected();
    const events: TonConnectEvent[] = [];

    context.service.subscribe(ORIGIN, true, (event) => events.push(event));
    await context.service.disconnectSession(ORIGIN);
    expect(events.map(({ event }) => event)).toEqual(['disconnect']);

    const removed = await connected();
    const removedEvents: TonConnectEvent[] = [];

    removed.service.subscribe(ORIGIN, true, (event) => removedEvents.push(event));
    delete removed.tonAccounts[ADDRESS];
    await removed.service.forgetAddress(ADDRESS);
    expect(removedEvents.map(({ event }) => event)).toEqual(['disconnect']);
    expect(await removed.service.send(ORIGIN, { id: '1', method: 'disconnect', params: [] })).toMatchObject({ error: { code: 100 } });
  });

  it('tells a page that still believes it is connected that its session ended while it could not hear', async () => {
    const { service } = setup();
    const events: TonConnectEvent[] = [];

    service.subscribe(ORIGIN, true, (event) => events.push(event));
    await vi.waitFor(() => expect(events.map(({ event }) => event)).toEqual(['disconnect']));
  });

  it('signs the selected universal wallet on standalone web without a dedicated TON keyring row', async () => {
    const context = setup();
    const { state, service, handler, provider, tonAccounts } = context;
    const primary = 'primary-account';
    const mnemonic = 'abandon '.repeat(11) + 'about';
    const passphrase = 'test-fixture';
    const ton = deriveTonAccount({ mnemonic, passphrase });
    const raw = Address.parse(ton.address).toRawString();
    const meta = { name: 'Universal', tonAddress: ton.address, tonPublicKeyHex: ton.publicKeyHex };
    const accounts = () => [{ address: primary, meta }];
    const exportMnemonic = vi.fn(() => ({ seed: mnemonic }));
    delete tonAccounts[ADDRESS];
    state.currentAccount.address = primary;
    Object.assign(state.keyringService, {
      getAccounts: accounts, getAllMainAccounts: accounts, exportMnemonic,
      universalWalletPassphraseCandidates: () => [passphrase],
    });
    Object.assign(state.keyringService.tonKeyring, { createContractV4: createTonWalletContractV4R2 });
    state.networkService.networkValues.push({ name: 'TON Testnet' });
    Object.assign(state.getTonApiMap, { 'ton testnet': { api: { broadcaster: async () => provider } } });
    expect(tonConnectAccounts(state as never)).toEqual([]);
    surface.extension = false;
    try {
      const connection = handleTonSwapWeb(service, {
        method: 'connect',
        params: [2, { manifestUrl: 'https://test.tonswap.org/tonconnect-manifest.json', items: [{ name: 'ton_addr' }] }],
      });
      await vi.waitFor(() => expect(service.numConnectRequests).toBe(1));
      const [prompt] = service.connectRequestsSubject.value;
      expect(prompt.defaultAddress).toBe(ton.address);
      expect(prompt.accounts).toEqual([{ address: ton.address, name: 'Universal', publicKeyHex: ton.publicKeyHex }]);
      expect(await service.approveConnect(prompt.id, ton.address, '-3')).toBe(true);
      expect(await connection).toMatchObject({
        event: 'connect', payload: { items: [{ name: 'ton_addr', address: raw, network: '-3', publicKey: ton.publicKeyHex }] },
      });
      const messages = [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }];
      const result = handleTonSwapWeb(service, {
        method: 'send', params: [{ id: '1', method: 'sendTransaction', params: [JSON.stringify({ network: '-3', from: raw, messages })] }],
      });
      await vi.waitFor(() => expect(Object.values(handler.signTonSubject.value)[0]).toMatchObject({
        account: { address: ton.address, name: 'Universal', publicKey: ton.publicKeyHex }, network: '-3',
      }));
      expect(exportMnemonic).not.toHaveBeenCalled();
      await approveQueued(context);
      expect(await result).toHaveProperty('result');
      expect(exportMnemonic).toHaveBeenCalledWith(expect.objectContaining({ address: primary }));
      expect(state.keyringService.tonKeyring.decodeMnemonicVerified).not.toHaveBeenCalled();
      expect(provider.sendMessage).toHaveBeenCalledOnce();
      const external = loadMessage(context.sent[0].beginParse());
      expect(external.info.dest?.toString()).toBe(Address.parse(ton.address).toString());
      const body = external.body.beginParse();
      const signature = body.loadBuffer(64);
      expect(signVerify(body.asCell().hash(), signature, Buffer.from(ton.publicKey))).toBe(true);
      meta.tonAddress = RECIPIENT.toString();
      expect(await handleTonSwapWeb(service, { method: 'restoreConnection', params: [] })).toMatchObject({ event: 'connect_error' });
    } finally {
      surface.extension = true;
    }
  });

  it('runs the standalone TONSWAP connection and transaction through both reviews and one testnet broadcast', async () => {
    const origin = 'https://test.tonswap.org';
    const context = setup({ manifest: {
      url: origin, name: 'TONSWAP Testnet', iconUrl: origin + '/tonswap-icon-180.png',
      verifiedSource: 'https://test.tonswap.org/tonconnect-manifest.json',
    } });
    const { service, state, provider, handler } = context;
    state.networkService.networkValues.push({ name: 'TON Testnet' });
    Object.assign(state.getTonApiMap, { 'ton testnet': { api: { broadcaster: async () => provider } } });
    const mainnet = vi.spyOn(state.getTonApiMap['ton mainnet'].api, 'broadcaster');
    const connect = handleTonSwapWeb(service, {
      method: 'connect',
      params: [2, { manifestUrl: origin + '/tonconnect-manifest.json', items: [{ name: 'ton_addr', network: '-3' }] }],
    });
    await vi.waitFor(() => expect(service.numConnectRequests).toBe(1));
    const [prompt] = service.connectRequestsSubject.value;
    expect(prompt).toMatchObject({ origin, tonSwapOriginVerified: true });
    expect(await service.approveConnect(prompt.id, ADDRESS, '-3')).toBe(true);

    const connected = {
      event: 'connect',
      payload: {
        items: [{ name: 'ton_addr', network: '-3' }],
        device: { appName: 'FearlessWeb', features: ['SendTransaction', { name: 'SendTransaction' }] },
      },
    };
    expect(await connect).toMatchObject(connected);
    expect(await handleTonSwapWeb(service, { method: 'restoreConnection', params: [] })).toMatchObject(connected);

    const send = (network: string, id: string) => handleTonSwapWeb(service, {
      method: 'send',
      params: [{ id, method: 'sendTransaction', params: [JSON.stringify({
        network, valid_until: NOW + 120, messages: [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }],
      })] }],
    });
    expect(await send('-239', '0')).toMatchObject({ error: { code: 1 } });
    expect(handler.signTonSubject.value).toEqual({});
    const result = send('-3', '1');
    await vi.waitFor(() => expect(Object.values(handler.signTonSubject.value)[0]).toMatchObject({ origin, network: '-3', tonSwapOriginVerified: true }));
    expect(provider.sendMessage).not.toHaveBeenCalled();
    await approveQueued(context);
    expect(await result).toMatchObject({ id: '1', result: expect.any(String) });
    expect(provider.sendMessage).toHaveBeenCalledOnce();
    expect(mainnet).not.toHaveBeenCalled();
    expect(await handleTonSwapWeb(service, { method: 'disconnect', params: [] })).toBe(true);
    expect(await handleTonSwapWeb(service, { method: 'restoreConnection', params: [] })).toMatchObject({ event: 'connect_error' });
  });

  it('removes standalone connection and signing prompts when the requesting page closes', async () => {
    const { service, handler, provider } = setup();
    const request = { manifestUrl: 'https://test.tonswap.org/tonconnect-manifest.json', items: [{ name: 'ton_addr' }] };
    const opening = new AbortController();
    const cancelled = handleTonSwapWeb(service, { method: 'connect', params: [2, request] }, opening.signal);
    await vi.waitFor(() => expect(service.numConnectRequests).toBe(1));
    opening.abort();
    expect(await cancelled).toMatchObject({ event: 'connect_error', payload: { code: 300 } });
    expect(service.numConnectRequests).toBe(0);

    const connected = handleTonSwapWeb(service, { method: 'connect', params: [2, request] });
    await vi.waitFor(() => expect(service.numConnectRequests).toBe(1));
    await service.approveConnect(service.connectRequestsSubject.value[0].id, ADDRESS, '-3');
    await connected;
    const sending = new AbortController();
    const messages = [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }];
    const result = handleTonSwapWeb(service, {
      method: 'send', params: [{ id: '1', method: 'sendTransaction', params: [JSON.stringify({ messages })] }],
    }, sending.signal);
    await vi.waitFor(() => expect(Object.keys(handler.signTonSubject.value)).toHaveLength(1));
    sending.abort();
    expect(await result).toHaveProperty('error');
    expect(handler.signTonSubject.value).toEqual({});
    expect(provider.sendMessage).not.toHaveBeenCalled();
  });

  it('rejects a substituted manifest, a mainnet connection and arbitrary signatures on standalone web', async () => {
    const { service } = setup();
    const manifestUrl = 'https://test.tonswap.org/tonconnect-manifest.json';
    const address = { name: 'ton_addr', network: '-3' };
    const connect = vi.spyOn(service, 'connect');
    const send = vi.spyOn(service, 'send');
    for (const request of [
      { manifestUrl: manifestUrl + '?elsewhere', items: [address] },
      { manifestUrl, items: [{ ...address, network: '-239' }] },
      { manifestUrl, items: [address, { name: 'ton_proof', payload: 'nonce' }] },
    ]) {
      await expect(handleTonSwapWeb(service, { method: 'connect', params: [2, request] })).rejects.toThrow('TON Testnet');
    }
    await expect(handleTonSwapWeb(service, {
      method: 'send', params: [{ id: '1', method: 'signData', params: ['{}'] }],
    })).rejects.toThrow('Unsupported');
    expect(connect).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  describe('existing TONSWAP Testnet grants', () => {
    const origin = 'https://test.tonswap.org';
    const manifestUrl = origin + '/tonconnect-manifest.json';
    const metadata = { name: 'TONSWAP Testnet', url: origin, iconUrl: origin + '/tonswap-icon-180.png' };
    const grant = { origin, address: ADDRESS, network: '-3', connectedAt: (NOW - 60) * 1000, lastRequestId: '40', manifest: metadata };

    async function legacy(options: { site?: string; name?: string; unused?: boolean } = {}) {
      const context = setup();
      const { state, store } = context;
      const site = options.site ?? origin;
      const saved = {
        ...grant,
        origin: site,
        manifest: { ...metadata, name: options.name ?? metadata.name },
        lastRequestId: options.unused ? undefined : grant.lastRequestId,
      };
      const record = readTonConnectSessions({ version: 1, sessions: { [site]: saved } });
      await store.mutateSessions((current) => Object.assign(current, record));
      const fetchManifest = vi.fn(async (url: string) => {
        const response = new Response(JSON.stringify(metadata));
        Object.defineProperty(response, 'url', { value: manifestUrl });
        return fetchTonConnectManifest(url, async () => response);
      });
      const start = () => new TonConnectService(state as never, fetchManifest, () => NOW, store);

      return { ...context, start, fetchManifest };
    }

    describe('slow verification during restore', () => {
      beforeEach(() => {
        vi.useFakeTimers();
        return () => { vi.useRealTimers(); };
      });

      async function slowGrant() {
        const context = await legacy();
        const { start, fetchManifest } = context;
        let finish!: () => void;
        const gate = new Promise<void>((resolve) => { finish = resolve; });
        const fetch = fetchManifest.getMockImplementation()!;
        fetchManifest.mockImplementation(async (url) => { await gate; return fetch(url); });
        const service = start();
        const restore = service.restoreConnection(origin);
        await vi.advanceTimersByTimeAsync(0);
        expect(fetchManifest).toHaveBeenCalledWith(manifestUrl, 90_000);
        return { ...context, service, restore, finish };
      }

      it('restores before the SDK deadline while the first send waits for the same verified grant', async () => {
        const { service, restore, finish, handler, fetchManifest, store, provider } = await slowGrant();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await Promise.race([restore, Promise.resolve(null)])).toMatchObject({
          event: 'connect', payload: { items: [{ address: wallet.address.toRawString(), network: '-3' }] },
        });
        expect((await store.readSessions()).sessions[origin]).toEqual(grant);

        const messages = [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }];
        const request = { id: '41', method: 'sendTransaction', params: [JSON.stringify({ network: '-3', messages })] };
        const controller = new AbortController();
        const pending = service.send(origin, request, controller.signal);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(handler.signTonSubject.value).toEqual({});
        expect((await store.readSessions()).sessions[origin]).toEqual(grant);
        expect(service.numConnectRequests).toBe(0);
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(Object.values(handler.signTonSubject.value)).toMatchObject([{ origin, network: '-3', tonSwapOriginVerified: true }]);
        expect(fetchManifest).toHaveBeenCalledOnce();
        expect((await store.readSessions()).sessions[origin]).toMatchObject({
          connectedAt: grant.connectedAt, lastRequestId: '41', manifest: { verifiedSource: manifestUrl },
        });
        controller.abort();
        await expect(pending).resolves.toHaveProperty('error');
        expect(provider.sendMessage).not.toHaveBeenCalled();
      });

      it.each(['disconnect', 'replace'])('rechecks a %s before answering and cannot revive a grant later', async (action) => {
        const { restore, finish, store, fetchManifest } = await slowGrant();
        await store.mutateSessions(({ sessions }) => {
          if (action === 'disconnect') delete sessions[origin];
          else sessions[origin].connectedAt++;
        });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await Promise.race([restore, Promise.resolve(null)])).toHaveProperty('event', 'connect_error');
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(fetchManifest).toHaveBeenCalledOnce();
        const saved = (await store.readSessions()).sessions[origin];
        if (action === 'disconnect') expect(saved).toBeUndefined();
        else expect(saved).toEqual({ ...grant, connectedAt: grant.connectedAt + 1 });
      });

      it('leaves a replacement grant alone if the user reconnects after restore returns', async () => {
        const { restore, finish, store } = await slowGrant();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await Promise.race([restore, Promise.resolve(null)])).toHaveProperty('event', 'connect');
        await store.mutateSessions(({ sessions }) => { sessions[origin].connectedAt++; });
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect((await store.readSessions()).sessions[origin]).toEqual({ ...grant, connectedAt: grant.connectedAt + 1 });
      });
    });

    it.each(['extension', 'standalone'])('restores an unused pre-verification grant and signs IDs 0 and 1 on %s', async (client) => {
      const web = client === 'standalone';
      const context = await legacy({ unused: true });
      const { start, provider, store, handler, state, fetchManifest } = context;
      const service = start();
      const connect = vi.spyOn(service, 'connect');
      const saved = (await store.readSessions()).sessions[origin];

      // The old wallet persisted the grant before the SDK sent its first transaction.
      expect(saved).not.toHaveProperty('lastRequestId');
      expect(saved.manifest).not.toHaveProperty('verifiedSource');
      state.networkService.networkValues.push({ name: 'TON Testnet' });
      Object.assign(state.getTonApiMap, { 'ton testnet': { api: { broadcaster: async () => provider } } });

      surface.extension = !web;
      try {
        const restored = web
          ? await handleTonSwapWeb(service, { method: 'restoreConnection', params: [] })
          : await service.restoreConnection(origin);
        expect(restored).toMatchObject({ event: 'connect', payload: { items: [{ address: wallet.address.toRawString(), network: '-3' }] } });
        const verified = { ...saved, manifest: { ...metadata, verifiedSource: manifestUrl } };
        expect((await store.readSessions()).sessions[origin]).toEqual(verified);

        for (const id of ['0', '1']) {
          provider.getWalletState.mockResolvedValue({ seqno: Number(id), deployed: id === '1' });
          const messages = [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }];
          const request = { id, method: 'sendTransaction', params: [JSON.stringify({ network: '-3', messages })] };
          const result = web
            ? handleTonSwapWeb(service, { method: 'send', params: [request] })
            : service.send(origin, request);

          await vi.waitFor(() => expect(Object.values(handler.signTonSubject.value)).toMatchObject([
            { origin, network: '-3', tonSwapOriginVerified: true, account: { address: ADDRESS } },
          ]));
          expect(provider.sendMessage).toHaveBeenCalledTimes(Number(id));
          await approveQueued({ ...context, service });
          expect(await result).toMatchObject({ id, result: expect.any(String) });
          expect(provider.sendMessage).toHaveBeenCalledTimes(Number(id) + 1);
          expect((await store.readSessions()).sessions[origin]).toEqual({ ...verified, lastRequestId: id });
        }
        expect(fetchManifest).toHaveBeenCalledOnce();
        expect(connect).not.toHaveBeenCalled();
        expect(service.numConnectRequests).toBe(0);
      } finally {
        surface.extension = true;
      }
    });

    it.each([
      ['extension', 'restore'], ['extension', 'send'], ['standalone', 'restore'], ['standalone', 'send'],
    ])('verifies on %s at first %s without reconnecting or resetting request ids', async (client, first) => {
      const { start, fetchManifest, handler, provider, store } = await legacy();
      const web = client === 'standalone';
      const service = start();
      const messages = [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }];
      const request = { id: '41', method: 'sendTransaction', params: [JSON.stringify({ network: '-3', messages })] };

      surface.extension = !web;
      try {
        if (first === 'restore') {
          const restored = web
            ? await handleTonSwapWeb(service, { method: 'restoreConnection', params: [] })
            : await service.restoreConnection(origin);
          expect(restored).toMatchObject({ event: 'connect', payload: { items: [{ address: wallet.address.toRawString(), network: '-3' }] } });
          expect(fetchManifest).toHaveBeenCalledOnce();
          expect((await store.readSessions()).sessions[origin]).toMatchObject(grant);
          expect(await service.send(origin, { ...request, id: '40' })).toHaveProperty('error');
        }

        const controller = new AbortController();
        const pending = web
          ? handleTonSwapWeb(service, { method: 'send', params: [request] }, controller.signal)
          : service.send(origin, request, controller.signal);
        await vi.waitFor(() => expect(Object.values(handler.signTonSubject.value)).toHaveLength(1));
        expect(Object.values(handler.signTonSubject.value)[0]).toMatchObject({
          origin, network: '-3', account: { address: ADDRESS }, tonSwapOriginVerified: true,
        });
        controller.abort();
        expect(await pending).toHaveProperty('error');
        expect(handler.signTonSubject.value).toEqual({});
        expect(service.numConnectRequests).toBe(0);

        const saved = readTonConnectSessions(await store.readSessions());
        expect(saved.sessions[origin]).toEqual({ ...grant, lastRequestId: '41', manifest: { ...metadata, verifiedSource: manifestUrl } });
        await store.mutateSessions((current) => Object.assign(current, saved));
        expect(await start().restoreConnection(origin)).toMatchObject({ event: 'connect' });
        expect(fetchManifest).toHaveBeenCalledWith(manifestUrl, 90_000);
        expect(fetchManifest).toHaveBeenCalledOnce();
        expect(provider.sendMessage).not.toHaveBeenCalled();
      } finally {
        surface.extension = true;
      }
    });

    it.each(['offline', 'redirect', 'mismatch'])('keeps a usable unverified grant when verification fails (%s)', async (failure) => {
      const { start, fetchManifest, store } = await legacy();
      fetchManifest.mockImplementationOnce(async (url) => {
        if (failure === 'offline') throw new Error('offline');
        const body = failure === 'mismatch' ? { ...metadata, name: 'Other' } : metadata;
        const response = new Response(JSON.stringify({ ...body, verifiedSource: manifestUrl }));
        Object.defineProperties(response, { url: { value: url }, redirected: { value: failure === 'redirect' } });
        return fetchTonConnectManifest(url, async () => response);
      });
      expect(await start().restoreConnection(origin)).toMatchObject({ event: 'connect' });
      expect(fetchManifest).toHaveBeenCalledOnce();
      expect((await store.readSessions()).sessions[origin]).toEqual(grant);
    });

    it('does not look up an unrelated origin or different saved identity', async () => {
      for (const options of [{ site: origin + '.example' }, { name: 'Other' }]) {
        const { start, fetchManifest } = await legacy(options);
        expect(await start().restoreConnection(options.site ?? origin)).toMatchObject({ event: 'connect' });
        expect(fetchManifest).not.toHaveBeenCalled();
      }
    });

    it.each(['disconnect', 'replace', 'advance'])('rechecks the grant after a concurrent %s', async (action) => {
      const { start, fetchManifest, store } = await legacy();
      const service = start();
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => { finish = resolve; });
      const fetch = fetchManifest.getMockImplementation()!;
      fetchManifest.mockImplementation(async (url) => { await gate; return fetch(url); });
      const pending = Promise.all([service.restoreConnection(origin), service.restoreConnection(origin)]);
      await vi.waitFor(() => expect(fetchManifest).toHaveBeenCalledOnce());
      await store.mutateSessions(({ sessions }) => {
        if (action === 'disconnect') delete sessions[origin];
        if (action === 'replace') sessions[origin].connectedAt = NOW;
        if (action === 'advance') sessions[origin].lastRequestId = '99';
      });
      finish();
      const events = await pending;
      expect(fetchManifest).toHaveBeenCalledOnce();
      const saved = (await store.readSessions()).sessions[origin];
      for (const event of events) expect(event.event).toBe(action === 'advance' ? 'connect' : 'connect_error');
      if (action === 'disconnect') expect(saved).toBeUndefined();
      if (action === 'replace') expect(saved).toEqual({ ...grant, connectedAt: NOW });
      if (action === 'advance') expect(saved).toMatchObject({ lastRequestId: '99', manifest: { verifiedSource: manifestUrl } });
    });
  });

  it('keeps the verification result bound to the requesting origin and the latest manifest', async () => {
    const origin = 'https://test.tonswap.org';
    const verified: TonConnectManifest = {
      url: origin, name: 'TONSWAP Testnet', iconUrl: origin + '/tonswap-icon-180.png',
      verifiedSource: 'https://test.tonswap.org/tonconnect-manifest.json',
    };
    const options = { manifest: verified };
    const { service, store } = setup(options);
    const connect = (site: string) => service.connect(site, 2, {
      manifestUrl: verified.verifiedSource, items: [{ name: 'ton_addr', network: '-3' }],
    });
    const other = origin + '.example';
    for (const site of [other, origin]) {
      const event = connect(site);
      await vi.waitFor(() => expect(service.numConnectRequests).toBe(1));
      const [prompt] = service.connectRequestsSubject.value;
      expect(prompt.tonSwapOriginVerified).toBe(site === origin ? true : undefined);
      await service.approveConnect(prompt.id, ADDRESS, '-3');
      expect(await event).toMatchObject({ event: 'connect' });
    }
    options.manifest = manifest;
    expect(await connect(origin)).toMatchObject({ event: 'connect' });
    expect((await store.readSessions()).sessions[origin].manifest.verifiedSource).toBeUndefined();
  });

  it('pins TONSWAP to testnet before approval and refuses old mainnet grants', async () => {
    const { service, store } = setup();
    const origin = 'https://test.tonswap.org';
    const connect = (network: string) => service.connect(origin, 2, {
      manifestUrl: origin + '/tonconnect-manifest.json', items: [{ name: 'ton_addr', network }],
    });
    expect(await connect('-239')).toMatchObject({ event: 'connect_error' });
    expect(service.numConnectRequests).toBe(0);
    const reply = connect('-3');
    await vi.waitFor(() => expect(service.numConnectRequests).toBe(1));
    const [{ id }] = service.connectRequestsSubject.value;
    await expect(service.approveConnect(id, ADDRESS, '-239')).rejects.toThrow('TON Testnet');
    expect(await service.approveConnect(id, ADDRESS, '-3')).toBe(true);
    expect(items(await reply)[0]).toMatchObject({ network: '-3' });
    expect(items(await service.restoreConnection(origin))[0]).toMatchObject({ network: '-3' });
    await store.mutateSessions(({ sessions }) => { sessions[origin].network = '-239'; });
    expect(await service.restoreConnection(origin)).toMatchObject({ event: 'connect_error' });
    expect(await service.send(origin, { id: '1', method: 'sendTransaction', params: ['{}'] }))
      .toMatchObject({ error: { code: 100 } });
  });

  it.each([ORIGIN, 'https://test.tonswap.org'])('restores and broadcasts only on the approved testnet for %s', async (origin) => {
    const context = setup();
    const { state, service, provider, handler } = context;
    const testnet = vi.fn(async () => provider);
    const mainnet = vi.spyOn(state.getTonApiMap['ton mainnet'].api, 'broadcaster');
    state.networkService.networkValues.push({ name: 'TON Testnet' });
    Object.assign(state.getTonApiMap, { 'ton testnet': { api: { broadcaster: testnet } } });
    const { event, request } = await connectWithProof(service, origin);
    await service.approveConnect(request.id, ADDRESS, '-3');
    expect(items(await event)[0]).toMatchObject({ network: '-3' });
    expect(items(await service.restoreConnection(origin))[0]).toMatchObject({ network: '-3' });
    expect((await service.listSessions())[0].network).toBe('-3');
    expect(await service.send(origin, {
      id: '1', method: 'signData', params: [JSON.stringify({ network: '-239', type: 'text', text: 'example' })],
    })).toMatchObject({ error: { code: 1 } });
    const messages = [{ address: RECIPIENT.toString({ testOnly: true }), amount: '100' }];
    expect(await service.send(origin, {
      id: '2', method: 'sendTransaction', params: [JSON.stringify({ network: '-239', messages })],
    })).toMatchObject({ error: { code: 1 } });
    const result = service.send(origin, {
      id: '3', method: 'sendTransaction', params: [JSON.stringify({ messages })],
    });
    await vi.waitFor(() => expect(Object.values(handler.signTonSubject.value)[0]).toMatchObject({ network: '-3' }));
    await approveQueued(context);
    expect(await result).toHaveProperty('result');
    expect(testnet).toHaveBeenCalledOnce();
    expect(mainnet).not.toHaveBeenCalled();
  });

  it('refuses a transaction for another network before it reaches the review', async () => {
    const context = await connected();

    expect(
      await context.service.send(ORIGIN, {
        id: '2',
        method: 'sendTransaction',
        params: [JSON.stringify({ network: '-3', messages: [{ address: RECIPIENT.toString(), amount: '1' }] })],
      })
    ).toMatchObject({ error: { code: 1 } });
    expect(Object.keys(context.handler.signTonSubject.value)).toHaveLength(0);
  });
});

describe('TON Connect key cleanup', () => {
  function signing() {
    const ctx = setup();
    const raw = Buffer.from(keyPair.secretKey);
    const ring = ctx.state.keyringService.tonKeyring;
    ring.mnemonicToKeyPair.mockResolvedValueOnce({ publicKey: keyPair.publicKey, secretKey: raw });
    const beforeSend = vi.fn();
    const tx = { validUntil: NOW + 60, messages: [
      { address: RECIPIENT.toString(), destination: RECIPIENT, bounce: true, amount: 1n },
    ] };
    const send = () => sendTonConnectTransaction(ctx.state as never, ADDRESS, tx, beforeSend, () => NOTHING_TO_TELL, () => NOTHING_TO_TELL, () => NOW);
    return { ...ctx, raw, ring, send, beforeSend };
  }

  it('clears both key views before the handoff hook and provider call', async () => {
    const { send, beforeSend, provider, raw } = signing();
    const create = vi.spyOn(wallet, 'createTransfer');
    const observations: boolean[] = [];
    const check = () => {
      const copy = (create.mock.calls[0][0] as { secretKey: Buffer }).secretKey;
      observations.push(raw.every(x => x === 0), copy.every(x => x === 0));
    };
    try {
      beforeSend.mockImplementationOnce(check);
      provider.sendMessage.mockImplementationOnce(async () => { check(); });
      await send();
      expect(observations).toEqual([true, true, true, true]);
    } finally {
      create.mockRestore();
    }
  });

  it('clears the original even if wiping the signing copy throws', async () => {
    const { send, beforeSend, provider, raw } = signing();
    const create = vi.spyOn(wallet, 'createTransfer').mockImplementationOnce((options) => {
      const { secretKey } = options as { secretKey: Buffer };
      Object.defineProperty(secretKey, 'fill', { value() { throw new Error('wipe failed'); } });
      return beginCell().endCell();
    });
    try {
      await expect(send()).rejects.toThrow('wipe failed');
      expect(raw.every(x => x === 0)).toBe(true);
      expect(beforeSend).not.toHaveBeenCalled();
      expect(provider.sendMessage).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  it('rejects a different login during broadcaster selection before reading wallet state', async () => {
    const { state, send, provider, ring } = signing();
    state.getTonApiMap['ton mainnet'].api.broadcaster = async () => {
      state.keyringService.walletAuthenticationRevision++;
      return provider;
    };
    await expect(send()).rejects.toThrow('Wallet changed');
    expect(provider.getWalletState).not.toHaveBeenCalled();
    expect(ring.decodeMnemonicVerified).not.toHaveBeenCalled();
  });

  it('stops on a reset revision change during lookup before opening the vault', async () => {
    const { state, send, provider, ring } = signing();
    provider.getWalletState.mockImplementationOnce(async () => {
      state.keyringService.walletResetRevision++;
      return { seqno: 7, deployed: false };
    });
    await expect(send()).rejects.toThrow('Wallet changed');
    expect(ring.decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(provider.sendMessage).not.toHaveBeenCalled();
  });

  it.each(['proof', 'data', 'transaction'])('rejects a changed sender after phrase verification for %s', async (kind) => {
    const { state, send, tonAccounts, ring } = signing();
    ring.decodeMnemonicVerified.mockImplementationOnce(async () => {
      tonAccounts[ADDRESS] = { publicKey: Buffer.alloc(32, 1), walletContract: wallet };
      return 'fixture';
    });
    const input = { address: ADDRESS, timestamp: NOW, domain: 'app.example' };
    const pending = kind === 'proof' ? signTonProof(state as never, { ...input, payload: 'test' })
      : kind === 'data' ? signTonData(state as never, { ...input, data: { type: 'text', text: 'test' } })
        : send();
    await expect(pending).rejects.toThrow('TON account changed');
    expect(ring.mnemonicToKeyPair).not.toHaveBeenCalled();
  });

  it('clears a key completed after removal of the sender', async () => {
    const { send, tonAccounts, ring, raw, beforeSend } = signing();
    ring.mnemonicToKeyPair.mockReset().mockImplementationOnce(async () => {
      delete tonAccounts[ADDRESS];
      return { publicKey: keyPair.publicKey, secretKey: raw };
    });
    await expect(send()).rejects.toThrow('TON account changed');
    expect(raw.every(x => x === 0)).toBe(true);
    expect(beforeSend).not.toHaveBeenCalled();
  });
});

describe('TON Connect send whose broadcast may have reached the network', () => {
  function inDoubt(backend = memoryStorageBackend()) {
    const ctx = setup({ deployed: true });
    const store = createStorageTonPendingSendStore(backend as never);
    let clock = NOW;
    const send = (validUntil = NOW + 60, reportPrevious: () => Shown = () => NOTHING_TO_TELL, reportSent: () => Shown = () => NOTHING_TO_TELL) =>
      sendTonConnectTransaction(ctx.state as never, ADDRESS, { validUntil, messages: [
        { address: RECIPIENT.toString(), destination: RECIPIENT, bounce: true, amount: 1n },
      ] }, () => undefined, reportPrevious, reportSent, () => clock, '-239', store);
    const sentHash = (call: number) => {
      const sent = loadMessage((ctx.provider.sendMessage.mock.calls[call][0] as Cell).beginParse());
      if (sent.info.type !== 'external-in') throw new Error('Expected an external message');
      return beginCell().store(storeMessage({ ...sent, info: { ...sent.info, importFee: 0n }, init: null }, { forceRef: true }))
        .endCell().hash().toString('hex');
    };
    const keyOpenings = () => ctx.state.keyringService.tonKeyring.mnemonicToKeyPair.mock.calls.length;

    return { ...ctx, store, send, sentHash, keyOpenings, at: (seconds: number) => { clock = seconds; },
      recorded: () => store.get('mainnet', wallet.address.toRawString()) };
  }

  async function firstInDoubt(ctx: ReturnType<typeof inDoubt>) {
    ctx.provider.sendMessage.mockRejectedValueOnce(new TonProviderError('ton_provider_request_failed', 'The operation was aborted'));
    const error = await ctx.send().then(() => undefined, (e: unknown) => e);
    return { error, hash: ctx.sentHash(0) };
  }

  it('reports a timed-out broadcast as an unknown outcome with the message hash, recorded until its valid_until', async () => {
    const ctx = inDoubt();
    const { error, hash } = await firstInDoubt(ctx);
    expect(error).toBeInstanceOf(TonTransactionStatusUnknownError);
    expect(error).toMatchObject({ message: 'ton_broadcast_ambiguous', transactionHash: hash });
    expect(await ctx.recorded()).toEqual({
      address: wallet.address.toRawString(), network: 'mainnet', seqno: 7, validUntil: NOW + 60, hash, recordedAt: NOW * 1000,
    });
  });

  it('counts the five minutes from the signing, not from the request, and records the signed expiry', async () => {
    const ctx = inDoubt();
    ctx.at(NOW + 3_000);
    ctx.provider.sendMessage.mockRejectedValueOnce(new TonProviderError('ton_provider_request_failed', 'The operation was aborted'));
    await expect(ctx.send(NOW + 86_400)).rejects.toMatchObject({ message: 'ton_broadcast_ambiguous' });
    const body = loadMessage((ctx.provider.sendMessage.mock.calls[0][0] as Cell).beginParse()).body.beginParse();

    expect(body.skip(512 + 32).loadUint(32)).toBe(NOW + 3_300);
    expect(await ctx.recorded()).toMatchObject({ validUntil: NOW + 3_300, recordedAt: (NOW + 3_000) * 1_000 });
  });

  it('refuses the dApp\'s retry and opens no key while the seqno has not moved and the message has not expired', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    ctx.at(NOW + 119);
    await expect(ctx.send()).rejects.toMatchObject({ message: 'ton_previous_send_pending', transactionHash: hash });
    expect(ctx.keyOpenings()).toBe(1);
    expect(ctx.provider.sendMessage).toHaveBeenCalledOnce();
  });

  it('reports once that the message in doubt was processed, then lets the next request go', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    ctx.provider.getWalletState.mockResolvedValue({ seqno: 8, deployed: true });
    await expect(ctx.send()).rejects.toMatchObject({ message: 'ton_previous_send_processed', transactionHash: hash });
    expect(ctx.keyOpenings()).toBe(1);
    expect(await ctx.recorded()).toBeUndefined();
    await ctx.send();
    expect(ctx.provider.sendMessage).toHaveBeenCalledTimes(2);
    expect(await ctx.recorded()).toBeUndefined();
  });

  it('keeps an earlier transfer that went through until the approval window has shown it', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    ctx.provider.getWalletState.mockResolvedValue({ seqno: 8, deployed: true });
    let show!: () => void;
    // No window, one that closed before it showed anything, and one that shows it.
    for (const report of [() => undefined, () => ({ onScreen: new Promise<void>(() => {}) }), () => ({ onScreen: new Promise<void>((resolve) => { show = resolve; }) })]) {
      await expect(ctx.send(NOW + 60, report)).rejects.toMatchObject({ message: 'ton_previous_send_processed', transactionHash: hash });
      expect(await ctx.recorded()).toMatchObject({ hash });
    }
    show();
    await vi.waitFor(async () => expect(await ctx.recorded()).toBeUndefined());
    expect(ctx.provider.sendMessage).toHaveBeenCalledOnce();
  });

  it('says once that a message that seems to have expired may have gone through, then lets a request go', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    ctx.at(NOW + 120);
    for (const report of [() => undefined, () => NOTHING_TO_TELL] as const) {
      expect(await ctx.recorded()).toMatchObject({ hash });
      await expect(ctx.send(NOW + 300, report)).rejects.toMatchObject({ message: 'ton_previous_send_unverified', transactionHash: hash });
    }
    expect(await ctx.recorded()).toBeUndefined();
    expect(ctx.keyOpenings()).toBe(1);
    await ctx.send(NOW + 300);
    expect(ctx.provider.sendMessage).toHaveBeenCalledTimes(2);
    expect(await ctx.recorded()).toBeUndefined();
  });

  it('keeps no record when the provider refused the request outright', async () => {
    const ctx = inDoubt();
    const refusal = new TonProviderError('ton_provider_request_failed', 'HTTP 401', 401);
    ctx.provider.sendMessage.mockRejectedValueOnce(refusal);
    await expect(ctx.send()).rejects.toBe(refusal);
    expect(await ctx.recorded()).toBeUndefined();
  });
});
