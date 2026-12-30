import { Subscription } from 'rxjs';
import { checkIfDenied } from '@polkadot/phishing';
import { isEthereumAddress } from '@polkadot/util-crypto';
import { chrome } from '@extension-base/utils/crossenv';
import RequestExtrinsicSign from '@extension-base/signers/RequestExtrinsicSign';
import RequestBytesSign from '@extension-base/signers/RequestBytesSign';
import {
  type RequestEvmProviderSend,
  type IrohaConnectRequest,
  type IrohaConnectResponse,
  type IrohaNetworkKey,
  type SolanaAccountInfo,
  type SolanaSignAllTransactionsRequest,
  type SolanaSignAndSendTransactionRequest,
  type SolanaConnectRequest,
  type SolanaConnectResponse,
  type SolanaSignMessageRequest,
  type SolanaSignTransactionRequest,
} from '@extension-base/page/types';
import { SiteError } from '@extension-base/utils/siteErrors';
import { subscriptionIdentity } from '@extension-base/utils/subscriptionIdentity';
import { EipService } from '../../services/eip-service';
import { createClusterBoundSolanaRpcClient } from '../../services/solana-rpc-service';
import { siteAnswered } from '../../services/request-service/siteApprovals';
import type { RequestArguments } from '@extension-base/utils/jsonRpc';
import type State from '@extension-base/background/handlers/State';
import type {
  AccountSub,
  DecryptForCosignerData,
  EncryptByCosignerData,
  MessageTypes,
  Port,
  RequestAccountUnsubscribe,
  RequestAuthorizeTab,
  RequestRpcSend,
  RequestRpcSubscribe,
  RequestRpcUnsubscribe,
  RequestTonConnectConnect,
  RequestTonConnectEvents,
  RequestTypes,
  ResponseRpcListProviders,
  ResponseSigning,
  ResponseTypes,
  SubscriptionMessageTypes,
} from '@extension-base/background/types/types';
import type { SignerPayloadJSON, SignerPayloadRaw } from '@polkadot/types/types';
import type { JsonRpcResponse } from '@polkadot/rpc-provider/types';
import type {
  InjectedAccount,
  InjectedMetadataKnown,
  MetadataDef,
  ProviderMeta,
} from '@polkadot/extension-inject/types';
import { stripUrl, withErrorLog } from '@/extension/background/extension-base/src/background/helpers';
import { requiresGenericUrlAuthorization } from '@/extension/background/extension-base/src/background/handlers/tabAuthorization';
import { IS_EXTENSION } from '@/consts/global';
import { assertWalletAllowsNormalUse } from '@/util/walletRecoveryPolicy';
import {
  transformAccounts,
  transformAddresses,
  transformIrohaAccounts,
  transformSolanaAccounts,
} from '@/extension/background/extension-base/src/background/helpers/accounts';

// Messages that can queue a signing request or a connection prompt for the user.
const PAGE_REQUEST_MESSAGES = new Set<MessageTypes>([
  'pub(authorize.tab)',
  'pub(bytes.sign)',
  'pub(extrinsic.sign)',
  'evm(authorizeUrl)',
  'evm(request)',
  'solana(authorizeUrl)',
  'solana(signMessage)',
  'solana(signTransaction)',
  'solana(signAndSendTransaction)',
  'solana(signAllTransactions)',
  'iroha(authorizeUrl)',
  'ton(connect)',
  'ton(send)',
]);

export default class Tabs {
  accountSubs: Record<string, AccountSub> = Object.create(null);
  eipService: EipService;
  // One signal per page port, aborted when the port closes. Another tab of the same site has its own port.
  private readonly portSignals = new WeakMap<Port, AbortSignal>();

  constructor(public state: State) {
    this.eipService = new EipService(state);
  }

