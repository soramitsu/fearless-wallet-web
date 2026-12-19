import {
  BasicTxErrorCode,
  TransferErrorCode,
  type BasicTxResponse,
  type Port,
} from '@extension-base/background/types/types';
import { type u128 } from '@polkadot/types';
import { BehaviorSubject, firstValueFrom, from, type Observable, of, skip, switchMap, timeout } from 'rxjs';
import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import type {
  GetShareOfPoolRequest,
  PoolPosition,
  RequestAddLiquidity,
  PoolsParamsResponse,
  MakePoolsRequest,
  RequestRemoveLiquidity,
  PoolsParamsRequest,
  DefaultPoolsParams,
  DefaultParams,
  DemeterMutationRequest,
  DemeterOperation,
  DemeterPoolAsset,
  DemeterPoolsResponse,
} from './types';
import type State from '@extension-base/background/handlers/State';
import type { NetworkName } from '@/interfaces';
import type { AccountAsset, Asset } from '@/sora/types';
import { soraSubmissionUnknownResponse } from '@/sora/submission';
import { type AccountLockedPool } from '@/sora/types';
import {
  type DemeterAccountPool,
  type DemeterPool,
  type DemeterRewardToken,
} from '@/sora/types';
import { type AccountLiquidity } from '@/sora/types';
import { api as apiSora, type CodecString, FPNumber, Operation } from '@/sora';
import { poolMarkerForAmount, poolMarkerForPercent, poolWithdrawal, poolWithdrawalMinimum } from '@/sora/pools';
import { getSoraAsset } from '@/extension/background/extension-base/src/api/substrate/sora';
import { isSameString } from '@/helpers';
import { SORA_NETWORK_NAME } from '@/consts/sora';
import { XOR } from '@/sora/runtime';
import {
  isCapturedSoraPairStillSelected,
  isLocallySignableSelectedSoraPair,
  sameSoraAddress,
  type SoraPairBinding,
} from '@/defi/soraAccountBinding';
import { validDemeterAmount, validDepositFee } from '@/defi/demeterAmounts';
import { withTimeout } from '@/util/endpointFailover';
import { createAssetKey } from '@/portfolio/assetIdentity';
import { IS_EXTENSION } from '@/consts/global';
import { assertWalletAllowsRecoveryAction, isRecoveryDemeterAction } from '@/util/walletRecoveryActions';

const toReserve = (value: u128, precision: number): string =>
  FPNumber.fromCodecValue(value.toString(), precision).toString();
const toKey = (address: { code: { toString(): string } }) => address.code.toString();
type SubscriptionLike = { closed?: boolean; unsubscribe(): void };
// Bound reads only. A timeout after submission would leave the outcome uncertain.
const READ_TIMEOUT = 10_000;
const boundedRead = <T>(read: Promise<T>) => withTimeout(read, READ_TIMEOUT, () => new Error('SORA read timed out'));
const firstPoolValue = <T>(stream: Observable<T>) => firstValueFrom(stream.pipe(timeout({ first: READ_TIMEOUT })));
const readCatalog = <T>(sources: Promise<Observable<T[]>>) =>
  firstPoolValue(from(sources).pipe(switchMap(stream => stream ?? of([]))));
type DemeterPoolLiquidity = { poolReserve: string; totalSupply: string };
type SoraSigningContext = {
  pair: SoraPairBinding;
  selectedAddress: string;
  assertWalletCurrent?: () => void;
};
type PreparedLiquidityMutation = {
  signingContext: SoraSigningContext;
  asset1: AccountAsset;
  asset2: AccountAsset;
  xorAsset: AccountAsset;
  fee: FPNumber;
  reserves: [CodecString, CodecString];
  totalSupply: CodecString;
  poolBalance: CodecString;
};
type LiquidityPreparation =
  | { ok: true; value: PreparedLiquidityMutation }
  | { ok: false; response: BasicTxResponse };

const getSvgUrl = (assetName: string): string =>
  `https://raw.githubusercontent.com/soramitsu/fearless-wallet-web/master/remote-config/production/icons/tokens/coloured/${assetName.toUpperCase()}.svg`;

const formatSoraAddress = (address: string): string => apiSora.formatAddress(address);

interface LiquidityInfo {
  supply: string;
  balance: string;
  asset1: Asset;
  asset2: Asset;
  amount1: string;
  amount2: string;
  reserveA: string;
  reserveB: string;
  firstBalance: {
    value: string;
    valueFP: FPNumber;
  };
  secondBalance: {
    value: string;
    valueFP: FPNumber;
  };
}

export class PoolsService {
  private readonly accountLiquiditySubject: BehaviorSubject<AccountLiquidity[]> = new BehaviorSubject<
    AccountLiquidity[]
  >([]);

  private liquidityReady = false;
  private liquiditySource?: { api: typeof apiSora.api; address?: string };
  userPoolsSubscription: SubscriptionLike | null = null;
  liquidityUpdatedSubscription: SubscriptionLike | null = null;
  demeterFarmingSubscription: SubscriptionLike | null = null;
  ceresLiquidityLockerSubscription: SubscriptionLike | null = null;

  accountLiquidity: AccountLiquidity[] = [];
  private demeterReadRevision = 0;
  demeterAccountPools: DemeterAccountPool[] = [];
  ceresLockedPools: AccountLockedPool[] = [];

  constructor(private state: State) {}

  private assertRecoveryAction(recoveryAction: boolean, address?: string): void {
    if (IS_EXTENSION) assertWalletAllowsRecoveryAction(
      this.state.keyringService.getAllAccounts(), address ?? this.state.getAccountAddress(), recoveryAction
    );
  }

  private getSoraPair(): SoraPairBinding | undefined {
    return (apiSora as unknown as { account?: { pair?: SoraPairBinding } }).account?.pair;
  }

  private captureSoraSigningContext(): SoraSigningContext | null {
    const selectedAddress = (() => {
      try {
        return this.state.getAccountAddress();
      } catch {
        return '';
      }
    })();
    const pair = this.getSoraPair();

    if (!pair || !isLocallySignableSelectedSoraPair(pair, selectedAddress, formatSoraAddress)) return null;

    return { pair, selectedAddress };
  }

  private bindReviewedWallet(context: SoraSigningContext, walletAddress: string): boolean {
    if (walletAddress !== context.selectedAddress) return false;
    try {
      const revision = this.state.keyringService.currentAccountRevision;
      const api = apiSora.api;
      const registry = api?.registry;
      const assertCurrent = captureWalletResetGuard(this.state);
      context.assertWalletCurrent = () => {
        assertCurrent();
        if (revision !== this.state.keyringService.currentAccountRevision || api !== apiSora.api || registry !== api?.registry)
          throw new Error('Wallet or SORA connection changed');
      };
      return true;
    } catch {
      return false;
    }
  }

  private isSigningContextCurrent(context: SoraSigningContext): boolean {
    const selectedAddress = (() => {
      try {
        return this.state.getAccountAddress();
      } catch {
        return '';
      }
    })();

    try {
      context.assertWalletCurrent?.();
    } catch {
      return false;
    }
    return selectedAddress === context.selectedAddress && isCapturedSoraPairStillSelected(context.pair, this.getSoraPair(), selectedAddress, formatSoraAddress);
  }

