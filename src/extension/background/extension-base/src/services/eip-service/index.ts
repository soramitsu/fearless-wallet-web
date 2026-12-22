import { toBeHex, type JsonRpcPayload } from 'ethers';
import { type RequestEvmProviderSend, type EvmEventType } from '@extension-base/page/types';
import { CRON_GET_API_MAP_STATUS } from '@extension-base/const/intervals';
import { captureEvmSigningContext } from '@extension-base/services/request-service/handlers/evmSigningContext';
import { siteAnswered } from '@extension-base/services/request-service/siteApprovals';
import { createSigningRequestId } from '@extension-base/services/request-service/signingRequestId';
import { siteError, SiteError } from '@extension-base/utils/siteErrors';
import { subscriptionIdentity } from '@extension-base/utils/subscriptionIdentity';
import { SITE_NODE_METHODS } from './nodeMethods';
import type { RequestArguments } from '@extension-base/utils/jsonRpc';
import type State from '@extension-base/background/handlers/State';
import type { EvmAppState, EvmProvider } from '@extension-base/background/types/types';
import { stripUrl } from '@/extension/background/extension-base/src/background/helpers';
import { APP_VERSION } from '@/consts/global';

type EvmEmitterCallback = (eventName: EvmEventType, payload: unknown) => void;

type NetworkCheck = { check: () => void; interval?: ReturnType<typeof setInterval> };

export class EipService {
  private evmEventEmitterMap: Record<string, Record<string, EvmEmitterCallback>> = {};
  // Each site's event subscription checks its network every few seconds, a request to the site's node. While the
  // wallet is quiet (WorkerSleepService) none runs; they start again when it reconnects.
  private readonly networkChecks = new Set<NetworkCheck>();

  constructor(private state: State) {
    state.networkService?.suspendedSubject?.subscribe((suspended) =>
      this.networkChecks.forEach((entry) => {
        clearInterval(entry.interval);
        entry.interval = suspended ? undefined : setInterval(entry.check, CRON_GET_API_MAP_STATUS);
      })
    );
  }

  async getNetworkVersion(url: string) {
    const chainId = await this.getEvmCurrentChainId(url);

    return BigInt(chainId).toString();
  }

  private async getEvmProvider(url: string): Promise<EvmProvider | undefined> {
    const evmState = await this.getEvmState(url);

    // The network a site switched to is connected for it, not made the wallet's selection, so a restarted wallet
    // connects it again when the site uses it. Only for a site the wallet is connected to.
    if (!evmState.web3 && evmState.networkKey && (await this.state.getAuthInfo(url))?.isAllowed) {
      await this.state.activateDappNetwork(evmState.networkKey);

      return (await this.getEvmState(url)).web3;
    }

    return evmState.web3;
  }

  private async performWeb3Method(
    id: string,
    url: string,
    { method, params }: RequestArguments,
    callback?: (result: unknown) => void
  ) {
    if (!SITE_NODE_METHODS.has(method)) throw new Error('Unsupported EVM method');
    const provider = await this.getEvmProvider(url);

    if (!provider) throw new Error('EVM provider is unavailable');

    const result = await provider._send({ jsonrpc: '2.0', method, params, id: id as unknown as number });
    const response = Array.isArray(result) ? result[0] : undefined;

    if (!response || typeof response !== 'object') throw new Error('Invalid EVM RPC response');
    if ('error' in response) throw response.error;
    if (!('result' in response)) throw new Error('Invalid EVM RPC response');

    callback?.(response.result);

    return response.result;
  }

  async getEvmState(url: string): Promise<EvmAppState> {
    let defaultChain: string | undefined;

    if (url) {
      const authInfo = await this.state.getAuthInfo(url);

      if (authInfo?.currentEvmNetworkKey) defaultChain = authInfo?.currentEvmNetworkKey;
    }

    const currentEvmNetwork = this.state.requestService.getEvmNetworkInfo({
      defaultChain,
      url,
    });

    const api = this.state.networkService.evmApiHandler.api[currentEvmNetwork?.name.toLowerCase() ?? '']?.api;

    return {
      networkKey: currentEvmNetwork?.name,
      chainId: toBeHex(BigInt(currentEvmNetwork?.chainId || 0)),
      web3: api,
    };
  }

  async getEvmCurrentChainId(url: string): Promise<string> {
    const evmState = await this.getEvmState(url);

    return evmState.chainId || '0x0';
  }

  private async switchEvmNetwork(url: string, { params }: RequestArguments) {
    const chainId = params[0].chainId as string;
    const chainIdDec = parseInt(chainId, 16);

    const evmState = await this.getEvmState(url);

    if (evmState.chainId === chainId) return null;

    const networkJson = this.state.networkService.findNetworkJsonByChainId(chainIdDec.toString());

    if (networkJson) await this.state.switchEvmNetworkByUrl(stripUrl(url), networkJson.name);
    else throw new SiteError(`Unknown network: ${chainId}`);

    return null;
  }

