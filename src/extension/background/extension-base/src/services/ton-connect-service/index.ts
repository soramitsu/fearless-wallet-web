import { BehaviorSubject } from 'rxjs';
import { Address } from '@ton/core';
import { checkIfDenied } from '@polkadot/phishing';
import { tonStore } from '@extension-base/stores/TonStore';
import { isDappSigningAllowed } from '@extension-base/services/dapp-signing-kill-switch-service';
import { publishRemoval } from '@extension-base/services/request-service/queueUpdates';
import {
  siteAnswered,
  siteApprovalsInProgress,
  siteTransactionsBeingSent,
  untilSiteAnswered,
} from '@extension-base/services/request-service/siteApprovals';
import { PROVIDER_ERROR } from '@extension-base/utils/jsonRpc';
import { siteError } from '@extension-base/utils/siteErrors';
import { TonProviderError } from '@extension-base/services/ton-provider';
import TonConnectStore, { type TonConnectSession } from './store';
import { fetchTonConnectManifest, isTonSwapTestnetManifest, type TonConnectManifest } from './manifest';
import {
  findTonConnectAccount,
  sendTonConnectTransaction,
  signTonData,
  signTonProof,
  tonAddressReply,
  tonConnectAccounts,
  type TonConnectAccount,
} from './signer';
import type { TonTransactionStatusUnknownError } from '@extension-base/api/ton/pendingSends';
import type { Shown } from '@extension-base/utils/onceShown';
import type State from '@extension-base/background/handlers/State';
import type {
  TonRequestsSubjectPayload,
  TonSigningResponse,
  TonSignDataPreview,
} from '@extension-base/services/request-service/types';
import { TON_CONNECT_TESTNET, type TonConnectNetwork } from '@/util/tonConnect/device';
import { decodeTonSwap } from '@/util/tonConnect/tonSwapReview';
import { TONSWAP_TESTNET_MANIFEST_URL, TONSWAP_TESTNET_ORIGIN } from '@/util/tonSwap';
import { APP_VERSION, IS_EXTENSION } from '@/consts/global';
import { DappSigningPausedError } from '@/util/dappSigningKillSwitch';
import { assertWalletAllowsNormalUse } from '@/util/walletRecoveryPolicy';
import { isStoredWalletRecoveryOnly } from '@/util/walletRecoveryActions';
import {
  CONNECT_ERROR,
  RPC_ERROR,
  TON_CONNECT_PROTOCOL_VERSION,
  TonConnectError,
  isTonConnectPageOrigin,
  parseAppRequest,
  parseConnectRequest,
  parseSendTransactionParams,
  parseSignDataParams,
  previewTonMessage,
  rawTonAddress,
  requestIdFollows,
  tonConnectDeviceInfo,
  tonConnectPlatform,
  tonConnectSigningDomain,
  type ParsedConnectRequest,
  type ParsedSignData,
  type TonConnectTransaction,
} from '@/util/tonConnect/protocol';

export type TonConnectEvent =
  | {
      event: 'connect';
      id: number;
      payload: { items: unknown[]; device: ReturnType<typeof tonConnectDeviceInfo> };
    }
  | { event: 'connect_error'; id: number; payload: { code: number; message: string } }
  | { event: 'disconnect'; id: number; payload: Record<string, never> };

export type TonConnectWalletResponse =
  | { id: string; result: unknown }
  | { id: string; error: { code: number; message: string } };

/** A connect prompt waiting in the popup. */
export type TonConnectApprovalRequest = {
  id: string;
  /** The page that asked; the review shows it before the manifest's name. */
  origin: string;
  manifest: TonConnectManifest;
  /** The manifest's app URL is on the page's own host. */
  manifestMatchesOrigin: boolean;
  /** The browser origin matches the wallet-verified testnet manifest. */
  tonSwapOriginVerified?: true;
  /** The page asks for a `ton_proof` signature bound to this domain. */
  proofDomain?: string;
  accounts: TonConnectAccount[];
  defaultAddress?: string;
};

