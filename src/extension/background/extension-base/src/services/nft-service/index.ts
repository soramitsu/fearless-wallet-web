import { type UntilShown } from '@extension-base/utils/onceShown';
import { Subject } from 'rxjs';
import { type EvmSendConfirmation, evmPreviousSendResponse, signAndSendEvmTransaction } from '@extension-base/api/evm/transfer';
import { EvmPreviousSendError } from '@extension-base/api/evm/inDoubtSends';
import { captureWalletResetGuard, WalletResetContextChanged } from '@extension-base/api/walletResetGuard';
import AlchemyNftController from '@extension-base/services/nft-service/handlers/AlchemyNftSdk';
import {
  NFT_FILTERS,
  SUPPORTED_NFT_NETWORKS,
  type NftFilter,
} from '@extension-base/services/nft-service/consts';
import { storage } from '@extension-base/stores/Storage';
import { formatUnits, isAddress, parseEther, ZeroAddress } from 'ethers';
import {
  BasicTxErrorCode,
  type EvmProvider,
  type Port,
  type RequestNftTransfer,
  type ResponseNftTransfer,
} from '@extension-base/background/types/types';
import type {
  AvailableNftPayload,
  ChainNftState,
  CheckNftResponse,
  NftSettings,
  NftState,
  NftTx,
  RequestSettingsChangePayload,
} from '@extension-base/services/nft-service/types';
import type State from '@extension-base/background/handlers/State';
import { publicEvmTransferError } from '@/helpers/transferErrors';
import { FPNumber } from '@/sora/number';
import { withTimeout } from '@/util/endpointFailover';
import { getBalanceItem } from '@/extension/background/extension-base/src/background/handlers/utils';
import { isNftNetworkScannable, markNftStateStale, stampNftState } from '@/portfolio/nftDiscovery';

const NFT_ESTIMATE_TIMEOUT_MS = 30_000;
const NFT_RECEIPT_TIMEOUT_MS = 45_000;
const DEFAULT_FILTERS: NftSettings = { spam: true, airdrop: false };

function failedSend(message: string): ResponseNftTransfer {
  const code = message === 'insufficientFunds' ? BasicTxErrorCode.BALANCE_TO_LOW : BasicTxErrorCode.INVALID_PARAM;
  return { status: false, errors: [{ message, code }] };
}

function filterSpam(holdings: NftState, settings: NftSettings): NftState {
  if (!settings.spam) return holdings;
  return Object.fromEntries(Object.entries(holdings).filter(([, collection]) => !collection.isSpam));
}

export class NftService {
  private refreshTime = 10000;
  private settingsReady?: Promise<void>;
  private settingsWrites = Promise.resolve();
  private pendingSends = new Map<string, Promise<ResponseNftTransfer>>();
  private refreshes = new Map<string, Map<string, Promise<void>>>();
  private sdks: Record<string, AlchemyNftController> = {};
  public nftMap: Record<string, ChainNftState> = {};
  public nftSubject = new Subject<ChainNftState>();

  hideSettings: Record<string, NftSettings> = {};

  constructor(private state: State) {
    Object.entries(SUPPORTED_NFT_NETWORKS).forEach(([chainId, network]) => {
      this.sdks[network] = new AlchemyNftController(network, chainId, this, this.state);
    });

    void this.loadSettings().catch(() => console.info('Unable to load NFT settings'));
  }

  private async readSettings() {
    const { nftSettings } = await storage.get(['nftSettings']);
    this.hideSettings = { ...nftSettings };
  }

  private loadSettings() {
    // A transient storage failure must not turn into a successful write over an empty map.
    this.settingsReady ??= this.readSettings().catch((error) => {
      this.settingsReady = undefined;
      throw error;
    });
    return this.settingsReady;
  }

  private settingsKey(address: string) {
    const owner = address.toLowerCase();
    return Object.keys(this.hideSettings).find((key) => key.toLowerCase() === owner) ?? address;
  }

  private filtersFor(address: string): NftSettings {
    const settings = this.hideSettings[this.settingsKey(address)];
    return {
      spam: typeof settings?.spam === 'boolean' ? settings.spam : DEFAULT_FILTERS.spam,
      airdrop: typeof settings?.airdrop === 'boolean' ? settings.airdrop : DEFAULT_FILTERS.airdrop,
    };
  }

  async getSettings(address: string): Promise<NftSettings> {
    await this.settingsWrites;
    await this.loadSettings();
    return this.filtersFor(address);
  }

  async fetchNfts(address?: string) {
    if (address) await this.getNftForActiveNetworks(address);
  }

