import {
  validatePolkadotSigningContext,
  polkadotSigningPayload,
  type PolkadotSigningContext,
} from '@extension-base/services/wallet-connect-service/polkadotSigningContext';
import { BehaviorSubject } from 'rxjs';
import { logger as createLogger } from '@polkadot/util/logger';
import { createSigningRequestId } from '@extension-base/services/request-service/signingRequestId';
import { publishRemoval } from '@extension-base/services/request-service/queueUpdates';
import RequestBytesSign from '@extension-base/signers/RequestBytesSign';
import RequestExtrinsicSign from '@extension-base/signers/RequestExtrinsicSign';
import { DOTSAMA_API_TIMEOUT } from '@extension-base/const/intervals';
import { captureSubstrateSigningContext, validateSubstrateSigningContext } from './substrateSigningContext';
import { captureSubstrateSigningAccount, validateSubstrateSigningAccount } from './substrateSigningAccount';
import type { Logger } from '@polkadot/util/types';
import type {
  SignRequest,
  ResponseSigning,
  RequestSign,
  AccountJson,
  SigningRequest,
} from '@extension-base/background/types/types';
import type { RequestService } from '@extension-base/services';
import type State from '@extension-base/background/handlers/State';
import { withDeadline } from '@/bootstrap/boundedAttempts';

export class SubstrateRequestHandler {
  readonly logger: Logger;
  private readonly substrateRequests: Record<string, SignRequest> = {};
  public readonly signSubject = new BehaviorSubject<SigningRequest[]>([]);

  constructor(
    private readonly requestService: RequestService,
    public readonly state: State
  ) {
    this.logger = createLogger('SubstrateRequestHandler');
  }

  public getSignRequest(id: string): SignRequest | undefined {
    return this.substrateRequests[id];
  }

  public get allSubstrateRequests(): SigningRequest[] {
    return Object.values(this.substrateRequests).map(({ account, id, request, url, signingContext }) =>
      structuredClone({
        account,
        id,
        request: { payload: request.payload },
        url,
        ...(signingContext?.kind === 'extrinsic'
          ? { network: signingContext.network, callReview: signingContext.callReview }
          : {}),
      })
    );
  }

  private updateIconSign(shouldClose?: boolean): void {
    this.signSubject.next(this.allSubstrateRequests);
    this.requestService.updateIcon(shouldClose);
  }

  public get numSubstrateRequests(): number {
    return Object.keys(this.substrateRequests).length;
  }

  public signWalletConnect(context: PolkadotSigningContext) {
    const snapshot = structuredClone(context);
    const payload = polkadotSigningPayload(snapshot.event);
    const signer = 'data' in payload ? new RequestBytesSign(payload) : new RequestExtrinsicSign(payload);
    const id = `wallet-connect.${crypto.randomUUID()}`;
    // Admission can wait for the runtime. Retain the exact private record when
    // queued so delivery can still validate it after removal from the queue.
    let queued: SignRequest | undefined;
    const result = this.sign(
      snapshot.origin,
      signer,
      { address: payload.address, name: '', ethereumAddress: '' },
      id,
      snapshot,
      undefined,
      (record) => { queued = record; }
    );
    return {
      result,
      validate: () => {
        if (!queued?.walletConnectContext) throw new Error('WalletConnect signing context is unavailable');
        validatePolkadotSigningContext(this.state, queued.walletConnectContext, queued.request.payload, queued.url);
        validateSubstrateSigningContext(this.state, queued);
        validateSubstrateSigningAccount(this.state, queued);
      },
    };
  }