  public getLiquiditySigningCapability(): { available: boolean; reason?: string; address?: string } {
    const context = this.captureSoraSigningContext();

    if (!context) {
      return { available: false, reason: 'A locally signable SORA account is required.' };
    }

    return { available: true, address: context.selectedAddress };
  }

  private async isSoraRuntimeReady(networkName: string = SORA_NETWORK_NAME): Promise<boolean> {
    if (!isSameString(networkName, SORA_NETWORK_NAME)) return false;

    try {
      const network = this.state.networkService.networkValues.find(({ name }) => isSameString(name, SORA_NETWORK_NAME));
      const apiProps = this.state.getSubstrateApiMap[SORA_NETWORK_NAME];

      return Boolean(
        network?.active &&
          !network.disabled &&
          (await boundedRead(Promise.resolve(apiProps?.api?.isReady))) &&
          apiSora.connected
      );
    } catch {
      return false;
    }
  }

  private async refreshSoraFee(operation: Operation): Promise<FPNumber | null> {
    try {
      await boundedRead(apiSora.calcStaticNetworkFees());
      const rawFee = apiSora.NetworkFee[operation];
      const fee = FPNumber.fromCodecValue(rawFee);

      if (!fee.isFinity() || !fee.isGreaterThan(FPNumber.ZERO)) return null;
      this.state.soraFees.next({ ...this.state.soraFees.value, [operation]: fee.toString() });

      return fee;
    } catch {
      return null;
    }
  }

  public async getPoolsParams(params: PoolsParamsRequest): Promise<PoolsParamsResponse> {
    const { networks, requirePositions } = params;
    const api = apiSora.api;
    const owner = apiSora.account?.pair?.address;
    if (requirePositions && (!apiSora.connected || !apiSora.dex.baseAssetsIds.length)) {
      throw new Error('Pool positions unavailable');
    }
    if (this.userPoolsSubscription?.closed || (this.liquiditySource &&
      (this.liquiditySource.api !== api || this.liquiditySource.address !== owner))) {
      this.unsubscribePools();
    }
    if (this.userPoolsSubscription === null) {
      this.userPoolsSubscription = apiSora.poolXyk.getUserPoolsSubscription();
      this.liquiditySource = { api, address: owner };

      this.liquidityUpdatedSubscription = apiSora.poolXyk.updated.subscribe(() => {
        this.liquidityReady = true;
        this.accountLiquidity = apiSora.poolXyk.accountLiquidity;
        this.accountLiquiditySubject.next(this.accountLiquidity);

        console.info('accountLiquidity subscription: ', this.accountLiquidity);
      });
    }

    if (this.demeterFarmingSubscription === null) {
      this.demeterFarmingSubscription = apiSora.demeterFarming.getAccountPoolsObservable().subscribe((accountPools) => {
        this.demeterAccountPools = accountPools;

        console.info('demeterAccountPools subscription: ', this.demeterAccountPools);
      });
    }

    if (this.ceresLiquidityLockerSubscription === null) {
      this.ceresLiquidityLockerSubscription = apiSora.ceresLiquidityLocker
        .getLockerDataObservable()
        .subscribe((data) => {
          this.ceresLockedPools = data;

          console.info('ceresLockedPools subscription: ', this.ceresLockedPools);
        });
    }

    const subscription = this.userPoolsSubscription;
    const assertCurrent = (address: string) => {
      if (subscription !== this.userPoolsSubscription || subscription.closed ||
          api !== apiSora.api || owner !== apiSora.account?.pair?.address ||
          !apiSora.connected || !sameSoraAddress(apiSora.address, address, formatSoraAddress)) {
        throw new Error('Pool positions unavailable');
      }
    };
    const promises: Promise<DefaultPoolsParams[]>[] = networks.map(async (network) => {
      const apiProps = this.state.getSubstrateApiMap[network.toLowerCase()];
      const isReady = await apiProps?.api?.isReady;

      if (!isReady && requirePositions) throw new Error('Pool positions unavailable');
      if (!isReady) return [];

      const address = this.state.getCurrentAddress(network);
      if (requirePositions) {
        assertCurrent(address);
        // The initial BehaviorSubject value is only a placeholder. Wait for the
        // account query to finish before treating an empty list as authoritative.
        if (!this.liquidityReady) await firstPoolValue(this.accountLiquiditySubject.pipe(skip(1)));
        assertCurrent(address);
      }
      const allReserves = await this.getAllReserves(network, address, requirePositions);
      if (requirePositions) assertCurrent(this.state.getCurrentAddress(network));
      return allReserves;
    });

    return (await Promise.all(promises)).flat();
  }

  public async accountLiquiditySubscribe(id: string, port?: Port): Promise<boolean> {
    const cb = this.state.subscriptionService.createSubscription<'pri(pools.accountLiquidity)'>(id, port);

    const accountLiquiditySubscription = this.accountLiquiditySubject.subscribe((accountLiquidity) =>
      cb(accountLiquidity)
    );

    this.state.subscriptionService.setUnsubscriptionHandle(id, () => accountLiquiditySubscription.unsubscribe(), port);

    port?.onDisconnect.addListener(() => this.state.subscriptionService.cancelSubscription(id, port));

    return true;
  }

  public unsubscribePools(): void {
    this.userPoolsSubscription?.unsubscribe();
    this.liquidityUpdatedSubscription?.unsubscribe();
    this.demeterFarmingSubscription?.unsubscribe();
    this.ceresLiquidityLockerSubscription?.unsubscribe();

    this.userPoolsSubscription = null;
    this.liquidityReady = false;
    this.liquiditySource = undefined;
    this.liquidityUpdatedSubscription = null;
    this.demeterFarmingSubscription = null;
    this.ceresLiquidityLockerSubscription = null;
    this.accountLiquidity = [];
    this.demeterAccountPools = [];
    this.ceresLockedPools = [];
    this.accountLiquiditySubject.next([]);
  }