  excludeFilters(address: string) {
    const filters: NftFilter[] = [];
    const settings = this.filtersFor(address);
    if (settings.spam) filters.push(NFT_FILTERS.SPAM);
    if (settings.airdrop) filters.push(NFT_FILTERS.AIRDROPS);
    return filters;
  }

  availableNftsForContract({ network, contract, address, pageKey }: AvailableNftPayload) {
    const net = this.state.networkService.getNetworkJson(network);
    const key = SUPPORTED_NFT_NETWORKS[+net.chainId];

    if (!this.sdks[key])
      return {
        nfts: [],
        pageKey: undefined,
      };

    return this.sdks[key].getCollectionPage(contract, address, pageKey);
  }

  // The same owner can be linked to multiple wallets. Removing the last link
  // invalidates this map, including work waiting for storage or a receipt.
  private requestsFor(owner: string) {
    let requests = this.refreshes.get(owner);
    if (!requests) {
      requests = new Map();
      this.refreshes.set(owner, requests);
    }
    return requests;
  }

  async getNftForActiveNetworks(address: string, force = false) {
    if (!address) return;
    const owner = address.toLowerCase();
    const requests = this.requestsFor(owner);
    const activeChainIds = new Set(
      Object.values(this.state.networkService.networkMap)
        .filter(({ active }) => active)
        .map(({ chainId }) => String(chainId))
    );

    await Promise.all(Object.values(this.sdks).map((sdk) => {
      const { chainId } = sdk;
      if (!isNftNetworkScannable(chainId, activeChainIds)) return;
      if (!force) {
        const pending = requests.get(chainId);
        if (pending) return pending;
        const lastFetch = sdk.timespan[owner];
        if (lastFetch !== undefined && lastFetch + this.refreshTime >= Date.now()) return;
      }

      const isCurrent = () => requests.get(chainId) === request;
      const request = this.loadSettings().then(async () => {
        if (!isCurrent()) return;
        const holdings = await sdk.fetchNftsForWallet(address);
        if (!isCurrent()) return;

        const now = Date.now();
        const filtered = filterSpam(holdings, this.filtersFor(owner));
        const chains = this.nftMap[owner] ??= {};
        chains[chainId] = stampNftState(filtered, now);
        sdk.timespan[owner] = now;
        if (this.state.currentAccount?.ethereumAddress?.toLowerCase() === owner) this.publishNfts();
      }).catch(() => {
        if (!isCurrent()) return;
        delete sdk.timespan[owner];
        const previous = this.nftMap[owner]?.[chainId];
        if (previous) {
          this.nftMap[owner][chainId] = markNftStateStale(previous);
          if (this.state.currentAccount?.ethereumAddress?.toLowerCase() === owner) this.publishNfts();
        }
        console.info('NFTs could not be read');
      }).finally(() => {
        if (isCurrent()) requests.delete(chainId);
      });

      requests.set(chainId, request);
      return request;
    }));
  }

  changeSettings({ address, settings }: RequestSettingsChangePayload): Promise<void> {
    const owner = address.toLowerCase();
    if (!owner) return Promise.reject(new Error('Missing NFT settings owner'));
    const next = { spam: settings.spam, airdrop: settings.airdrop };
    const requests = this.requestsFor(owner);
    const write = this.settingsWrites.then(async () => {
      await this.loadSettings();
      const current = this.filtersFor(address);
      if (next.spam === current.spam && next.airdrop === current.airdrop) return;
      const nftSettings = { ...this.hideSettings, [this.settingsKey(address)]: next };
      await storage.set({ nftSettings });
      this.hideSettings = nftSettings;
      if (this.refreshes.get(owner) !== requests) return;

      // Old pages and in-flight results were fetched with a different query.
      requests.clear();
      for (const sdk of Object.values(this.sdks)) delete sdk.timespan[owner];
      // Only the provider can identify airdrops. Otherwise keep eligible
      // holdings visible as stale until each chain's new scan succeeds.
      if (next.airdrop && !current.airdrop) {
        delete this.nftMap[owner];
      } else {
        const chains = this.nftMap[owner];
        if (chains) {
          for (const [chainId, holdings] of Object.entries(chains)) {
            chains[chainId] = markNftStateStale(filterSpam(holdings, next));
          }
        }
      }
      if (this.state.currentAccount?.ethereumAddress?.toLowerCase() === owner) this.publishNfts();
      void this.getNftForActiveNetworks(address, true);
    });
    // Return the actual write to the popup, and keep the queue usable after a failure.
    this.settingsWrites = write.catch(() => undefined);
    return write;
  }