  private async waitForRuntime(genesis: string, signal?: AbortSignal): Promise<void> {
    const matches = Object.values(this.state.networkService.networkMap).filter(
      (network) => network.genesisHash.toLowerCase() === genesis.toLowerCase()
    );
    const network = matches[0];
    if (matches.length !== 1 || network.disabled || !['substrate', 'ethereumBased'].includes(network.ecosystem)) return;
    const key = network.name.toLowerCase();
    const deadline = Date.now() + DOTSAMA_API_TIMEOUT;
    const message = 'Refresh the network runtime before signing this transaction';
    // The worker can wake up between a site's quote and its signing request.
    // SORA publishes the API only after connecting, before metadata is ready.
    if (!this.state.getSubstrateApiMap[key]) await this.state.activateDappNetwork(network.name);
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('Cancelled');
      const api = this.state.getSubstrateApiMap[key]?.api;
      if (api) {
        await withDeadline(api.isReadyOrError, deadline - Date.now(), message);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(message);
  }

  public async sign(
    url: string,
    request: RequestSign,
    account: AccountJson,
    _id?: string,
    walletConnectContext?: PolkadotSigningContext,
    signal?: AbortSignal,
    onQueued?: (record: SignRequest) => void
  ): Promise<ResponseSigning> {
    const resetRevision = this.state.keyringService.walletResetRevision;
    if (this.state.keyringService.isResetting) throw new Error('Wallet reset is in progress');
    // Capture caller-owned data before the authorization load can yield.
    const snapshot = structuredClone({ account, url, walletConnectContext });
    const signer = request.snapshot();
    let authorizationRevision: number | undefined;
    if (snapshot.walletConnectContext) {
      validatePolkadotSigningContext(this.state, snapshot.walletConnectContext, signer.payload, snapshot.url);
    } else {
      await this.requestService.ensureAccountAuthorized(url, snapshot.account.address);
      authorizationRevision = this.requestService.authRequestHandler.getSigningAuthorizationRevision(
        snapshot.url,
        'substrate',
        snapshot.account.address
      );
    }
    const payload = signer.payload;
    if ('genesisHash' in payload && Array.isArray(payload.signedExtensions) && payload.signedExtensions.includes('AuthorizeCall')) {
      await this.waitForRuntime(payload.genesisHash, signal);
      if (snapshot.walletConnectContext) {
        validatePolkadotSigningContext(this.state, snapshot.walletConnectContext, payload, snapshot.url);
      } else {
        this.requestService.authRequestHandler.assertSigningAuthorization(
          snapshot.url, 'substrate', snapshot.account.address, authorizationRevision
        );
      }
    }
    if (this.state.keyringService.isResetting || this.state.keyringService.walletResetRevision !== resetRevision)
      throw new Error('Wallet changed during signing admission');
    const signingContext = captureSubstrateSigningContext(this.state, this.requestService, signer.payload);
    const signingAccount = captureSubstrateSigningAccount(this.state, signer, snapshot.account);
    snapshot.account.address = signingAccount.address;
    snapshot.account.name = signingAccount.name;
    snapshot.account.isMobile = signingAccount.kind === 'mobile';
    const id = _id || createSigningRequestId('substrate');

    return new Promise((resolve, reject): void => {
      if (this.substrateRequests[id] || this.requestService.hasSigningRequest?.(id)) throw new Error('Duplicate Substrate request ID');
      // The page that asked has closed; it would only ask again.
      if (signal?.aborted) throw new Error('Cancelled');
      let settled = false;
      // A closed page drops its request as Reject would; an approval under way then delivers no signature.
      const cancel = () => queued.reject(new Error('Cancelled'));
      const complete = () => {
        if (settled || this.substrateRequests[id] !== queued) return false;
        settled = true;
        signal?.removeEventListener('abort', cancel);
        delete this.substrateRequests[id];
        publishRemoval(() => this.updateIconSign(true));
        return true;
      };
      const queued: SignRequest = {
        walletConnectContext: snapshot.walletConnectContext,
        authorizationRevision,
        signingContext,
        signingAccount,
        account: snapshot.account,
        id,
        request: signer,
        url: snapshot.url,
        resolve: (result) => {
          if (complete()) resolve(result);
        },
        reject: (error) => {
          if (complete()) {
            this.logger.log(error);
            reject(error);
          }
        },
      };
      this.substrateRequests[id] = queued;
      onQueued?.(queued);
      signal?.addEventListener('abort', cancel, { once: true });

      try {
        this.updateIconSign();
        this.requestService.popupOpen();
      } catch (error) {
        // The site gets this error, so nothing it could still approve may stay queued.
        queued.reject(error as Error);
      }
    });
  }

  public resetWallet() {
    this.cancelPending(new Error('Reset wallet'));
  }

  public cancelPending(error: Error): void {
    for (const request of Object.values(this.substrateRequests)) request.reject(error);

    publishRemoval(() => this.signSubject.next([]));
  }
}