/** A connected page, as Settings lists it. */
export type TonConnectSessionView = {
  network?: TonConnectNetwork;
  origin: string;
  address: string;
  accountName: string;
  manifest: TonConnectManifest;
  connectedAt: number;
};

type PendingConnect = TonConnectApprovalRequest & {
  request: ParsedConnectRequest;
  resolve: (event: TonConnectEvent) => void;
  approving: boolean;
  /** Set when the prompt was cancelled while an approval owned it; the approval ends it. */
  cancelled?: boolean;
};

/** Same grant: a reconnect or a new approval in between replaces it even when the address is the same. */
const sameGrant = (a: TonConnectSession, b: TonConnectSession) =>
  a.address === b.address && (a.network ?? '-239') === (b.network ?? '-239') && a.connectedAt === b.connectedAt;

// The page origin comes from the browser bridge, never from manifest metadata or RPC arguments.
// The connection prompt for this origin offers only testnet. Signing also checks the saved grant.
function tonSwapIdentity(origin: string, manifest: TonConnectManifest, network: string | undefined) {
  return origin === TONSWAP_TESTNET_ORIGIN && network === TON_CONNECT_TESTNET &&
    manifest.verifiedSource === TONSWAP_TESTNET_MANIFEST_URL
    ? { tonSwapOriginVerified: true as const }
    : {};
}

function needsTonSwapVerification(session: TonConnectSession): boolean {
  return session.origin === TONSWAP_TESTNET_ORIGIN && session.network === TON_CONNECT_TESTNET &&
    !session.manifest.verifiedSource && isTonSwapTestnetManifest(session.manifest);
}

const MAX_PENDING_CONNECTS = 8;
// A cold Firefox HTTPS connection can outlast the normal manifest deadline.
const TONSWAP_MANIFEST_TIMEOUT_MS = 90_000;
// The injected SDK stops listening after 12 seconds, including wallet startup.
// A saved grant can restore before its display metadata has been verified.
const TONSWAP_RESTORE_WAIT_MS = 750;

const nowSeconds = () => Math.floor(Date.now() / 1000);

const userAgent = (): string => (typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '');

/**
 * TON Connect over the JS bridge (`window.Fearless.tonconnect`): sessions bound to a page origin and one TON wallet,
 * the connect prompt and the RPC methods. Transactions and signData go to the popup's TON signing queue.
 */
export class TonConnectService {
  readonly connectRequestsSubject = new BehaviorSubject<TonConnectApprovalRequest[]>([]);
  readonly sessionsSubject = new BehaviorSubject<TonConnectSessionView[]>([]);

  private readonly pending = new Map<string, PendingConnect>();
  private readonly listeners = new Map<string, Set<(event: TonConnectEvent) => void>>();
  private lastEventId = 0;
  private tonSwapVerification?: { grant: TonConnectSession; result: Promise<TonConnectSession | undefined> };

  constructor(
    private readonly state: State,
    private readonly fetchManifest: (url: string, timeoutMs?: number) => Promise<TonConnectManifest> =
      (url, timeoutMs) => fetchTonConnectManifest(url, undefined, timeoutMs),
    private readonly now: () => number = nowSeconds,
    private readonly store: Pick<TonConnectStore, 'readSessions' | 'mutateSessions'> = new TonConnectStore()
  ) {}

  get numConnectRequests(): number {
    return this.pending.size;
  }

  private nextEventId(): number {
    this.lastEventId = Math.max(Date.now(), this.lastEventId + 1);

    return this.lastEventId;
  }

  private device() {
    return tonConnectDeviceInfo(APP_VERSION, tonConnectPlatform(userAgent()));
  }

  private connectDeclined(): TonConnectEvent {
    return this.connectError(CONNECT_ERROR.USER_DECLINED, 'The user declined the connection');
  }

  private connectError(code: number, message: string): TonConnectEvent {
    return { event: 'connect_error', id: this.nextEventId(), payload: { code, message } };
  }