  private async getEvmCurrentAccount(url: string): Promise<string[]> {
    const authInfo = await this.state.getAuthInfo(url);

    return authInfo?.isAllowed === true && authInfo.evmAuthorizedAccount ? [authInfo.evmAuthorizedAccount] : [];
  }

  async requestEvmPermission(
    url: string,
    id: string,
    request: RequestArguments,
    reConfirm = false,
    signal?: AbortSignal
  ) {
    await this.state.requestService.authorizeUrl(
      url,
      {
        origin: request.params.origin,
        accountAuthType: 'evm',
        reConfirm,
      },
      signal
    );

    return this.getEvmPermission(url, id);
  }

  private async getEvmPermission(url: string, id: string) {
    const account = await this.getEvmCurrentAccount(url);

    if (!account.length) return [];

    return [
      {
        id: id,
        invoker: url,
        parentCapability: 'eth_accounts',
        caveats: [{ type: 'restrictReturnedAccounts', value: account }],
        date: new Date().getTime(),
      },
    ];
  }

  async evmSubscribeEvents(url: string, id: string, port: chrome.runtime.Port) {
    // This method will be called after DApp request connect to extension
    const cb = this.state.subscriptionService.createSubscription<'evm(events.subscribe)'>(id, port);
    const key = subscriptionIdentity(id, port);

    const emitEvent = (eventName: EvmEventType, payload: unknown) => {
      cb({ type: eventName, payload });
    };

    // Detect accounts changed
    let currentAccountList = await this.getEvmCurrentAccount(url);
    let latest: symbol;

    // Detect network chain
    let currentChainId = (await this.getEvmState(url)).chainId;
    let chainLookup: symbol | undefined;
    let chainSettled: Promise<unknown> = Promise.resolve();
    // Whether the latest chain lookup failed, and whether a new account waits for one that succeeds.
    let chainUnknown = false;
    let accountsWaiting = false;

    /**
     * Reads the site's chain and announces a change. Only the latest lookup announces. A failed lookup is tried again
     * by the next network check, so a change it missed still reaches the site.
     */
    const refreshChain = (): Promise<EvmAppState> => {
      const ticket = Symbol();
      chainLookup = ticket;
      const lookup = this.getEvmState(url).then((evmState) => {
        if (ticket === chainLookup) {
          chainUnknown = false;

          if (evmState.chainId !== currentChainId) {
            emitEvent('chainChanged', evmState.chainId);
            currentChainId = evmState.chainId;
          }

          if (accountsWaiting) {
            accountsWaiting = false;
            refreshAccounts();
          }
        }

        return evmState;
      }, (error: unknown) => {
        if (ticket === chainLookup) chainUnknown = true;

        throw error;
      });

      chainSettled = lookup.catch(() => undefined);

      return lookup;
    };

    const onCurrentAccountChanged = async () => {
      const ticket = Symbol();
      latest = ticket;
      const newAccountList = await this.getEvmCurrentAccount(url);
      if (ticket !== latest) return;
      const publishable = () => newAccountList.every((address) =>
        this.state.requestService.authRequestHandler.mayPublishAccount(url, 'evmAuthorizedAccount', address)
      );
      if (!publishable()) return;

      // Compare to void looping reload
      if (JSON.stringify(currentAccountList) === JSON.stringify(newAccountList)) return;

      // A removal goes out at once: a slow or failed chain lookup must not delay a revocation. A newly published
      // account waits for the chain lookups in flight, so the site hears chainChanged first and never sends for the
      // new account on the chain it is leaving.
      if (!newAccountList.every((address) => currentAccountList.includes(address))) {
        let settled: Promise<unknown>;
        do {
          settled = chainSettled;
          await settled;
        } while (settled !== chainSettled);
        if (ticket !== latest || !publishable()) return;

        // The latest lookup failed, so the site may be on a chain it has not heard of yet. The new account goes out
        // after the next lookup that succeeds, which announces that chain first.
        if (chainUnknown) {
          accountsWaiting = true;

          return;
        }
      }

      emitEvent('accountsChanged', newAccountList);
      currentAccountList = newAccountList;
    };

    const refreshAccounts = () => {
      void onCurrentAccountChanged().catch(() => console.error('[EVM events] Could not read the site accounts'));
    };
    const accountListSubscription = this.state.keyringService.currentAccountSubject.subscribe(refreshAccounts);

    const authUrlSubscription = this.state.requestService.subscribeAuthorizeUrlSubject.subscribe(() => {
      refreshChain().catch(() => console.error('[EVM events] Could not read the site network'));
      refreshAccounts();
    });

    // Detect network connection; also the retry of a chain lookup that failed.
    const networkCheck = () => {
      refreshChain()
        .then((evmState) => {
          evmState.web3
            ?.getBlock('latest')
            .then(() => emitEvent('connect', { chainId: evmState?.chainId }))
            .catch(() => emitEvent('disconnect', 'Chain disconnectied'));
        })
        .catch(() => console.error('[EVM events] Could not read the site network'));
    };

    const networkCheckEntry: NetworkCheck = {
      check: networkCheck,
      interval: this.state.networkService?.suspended ? undefined : setInterval(networkCheck, CRON_GET_API_MAP_STATUS),
    };

    this.networkChecks.add(networkCheckEntry);

    const provider = await this.getEvmProvider(url);

    const eventMap: Record<string, (...args: unknown[]) => void> = {};

    eventMap.data = (payload: unknown) => {
      const { method, params } = payload as JsonRpcPayload;

      emitEvent('message', { type: method, data: params });
    };

    eventMap.error = (error: unknown) => {
      emitEvent('error', siteError(error, this.state));
    };

    Object.entries(eventMap).forEach(([event, callback]) => {
      provider?.on(event, callback);
    });

    // Add event emitter
    if (!this.evmEventEmitterMap[url]) {
      this.evmEventEmitterMap[url] = {};
    }

    this.evmEventEmitterMap[url][key] = emitEvent;

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => {
      if (this.evmEventEmitterMap[url][key] === emitEvent) delete this.evmEventEmitterMap[url][key];

      Object.entries(eventMap).forEach(([event, callback]) => {
        provider?.removeListener(event, callback);
      });

      accountListSubscription.unsubscribe();
      authUrlSubscription.unsubscribe();

      clearInterval(networkCheckEntry.interval);
      this.networkChecks.delete(networkCheckEntry);
    }, port);