  async filterForAuthorizedAccounts(accounts: InjectedAccount[], url: string): Promise<InjectedAccount[]> {
    await this.state.requestService.getAuthList();
    const { authorization: auth } = this.state.requestService.authRequestHandler.getSigningAuthorizationSnapshot(
      url, 'substrate'
    );
    if (auth?.isAllowed !== true) return [];

    // A site sees only the accounts its grant lists. Every grant the wallet stores has a list, and signing refuses
    // a grant without one, so a grant without a list shows no account rather than every account and address.
    const authorized = Array.isArray(auth.authorizedAccounts) ? auth.authorizedAccounts : [];
    return accounts.filter(({ address }) => authorized.includes(address));
  }

  async accountsListAuthorized(url: string): Promise<InjectedAccount[]> {
    const transformedAccounts = transformAccounts({ accounts: this.state.keyringService.accountSubject.value });
    const transformedAddresses = transformAddresses({ accounts: this.state.keyringService.addressSubject.value });
    const totalAccounts = [...transformedAccounts, ...transformedAddresses];
    const filteredAuths = await this.filterForAuthorizedAccounts(totalAccounts, url);

    return filteredAuths;
  }

  private getAllSolanaAccounts(): SolanaAccountInfo[] {
    const accounts = [
      ...transformSolanaAccounts({ accounts: this.state.keyringService.accountSubject.value }),
      ...transformSolanaAccounts({ accounts: this.state.keyringService.addressSubject.value }),
    ];
    const uniqueAccounts = new Map<string, SolanaAccountInfo>();

    accounts.forEach((account) => {
      if (!uniqueAccounts.has(account.address)) uniqueAccounts.set(account.address, account);
    });

    return [...uniqueAccounts.values()];
  }

  private getAllIrohaAccounts(network: IrohaNetworkKey = 'nexus'): IrohaConnectResponse['accounts'] {
    const accounts = [
      ...transformIrohaAccounts({ accounts: this.state.keyringService.accountSubject.value }, network),
      ...transformIrohaAccounts({ accounts: this.state.keyringService.addressSubject.value }, network),
    ];
    const uniqueAccounts = new Map<string, IrohaConnectResponse['accounts'][number]>();

    accounts.forEach((account) => {
      if (!uniqueAccounts.has(account.address)) uniqueAccounts.set(account.address, account);
    });

    return [...uniqueAccounts.values()];
  }

  async solanaAccountsAuthorized(url: string): Promise<SolanaConnectResponse> {
    await this.state.getAuthInfo(url);
    const { authorization: authInfo } = this.state.requestService.authRequestHandler.getSigningAuthorizationSnapshot(
      url, 'solana'
    );
    if (authInfo?.isAllowed !== true) return { accounts: [] };
    const authorizedAddress = authInfo?.solanaAuthorizedAccount;
    const accounts = this.getAllSolanaAccounts().filter(({ address }) => address === authorizedAddress);

    return { accounts };
  }

  async solanaAuthorizeUrl(
    url: string,
    request: SolanaConnectRequest,
    signal?: AbortSignal
  ): Promise<SolanaConnectResponse> {
    if (request.silent) return this.solanaAccountsAuthorized(url);
    if (this.getAllSolanaAccounts().length === 0) return { accounts: [] };

    await this.state.requestService.authorizeUrl(url, {
      origin: request.origin,
      accountAuthType: 'solana',
    }, signal);

    return this.solanaAccountsAuthorized(url);
  }

  async solanaDisconnect(url: string): Promise<SolanaConnectResponse> {
    const idStr = stripUrl(url);
    await this.state.requestService.mutateAuthorizations((entries) => {
      if (entries[idStr]) entries[idStr].solanaAuthorizedAccount = '';
    });

    return { accounts: [] };
  }