  private async readyAccounts(): Promise<TonConnectAccount[]> {
    // The TON keyring reads its records at start-up; until then it would look as if every wallet were gone.
    await tonStore.loaded.catch(() => undefined);

    const stored = [...this.state.keyringService.getAllAccounts(), ...this.state.keyringService.tonKeyring.getAccounts()];

    return tonConnectAccounts(this.state).filter(({ address }) => !IS_EXTENSION || !isStoredWalletRecoveryOnly(stored, address));
  }

  private assertNormalWalletUse(address: string): void {
    if (!IS_EXTENSION) return;
    assertWalletAllowsNormalUse(
      [...this.state.keyringService.getAllAccounts(), ...this.state.keyringService.tonKeyring.getAccounts()],
      address
    );
  }

  /** The page's session, if its wallet still exists. A session whose wallet was removed ends here. */
  private async session(origin: string): Promise<TonConnectSession | undefined> {
    const session = (await this.store.readSessions()).sessions[origin];

    // A grant from before the testnet integration must never authorize a mainnet request here.
    if (!session || (origin === TONSWAP_TESTNET_ORIGIN && session.network !== TON_CONNECT_TESTNET)) return undefined;
    if ((await this.readyAccounts()).some(({ address }) => address === session.address)) return session;

    await this.removeSessions((candidate) => candidate.origin === origin, false);

    return undefined;
  }

  /** Older grants store only display metadata. Establish provenance independently, without renewing the grant. */
  private async verifySavedOrigin(session: TonConnectSession): Promise<TonConnectSession | undefined> {
    if (!needsTonSwapVerification(session)) return session;

    const pending = this.tonSwapVerification;
    if (pending && sameGrant(pending.grant, session)) return pending.result;

    // Include the conditional store update so a first send during restore joins the same check.
    const result = this.verifyTonSwapGrant(session).finally(() => {
      if (this.tonSwapVerification?.result === result) this.tonSwapVerification = undefined;
    });
    this.tonSwapVerification = { grant: session, result };

    return result;
  }