  /** `shown` settles once the page has shown the outcome. Until then the send's record stays, to be reported later. */
  sendNft(request: RequestNftTransfer, shown?: UntilShown): Promise<ResponseNftTransfer> {
    const tx = { ...request };
    if (!isAddress(tx.from) || !isAddress(tx.contract)) return Promise.resolve(failedSend('estimationFailed'));
    if (!isAddress(tx.to)) return Promise.resolve(failedSend('incorrectRecipient'));
    // Reopening an identical pending transfer must not send another ERC1155 unit.
    const key = JSON.stringify([
      tx.walletAddress, tx.chainId, tx.network, tx.type, tx.tokenId, tx.approvedMaxFee,
      tx.from.toLowerCase(), tx.to.toLowerCase(), tx.contract.toLowerCase(),
    ]);
    const pending = this.pendingSends.get(key);
    if (pending) return pending;
    const sending = this.submitNft(tx, shown).finally(() => this.pendingSends.delete(key));
    this.pendingSends.set(key, sending);
    return sending;
  }

  private async submitNft(tx: RequestNftTransfer, shown?: UntilShown): Promise<ResponseNftTransfer> {
    const { approvedMaxFee, walletAddress, chainId, from, network, contract } = tx;
    if (typeof approvedMaxFee !== 'string' || !/^\d+(?:\.\d{1,18})?$/.test(approvedMaxFee))
      return failedSend('transfer_fee_approval_required');

    const account = this.state.currentAccount;
    if (!walletAddress || account?.address !== walletAddress ||
      account.ethereumAddress?.toLowerCase() !== from.toLowerCase() || account.isMobile)
      return failedSend('wallet_changed');

    if (!network) return failedSend('estimationFailed');
    const api = this.state.getEvmApi(network)?.api;
    if (!api || !chainId || String(this.state.networkService.getNetworkJson(network)?.chainId) !== chainId)
      return failedSend('estimationFailed');

    const keyring = this.state.keyringService;
    const revision = keyring.currentAccountRevision;
    const owner = from.toLowerCase();
    const requests = this.requestsFor(owner);
    const unlockFailed = new Error('unlock_failed');
    let hash: string;
    let accepted: boolean;
    let landed: true | undefined;
    let confirmation: EvmSendConfirmation | undefined;
    try {
      const assertUnlocked = captureWalletResetGuard(this.state);
      const finalGuard = () => {
        assertUnlocked();
        if (this.state.currentAccount !== account || account.address !== walletAddress ||
          account.ethereumAddress?.toLowerCase() !== owner || keyring.currentAccountRevision !== revision ||
          this.refreshes.get(owner) !== requests ||
          (this.state.getEvmApi(network)?.api !== api || String(this.state.networkService.getNetworkJson(network)?.chainId) !== chainId))
          throw new WalletResetContextChanged();
      };

      // A timed-out simulation may still finish, but it must never resume signing.
      const estimate = await withTimeout(this.checkSend(tx), NFT_ESTIMATE_TIMEOUT_MS, () => new Error('transfer_fee_unavailable'));
      if (estimate.error) return failedSend(estimate.error);
      if (parseEther(estimate.fee) > parseEther(approvedMaxFee)) return failedSend('transfer_fee_changed');

      finalGuard();
      const acquireKey = () => {
        finalGuard();
        if (!keyring.unlockPair(from)) throw unlockFailed;
        finalGuard();
        return keyring.accountExportPrivateKey({ address: from }).privateKey;
      };
      // Sign the calldata we simulated. The shared EVM path checks the fully populated fee again, and keeps the send
      // in doubt until its receipt is read, so that a retry cannot send another unit while this one can be included.
      ({ transactionHash: hash, accepted, landed, confirmation } = await signAndSendEvmTransaction({
        api, networkKey: network, acquireKey, approvedMaxFee, finalGuard,
        tx: { from, to: contract, data: estimate.data, value: 0n, chainId: BigInt(chainId) },
        confirm: (sent) => this.confirmNft(api, sent),
        report: () => shown,
      }));
    } catch (error) {
      if (error === unlockFailed) return failedSend('unlock_failed');
      if (WalletResetContextChanged.is(error)) return failedSend('wallet_changed');
      // Nothing was signed, because of the account's earlier send on this chain.
      if (EvmPreviousSendError.is(error)) return evmPreviousSendResponse(error);
      return failedSend(publicEvmTransferError(error));
    }

    // A broadcast hash is not proof that the contract call succeeded.
    const unknown: ResponseNftTransfer = {
      status: false, outcome: 'unknown', transactionHash: hash, errors: [{ message: 'evm_broadcast_ambiguous' }],
    };
    if (!accepted || (!landed && confirmation !== 'success' && confirmation !== 'failed')) return unknown;
    if (confirmation === 'failed') return { status: false, hash, errors: [] };

    if (this.refreshes.get(owner) === requests) void this.getNftForActiveNetworks(from, true);
    return { status: true, hash, errors: [] };
  }