  public async getDemeterPools(): Promise<DemeterPoolsResponse> {
    const fees = this.getDemeterFees();
    const signing = this.getDemeterSigningCapability();
    // Release policy, not the runtime: the page stays browse-only and says so
    // instead of letting a deposit, withdrawal or claim fail at submit.
    const actionsPaused = !this.state.actionCapabilityService?.isActionEnabled('demeter');
    const module = apiSora.demeterFarming;

    if (typeof module?.getPoolsObservable !== 'function') {
      return {
        available: false,
        reason: 'Demeter farming is not available in the connected SORA runtime.',
        canSign: signing.available,
        signReason: signing.reason,
        actionsPaused,
        fees,
        pools: [],
      };
    }

    try {
      const address = this.state.getAccountAddress();
      const revision = this.state.keyringService?.currentAccountRevision;
      const pair = this.getSoraPair();
      const api = apiSora.api;
      const readRevision = ++this.demeterReadRevision;
      const previousPositions = this.demeterAccountPools;
      // An external pair can read its own positions even though it cannot sign here.
      if (address && pair?.address && !sameSoraAddress(pair.address, address, formatSoraAddress))
        throw new Error('The selected SORA account changed');

      const [pools, tokens, accountPools, refreshedFees] = await Promise.all([
        readCatalog(module.getPoolsObservable()),
        this.readDemeterRewardTokens(),
        address && pair?.address ? this.getAuthoritativeDemeterPositions() : Promise.resolve([]),
        !actionsPaused && signing.available && Object.values(fees).some(fee => !validDemeterAmount(fee, 18))
          ? this.refreshDemeterFees() : undefined,
      ]);

      const tokenByAsset = new Map(tokens.map((token) => [token.assetId, token]));
      const positionsByPool = new Map(
        accountPools.map((pool) => [this.getDemeterPoolKey(pool), pool])
      );
      const visiblePools = pools.filter(
        (pool) => pool.isFarm && (!pool.isRemoved || positionsByPool.has(this.getDemeterPoolKey(pool)))
      );
      const result = (await Promise.all(
        visiblePools.map(async (pool) =>
          this.serializeDemeterPool(
            pool,
            tokenByAsset.get(pool.rewardAsset),
            positionsByPool.get(this.getDemeterPoolKey(pool)),
            await this.getDemeterPoolLiquidity(pool)
          )
        )
      ))
        .filter((pool): pool is NonNullable<typeof pool> => Boolean(pool))
        .sort((left, right) => {
          const positionDiff = Number(right.pooledTokens !== '0') - Number(left.pooledTokens !== '0');
          return positionDiff || left.poolAsset.symbol.localeCompare(right.poolAsset.symbol) || left.key.localeCompare(right.key);
        });

      if (address !== this.state.getAccountAddress() || revision !== this.state.keyringService?.currentAccountRevision ||
          pair !== this.getSoraPair() || api !== apiSora.api) {
        throw new Error('SORA account or connection changed during the catalog read');
      }
      // A slow catalog must never overwrite a newer live update or repopulate a cleared cache.
      if (address && pair?.address && readRevision === this.demeterReadRevision && previousPositions === this.demeterAccountPools)
        this.demeterAccountPools = accountPools;

      const currentSigning = this.getDemeterSigningCapability();
      return {
        available: true,
        canSign: currentSigning.available,
        signReason: currentSigning.reason,
        actionsPaused: !this.state.actionCapabilityService?.isActionEnabled('demeter'),
        fees: refreshedFees ?? this.getDemeterFees(),
        pools: result,
      };
    } catch (error) {
      console.warn('Unable to load Demeter farming catalog', error);

      return {
        available: false,
        reason: 'The Demeter catalog is temporarily unavailable. Existing positions are preserved on-chain.',
        canSign: signing.available,
        signReason: signing.reason,
        actionsPaused,
        fees,
        pools: [],
      };
    }
  }