  private async verifyTonSwapGrant(session: TonConnectSession): Promise<TonConnectSession | undefined> {
    const verified = await this.fetchManifest(TONSWAP_TESTNET_MANIFEST_URL, TONSWAP_MANIFEST_TIMEOUT_MS)
      .then((manifest) => manifest.verifiedSource === TONSWAP_TESTNET_MANIFEST_URL)
      .catch(() => false);

    // Fetch outside the store lock. A disconnect, replacement or newer request may have won the race.
    const record = verified
      ? await this.store.mutateSessions(({ sessions }) => {
          const current = sessions[session.origin];

          if (current && sameGrant(current, session) && needsTonSwapVerification(current)) {
            current.manifest.verifiedSource = TONSWAP_TESTNET_MANIFEST_URL;
          }
        })
      : await this.store.readSessions();
    const saved = record.sessions[session.origin];

    return saved && sameGrant(saved, session) ? saved : undefined;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Page requests

  async connect(origin: string, protocolVersion: unknown, request: unknown, signal?: AbortSignal): Promise<TonConnectEvent> {
    if (!isTonConnectPageOrigin(origin))
      return this.connectError(CONNECT_ERROR.BAD_REQUEST, 'TON Connect needs a secure (HTTPS) page');
    if (typeof protocolVersion !== 'number' || !Number.isInteger(protocolVersion) || protocolVersion < TON_CONNECT_PROTOCOL_VERSION)
      return this.connectError(CONNECT_ERROR.BAD_REQUEST, 'Unsupported protocol version');

    let parsed: ParsedConnectRequest;
    let proofDomain: string | undefined;
    let manifest: TonConnectManifest;

    try {
      parsed = parseConnectRequest(request);
      if (origin === TONSWAP_TESTNET_ORIGIN && parsed.addressItem.network !== undefined &&
          parsed.addressItem.network !== TON_CONNECT_TESTNET)
        return this.connectError(CONNECT_ERROR.BAD_REQUEST, 'TONSWAP Testnet requires TON Testnet');
      if (parsed.proof) proofDomain = tonConnectSigningDomain(origin);
      const pinned = origin === TONSWAP_TESTNET_ORIGIN && parsed.manifestUrl === TONSWAP_TESTNET_MANIFEST_URL;
      manifest = await this.fetchManifest(parsed.manifestUrl, pinned ? TONSWAP_MANIFEST_TIMEOUT_MS : undefined);
    } catch (error) {
      if (error instanceof TonConnectError) return this.connectError(error.code, error.message);

      return this.connectError(CONNECT_ERROR.UNKNOWN, 'The connect request could not be read');
    }

    // A page connected before connects again without a prompt, unless it asks for a new proof, which is a signature.
    let existing = await this.session(origin);

    if (existing && !parsed.proof) {
      if (await this.refreshSession(existing, manifest)) return this.connectEvent(existing.address, parsed, undefined, existing.network);
      // Disconnected or reset since it was read: the page is not connected, so it is asked as a new page.
      existing = undefined;
    }

    if (this.pending.size >= MAX_PENDING_CONNECTS)
      return this.connectError(CONNECT_ERROR.UNKNOWN, 'Too many connect requests are waiting');
    if (signal?.aborted) return this.connectError(CONNECT_ERROR.USER_DECLINED, 'The page closed');

    const accounts = await this.readyAccounts();
    const current = this.state.currentAccount?.address;
    const defaultAddress =
      existing?.address ?? accounts.find(({ address }) => address === current)?.address ?? accounts[0]?.address;
    let manifestMatchesOrigin = false;

    try {
      manifestMatchesOrigin = new URL(manifest.url).host === new URL(origin).host;
    } catch {
      manifestMatchesOrigin = false;
    }

    return new Promise<TonConnectEvent>((resolve) => {
      const id = `ton-connect.${globalThis.crypto.randomUUID()}`;
      const finish = (event: TonConnectEvent) => {
        if (!this.pending.delete(id)) return;
        signal?.removeEventListener('abort', onAbort);
        publishRemoval(() => this.publishRequests(true));
        resolve(event);
      };
      const onAbort = () => {
        const queued = this.pending.get(id);

        if (queued && !queued.approving) finish(this.connectError(CONNECT_ERROR.USER_DECLINED, 'The page closed'));
      };
      const pending: PendingConnect = {
        id,
        origin,
        manifest,
        manifestMatchesOrigin,
        proofDomain,
        accounts,
        defaultAddress,
        request: parsed,
        approving: false,
        resolve: finish,
      };

      this.pending.set(id, pending);
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        this.publishRequests();
        this.state.requestService.popupOpen();
      } catch {
        // The page is answered, so no prompt it could still approve may stay queued.
        finish(this.connectError(CONNECT_ERROR.UNKNOWN, 'The connect request could not be shown'));
      }
    });
  }