    port.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));

    return true;
  }

  async handleEvmSend(id: string, url: string, port: chrome.runtime.Port, request: RequestEvmProviderSend) {
    const cb = this.state.subscriptionService.createSubscription<'evm(provider.send)'>(id, port);

    // The page waits for one answer, whether the node gives a result, refuses or cannot be reached. `provider.send`
    // never settles for a node that refuses the wallet: ethers asks it for its network again and again first.
    void this.performWeb3Method(id, url, request as RequestArguments)
      .then(
        (result) => cb({ error: null, result }),
        (error: unknown) => cb({ error: siteError(error, this.state, request) })
      )
      .finally(() => this.state.subscriptionService.cancelSubscription(id, port));

    port.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));

    return true;
  }

  private async revokeEvmPermission(url: string) {
    const idStr = stripUrl(url);
    await this.state.requestService.mutateAuthorizations((entries) => {
      if (entries[idStr]) entries[idStr].evmAuthorizedAccount = '';
    });
  }

  // `_messageId` is the page's own message id. It is never a queue key: the page chooses it, so it could equal the key
  // of a request another site queued, and approving the request on screen would then sign this one instead.
  private async evmSign(
    _messageId: string,
    url: string,
    { method, params }: RequestArguments,
    signal?: AbortSignal
  ): Promise<string> {
    const data = structuredClone(params);
    const context = await captureEvmSigningContext(this.state, url, method, data);
    const signResult = await this.state.requestService.evmRequestHandler.confirmSign(
      createSigningRequestId('evm'),
      url,
      method,
      data,
      context,
      signal
    );

    if (!signResult) throw new Error('Failed to sign message');
    if (!signal?.aborted) siteAnswered(signResult);

    return signResult.payload;
  }

  async evmSendTransaction(id: string, url: string, payload: RequestArguments, signal?: AbortSignal): Promise<string> {
    return this.evmSign(id, url, payload, signal);
  }

  // `signal` is aborted when the page's port closes; the requests this call queued then end.
  async handleEvmRequest(id: string, url: string, request: RequestArguments, signal?: AbortSignal): Promise<unknown> {
    try {
      switch (request.method) {
        case 'eth_chainId':
          return this.getEvmCurrentChainId(url);

        case 'web3_clientVersion':
          return `Fearless Wallet v${APP_VERSION}`;

        case 'net_version':
          return this.getNetworkVersion(url);

        case 'eth_accounts':
          return this.getEvmCurrentAccount(url);

        case 'wallet_requestPermissions':
          return this.requestEvmPermission(url, id, { ...request }, true, signal);

        case 'wallet_getPermissions':
          return this.getEvmPermission(url, id);

        case 'wallet_revokePermissions':
          return this.revokeEvmPermission(url);

        case 'wallet_switchEthereumChain':
          return this.switchEvmNetwork(url, request);

        case 'eth_sendTransaction':
          return this.evmSendTransaction(id, url, request, signal);

        case 'eth_sign':
        case 'personal_sign':
        case 'eth_signTypedData':
        case 'eth_signTypedData_v1':
        case 'eth_signTypedData_v3':
        case 'eth_signTypedData_v4':
          return this.evmSign(id, url, request, signal);

        default:
          return this.performWeb3Method(id, url, request);
      }
    } catch {
      console.error('The EVM request failed');
    }
  }
}