  public async mutateDemeter(request: DemeterMutationRequest): Promise<BasicTxResponse> {
    this.assertRecoveryAction(isRecoveryDemeterAction(request.operation));
    if (!this.state.actionCapabilityService?.isActionEnabled('demeter')) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Demeter actions are temporarily unavailable.' }],
      };
    }
    if (!this.state.soraDisclaimerService?.isAccepted()) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Accept the Polkaswap risk disclaimer first.' }],
      };
    }

    const signingContext = this.captureSoraSigningContext();

    if (!signingContext) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'A locally signable SORA account is required.' }],
      };
    }
    if (!this.bindReviewedWallet(signingContext, request.walletAddress)) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Unlock the selected wallet and review the action again.' }],
      };
    }
    if (!(await this.isSoraRuntimeReady())) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'The SORA runtime is unavailable.' }],
      };
    }
    if (!(['deposit', 'withdraw', 'claim'] as const).includes(request.operation)) {
      return {
        status: false,
        errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'Unsupported Demeter action.' }],
      };
    }
    try {
      const operation = {
        deposit: request.pool.isFarm ? Operation.DemeterFarmingDepositLiquidity : Operation.DemeterFarmingStakeToken,
        withdraw: request.pool.isFarm ? Operation.DemeterFarmingWithdrawLiquidity : Operation.DemeterFarmingUnstakeToken,
        claim: Operation.DemeterFarmingGetRewards,
      }[request.operation];
      const fee = await this.refreshSoraFee(operation);

      if (!fee || fee.toString() !== request.expectedFee) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'The SORA network fee changed. Review and confirm again.' }],
        };
      }
      const pool = await this.getAuthoritativeDemeterPool(request);
      if (!pool) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'The selected Demeter pool is not available.' }],
        };
      }
      if (request.operation === 'deposit' && pool.isRemoved) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'This Demeter pool is closed for deposits.' }],
        };
      }
      if (request.operation === 'deposit' && (
        !validDepositFee(pool.depositFee) || request.expectedDepositFee !== pool.depositFee
      )) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'The pool deposit fee changed. Review the action again.' }],
        };
      }

      const baseAsset = this.getDemeterAsset(request.pool.baseAssetId);
      const poolAsset = this.getDemeterAsset(request.pool.poolAssetId);
      const rewardAsset = this.getDemeterAsset(request.pool.rewardAssetId);
      const precision = request.pool.isFarm ? 18 : poolAsset.decimals;
      if (request.operation !== 'claim' && !validDemeterAmount(request.amount, precision)) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'Enter an amount that fits the asset precision and range.' }],
        };
      }
      const amount = request.operation === 'claim' ? undefined : new FPNumber(request.amount!, precision);
      const positions = request.operation === 'deposit' ? [] : await this.getAuthoritativeDemeterPositions();
      const position = positions.find((item) => this.getDemeterPoolKey(item) === request.pool.key);

      if (request.operation === 'withdraw') {
        if (!position || !position.pooledTokens.gt(0)) {
          return {
            status: false,
            errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'There is no position to withdraw.' }],
          };
        }
        if (position.pooledTokens.precision !== precision) {
          return {
            status: false,
            errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'The staking asset precision changed. Refresh the position.' }],
          };
        }
        if (amount!.isGreaterThan(position.pooledTokens)) {
          return {
            status: false,
            errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'The amount exceeds the deposited position.' }],
          };
        }
      }
      if (request.operation === 'claim' && (!position || !position.rewards.gt(0))) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'There are no rewards to claim.' }],
        };
      }

      const xorAsset = await boundedRead(apiSora.assets.getAccountAsset(XOR));

      if (!isSameString(xorAsset.address, XOR)) {
        throw new Error('The authoritative XOR balance could not be verified.');
      }
      const xorAvailable = FPNumber.fromCodecValue(xorAsset.balance.transferable, xorAsset.decimals);
      let xorRequired = fee;

      if (request.operation === 'deposit' && amount) {
        if (request.pool.isFarm) {
          const poolBalance = await firstPoolValue(
            apiSora.poolXyk.getAccountPoolBalanceObservable(baseAsset.address, poolAsset.address)
          );
          const available = FPNumber.fromCodecValue(poolBalance ?? '0');

          if (!available.gte(amount)) {
            return {
              status: false,
              errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'The available pool-token balance is insufficient.' }],
            };
          }
        } else {
          const accountAsset = await boundedRead(apiSora.assets.getAccountAsset(poolAsset.address));

          if (!isSameString(accountAsset.address, poolAsset.address) || accountAsset.decimals !== poolAsset.decimals) {
            throw new Error('The selected staking asset could not be verified.');
          }
          const available = FPNumber.fromCodecValue(accountAsset.balance.transferable, accountAsset.decimals);

          if (isSameString(poolAsset.address, XOR)) xorRequired = xorRequired.add(amount);
          else if (!available.gte(amount)) {
            return {
              status: false,
              errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'The selected asset balance is insufficient.' }],
            };
          }
        }
      }

      if (!xorAvailable.gte(xorRequired)) {
        return {
          status: false,
          errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'Add enough XOR to cover the action and current SORA fee.' }],
        };
      }

      const runtimeReady = await this.isSoraRuntimeReady();
      if (
        !runtimeReady ||
        !this.state.actionCapabilityService?.isActionEnabled('demeter') ||
        !this.state.soraDisclaimerService?.isAccepted() ||
        !this.isSigningContextCurrent(signingContext)
      ) {
        return {
          status: false,
          errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'The SORA account or runtime changed. Review the action again.' }],
        };
      }

      if (
        !this.state.keyringService.unlockPair(signingContext.selectedAddress) ||
        !this.state.actionCapabilityService?.isActionEnabled('demeter') ||
        !this.state.soraDisclaimerService?.isAccepted() ||
        !this.isSigningContextCurrent(signingContext)
      ) {
        return {
          status: false,
          errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Unlock the selected SORA account and try again.' }],
        };
      }
      this.assertRecoveryAction(isRecoveryDemeterAction(request.operation), signingContext.selectedAddress);
      apiSora.shouldPairBeLocked = false;

      if (request.operation === 'deposit') {
        if (request.pool.isFarm) {
          await apiSora.demeterFarming.depositLiquidity(request.amount!, poolAsset, rewardAsset, baseAsset);
        } else {
          await apiSora.demeterFarming.stake(poolAsset, rewardAsset, request.amount!, baseAsset);
        }
      } else if (request.operation === 'withdraw') {
        if (request.pool.isFarm) {
          await apiSora.demeterFarming.withdrawLiquidity(request.amount!, poolAsset, rewardAsset, baseAsset);
        } else {
          await apiSora.demeterFarming.unstake(poolAsset, rewardAsset, request.amount!, baseAsset);
        }
      } else {
        await apiSora.demeterFarming.getRewards(
          request.pool.isFarm,
          poolAsset,
          rewardAsset,
          baseAsset,
          position?.rewards.toString()
        );
      }

      return { status: true };
    } catch (error) {
      const unknown = soraSubmissionUnknownResponse(error);
      if (unknown) return unknown;
      return {
        status: false,
        errors: [{ message: `[DEMETER] ${String(error)}`, code: TransferErrorCode.TRANSFER_ERROR }],
      };
    }
  }

  private async getAuthoritativeDemeterPool(request: DemeterMutationRequest): Promise<DemeterPool | undefined> {
    const expectedKey = [
      request.pool.baseAssetId,
      request.pool.poolAssetId,
      request.pool.rewardAssetId,
      request.pool.isFarm ? 'farm' : 'stake',
    ].join(':');

    if (request.pool.key !== expectedKey) return undefined;
    const pools = await readCatalog(apiSora.demeterFarming.getPoolsObservable());
    return pools.find((pool) => this.getDemeterPoolKey(pool) === expectedKey);
  }

  private async readDemeterRewardTokens(): Promise<DemeterRewardToken[]> {
    try {
      return await readCatalog(apiSora.demeterFarming.getTokenInfosObservable());
    } catch {
      // Emission metadata affects APR only. Keep balances and earned rewards visible.
      return [];
    }
  }

  private getAuthoritativeDemeterPositions(): Promise<DemeterAccountPool[]> {
    return firstPoolValue(apiSora.demeterFarming.getAccountPoolsObservable());
  }

  private async refreshDemeterFees(): Promise<Record<DemeterOperation, string> | undefined> {
    try {
      await boundedRead(apiSora.calcStaticNetworkFees());
      const fee = (operation: Operation) => FPNumber.fromCodecValue(apiSora.NetworkFee[operation] ?? '0').toString();
      return {
        deposit: fee(Operation.DemeterFarmingDepositLiquidity),
        withdraw: fee(Operation.DemeterFarmingWithdrawLiquidity),
        claim: fee(Operation.DemeterFarmingGetRewards),
      };
    } catch {
      // Keep the catalog readable even when a network fee cannot be estimated.
      return undefined;
    }
  }

  private getDemeterFees(): Record<DemeterOperation, string> {
    const fees = this.state.soraFees.value as Record<string, string>;

    return {
      deposit: fees[Operation.DemeterFarmingDepositLiquidity] ?? '0',
      withdraw: fees[Operation.DemeterFarmingWithdrawLiquidity] ?? '0',
      claim: fees[Operation.DemeterFarmingGetRewards] ?? '0',
    };
  }

  public getDemeterSigningCapability(): { available: boolean; reason?: string } {
    return this.getLiquiditySigningCapability();
  }

  private serializeDemeterPool(
    pool: DemeterPool,
    token: DemeterRewardToken | undefined,
    position: DemeterAccountPool | undefined,
    liquidity: DemeterPoolLiquidity | null
  ) {
    const baseAsset = this.getDemeterPoolAsset(pool.baseAsset);
    const poolAsset = this.getDemeterPoolAsset(pool.poolAsset);
    const rewardAsset = this.getDemeterPoolAsset(pool.rewardAsset);

    if (!baseAsset || !poolAsset || !rewardAsset) return null;

    const tvl = this.getDemeterTvl(pool, poolAsset.id, liquidity);
    const apr = this.getDemeterApr(pool, token, rewardAsset.id, tvl);

    return {
      key: this.getDemeterPoolKey(pool),
      baseAsset,
      poolAsset,
      rewardAsset,
      isFarm: pool.isFarm,
      isCore: pool.isCore,
      isRemoved: pool.isRemoved,
      multiplier: String(pool.multiplier),
      depositFee: String(pool.depositFee),
      totalTokensInPool: pool.totalTokensInPool.toString(),
      rewards: pool.rewards.toString(),
      rewardsToBeDistributed: pool.rewardsToBeDistributed.toString(),
      tokenPerBlock: token?.tokenPerBlock.toString() ?? null,
      tvl,
      apr,
      pooledTokens: position?.pooledTokens.toString() ?? '0',
      earnedRewards: position?.rewards.toString() ?? '0',
    };
  }

  private getDemeterPoolKey(pool: Pick<DemeterPool, 'baseAsset' | 'poolAsset' | 'rewardAsset' | 'isFarm'>): string {
    return [pool.baseAsset, pool.poolAsset, pool.rewardAsset, pool.isFarm ? 'farm' : 'stake'].join(':');
  }

  private getDemeterPoolAsset(assetId: string): DemeterPoolAsset | null {
    const network = this.state.networkService.networkValues.find(({ name }) => isSameString(name, SORA_NETWORK_NAME));
    const asset = network?.assets.find(({ currencyId, id }) => currencyId === assetId || id === assetId);

    if (!asset) return null;

    return {
      id: assetId,
      symbol: asset.symbol,
      precision: asset.precision,
      icon: asset.icon,
    };
  }

  private getDemeterAsset(assetId: string): Asset {
    const asset = this.getDemeterPoolAsset(assetId);

    if (!asset) throw new Error(`Unsupported SORA asset ${assetId}`);

    return {
      address: asset.id,
      symbol: asset.symbol,
      name: asset.symbol,
      decimals: asset.precision,
      isMintable: true,
    };
  }

  private async getDemeterPoolLiquidity(pool: DemeterPool): Promise<DemeterPoolLiquidity | null> {
    if (!pool.isFarm) return null;
    try {
      const [reserves, totalSupply] = await withTimeout(Promise.all([
        apiSora.poolXyk.getReserves(pool.baseAsset, pool.poolAsset),
        apiSora.poolXyk.getTotalSupply(pool.baseAsset, pool.poolAsset),
      ]), 8_000, () => new Error('Pool valuation timed out'));
      if (!reserves?.[1] || !totalSupply || totalSupply === '0') return null;
      return { poolReserve: reserves[1], totalSupply };
    } catch {
      return null;
    }
  }

  private getDemeterTvl(
    pool: DemeterPool,
    poolAssetId: string,
    liquidity: DemeterPoolLiquidity | null
  ): string | null {
    const price = this.getDemeterPrice(poolAssetId);
    if (price === null) return null;
    if (pool.isFarm) {
      if (!liquidity) return null;
      const asset = this.getDemeterPoolAsset(poolAssetId);
      if (!asset) return null;
      const supply = FPNumber.fromCodecValue(liquidity.totalSupply);
      if (supply.isZero()) return null;

      // Round only the final fiat value. One LP token can represent less than one reserve atom.
      const reserve = FPNumber.fromCodecValue(liquidity.poolReserve, asset.precision);
      return new FPNumber(reserve.value.times(pool.totalTokensInPool.value).times(price).times(2).div(supply.value)).toString();
    }
    return new FPNumber(pool.totalTokensInPool.value.times(price)).toString();
  }

  private getDemeterApr(
    pool: DemeterPool,
    token: DemeterRewardToken | undefined,
    rewardAssetId: string,
    tvl: string | null
  ): string | null {
    if (!token || !tvl || new FPNumber(tvl).isZero()) return null;
    const rewardPrice = this.getDemeterPrice(rewardAssetId);
    if (rewardPrice === null) return null;
    const totalMultiplier = new FPNumber(pool.isFarm ? token.farmsTotalMultiplier : token.stakingTotalMultiplier);
    if (totalMultiplier.isZero()) return null;
    const allocation = pool.isFarm ? token.farmsAllocation : token.stakingAllocation;
    // Annualize before rounding. A fractional reward per block can still have a nonzero APR.
    const yearlyPercent = allocation.value
      .times(token.tokenPerBlock.value)
      .times(pool.multiplier)
      .times(5_256_000)
      .times(rewardPrice)
      .times(100)
      .div(totalMultiplier.value.times(tvl));
    return new FPNumber(yearlyPercent).toString();
  }

  private getDemeterPrice(assetId: string): string | null {
    const network = this.state.networkService.networkValues.find(({ name }) => isSameString(name, SORA_NETWORK_NAME));
    const asset = network?.assets.find(({ currencyId, id }) => currencyId === assetId || id === assetId);
    const price = asset?.priceId ? this.state.pricesService.prices?.json?.tokenPriceMap?.[asset.priceId] : undefined;

    return Number.isFinite(price) && Number(price) > 0 ? String(price) : null;
  }

  private isPositiveDecimal(value: string | undefined): boolean {
    return Boolean(value && /^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value) && new FPNumber(value).isGreaterThan(FPNumber.ZERO));
  }

  public async getAllReserves(network: NetworkName, address: string, requirePositions = false): Promise<DefaultPoolsParams[]> {
    const baseAssetIds = apiSora.dex.baseAssetsIds;
    const allReservesArray = baseAssetIds.map((baseAssetId) => apiSora.api.query.poolXYK.reserves.entries(baseAssetId));
    const allReserves = (await Promise.all(allReservesArray)).flat(1);

    // A missing registry entry or wallet balance can hide an owned pair from
    // the catalog. Earn must not present that filtered list as complete.
    const missing = new Set(requirePositions ? this.accountLiquidity.filter(({ balance }) => BigInt(balance) > 0n) : []);
    const result = allReserves.map((item) => {
      if (item[1]?.length !== 2) return;

      const [key1, key2] = item[0].args;
      const [value1, value2] = item[1];

      const currencyId1 = toKey(key1);
      const currencyId2 = toKey(key2);

      const networkJson = this.state.networkService.getNetworkJson(network);

      const asset1 = networkJson?.assets.find(({ currencyId }) => isSameString(currencyId, currencyId1));
      const asset2 = networkJson?.assets.find(({ currencyId }) => isSameString(currencyId, currencyId2));

      // Если не нашли имя токена в наших файлах, то не показываем пул
      if (asset1 === undefined || asset2 === undefined) return;

      const price1 = this.state.pricesService.getTokenPrice(asset1.name);

      const group1 = this.state.balanceService.getTokenBalance(address, asset1.id, network, network);
      const group2 = this.state.balanceService.getTokenBalance(address, asset2.id, network, network);
      if (!group1?.balances.some(item => isSameString(item.name, network)) ||
          !group2?.balances.some(item => isSameString(item.name, network))) return;

      const accountLiquidityPool = this.getAccountLiquidityPool(asset1.currencyId!, asset2.currencyId!);

      if (accountLiquidityPool) missing.delete(accountLiquidityPool);
      const reserve1 = toReserve(value1, asset1.precision);
      const reserve2 = toReserve(value2, asset2.precision);
      const { firstTokenBalance, secondTokenBalance, liquidityBalance } = this.getTokensBalance({
        amount1: '',
        amount2: '',
        assetId1: asset1.id,
        assetId2: asset2.id,
        isExchangeB: false,
        networkName: network,
      });

      return {
        network,
        rewardAsset: 'PSWAP',
        position: accountLiquidityPool ? {
          reserveA: accountLiquidityPool.reserveA,
          reserveB: accountLiquidityPool.reserveB,
          supply: accountLiquidityPool.totalSupply,
          available: new FPNumber(liquidityBalance).toCodecString(),
        } : undefined,
        tvl: new FPNumber(reserve1).mul(FPNumber.TWO).mul(price1).toString(),
        yourShare: accountLiquidityPool?.poolShare,
        isMyPool: accountLiquidityPool !== undefined,
        asset1: {
          assetKey: createAssetKey({
            ecosystem: String(networkJson?.ecosystem ?? 'substrate'),
            chainId: String(networkJson?.chainId ?? network),
            assetId: currencyId1,
          }),
          pooledBalance: FPNumber.fromCodecValue(accountLiquidityPool?.firstBalance ?? '0', asset1.precision).toString(),
          tokenBalance: firstTokenBalance.toString(),
          id: group1.groupId,
          registryId: asset1.id,
          reserve: reserve1,
          icon: getSvgUrl(asset1.symbol),
          name: asset1.symbol!,
        },
        asset2: {
          assetKey: createAssetKey({
            ecosystem: String(networkJson?.ecosystem ?? 'substrate'),
            chainId: String(networkJson?.chainId ?? network),
            assetId: currencyId2,
          }),
          pooledBalance: FPNumber.fromCodecValue(accountLiquidityPool?.secondBalance ?? '0', asset2.precision).toString(),
          tokenBalance: secondTokenBalance.toString(),
          id: group2.groupId,
          registryId: asset2.id,
          reserve: reserve2,
          icon: getSvgUrl(asset2.symbol),
          name: asset2.symbol!,
        },
      };
    });

    if (missing.size) throw new Error('Incomplete pool catalog');
    return result.filter((item) => item) as DefaultPoolsParams[];
  }

  public getAccountLiquidityPool(address1: string, address2: string): AccountLiquidity | undefined {
    return this.accountLiquidity.find(
      ({ firstAddress, secondAddress }) => firstAddress === address1 && secondAddress === address2
    );
  }

  public getPoolInfo(params: DefaultParams): LiquidityInfo {
    const { assetId1, assetId2, networkName, amount1, amount2 } = params;

    const address = this.state.getCurrentAddress(networkName);

    const tokenBalance1 = this.state.balanceService.getTokenBalance(address, assetId1, undefined, networkName);
    const tokenBalance2 = this.state.balanceService.getTokenBalance(address, assetId2, undefined, networkName);

    const asset1 = getSoraAsset({ assetId: assetId1, tokenBalance: tokenBalance1, network: networkName });
    const asset2 = getSoraAsset({ assetId: assetId2, tokenBalance: tokenBalance2, network: networkName });

    const accountLiquidityPool = this.getAccountLiquidityPool(asset1.address, asset2.address);

    return {
      asset1,
      asset2,
      amount1,
      amount2,
      supply: accountLiquidityPool?.totalSupply ?? '0',
      balance: accountLiquidityPool?.balance ?? '0',
      reserveA: accountLiquidityPool?.reserveA ?? '0',
      reserveB: accountLiquidityPool?.reserveB ?? '0',
      firstBalance: {
        value: accountLiquidityPool?.firstBalance ?? '0',
        valueFP: FPNumber.fromCodecValue(accountLiquidityPool?.firstBalance ?? '0', asset1.decimals),
      },
      secondBalance: {
        value: accountLiquidityPool?.secondBalance ?? '0',
        valueFP: FPNumber.fromCodecValue(accountLiquidityPool?.secondBalance ?? '0', asset2.decimals),
      },
    };
  }

  public getDemeterLockedBalance(liquidityInfo: LiquidityInfo): FPNumber {
    const baseAsset = liquidityInfo.asset1.address;
    const poolAsset = liquidityInfo.asset2.address;
    const balance = FPNumber.fromCodecValue(liquidityInfo.balance);

    const lockedBalance = this.demeterAccountPools.reduce((value, accountPool) => {
      if (accountPool.baseAsset === baseAsset && accountPool.poolAsset === poolAsset && accountPool.isFarm)
        return FPNumber.max(value, accountPool.pooledTokens) as FPNumber;

      return value;
    }, FPNumber.ZERO);

    const maxLocked = FPNumber.min(balance, lockedBalance) as FPNumber;

    return maxLocked;
  }

  public getCeresLockedBalance(liquidityInfo: LiquidityInfo): FPNumber {
    const baseAsset = liquidityInfo.asset1.address;
    const poolAsset = liquidityInfo.asset2.address;
    const balance = FPNumber.fromCodecValue(liquidityInfo.balance);
    const lockedBalance = this.ceresLockedPools.reduce((value, accountLockedPool) => {
      if (accountLockedPool.assetA === baseAsset && accountLockedPool.assetB === poolAsset) {
        return value.add(accountLockedPool.poolTokens);
      }

      return value;
    }, FPNumber.ZERO);

    const maxLocked = FPNumber.min(balance, lockedBalance) as FPNumber;

    return maxLocked;
  }

  public getLiquidityBalance(params: DefaultParams): FPNumber {
    const poolInfo = this.getPoolInfo(params);
    const demeterLockedBalance = this.getDemeterLockedBalance(poolInfo);
    const ceresLockedBalance = this.getCeresLockedBalance(poolInfo);
    const maxLocked = FPNumber.max(demeterLockedBalance, ceresLockedBalance) as FPNumber;

    return FPNumber.fromCodecValue(poolInfo.balance).sub(maxLocked);
  }

  public async getReserves(address1: string, address2: string): Promise<Array<CodecString>> {
    try {
      const reserves = await apiSora.poolXyk.getReserves(address1, address2);

      return reserves ?? ['0', '0'];
    } catch {
      return ['0', '0'];
    }
  }

  public async getTotalSupply(address1: string, address2: string): Promise<CodecString> {
    try {
      const totalSupply = await apiSora.poolXyk.getTotalSupply(address1, address2);

      return totalSupply ?? '0';
    } catch {
      return '0';
    }
  }

  public async getMinted(params: LiquidityInfo, totalSupply: string): Promise<FPNumber> {
    const { asset1, asset2, amount1, amount2 } = params;

    const reserves = await apiSora.poolXyk.getReserves(asset1.address, asset2.address);
    if (!reserves) throw new Error('Pool reserves unavailable');
    const [reserve1, reserve2] = reserves;

    const [minted] = apiSora.poolXyk.estimatePoolTokensMinted(
      asset1,
      asset2,
      amount1,
      amount2,
      reserve1,
      reserve2,
      totalSupply
    );

    return FPNumber.fromCodecValue(minted);
  }

  public async getShareOfPoolByAddLiquidity(params: GetShareOfPoolRequest): Promise<string> {
    const poolInfo = this.getPoolInfo(params);
    const { balance, asset1, asset2 } = poolInfo;
    if (!this.isPositiveDecimal(params.amount1) || !this.isPositiveDecimal(params.amount2)) return '0';
    const totalSupply = await apiSora.poolXyk.getTotalSupply(asset1.address, asset2.address);
    if (totalSupply == null) throw new Error('Pool supply unavailable');
    if (totalSupply === '0') return '100';

    const minted = await this.getMinted(poolInfo, totalSupply);
    const total = FPNumber.fromCodecValue(totalSupply);
    const existed = FPNumber.fromCodecValue(balance);

    return minted.add(existed).div(total.add(minted)).mul(FPNumber.HUNDRED).toLocaleString() || '0';
  }

  private withdrawalMarker(
    position: PoolPosition,
    amount1: string,
    amount2: string,
    reverse: boolean,
    percent?: number
  ): string {
    const { available, reserveA, reserveB, supply } = position;
    if (percent !== undefined) {
      const marker = poolMarkerForPercent(available, percent);
      if (poolWithdrawal(marker, reserveA, supply) !== amount1 || poolWithdrawal(marker, reserveB, supply) !== amount2)
        throw new Error('The selected percentage no longer matches the withdrawal');
      return marker;
    }
    // A full exit must burn the whole unlocked position even if a coarse token rounds down.
    if (amount1 === poolWithdrawal(available, reserveA, supply) &&
        amount2 === poolWithdrawal(available, reserveB, supply)) return available;
    return poolMarkerForAmount(reverse ? amount2 : amount1, reverse ? reserveB : reserveA, supply, available);
  }

  private quoteWithdrawal(params: DefaultParams) {
    const { asset1, asset2, reserveA, reserveB, supply } = this.getPoolInfo(params);
    const available = this.getLiquidityBalance(params).toCodecString();
    const { isExchangeB, amount1, amount2 } = params;
    const source = new FPNumber(isExchangeB ? amount2 : amount1, isExchangeB ? asset2.decimals : asset1.decimals);
    if (!source.isFinity() || !source.gt(0) || !source.eq(isExchangeB ? amount2 : amount1)) return;
    try {
      const marker = this.withdrawalMarker(
        { available, reserveA, reserveB, supply },
        amount1 ? new FPNumber(amount1, asset1.decimals).toCodecString() : '',
        amount2 ? new FPNumber(amount2, asset2.decimals).toCodecString() : '',
        isExchangeB,
        params.withdrawalPercent
      );
      const other = poolWithdrawal(marker, isExchangeB ? reserveA : reserveB, supply);
      return {
        marker: FPNumber.fromCodecValue(marker),
        other: FPNumber.fromCodecValue(other, isExchangeB ? asset1.decimals : asset2.decimals),
      };
    } catch {
      // The requested amount cannot be represented by the available pool tokens.
      return;
    }
  }

  public getPoolAmountValue(params: DefaultParams): string {
    return this.quoteWithdrawal(params)?.other.toString() ?? '0';
  }

  public getRemoved(params: DefaultParams): string {
    return this.quoteWithdrawal(params)?.marker.toString() ?? '0';
  }

  public getShareOfPoolByRemoveLiquidity(params: GetShareOfPoolRequest): string {
    const { balance, supply } = this.getPoolInfo(params);
    const removed = this.quoteWithdrawal(params)?.marker;
    if (!removed) return '0';
    const remaining = FPNumber.fromCodecValue(balance).sub(removed);
    const total = FPNumber.fromCodecValue(supply).sub(removed);
    if (!remaining.gt(0) || !total.gt(0) || remaining.gt(total)) return '0';
    return remaining.div(total).mul(FPNumber.HUNDRED).toString();
  }

  public getTokensBalance(params: DefaultParams) {
    const { asset1, asset2, reserveA, reserveB, supply } = this.getPoolInfo(params);
    const available = this.getLiquidityBalance(params);
    if (!available.isFinity() || !available.gt(0) || !FPNumber.fromCodecValue(supply).gte(available))
      return { firstTokenBalance: FPNumber.ZERO, secondTokenBalance: FPNumber.ZERO, liquidityBalance: '0' };

    const marker = available.toCodecString();
    return {
      firstTokenBalance: FPNumber.fromCodecValue(poolWithdrawal(marker, reserveA, supply), asset1.decimals),
      secondTokenBalance: FPNumber.fromCodecValue(poolWithdrawal(marker, reserveB, supply), asset2.decimals),
      liquidityBalance: available.toString(),
    };
  }

  public async makePool({ params, type }: MakePoolsRequest): Promise<BasicTxResponse> {
    if (type === 'addLiquidity') return this.addLiquidity(params as RequestAddLiquidity);

    if (type === 'removeLiquidity') return this.removeLiquidity(params as RequestRemoveLiquidity);

    return {
      status: false,
      errors: [{ message: '[POOLS] unknown operation', code: BasicTxErrorCode.INVALID_PARAM }],
    };
  }

  private liquidityError(
    message: string,
    code: BasicTxErrorCode | TransferErrorCode = BasicTxErrorCode.INVALID_PARAM
  ): LiquidityPreparation {
    return { ok: false, response: { status: false, errors: [{ code, message }] } };
  }

  private async prepareLiquidityMutation(
    params: RequestAddLiquidity | RequestRemoveLiquidity,
    operation: Operation.AddLiquidity | Operation.RemoveLiquidity
  ): Promise<LiquidityPreparation> {
    if (!this.state.actionCapabilityService?.isActionEnabled('polkaswap')) {
      return this.liquidityError(
        'Polkaswap liquidity actions are temporarily unavailable.',
        TransferErrorCode.UNSUPPORTED
      );
    }
    if (!this.state.soraDisclaimerService?.isAccepted()) {
      return this.liquidityError('Accept the Polkaswap risk disclaimer first.', TransferErrorCode.UNSUPPORTED);
    }
    if (
      !isSameString(params.networkName, SORA_NETWORK_NAME) ||
      !params.assetId1 ||
      !params.assetId2 ||
      params.assetId1 === params.assetId2
    ) {
      return this.liquidityError('Select two exact SORA assets.');
    }
    if (
      !this.isPositiveDecimal(params.amount1) ||
      !this.isPositiveDecimal(params.amount2) ||
      !Number.isFinite(params.slippage) ||
      params.slippage < 0 ||
      params.slippage >= 100
    ) {
      return this.liquidityError('Refresh the liquidity amounts and slippage before confirming.');
    }

    const signingContext = this.captureSoraSigningContext();
    if (!signingContext) {
      return this.liquidityError('A locally signable SORA account is required.', TransferErrorCode.UNSUPPORTED);
    }
    if (!this.bindReviewedWallet(signingContext, params.walletAddress)) {
      return this.liquidityError('Unlock the selected wallet and review the action again.');
    }
    if (!(await this.isSoraRuntimeReady(params.networkName))) {
      return this.liquidityError('The SORA runtime is unavailable.', TransferErrorCode.UNSUPPORTED);
    }

    try {
      const cachedIdentity = this.getPoolInfo(params);
      if (
        !cachedIdentity.asset1.address ||
        !cachedIdentity.asset2.address ||
        isSameString(cachedIdentity.asset1.address, cachedIdentity.asset2.address)
      ) {
        return this.liquidityError('Select two exact SORA assets.');
      }

      const [asset1, asset2, reserves, totalSupply, poolBalance, fee] = await Promise.all([
        apiSora.assets.getAccountAsset(cachedIdentity.asset1.address),
        apiSora.assets.getAccountAsset(cachedIdentity.asset2.address),
        apiSora.poolXyk.getReserves(cachedIdentity.asset1.address, cachedIdentity.asset2.address),
        apiSora.poolXyk.getTotalSupply(cachedIdentity.asset1.address, cachedIdentity.asset2.address),
        firstPoolValue(
          apiSora.poolXyk.getAccountPoolBalanceObservable(
            cachedIdentity.asset1.address,
            cachedIdentity.asset2.address
          )
        ),
        this.refreshSoraFee(operation),
      ]);

      if (
        !isSameString(asset1.address, cachedIdentity.asset1.address) ||
        !isSameString(asset2.address, cachedIdentity.asset2.address)
      ) {
        return this.liquidityError('The selected SORA asset identity changed. Review the action again.');
      }
      if (
        asset1.decimals !== cachedIdentity.asset1.decimals ||
        asset2.decimals !== cachedIdentity.asset2.decimals ||
        !new FPNumber(params.amount1, asset1.decimals).eq(params.amount1) ||
        !new FPNumber(params.amount2, asset2.decimals).eq(params.amount2)
      ) {
        return this.liquidityError('Review the amounts using the current asset precision.');
      }
      if (!reserves || reserves.length !== 2 || totalSupply === null || !fee) {
        return this.liquidityError('Refresh the current pool state and SORA network fee.');
      }
      if (!params.expectedFee || fee.toString() !== params.expectedFee) {
        return this.liquidityError('The SORA network fee changed. Review and confirm again.');
      }

      const reserve1 = FPNumber.fromCodecValue(reserves[0], asset1.decimals);
      const reserve2 = FPNumber.fromCodecValue(reserves[1], asset2.decimals);
      const supply = FPNumber.fromCodecValue(totalSupply);
      const accountPoolBalance = FPNumber.fromCodecValue(poolBalance ?? '0');
      if (
        !reserve1.isFinity() ||
        !reserve1.isGteZero() ||
        !reserve2.isFinity() ||
        !reserve2.isGteZero() ||
        !supply.isFinity() ||
        !supply.isGteZero() ||
        !accountPoolBalance.isFinity() ||
        !accountPoolBalance.isGteZero()
      ) {
        return this.liquidityError('The authoritative pool state is invalid.');
      }

      const xorAsset = isSameString(asset1.address, XOR)
        ? asset1
        : isSameString(asset2.address, XOR)
          ? asset2
          : await apiSora.assets.getAccountAsset(XOR);
      if (!isSameString(xorAsset.address, XOR)) {
        return this.liquidityError('The authoritative XOR balance could not be verified.');
      }

      return {
        ok: true,
        value: {
          signingContext,
          asset1,
          asset2,
          xorAsset,
          fee,
          reserves: [reserves[0], reserves[1]],
          totalSupply,
          poolBalance: poolBalance ?? '0',
        },
      };
    } catch {
      return this.liquidityError('Refresh the current pool, balances, and SORA network fee.');
    }
  }

  private async isLiquidityBoundaryCurrent(context: SoraSigningContext): Promise<boolean> {
    const runtimeReady = await this.isSoraRuntimeReady();

    return Boolean(
      runtimeReady &&
        this.state.actionCapabilityService?.isActionEnabled('polkaswap') &&
        this.state.soraDisclaimerService?.isAccepted() &&
        this.isSigningContextCurrent(context)
    );
  }

  public async addLiquidity(params: RequestAddLiquidity): Promise<BasicTxResponse> {
    this.assertRecoveryAction(false);
    const prepared = await this.prepareLiquidityMutation(params, Operation.AddLiquidity);
    if ('response' in prepared) return prepared.response;

    const { amount1, amount2, slippage } = params;
    const { asset1, asset2, xorAsset, fee, signingContext } = prepared.value;
    const firstAmount = new FPNumber(amount1);
    const secondAmount = new FPNumber(amount2);
    const firstAvailable = FPNumber.fromCodecValue(asset1.balance.transferable, asset1.decimals);
    const secondAvailable = FPNumber.fromCodecValue(asset2.balance.transferable, asset2.decimals);
    const xorAvailable = FPNumber.fromCodecValue(xorAsset.balance.transferable, xorAsset.decimals);
    const firstRequired = isSameString(asset1.address, XOR) ? firstAmount.add(fee) : firstAmount;
    const secondRequired = isSameString(asset2.address, XOR) ? secondAmount.add(fee) : secondAmount;

    if (firstAvailable.lt(firstRequired) || secondAvailable.lt(secondRequired)) {
      return {
        status: false,
        errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'The selected SORA asset balance is insufficient.' }],
      };
    }
    if (xorAvailable.lt(fee)) {
      return {
        status: false,
        errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'Add enough XOR to pay the current SORA network fee.' }],
      };
    }
    if (!(await this.isLiquidityBoundaryCurrent(signingContext))) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'The SORA account or runtime changed. Review the action again.' }],
      };
    }

    try {
      if (
        !this.state.keyringService.unlockPair(signingContext.selectedAddress) ||
        !this.state.actionCapabilityService?.isActionEnabled('polkaswap') ||
        !this.state.soraDisclaimerService?.isAccepted() ||
        !this.isSigningContextCurrent(signingContext)
      ) {
        return {
          status: false,
          errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Unlock the selected SORA account and try again.' }],
        };
      }
      this.assertRecoveryAction(false, signingContext.selectedAddress);
      apiSora.shouldPairBeLocked = false;
      await apiSora.poolXyk.add(asset1, asset2, amount1, amount2, slippage);
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[POOLS] Add Liquidity failed: ${ex}`;

      console.info(message);

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.ADD_LIQUIDITY_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async removeLiquidity(params: RequestRemoveLiquidity): Promise<BasicTxResponse> {
    this.assertRecoveryAction(true);
    const prepared = await this.prepareLiquidityMutation(params, Operation.RemoveLiquidity);
    if ('response' in prepared) return prepared.response;

    const { amount1, amount2, slippage, isExchangeB } = params;
    const { asset1, asset2, xorAsset, fee, reserves, totalSupply, poolBalance, signingContext } = prepared.value;
    const liquidity = FPNumber.fromCodecValue(poolBalance);
    const supply = FPNumber.fromCodecValue(totalSupply);
    const reserve1 = FPNumber.fromCodecValue(reserves[0], asset1.decimals);
    const reserve2 = FPNumber.fromCodecValue(reserves[1], asset2.decimals);
    const xorAvailable = FPNumber.fromCodecValue(xorAsset.balance.transferable, xorAsset.decimals);

    if (liquidity.isZero() || supply.isZero() || reserve1.isZero() || reserve2.isZero()) {
      return {
        status: false,
        errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'There is no removable liquidity in this pool.' }],
      };
    }
    if (xorAvailable.lt(fee)) {
      return {
        status: false,
        errors: [{ code: BasicTxErrorCode.BALANCE_TO_LOW, message: 'Add enough XOR to pay the current SORA network fee.' }],
      };
    }

    let desiredMarker: FPNumber;
    const outputs: [string, string] = [
      new FPNumber(amount1, asset1.decimals).toCodecString(),
      new FPNumber(amount2, asset2.decimals).toCodecString(),
    ];
    try {
      // Fix the burn at the reviewed position. Repricing the burn from fresh reserves could spend more LP.
      const marker = this.withdrawalMarker(params.position, outputs[0], outputs[1], isExchangeB, params.withdrawalPercent);
      desiredMarker = FPNumber.fromCodecValue(marker);
      if (!desiredMarker.gt(0) || desiredMarker.gt(liquidity) ||
          outputs.some((output, index) => BigInt(poolWithdrawal(marker, reserves[index], totalSupply)) <
            poolWithdrawalMinimum(output, slippage))) {
        throw new Error('Withdrawal changed');
      }
    } catch {
      return {
        status: false,
        errors: [{ code: BasicTxErrorCode.INVALID_PARAM, message: 'The withdrawal no longer matches the pool position. Review both amounts again.' }],
      };
    }
    if (!(await this.isLiquidityBoundaryCurrent(signingContext))) {
      return {
        status: false,
        errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'The SORA account or runtime changed. Review the action again.' }],
      };
    }

    try {
      if (
        !this.state.keyringService.unlockPair(signingContext.selectedAddress) ||
        !this.state.actionCapabilityService?.isActionEnabled('polkaswap') ||
        !this.state.soraDisclaimerService?.isAccepted() ||
        !this.isSigningContextCurrent(signingContext)
      ) {
        return {
          status: false,
          errors: [{ code: TransferErrorCode.UNSUPPORTED, message: 'Unlock the selected SORA account and try again.' }],
        };
      }
      this.assertRecoveryAction(true, signingContext.selectedAddress);
      apiSora.shouldPairBeLocked = false;
      await apiSora.poolXyk.remove(
        asset1,
        asset2,
        desiredMarker.toString(),
        reserves[0],
        reserves[1],
        totalSupply,
        slippage,
        outputs
      );
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[POOLS] Remove Liquidity failed: ${ex}`;

      console.info(message);

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.REMOVE_LIQUIDITY_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }
}