  async solanaSubscribeAccounts(url: string, id: string, port: Port): Promise<boolean> {
    const cb = this.state.subscriptionService.createSubscription<'solana(events.subscribe)'>(id, port);
    let previousPayload = '';
    let active = true;
    let latest: symbol;

    const emitIfChanged = async (): Promise<void> => {
      const ticket = Symbol();
      latest = ticket;
      const payload = await this.solanaAccountsAuthorized(url);
      const nextPayload = JSON.stringify(payload);

      if (!active || ticket !== latest || nextPayload === previousPayload) return;
      if (!payload.accounts.every(({ address }) =>
        this.state.requestService.authRequestHandler.mayPublishAccount(url, 'solanaAuthorizedAccount', address)
      )) return;

      previousPayload = nextPayload;
      cb(payload);
    };

    const accountSubscription = this.state.keyringService.accountSubject.subscribe(() => {
      emitIfChanged().catch(() => console.error('Could not publish the site accounts'));
    });
    const addressSubscription = this.state.keyringService.addressSubject.subscribe(() => {
      emitIfChanged().catch(() => console.error('Could not publish the site accounts'));
    });
    const authSubscription = this.state.requestService.subscribeAuthorizeUrlSubject.subscribe(() => {
      emitIfChanged().catch(() => console.error('Could not publish the site accounts'));
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => {
      active = false;
      accountSubscription.unsubscribe();
      addressSubscription.unsubscribe();
      authSubscription.unsubscribe();
    }, port);

    port.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));
    await emitIfChanged();