  private async restoreGrant(grant: TonConnectSession): Promise<TonConnectSession | undefined> {
    if (!needsTonSwapVerification(grant)) return grant;

    // Only bound the wait for the restore reply. Signing still awaits full verification.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        this.verifySavedOrigin(grant),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TONSWAP_RESTORE_WAIT_MS); }),
      ]);
      if (result !== null) return result; // undefined means the grant is no longer valid.
    } finally {
      clearTimeout(timer);
    }

    const current = await this.session(grant.origin);
    return current && sameGrant(current, grant) ? current : undefined;
  }

  async restoreConnection(origin: string): Promise<TonConnectEvent> {
    const existing = isTonConnectPageOrigin(origin) ? await this.session(origin) : undefined;
    const session = existing && await this.restoreGrant(existing);

    if (!session) return this.connectError(CONNECT_ERROR.UNKNOWN_APP, 'The app is not connected');

    return this.connectEvent(session.address, undefined, undefined, session.network);
  }

  private connectEvent(address: string, request: ParsedConnectRequest | undefined, proof: unknown, network?: TonConnectNetwork): TonConnectEvent {
    const items: unknown[] = [tonAddressReply(this.state, address, network)];

    if (proof) items.push(proof);
    request?.unsupportedItems.forEach((name) =>
      items.push({ name, error: { code: 400, message: 'Fearless Wallet does not support this item' } })
    );

    return { event: 'connect', id: this.nextEventId(), payload: { items, device: this.device() } };
  }

  /** A page's own disconnect: no event goes back to it, as the spec asks. */
  async disconnectPage(origin: string): Promise<boolean> {
    await this.removeSessions((session) => session.origin === origin, false);

    return true;
  }

  async send(origin: string, request: unknown, signal?: AbortSignal): Promise<TonConnectWalletResponse> {
    const rawId = request && typeof request === 'object' ? (request as { id?: unknown }).id : undefined;
    const fallbackId = typeof rawId === 'string' && rawId.length <= 64 ? rawId : '';
    let id = fallbackId;

    try {
      const parsed = parseAppRequest(request);

      id = parsed.id;

      const existing = isTonConnectPageOrigin(origin) ? await this.session(origin) : undefined;
      const signing = parsed.method === 'sendTransaction' || parsed.method === 'signData';
      const session = existing && signing ? await this.verifySavedOrigin(existing) : existing;

      if (!session) throw new TonConnectError(RPC_ERROR.UNKNOWN_APP, 'The app is not connected');

      // The ID is tested against the stored value and consumed in one serialized store change. Testing the snapshot
      // read above let two concurrent requests with the same or an older ID both reach the approval queue.
      let consumed = 'gone' as 'ok' | 'stale' | 'gone';

      const updated = await this.store.mutateSessions((record) => {
        const saved = record.sessions[origin];

        if (!saved || !sameGrant(saved, session)) return;
        if (!requestIdFollows(parsed.id, saved.lastRequestId)) {
          consumed = 'stale';

          return;
        }
        saved.lastRequestId = parsed.id;
        consumed = 'ok';
      });
      if (consumed === 'gone') throw new TonConnectError(RPC_ERROR.UNKNOWN_APP, 'The app is not connected');
      if (consumed === 'stale') throw new TonConnectError(RPC_ERROR.BAD_REQUEST, 'Request ids must increase');

      switch (parsed.method) {
        case 'disconnect':
          await this.removeSessions((candidate) => candidate.origin === origin, false);

          return { id, result: {} };
        case 'sendTransaction':
          return { id, result: await this.queueTransaction(updated.sessions[origin], parsed.params, signal) };
        case 'signData':
          return { id, result: await this.queueSignData(updated.sessions[origin], parsed.params, signal) };
        default:
          throw new TonConnectError(RPC_ERROR.METHOD_NOT_SUPPORTED, `Fearless Wallet does not support ${parsed.method}`);
      }
    } catch (error) {
      return { id, error: rpcError(error) };
    }
  }

  private accountView(session: TonConnectSession) {
    const account = findTonConnectAccount(this.state, session.address);

    if (!account) throw new TonConnectError(RPC_ERROR.UNKNOWN_APP, 'The connected wallet is gone');

    return {
      address: session.address,
      name: account.name ?? '',
      publicKey: account.publicKeyHex,
    };
  }

  private async queueTransaction(session: TonConnectSession, params: unknown[], signal?: AbortSignal): Promise<string> {
    const owner = Address.parse(session.address);
    const transaction = parseSendTransactionParams(params, owner, this.now(), session.network);
    const tonSwap = decodeTonSwap(session.origin, session.network, owner, transaction);
    const response = await this.state.requestService.tonRequestHandler.queue(
      {
        account: this.accountView(session),
        network: session.network ?? '-239',
        appName: session.manifest.name,
        ...tonSwapIdentity(session.origin, session.manifest, session.network),
        method: 'sendTransaction',
        url: session.origin,
        origin: session.origin,
        messages: transaction.messages.map(previewTonMessage),
        ...(tonSwap && { tonSwap }),
        validUntil: transaction.validUntil,
      },
      { transaction },
      signal
    );

    if (response.method !== 'sendTransaction') throw new Error('Unexpected TON signing response');
    if (!signal?.aborted) siteAnswered(response);

    return response.boc;
  }

  private async queueSignData(session: TonConnectSession, params: unknown[], signal?: AbortSignal) {
    const signDataRequest = parseSignDataParams(params, Address.parse(session.address), session.network);
    const domain = tonConnectSigningDomain(session.origin);
    const response = await this.state.requestService.tonRequestHandler.queue(
      {
        account: this.accountView(session),
        network: session.network ?? '-239',
        appName: session.manifest.name,
        ...tonSwapIdentity(session.origin, session.manifest, session.network),
        method: 'signData',
        url: session.origin,
        origin: session.origin,
        signData: signDataPreview(signDataRequest),
        domain,
      },
      { signDataRequest },
      signal
    );

    if (response.method !== 'signData') throw new Error('Unexpected TON signing response');

    return {
      signature: response.signature,
      address: rawTonAddress(Address.parse(session.address)),
      timestamp: response.timestamp,
      domain: response.domain,
      payload: signDataRequest.echo,
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Events

  /**
   * A page's listener for wallet events. A page that believes it is connected and has no session hears a disconnect
   * at once: the session may have ended while the wallet slept and its port was closed.
   */
  subscribe(origin: string, believesConnected: boolean, emit: (event: TonConnectEvent) => void): () => void {
    let listeners = this.listeners.get(origin);

    if (!listeners) {
      listeners = new Set();
      this.listeners.set(origin, listeners);
    }
    listeners.add(emit);

    if (believesConnected) {
      void this.session(origin)
        .then((session) => {
          if (!session && listeners?.has(emit)) emit({ event: 'disconnect', id: this.nextEventId(), payload: {} });
        })
        .catch(() => undefined);
    }

    return () => {
      listeners?.delete(emit);
      if (listeners?.size === 0) this.listeners.delete(origin);
    };
  }

  private emitDisconnect(origin: string): void {
    const event: TonConnectEvent = { event: 'disconnect', id: this.nextEventId(), payload: {} };

    this.listeners.get(origin)?.forEach((emit) => {
      try {
        emit(event);
      } catch {
        console.error('[TON Connect] A page listener failed');
      }
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Popup

  getConnectRequest(id: string): TonConnectApprovalRequest | undefined {
    const pending = this.pending.get(id);

    return pending ? publicRequest(pending) : undefined;
  }

  /**
   * The person approved the connect prompt with `address`. A requested proof is signed here, for the page's own
   * domain, after the same checks every dApp signature passes.
   */
  async approveConnect(id: string, address: string, network: TonConnectNetwork = '-239'): Promise<boolean> {
    if (network !== '-239' && network !== '-3') throw new Error('Unknown TON network');
    const pending = this.pending.get(id);

    if (!pending) throw new Error('Unable to find request');
    if (pending.approving) throw new Error('Connect approval already pending');
    if (pending.origin === TONSWAP_TESTNET_ORIGIN && network !== TON_CONNECT_TESTNET)
      throw new Error('TONSWAP Testnet requires TON Testnet');

    // Claimed before the first await. Claimed after it, two approvals could both pass the check and both sign a
    // proof, and the first to finish cleared the flag while the other still saved, so a cancel could slip between.
    pending.approving = true;

    const live = () => this.pending.get(id) === pending && !pending.cancelled;

    try {
      const accounts = await this.readyAccounts();

      if (!accounts.some((account) => account.address === address)) throw new Error('TON wallet not found');
      this.assertNormalWalletUse(address);

      if (await checkIfDenied(pending.origin)) {
        pending.resolve(this.connectError(CONNECT_ERROR.USER_DECLINED, 'The site is flagged as phishing'));

        return false;
      }

      let proof: unknown;

      if (pending.request.proof) {
        if (!(await isDappSigningAllowed(this.state, 'ton'))) {
          pending.resolve(this.connectError(CONNECT_ERROR.USER_DECLINED, 'TON dApp signing is paused'));
          throw new DappSigningPausedError('ton');
        }
        // A prompt cancelled (lock, reset) while this approval waited gets no signature.
        if (!live()) return false;
        proof = await signTonProof(this.state, {
          address,
          domain: pending.proofDomain!,
          timestamp: this.now(),
          payload: pending.request.proof.payload,
        });
      }

      if (!live()) return false;

      const session: TonConnectSession = {
        origin: pending.origin,
        address,
        network,
        manifest: pending.manifest,
        connectedAt: Date.now(),
      };
      let saved = false;

      // Tested inside the serialized store change, so a cancel that ran before it (a reset cancels first, then
      // removes the sessions) leaves no session behind.
      await this.store.mutateSessions((record) => {
        if (!live()) return;
        record.sessions[session.origin] = session;
        saved = true;
      });
      void this.listSessions().catch(() => undefined);
      if (!saved) return false;
      pending.resolve(this.connectEvent(address, pending.request, proof, network));

      return true;
    } finally {
      pending.approving = false;
      // The approval held the prompt when it was cancelled; it ends now with the cancellation.
      if (pending.cancelled) pending.resolve(this.connectDeclined());
    }
  }

  rejectConnect(id: string): boolean {
    const pending = this.pending.get(id);

    if (!pending || pending.approving) return false;
    pending.resolve(this.connectDeclined());

    return true;
  }

  /**
   * Approves a queued transaction or signData request: the popup has shown it, the checks have passed.
   * `reportPrevious` tells the popup of an earlier TON transfer that went through or may have, before this stops for it.
   */
  async approveSigning(
    request: TonRequestsSubjectPayload,
    assertCurrent: () => void,
    reportPrevious: (error: TonTransactionStatusUnknownError) => Shown
  ): Promise<TonSigningResponse> {
    const session = await this.session(request.url);

    // The page must still be connected to the wallet the request was queued for.
    if (!session || session.address !== request.account.address || (session.network ?? '-239') !== (request.network ?? '-239'))
      throw new Error('The app is no longer connected');
    this.assertNormalWalletUse(session.address);

    if (request.method === 'sendTransaction') {
      const transaction = request.transaction as TonConnectTransaction;

      if (!transaction) throw new Error('Missing transaction');
      if (transaction.validUntil !== undefined && transaction.validUntil <= this.now()) throw new Error('The request has expired');

      const answer = { method: 'sendTransaction' as const, boc: '' };

      answer.boc = await sendTonConnectTransaction(this.state, session.address, transaction, () => {
        assertCurrent();
        siteTransactionsBeingSent.add(request);
      }, reportPrevious, () => untilSiteAnswered(answer), this.now, session.network);

      return answer;
    }

    const signDataRequest = request.signDataRequest as ParsedSignData;

    if (!signDataRequest || !request.domain) throw new Error('Missing sign data request');

    const timestamp = this.now();
    const signature = await signTonData(this.state, {
      address: session.address,
      domain: request.domain,
      timestamp,
      data: signDataRequest.data,
    });

    assertCurrent();

    return { method: 'signData', signature, timestamp, domain: request.domain };
  }

  isApprovalInProgress(request: TonRequestsSubjectPayload): boolean {
    return siteApprovalsInProgress.has(request);
  }

  async listSessions(): Promise<TonConnectSessionView[]> {
    const record = await this.store.readSessions();
    const accounts = new Map((await this.readyAccounts()).map((account) => [account.address, account]));
    const views = Object.values(record.sessions)
      .filter((session) => accounts.has(session.address))
      .map((session) => ({
        origin: session.origin,
        address: session.address,
        network: session.network,
        accountName: accounts.get(session.address)?.name ?? '',
        manifest: session.manifest,
        connectedAt: session.connectedAt,
      }))
      .sort((a, b) => b.connectedAt - a.connectedAt);

    this.sessionsSubject.next(views);

    return views;
  }

  /** The person disconnected a page in the wallet: the page hears a disconnect event. */
  async disconnectSession(origin: string): Promise<TonConnectSessionView[]> {
    await this.removeSessions((session) => session.origin === origin, true);

    return this.listSessions();
  }

  /** A TON wallet was removed: every page connected to it is disconnected. */
  async forgetAddress(address: string): Promise<void> {
    await this.removeSessions((session) => session.address === address, true);
    this.connectRequestsSubject.next(this.publicRequests());
  }

  /** A lock or a reset ends every prompt. The page reads a refusal, not that the wallet was locked. */
  cancelPending(): void {
    this.pending.forEach((pending) => {
      // An approval in progress owns the prompt: it sees the cancellation before signing or saving and ends it.
      if (pending.approving) pending.cancelled = true;
      else pending.resolve(this.connectDeclined());
    });
  }

  async resetWallet(): Promise<void> {
    this.cancelPending();
    await this.removeSessions(() => true, true);
  }

  // -------------------------------------------------------------------------------------------------------------

  /**
   * Renews the session that was read, never one that replaced it, and never recreates one removed since: a
   * disconnect or a reset that ran in between stays in force.
   */
  private async refreshSession(read: TonConnectSession, manifest: TonConnectManifest): Promise<boolean> {
    let kept = false;

    await this.store.mutateSessions((record) => {
      const saved = record.sessions[read.origin];

      if (!saved || !sameGrant(saved, read)) return;
      record.sessions[read.origin] = { ...saved, manifest, lastRequestId: undefined };
      kept = true;
    });
    void this.listSessions().catch(() => undefined);

    return kept;
  }

  private async removeSessions(match: (session: TonConnectSession) => boolean, notify: boolean): Promise<void> {
    const removed: string[] = [];

    await this.store.mutateSessions((record) => {
      Object.values(record.sessions).forEach((session) => {
        if (!match(session)) return;
        delete record.sessions[session.origin];
        removed.push(session.origin);
      });
    });
    if (notify) removed.forEach((origin) => this.emitDisconnect(origin));
    if (removed.length) void this.listSessions().catch(() => undefined);
  }

  private publicRequests(): TonConnectApprovalRequest[] {
    return [...this.pending.values()].map(publicRequest);
  }

  private publishRequests(shouldClose?: boolean): void {
    this.connectRequestsSubject.next(this.publicRequests());
    this.state.requestService.updateIcon(shouldClose);
  }
}

function publicRequest(pending: PendingConnect): TonConnectApprovalRequest {
  return structuredClone({
    id: pending.id,
    origin: pending.origin,
    manifest: pending.manifest,
    manifestMatchesOrigin: pending.manifestMatchesOrigin,
    ...tonSwapIdentity(pending.origin, pending.manifest, pending.request.addressItem.network ?? TON_CONNECT_TESTNET),
    proofDomain: pending.proofDomain,
    accounts: pending.accounts,
    defaultAddress: pending.defaultAddress,
  });
}

function signDataPreview({ data }: ParsedSignData): TonSignDataPreview {
  if (data.type === 'text') return { type: 'text', text: data.text };
  if (data.type === 'binary')
    return { type: 'binary', byteLength: data.bytes.length, bytesHex: Buffer.from(data.bytes.slice(0, 1024)).toString('hex') };

  return { type: 'cell', schema: data.schema, cellBase64: data.cell.toBoc().toString('base64') };
}

/** What the page reads of a failed request. A provider's error names the node and what it was asked, so it stays here. */
function rpcError(error: unknown): { code: number; message: string } {
  if (error instanceof TonConnectError) return { code: error.code, message: error.message };
  if (error instanceof DappSigningPausedError) return { code: RPC_ERROR.USER_DECLINED, message: 'TON dApp signing is paused' };

  if (error instanceof TonProviderError) return { code: RPC_ERROR.UNKNOWN, message: error.code };

  const { code, message } = siteError(error);

  return code === PROVIDER_ERROR.USER_REJECTED
    ? { code: RPC_ERROR.USER_DECLINED, message: 'The user declined the request' }
    : { code: RPC_ERROR.UNKNOWN, message };
}