  /** Whether the network included the transaction and the call succeeded, within the receipt timeout. */
  private async confirmNft(api: EvmProvider, hash: string): Promise<EvmSendConfirmation> {
    try {
      const receipt = await withTimeout(
        api.waitForTransaction(hash, 1, NFT_RECEIPT_TIMEOUT_MS), NFT_RECEIPT_TIMEOUT_MS,
        () => new Error('nft_receipt_timeout')
      );
      if (receipt?.hash?.toLowerCase() !== hash) return 'unknown';
      if (receipt.status === 0) return 'failed';
      return receipt.status === 1 ? 'success' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async checkSend({ from, to, tokenId, network, contract: contractAddress, type }: NftTx): Promise<CheckNftResponse> {
    const unavailable: CheckNftResponse = { error: 'estimationFailed', fee: '', data: '0x' };
    if (!isAddress(to) || to === ZeroAddress || (isAddress(from) && from.toLowerCase() === to.toLowerCase()))
      return { error: 'incorrectRecipient', fee: '', data: '0x' };
    if (!['ERC721', 'ERC1155'].includes(type) || !isAddress(from) || !isAddress(contractAddress)) return unavailable;

    try {
      const api = this.state.getEvmApi(network)?.api;
      if (!api) return unavailable;
      const networkJson = this.state.networkService.getNetworkJson(network);
      const utilityAsset = networkJson.assets.find((asset) => asset.isUtility);
      if (!utilityAsset) return unavailable;
      const selected = this.state.currentAccount;
      const account = selected?.ethereumAddress?.toLowerCase() === from.toLowerCase()
        ? selected.address
        : this.state.keyringService.getSubstrateAddress(from);
      // Look the utility asset's own row up by its id: another asset's row on the network may come first.
      const tokenBalance = this.state.balanceService.getAccountBalance(account).find((item) =>
        item.symbol === utilityAsset.symbol && getBalanceItem(item.balances, network, utilityAsset.id) !== undefined
      );
      const balance = tokenBalance && getBalanceItem(tokenBalance.balances, network, utilityAsset.id);
      if (!balance) return { error: 'insufficientFunds', fee: '', data: '0x' };

      const contract = await this.state.evmContractService.getContract(contractAddress, api, type as 'ERC721' | 'ERC1155');
      const data = type === 'ERC721'
        ? contract.interface.encodeFunctionData('safeTransferFrom(address,address,uint256)', [from, to, tokenId])
        : contract.interface.encodeFunctionData('safeTransferFrom(address,address,uint256,uint256,bytes)', [from, to, tokenId, 1, '0x']);
      const { maxFeePerGas, gasPrice } = await api.getFeeData();
      const price = maxFeePerGas ?? gasPrice;
      if (price === null || price < 0n) return unavailable;
      const gasLimit = await api.estimateGas({ from, to: contractAddress, data, value: 0n,
        ...(maxFeePerGas !== null ? { maxFeePerGas } : { gasPrice }) });
      if (gasLimit <= 0n) return unavailable;
      const fee = formatUnits(price * gasLimit);
      const spendable = new FPNumber(balance.transferable ?? 0);
      if (!spendable.isFinity() || spendable.isLessThan(new FPNumber(fee)))
        return { error: 'insufficientFunds', data, fee };
      return { data, fee };
    } catch {
      return unavailable;
    }
  }

  private currentNfts(): ChainNftState {
    const owner = this.state.currentAccount?.ethereumAddress?.toLowerCase();
    return owner ? this.nftMap[owner] ?? {} : {};
  }

  publishNfts() {
    this.nftSubject.next(this.currentNfts());
  }

  nftSubscribe(id: string, port?: Port): ChainNftState {
    const cb = this.state.subscriptionService.createSubscription<'pri(nft.subscribe)'>(id, port);

    const nftSubscription = this.nftSubject.subscribe({
      next: (rs) => cb(rs),
    });

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => nftSubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));

    return this.currentNfts();
  }

  deleteSavedNfts(address: string) {
    const owner = (isAddress(address) ? address : this.state.keyringService.getEthereumAddress(address)).toLowerCase();
    if (!owner) return;
    this.refreshes.get(owner)?.clear();
    this.refreshes.delete(owner);
    for (const sdk of Object.values(this.sdks)) delete sdk.timespan[owner];
    delete this.nftMap[owner];
  }
}