    return true;
  }

  async irohaAccountsAuthorized(url: string, request?: IrohaConnectRequest | null): Promise<IrohaConnectResponse> {
    const network = request?.network ?? 'nexus';
    const authInfo = await this.state.getAuthInfo(url);
    if (authInfo?.isAllowed !== true) return { accounts: [] };
    const authorizedAddress = authInfo.irohaAuthorizedAccount;
    const accounts = this.getAllIrohaAccounts(network).filter(({ address }) => address === authorizedAddress);

    return { accounts };
  }

  async irohaAuthorizeUrl(
    url: string,
    request: IrohaConnectRequest,
    signal?: AbortSignal
  ): Promise<IrohaConnectResponse> {
    if (request.silent) return this.irohaAccountsAuthorized(url, request);
    const accounts = this.getAllIrohaAccounts(request.network ?? 'nexus');

    if (accounts.length === 0) return { accounts: [] };

    await this.state.requestService.authorizeUrl(url, {
      origin: request.origin,
      accountAuthType: 'iroha',
      allowedAccounts: accounts.map(({ address }) => address),
    }, signal);

    return this.irohaAccountsAuthorized(url, request);
  }

  async irohaDisconnect(url: string): Promise<IrohaConnectResponse> {
    const idStr = stripUrl(url);
    await this.state.requestService.mutateAuthorizations((entries) => {
      if (entries[idStr]) entries[idStr].irohaAuthorizedAccount = '';
    });

    return { accounts: [] };
  }

  async irohaSubscribeAccounts(
    url: string,
    request: IrohaConnectRequest | null,
    id: string,
    port: Port
  ): Promise<boolean> {
    const cb = this.state.subscriptionService.createSubscription<'iroha(events.subscribe)'>(id, port);
    let previousPayload = '';
    let active = true;
    let latest: symbol;

    const emitIfChanged = async (): Promise<void> => {
      const ticket = Symbol();
      latest = ticket;
      const payload = await this.irohaAccountsAuthorized(url, request);
      const nextPayload = JSON.stringify(payload);

      if (!active || ticket !== latest || nextPayload === previousPayload) return;
      if (!payload.accounts.every(({ address }) =>
        this.state.requestService.authRequestHandler.mayPublishAccount(url, 'irohaAuthorizedAccount', address)
      )) return;

      previousPayload = nextPayload;
      cb(payload);
    };

    const accountSubscription = this.state.keyringService.accountSubject.subscribe(() => {
      emitIfChanged().catch(() => console.error('Could not publish the site accounts'));
    });
    const addressSubscription = this.state.keyringService.addressSubject.subscribe(() => {
      emitIfChanged().catch(() => console.error('Could not publish the site accounts'));
    });
    const authSubscription = this.state.requestService.subscribeAuthorizeUrlSubject.subscribe(() => {
      emitIfChanged().catch(() => console.error('Could not publish the site accounts'));
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => {
      active = false;
      accountSubscription.unsubscribe();
      addressSubscription.unsubscribe();
      authSubscription.unsubscribe();
    }, port);

    port.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));
    await emitIfChanged();

    return true;
  }

  async solanaSignMessage(url: string, request: SolanaSignMessageRequest, signal?: AbortSignal) {
    return this.state.requestService.solanaRequestHandler.confirmSignMessage(
      url,
      request,
      await this.getAuthorizedSolanaAccount(url),
      undefined,
      signal
    );
  }

  async solanaSignTransaction(url: string, request: SolanaSignTransactionRequest, signal?: AbortSignal) {
    return this.state.requestService.solanaRequestHandler.confirmSignTransaction(
      url,
      request,
      await this.getAuthorizedSolanaAccount(url),
      undefined,
      signal
    );
  }

  async solanaSignAndSendTransaction(url: string, request: SolanaSignAndSendTransactionRequest, signal?: AbortSignal) {
    const rpcClient = createClusterBoundSolanaRpcClient({ network: 'mainnet' });
    const preflightCommitment = request.options?.preflightCommitment ?? 'confirmed';

    const response = await this.state.requestService.solanaRequestHandler.confirmSignAndSendTransaction(
      url,
      request,
      await this.getAuthorizedSolanaAccount(url),
      undefined,
      (transactionBase64) =>
        rpcClient.simulateTransaction(transactionBase64, {
          commitment: preflightCommitment,
          replaceRecentBlockhash: true,
          sigVerify: false,
        }),
      (messageBase64) => rpcClient.getFeeForMessage(messageBase64, preflightCommitment),
      signal
    );

    if (!signal?.aborted) siteAnswered(response);

    return response;
  }

  async solanaSignAllTransactions(url: string, request: SolanaSignAllTransactionsRequest, signal?: AbortSignal) {
    return this.state.requestService.solanaRequestHandler.confirmSignAllTransactions(
      url,
      request,
      await this.getAuthorizedSolanaAccount(url),
      undefined,
      signal
    );
  }

  private async getAuthorizedSolanaAccount(url: string): Promise<SolanaAccountInfo> {
    const { accounts } = await this.solanaAccountsAuthorized(url);
    const account = accounts[0];

    if (!account) throw new Error('Solana account is not authorized');

    return {
      address: account.address,
      name: account.name ?? '',
      publicKey: account.publicKey,
    };
  }

  async accountsSubscribeAuthorized(url: string, id: string, port: Port): Promise<string> {
    const cb = this.state.subscriptionService.createSubscription<'pub(accounts.subscribe)'>(id, port);
    const key = subscriptionIdentity(id, port);

    const subscription = new Subscription();
    this.accountSubs[key] = { subscription, url };
    let previousPayload = '';
    let publishRevision = 0;
    const publish = async (): Promise<void> => {
      const revision = ++publishRevision;
      const transformedAccounts = transformAccounts({ accounts: this.state.keyringService.accountSubject.value });
      const transformedMobileAccount = transformAddresses({
        accounts: this.state.keyringService.addressSubject.value,
      });
      const allAccounts = [...transformedAccounts, ...transformedMobileAccount];
      void Promise.resolve(chrome.storage.local.set({ transformAccounts: allAccounts })).catch(() => console.error('Could not save the site account list'));
      const auths = await this.filterForAuthorizedAccounts(allAccounts, url);
      const payload = JSON.stringify(auths);
      if (subscription.closed || revision !== publishRevision || payload === previousPayload) return;
      previousPayload = payload;
      cb(auths);
    };
    const update = () => { void publish().catch(() => console.error('Could not publish the site accounts')); };
    subscription.add(this.state.keyringService.accountSubject.subscribe(update));
    subscription.add(this.state.keyringService.addressSubject.subscribe(update));
    subscription.add(this.state.requestService.subscribeAuthorizeUrlSubject.subscribe(update));
    this.state.subscriptionService.setUnsubscriptionHandle(id, () => {
      subscription.unsubscribe();
      if (this.accountSubs[key]?.subscription === subscription) delete this.accountSubs[key];
    }, port);

    port.onDisconnect.addListener((): void => {
      this.accountsUnsubscribe(url, { id }, port);
    });

    return id;
  }

  accountsUnsubscribe(url: string, { id }: RequestAccountUnsubscribe, port: Port): boolean {
    const key = subscriptionIdentity(id, port);
    const sub = this.accountSubs[key];

    if (!sub || sub.url !== url) return false;

    delete this.accountSubs[key];

    this.state.subscriptionService.cancelSubscription(id, port);

    sub.subscription.unsubscribe();

    return true;
  }

  // A page gets the signature under its own message id. The queue key stays in the wallet: a page that knew keys could
  // name another site's queued request.
  private async pageSignature(messageId: string, signing: Promise<ResponseSigning>): Promise<ResponseSigning> {
    const { payload } = await signing;

    return { id: messageId, payload };
  }

  async bytesSign(url: string, request: SignerPayloadRaw, signal?: AbortSignal): Promise<ResponseSigning> {
    const meta = this.state.keyringService.getAddress(this.state.keyringService.encodeAddress(request.address))?.meta;
    return this.state.requestService.substrateRequestHandler.sign(url, new RequestBytesSign(request), {
      ...meta,
      address: request.address,
      name: (meta?.name as string) ?? '',
      ethereumAddress: (meta?.ethereumAddress as string) ?? '',
    }, undefined, undefined, signal);
  }

  async extrinsicSign(url: string, request: SignerPayloadJSON, signal?: AbortSignal): Promise<ResponseSigning> {
    const meta = this.state.keyringService.getAddress(this.state.keyringService.encodeAddress(request.address))?.meta;
    return this.state.requestService.substrateRequestHandler.sign(url, new RequestExtrinsicSign(request), {
      ...meta,
      address: request.address,
      name: (meta?.name as string) ?? '',
      ethereumAddress: (meta?.ethereumAddress as string) ?? '',
    }, undefined, undefined, signal);
  }

  metadataProvide(url: string, request: MetadataDef): Promise<boolean> {
    return this.state.requestService.injectMetadata(url, request);
  }

  metadataList(): InjectedMetadataKnown[] {
    return this.state.requestService.knownMetadata.map(({ genesisHash, specVersion }) => ({
      genesisHash,
      specVersion,
    }));
  }

  rpcListProviders(): ResponseRpcListProviders {
    return this.state.rpcListProviders();
  }

  rpcSend(request: RequestRpcSend, port: Port): Promise<JsonRpcResponse<unknown>> {
    return this.state.rpcSend(request, port);
  }

  rpcStartProvider(key: string, port: Port): ProviderMeta {
    return this.state.rpcStartProvider(key, port);
  }

  async rpcSubscribe(request: RequestRpcSubscribe, id: string, port: Port): Promise<boolean> {
    const innerCb = this.state.subscriptionService.createSubscription<'pub(rpc.subscribe)'>(id, port);
    const cb = (_error: Error | null, data: SubscriptionMessageTypes['pub(rpc.subscribe)']): void => innerCb(data);
    const subscriptionId = await this.state.rpcSubscribe(request, cb, port);

    port.onDisconnect.addListener((): void => {
      this.state.subscriptionService.cancelSubscription(id, port);

      withErrorLog(() => this.rpcUnsubscribe({ ...request, subscriptionId }, port));
    });

    return true;
  }

  async rpcSubscribeConnected(request: null, id: string, port: Port): Promise<boolean> {
    const innerCb = this.state.subscriptionService.createSubscription<'pub(rpc.subscribeConnected)'>(id, port);

    const cb = (_error: Error | null, data: SubscriptionMessageTypes['pub(rpc.subscribeConnected)']): void =>
      innerCb(data);

    this.state.rpcSubscribeConnected(request, cb, port);

    port.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));

    return Promise.resolve(true);
  }

  rpcUnsubscribe(request: RequestRpcUnsubscribe, port: Port): Promise<boolean> {
    return this.state.rpcUnsubscribe(request, port);
  }

  tonConnectSubscribeEvents(url: string, request: RequestTonConnectEvents | null, id: string, port: Port): boolean {
    const cb = this.state.subscriptionService.createSubscription<'ton(events.subscribe)'>(id, port);
    const unsubscribe = this.state.tonConnectService.subscribe(url, request?.connected === true, cb);

    this.state.subscriptionService.setUnsubscriptionHandle(id, unsubscribe, port);
    port.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));

    return true;
  }

  async redirectIfPhishing(url: string): Promise<boolean> {
    return await checkIfDenied(url);
  }

  // A closed page can no longer be answered, and its retry would ask again: its requests end with its port.
  private portSignal(port: Port): AbortSignal {
    let signal = this.portSignals.get(port);

    if (!signal) {
      const controller = new AbortController();

      signal = controller.signal;
      this.portSignals.set(port, signal);
      port.onDisconnect.addListener(() => controller.abort());
    }

    return signal;
  }

  async handle<TMessageType extends MessageTypes>(
    id: string,
    type: TMessageType,
    request: RequestTypes[TMessageType],
    url: string,
    port: Port
  ): Promise<ResponseTypes[keyof ResponseTypes]> {
    if (type === 'pub(phishing.redirectIfDenied)') return this.redirectIfPhishing(url);

    // Taken before any await, so a port that closes meanwhile still ends what this message queues.
    const signal = PAGE_REQUEST_MESSAGES.has(type) ? this.portSignal(port) : undefined;

    if (requiresGenericUrlAuthorization(type)) await this.state.requestService.ensureUrlAuthorized(url);

    // Each protocol answers only a wallet that holds an account for it. An imported EVM key has no Substrate parent,
    // and a Substrate refusal must fail enable() rather than leave the page with an unusable connection.
    if (type === 'pub(authorize.tab)' && this.state.keyringService.getAllSubstrateAccounts().length === 0)
      throw new Error('This wallet has no Substrate account');

    if (
      (type === 'evm(authorizeUrl)' || type === 'evm(events.subscribe)' || type === 'evm(request)') &&
      !this.state.keyringService
        .getAllAccounts()
        .some(({ address, meta }) => isEthereumAddress(address) || !!meta.ethereumAddress)
    )
      return;

    switch (type) {
      case 'pub(authorize.tab)':
        return this.state.requestService.authorizeUrl(url, request as RequestAuthorizeTab, signal);

      // These use the account's secret key without a confirmation popup: only an account the user shared with
      // this site (AUDIT-01, as in 3.0.6).
      case 'pub(decrypt.cosigner)':
        await this.state.requestService.ensureAccountAuthorized(url, (request as DecryptForCosignerData).address);
        if (IS_EXTENSION) assertWalletAllowsNormalUse(this.state.keyringService.getAllAccounts(), (request as DecryptForCosignerData).address);
        return this.state.keyringService.decryptForCosigner(request as DecryptForCosignerData);

      case 'pub(encrypt.cosigner)':
        await this.state.requestService.ensureAccountAuthorized(url, (request as EncryptByCosignerData).address);
        if (IS_EXTENSION) assertWalletAllowsNormalUse(this.state.keyringService.getAllAccounts(), (request as EncryptByCosignerData).address);
        return this.state.keyringService.encryptByCosigner(request as EncryptByCosignerData);

      case 'pub(accounts.list)':
        return this.accountsListAuthorized(url);

      case 'pub(accounts.subscribe)':
        return this.accountsSubscribeAuthorized(url, id, port);

      case 'pub(accounts.unsubscribe)':
        return this.accountsUnsubscribe(url, request as RequestAccountUnsubscribe, port);

      case 'pub(bytes.sign)':
        return this.pageSignature(id, this.bytesSign(url, request as SignerPayloadRaw, signal));

      case 'pub(extrinsic.sign)':
        return this.pageSignature(id, this.extrinsicSign(url, request as SignerPayloadJSON, signal));

      case 'pub(metadata.list)':
        return this.metadataList();

      case 'pub(metadata.provide)':
        return this.metadataProvide(url, request as MetadataDef);

      case 'pub(rpc.listProviders)':
        return this.rpcListProviders();

      case 'pub(rpc.send)':
        return this.rpcSend(request as RequestRpcSend, port);

      case 'pub(rpc.startProvider)':
        return this.rpcStartProvider(request as string, port);

      case 'pub(rpc.subscribe)':
        return this.rpcSubscribe(request as RequestRpcSubscribe, id, port);

      case 'pub(rpc.subscribeConnected)':
        return this.rpcSubscribeConnected(request as null, id, port);

      //EVM
      case 'evm(authorizeUrl)':
        return this.eipService.requestEvmPermission(url, id, request as RequestArguments, false, signal);

      case 'evm(events.subscribe)':
        return this.eipService.evmSubscribeEvents(url, id, port);

      case 'evm(request)':
        return this.eipService.handleEvmRequest(id, url, request as RequestArguments, signal);

      case 'evm(provider.send)':
        return this.eipService.handleEvmSend(id, url, port, request as RequestEvmProviderSend);

      // Solana
      case 'solana(authorizeUrl)':
        return this.solanaAuthorizeUrl(url, request as SolanaConnectRequest, signal);

      case 'solana(accounts)':
        return this.solanaAccountsAuthorized(url);

      case 'solana(disconnect)':
        return this.solanaDisconnect(url);

      case 'solana(events.subscribe)':
        return this.solanaSubscribeAccounts(url, id, port);

      case 'solana(signMessage)':
        return this.solanaSignMessage(url, request as SolanaSignMessageRequest, signal);

      case 'solana(signTransaction)':
        return this.solanaSignTransaction(url, request as SolanaSignTransactionRequest, signal);

      case 'solana(signAndSendTransaction)':
        return this.solanaSignAndSendTransaction(url, request as SolanaSignAndSendTransactionRequest, signal);

      case 'solana(signAllTransactions)':
        return this.solanaSignAllTransactions(url, request as SolanaSignAllTransactionsRequest, signal);

      // Iroha/Nexus
      case 'iroha(authorizeUrl)':
        return this.irohaAuthorizeUrl(url, request as IrohaConnectRequest, signal);

      case 'iroha(accounts)':
        return this.irohaAccountsAuthorized(url, request as IrohaConnectRequest | null);

      case 'iroha(disconnect)':
        return this.irohaDisconnect(url);

      case 'iroha(events.subscribe)':
        return this.irohaSubscribeAccounts(url, request as IrohaConnectRequest | null, id, port);

      // TON Connect
      case 'ton(connect)': {
        const { protocolVersion, request: connectRequest } = (request ?? {}) as RequestTonConnectConnect;

        return this.state.tonConnectService.connect(url, protocolVersion, connectRequest, signal);
      }

      case 'ton(restoreConnection)':
        return this.state.tonConnectService.restoreConnection(url);

      case 'ton(send)':
        return this.state.tonConnectService.send(url, request, signal);

      case 'ton(disconnect)':
        return this.state.tonConnectService.disconnectPage(url);

      case 'ton(events.subscribe)':
        return this.tonConnectSubscribeEvents(url, request as RequestTonConnectEvents | null, id, port);

      default:
        throw new SiteError(`Unable to handle message of type ${type}`);
    }
  }
}
