import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { storage } from '@extension-base/stores/Storage';
import { BasicTxErrorCode, type BasicTxResponse, TransferErrorCode } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import type {
  RequestBond,
  RequestUnbond,
  RequestRebond,
  RequestWithdrawUnbonded,
  RequestSetControllerAccount,
  RequestBondExtra,
  MakeStakingRequest,
  StakingParamsResponse,
  RequestNominate,
  FWValidatorInfoFull,
  RequestSetPayee,
  StakingParams,
  StakingParamsRequest,
  MyStakingInfo,
  RewardsResponse,
  RequestPayoutRewards,
  ValidatorStatuses,
  GetPayoutsFeeRequest,
  GetNominateNetworkFeeRequest,
  getRewardsRequest,
} from '@extension-base/services/staking-service/types';
import type { ValidatorExposure } from '@/sora/types';
import { soraSubmissionUnknownResponse } from '@/sora/submission';
import { FPNumber, api as apiSora } from '@/sora';
import { getUtilityProps } from '@/extension/background/extension-base/src/background/handlers/utils';
import { type NetworkName } from '@/interfaces';
import { getDefaultStakingParams } from '@/helpers/staking';
import { cut, isSameString } from '@/helpers';
import { withTimeout } from '@/util/endpointFailover';
import { IS_EXTENSION } from '@/consts/global';
import { assertWalletAllowsRecoveryAction, isRecoveryStakingAction, isStoredWalletRecoveryOnly } from '@/util/walletRecoveryActions';
import { isCapturedSoraPairStillSelected, isLocallySignableSelectedSoraPair } from '@/defi/soraAccountBinding';
export * from '@/sora/types';

// Legacy runtimes reward only the first 'limit' entries in stable, descending stake order.
function nominatorRewardStatus(others: ValidatorExposure['others'], address: string, limit: number) {
  let bestIndex = -1;
  let bestStake = 0n;
  for (let i = 0; i < others.length; i++) {
    if (others[i].who !== address) continue;
    if (!limit || others.length <= limit) return 'active';
    const stake = BigInt(others[i].value);
    if (bestIndex < 0 || stake > bestStake) {
      bestIndex = i;
      bestStake = stake;
    }
  }
  if (bestIndex < 0) return 'absent';

  let ahead = 0;
  for (let i = 0; i < others.length; i++) {
    const stake = BigInt(others[i].value);
    if (stake > bestStake || (stake === bestStake && i < bestIndex)) {
      ahead++;
      if (ahead === limit) return 'oversubscribed';
    }
  }
  return 'active';
}

// Shared contacts use SS58 prefix 42, and the staking adapter returns prefix 69.
// Never fold case: the same Base58 characters with different case are different keys.
function stakingAddressKey(address: string): string {
  try {
    return encodeAddress(address, 42);
  } catch {
    return address;
  }
}

async function stakingContactNames(network: NetworkName): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    // Optional labels must not block an otherwise successful positions request.
    const { addressBook } = await withTimeout(storage.get(['addressBook']), 2_000, () => new Error('Contact lookup timed out'));
    if (!addressBook || typeof addressBook !== 'object' || Array.isArray(addressBook)) return names;
    const add = (entries: typeof addressBook[string]) => {
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (typeof entry?.address !== 'string' || !entry.address.trim() ||
            typeof entry.name !== 'string' || !entry.name.trim()) continue;
        const key = stakingAddressKey(entry.address.trim());
        if (!names.has(key)) names.set(key, entry.name.trim());
      }
    };
    for (const [key, entries] of Object.entries(addressBook)) {
      if (isSameString(key, network)) add(entries);
    }
    add(addressBook.all);
  } catch {
    // Storage can be unavailable even when the chain is connected.
  }
  return names;
}

export class StakingService {
  constructor(private state: State) {}

  private async recoveryPayoutDestination(selectedAddress: string): Promise<{ payee?: string }> {
    if (!IS_EXTENSION || !isStoredWalletRecoveryOnly(this.state.keyringService.getAllAccounts(), selectedAddress)) return {};

    const address = apiSora.formatAddress(selectedAddress);
    // Only a controller with a live ledger may set the stash's destination.
    // A stash using a separate controller must retain its existing safe payee.
    if (await apiSora.staking.getStashByController(address)) return { payee: 'Stash' };

    const { payee, controller } = await apiSora.staking.getMyStakingInfo(address);
    if (payee === 'Staked') {
      throw new Error('Select the staking controller wallet to claim rewards without restaking.');
    }
    if (payee === 'Stash' || (payee === 'Controller' && controller)) return {};
    if (payee && payee !== 'None' && payee !== 'Controller') {
      try { decodeAddress(payee); return {}; } catch { /* Unknown destinations are not safe to claim. */ }
    }
    throw new Error('This staking account has no payable reward destination. Refresh staking details and check whether rewards remain claimable.');
  }

  public async getStakingParams(params: StakingParamsRequest): Promise<StakingParamsResponse> {
    const { networks } = params;

    const promises: Promise<StakingParams>[] = networks.map(async (network) => {
      const apiProps = this.state.getSubstrateApiMap[network.toLowerCase()];
      const isReady = await apiProps?.api?.isReady;

      // Earn must distinguish an unavailable source from a confirmed zero stake.
      if (params.requirePositions && (!isReady || !apiSora.connected)) throw new Error('Staking positions unavailable');
      if (!isReady) return getDefaultStakingParams(network);

      const validators = await this.getValidators(network);
      const minBond = await this.getMinNominatorBond(validators, network);
      const myStakingInfo = await this.getMyStakingInfo(network, validators, minBond);
      const validatorsFilters = validators.filter(({ apy }) => apy !== '0');
      const apy = validatorsFilters.length
        ? validatorsFilters.reduce((result, { apy }) => result + +apy, 0) / validatorsFilters.length
        : 0;

      return {
        ...myStakingInfo,
        network,
        validators,
        apy,
        unbondPeriod: this.getUnbondPeriod(),
        eraHours: apiSora.staking.getEraHours(),
        maxNominations: this.getMaxNominations(),
        maxNominatorRewardedPerValidator: this.maxNominatorRewardedPerValidator(),
        minBond,
      };
    });

    return Promise.all(promises);
  }

  public async getMyStakingInfo(
    network: NetworkName,
    validators: FWValidatorInfoFull[],
    _minBond?: number
  ): Promise<MyStakingInfo> {
    const _address = this.state.getCurrentAddress(network);
    const currentWallet = { address: _address, ethereumAddress: _address };
    const stashByController = await this.getStashByController(_address);
    const stashAddress = stashByController !== '' ? stashByController : this.state.formatAddress(currentWallet);

    const stashWallet = { address: stashAddress, ethereumAddress: stashAddress };

    const isController = stashByController !== '' && !this.state.isSameAddress(stashWallet, currentWallet);

    const address = isController ? this.state.formatAddress(stashWallet) : _address;

    const stakingInfo = await apiSora.staking.getMyStakingInfo(address);
    const [validatorsStatuses, contacts] = await Promise.all([
      this.getValidatorsStatuses(address, network, stakingInfo.myValidators),
      stakingContactNames(network),
    ]);

    const displayName = (account: string): string => {
      if (!account) return '';
      const name = this.state.keyringService.getAccountName(account);
      if (typeof name === 'string' && name.trim()) return name;
      return contacts.get(stakingAddressKey(account)) ?? account;
    };

    // The runtime returns either an account or a reward role, regardless of
    // whether this view was opened with the stash or its controller.
    const controllerAddress = stakingInfo.controller;
    const stashName = displayName(stashAddress);
    const controllerName = displayName(controllerAddress);
    let payeeAddress = stakingInfo.payee;
    switch (stakingInfo.payee.toLowerCase()) {
      case 'staked':
      case 'stash':
        payeeAddress = stashAddress;
        break;
      case 'controller':
        payeeAddress = controllerAddress;
        break;
      case 'none':
        payeeAddress = '';
        break;
    }
    const payeeName = payeeAddress ? displayName(payeeAddress) : stakingInfo.payee;
    const stashKey = stakingAddressKey(stashAddress);
    const isOtherPayee = Boolean(payeeAddress) && stakingAddressKey(payeeAddress) !== stashKey;
    const isOtherController = !isController && stakingAddressKey(controllerAddress) !== stashKey;

    const result = {
      ...stakingInfo,
      stashAddress,
      stashName,
      payeeName,
      payeeAddress,
      controllerAddress,
      controllerName,
      isController,
      isOtherPayee,
      isOtherController,
      myValidators: this.getValidatorsInformation(stakingInfo.myValidators, validators).map((info) => {
        const isActive = validatorsStatuses.validatorsActive.includes(info.address);
        const isInactive = validatorsStatuses.validatorsInactive.includes(info.address);
        const isWaiting = validatorsStatuses.validatorsWaiting.includes(info.address);
        const isOversubscribed = validatorsStatuses.validatorsOversubscribed.includes(info.address);

        const status = isActive ? 'active' : isInactive ? 'inactive' : isWaiting ? 'waiting' : 'oversubscribed';

        return { ...info, isActive, isInactive, isWaiting, isOversubscribed, status };
      }),
    };

    const minBond = _minBond ?? (await this.getMinNominatorBond(validators, network));
    const alerts = this.getALerts(result, minBond);

    return { ...result, alerts };
  }

  public async getValidatorsStatuses(
    _address: string,
    network: NetworkName,
    myValidators: string[]
  ): Promise<ValidatorStatuses> {
    const result: ValidatorStatuses = {
      validatorsOversubscribed: [], validatorsWaiting: [], validatorsActive: [], validatorsInactive: [],
    };
    if (!myValidators.length) return result;

    const substrateAddress = this.state.keyringService.getSubstrateAddress(_address);
    const ethereumAddress = this.state.keyringService.getEthereumAddress(_address);
    // Compare the same case-sensitive SS58 representation that the staking adapter returns.
    const address = apiSora.formatAddress(this.state.formatAddress({ address: substrateAddress, ethereumAddress }, network));
    const max = this.maxNominatorRewardedPerValidator();
    const activeEra = await apiSora.staking.getCurrentEra();
    const submittedIn = (await apiSora.staking.getNominations(address))?.submittedIn;
    const electedValidators = await apiSora.staking.getElectedValidators(activeEra);

    const defaultStatus = (submittedIn ?? 0) >= +activeEra ? 'waiting' : 'inactive';
    const statuses = new Map<string, 'active' | 'waiting' | 'inactive' | 'oversubscribed'>();
    for (const validator of myValidators) statuses.set(validator, defaultStatus);

    for (const { address: validator, others, total } of electedValidators) {
      if (!statuses.has(validator)) continue;
      const position = nominatorRewardStatus(others, address, max);
      if (position === 'oversubscribed') result.validatorsOversubscribed.push(validator);
      statuses.set(validator, position === 'absent' ? (total === '0' ? 'waiting' : defaultStatus) : position);
    }

    // Oversubscribed validators follow election order. The other lists follow nomination order.
    for (const validator of myValidators) {
      switch (statuses.get(validator)) {
        case 'active': result.validatorsActive.push(validator); break;
        case 'waiting': result.validatorsWaiting.push(validator); break;
        case 'inactive': result.validatorsInactive.push(validator); break;
      }
    }
    return result;
  }

  public async getRewards({ address }: getRewardsRequest): Promise<RewardsResponse> {
    const rewards = await apiSora.staking.getNominatorsReward(address);
    // Historical payouts can outlive a validator's listing. The screen already
    // has current display names, so a second catalog read is unnecessary.
    const totals = new Map<string, FPNumber>();
    let sum = FPNumber.ZERO;
    for (const { validators } of rewards) {
      for (const { address, value } of validators) {
        totals.set(address, (totals.get(address) ?? FPNumber.ZERO).add(value));
        sum = sum.add(value);
      }
    }

    const payouts = rewards.map(({ era, page, validators }) => ({
      era, ...(page === undefined ? {} : { page }), validators: validators.map(({ address }) => address),
    }));
    const individual = rewards.length > 1 && rewards.some(row => row.directOnly)
      ? rewards.map(({ validators }, index) => ({
          payouts: [payouts[index]], sum: validators[0].value,
          validators: [{ address: validators[0].address, rewards: validators[0].value }],
        }))
      : undefined;
    return {
      sum: sum.toString(),
      payouts,
      individual,
      validators: Array.from(totals, ([address, amount]) => ({ address, rewards: amount.toString() })),
    };
  }

  public getValidatorsInformation(
    validatorsAddress: string[],
    validators: FWValidatorInfoFull[]
  ): FWValidatorInfoFull[] {
    return validators.filter(({ address }) => validatorsAddress.includes(address));
  }

  public async getValidators(network: NetworkName): Promise<FWValidatorInfoFull[]> {
    const { precision } = getUtilityProps(network, this.state);

    const validatorsInfo = await apiSora.staking.getValidatorsInfo();

    const validators: FWValidatorInfoFull[] = validatorsInfo.map((validator) => {
      const info = validator.identity?.info;

      const name = info?.display || info?.legal || cut(validator.address);
      const description = info?.twitter || info?.web || 'no validator info';

      const stake = Object.fromEntries(
        Object.entries(validator.stake).map(([key, value]) => [
          key,
          FPNumber.fromCodecValue(value, precision).toString(),
        ])
      );

      return { ...validator, name, description, stake } as FWValidatorInfoFull;
    });

    return validators;
  }

  public getALerts(myStakingInfo: Omit<MyStakingInfo, 'alerts'>, minBond: number) {
    const alerts = [];
    const { redeemAmount, myValidators, totalStake } = myStakingInfo;
    const isRedeem = redeemAmount !== '0';
    const isNeedBondExtra = +totalStake < minBond;
    const electedValidators = myValidators.filter(({ isActive }) => isActive);
    const waitingValidators = myValidators.filter(({ isWaiting }) => isWaiting);

    const isEmptyValidators = myValidators.length === 0;
    const isEmptyElectedValidators = electedValidators.length === 0;
    const isWaitingValidators = waitingValidators.length !== 0;

    if (isRedeem) alerts.push({ name: 'redeem', timespan: Date.now(), formName: 'showRedeemForm' });

    if (isNeedBondExtra) alerts.push({ name: 'bondMoreTokens', timespan: Date.now(), formName: 'showBondExtraForm' });

    // Если нет избранных валидаторов
    if (isEmptyValidators)
      alerts.push({ name: 'emptyValidators', timespan: Date.now(), formName: 'showYourValidatorsForm' });
    else {
      // Если нет активных валидаторов и нет валидаторов в режиме ожидания(то есть все валидаторы неактивны)
      if (isEmptyElectedValidators && !isWaitingValidators)
        alerts.push({ name: 'emptyElectedValidators', timespan: Date.now(), formName: 'showYourValidatorsForm' });
      // Если есть валидаторы в режиме ожидания
      else if (isWaitingValidators)
        alerts.push({ name: 'waitingForNextEra', timespan: Date.now(), formName: 'showYourValidatorsForm' });
    }

    return alerts;
  }

  public async getStashByController(address: string) {
    return await apiSora.staking.getStashByController(address);
  }

  public async getMinNominatorBond(validators: FWValidatorInfoFull[], networkName: NetworkName) {
    let min: bigint | undefined;
    for (const { isOversubscribed, nominators } of validators) {
      if (!isOversubscribed || !nominators.length) return apiSora.staking.getMinNominatorBond();
      const cutoff = BigInt(nominators[nominators.length - 1].value);
      if (min === undefined || cutoff < min) min = cutoff;
    }
    if (min === undefined) return apiSora.staking.getMinNominatorBond();
    const precision = getUtilityProps(networkName, this.state).precision;

    return FPNumber.fromCodecValue(min + 1n, precision).toNumber();
  }

  public getMaxNominations() {
    return apiSora.staking.getMaxNominations();
  }

  public getUnbondPeriod() {
    return apiSora.staking.getUnbondPeriod();
  }

  public maxNominatorRewardedPerValidator() {
    return apiSora.staking.getMaxNominatorRewardedPerValidator();
  }

  public async getPayoutsFee({ payouts, network }: GetPayoutsFeeRequest) {
    const precision = getUtilityProps(network, this.state).precision;
    const selectedAddress = IS_EXTENSION ? this.state.getAccountAddress() : '';
    const checkAccount = () => {
      if (IS_EXTENSION && this.state.getAccountAddress() !== selectedAddress) {
        throw new Error('The staking account changed. Select the wallet and review the request again.');
      }
    };
    const destination = await this.recoveryPayoutDestination(selectedAddress);
    checkAccount();
    const fee = await apiSora.staking.getPayoutNetworkFee({ payouts, ...destination });
    checkAccount();

    return FPNumber.fromCodecValue(fee, precision).toString();
  }

  public async getNominateNetworkFee({ validators, network }: GetNominateNetworkFeeRequest) {
    const precision = getUtilityProps(network, this.state).precision;

    const fee = await apiSora.staking.getNominateNetworkFee({ validators });

    return FPNumber.fromCodecValue(fee, precision).toString();
  }

  public async getBondAndNominateNetworkFee({ validators, payoutAddress, from, networkName, amount }: RequestBond) {
    const precision = getUtilityProps(networkName, this.state).precision;

    const fee = await apiSora.staking.getBondAndNominateNetworkFee({
      validators,
      controller: from,
      payee: payoutAddress === '' ? from : payoutAddress,
      value: amount,
    });

    return FPNumber.fromCodecValue(fee, precision).toString();
  }

  public async makeStaking({ params, type }: MakeStakingRequest): Promise<BasicTxResponse> {
    // Staking signs with the SORA SDK's active pair, not params.from. Bind both
    // to the selected account and keep that binding across runtime readiness.
    const pair = apiSora.account?.pair;
    const assertSigningAccount = () => {
      if (!IS_EXTENSION) return;
      const selectedAddress = this.state.getAccountAddress();
      const formatAddress = (address: string) => apiSora.formatAddress(address);
      const recoveryAction = isRecoveryStakingAction(type);
      assertWalletAllowsRecoveryAction(this.state.keyringService.getAllAccounts(), selectedAddress, recoveryAction);
      assertWalletAllowsRecoveryAction(this.state.keyringService.getAllAccounts(), params.from, recoveryAction);
      if (!isCapturedSoraPairStillSelected(pair, apiSora.account?.pair, selectedAddress, formatAddress) ||
        !isLocallySignableSelectedSoraPair(pair, params.from, formatAddress)) {
        throw new Error('The staking account changed. Select the wallet and review the request again.');
      }
    };
    assertSigningAccount();
    const { networkName } = params;
    const apiProps = this.state.getSubstrateApiMap[networkName.toLowerCase()];
    const isReady = await apiProps.api?.isReady;

    if (!isReady) return { status: false };

    assertSigningAccount();
    apiSora.shouldPairBeLocked = false;

    if (type === 'bond') return this.bondAndNominate(params as RequestBond);

    if (type === 'bondExtra') return this.bondExtra(params as RequestBondExtra);

    if (type === 'unbond') return this.unbond(params as RequestUnbond);

    if (type === 'rebond') return this.rebond(params as RequestRebond);

    if (type === 'redeem') return this.withdrawUnbonded(params as RequestWithdrawUnbonded);

    if (type === 'nominate') return this.nominate(params as RequestNominate);

    if (type === 'setController') return this.setControllerAccount(params as RequestSetControllerAccount);

    if (type === 'setPayee') return this.setPayee(params as RequestSetPayee);

    if (type === 'payoutRewards') return this.payoutRewards(params as RequestPayoutRewards, assertSigningAccount);

    return {
      status: false,
      errors: [{ message: '[STAKING] unknown operation', code: BasicTxErrorCode.INVALID_PARAM }],
    };
  }

  public async bondAndNominate(params: RequestBond): Promise<BasicTxResponse> {
    const { amount, payoutAddress, from, validators } = params;

    const payee = payoutAddress === '' ? from : payoutAddress;

    try {
      await apiSora.staking.bondAndNominate({ value: amount, controller: from, payee, validators }); // Controller аккаунт по умолчанию это Stash
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Bond failed: ${ex}`;

      console.info('[STAKING] Bond failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.BOND_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async bondExtra(params: RequestBondExtra): Promise<BasicTxResponse> {
    const { amount } = params;

    try {
      await apiSora.staking.bondExtra({ value: amount });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] BondExtra failed: ${ex}`;

      console.info('[STAKING] BondExtra failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.BONDEXTRA_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async unbond(params: RequestUnbond): Promise<BasicTxResponse> {
    const { amount } = params;

    try {
      await apiSora.staking.unbond({ value: amount });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Unbond failed: ${ex}`;

      console.info('[STAKING] Unbond failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.UNBOND_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async rebond(params: RequestRebond): Promise<BasicTxResponse> {
    const { amount } = params;

    try {
      await apiSora.staking.rebond({ value: amount });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Rebond failed: ${ex}`;

      console.info('[STAKING] Rebond failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.REBOND_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async withdrawUnbonded(params: RequestWithdrawUnbonded): Promise<BasicTxResponse> {
    const { amount } = params;

    try {
      await apiSora.staking.withdrawUnbonded({ value: amount });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] WithdrawUnbonded failed: ${ex}`;

      console.info('[STAKING] WithdrawUnbonded failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.REDEEM_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async setControllerAccount(params: RequestSetControllerAccount): Promise<BasicTxResponse> {
    const { controllerAddress } = params;

    try {
      await apiSora.staking.setController({ address: controllerAddress });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Set controller failed: ${ex}`;

      console.info('[STAKING] Set controller failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.SET_CONTROLLER_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async nominate(params: RequestNominate): Promise<BasicTxResponse> {
    const { validators } = params;

    try {
      await apiSora.staking.nominate({ validators });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Nominate failed: ${ex}`;

      console.info('[STAKING] Nominate failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.NOMINATE_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  public async setPayee(params: RequestSetPayee): Promise<BasicTxResponse> {
    const { payee } = params;

    try {
      await apiSora.staking.setPayee({ payee });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Set payee failed: ${ex}`;

      console.info('[STAKING] Set payee failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.SET_PAYEE_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }

  private async payoutRewards({ payouts, from }: RequestPayoutRewards, assertSigningAccount: () => void): Promise<BasicTxResponse> {
    try {
      const destination = await this.recoveryPayoutDestination(from);
      // Resolving live ledger/payee state adds awaits; bind the actual SDK
      // signer again before constructing the atomic set-payee/claim batch.
      assertSigningAccount();
      await apiSora.staking.payout({ payouts, ...destination });
    } catch (ex) {
      const unknown = soraSubmissionUnknownResponse(ex);
      if (unknown) return unknown;
      const message = `[STAKING] Payout rewards: ${ex}`;

      console.info('[STAKING] Payout rewards failed');

      return {
        status: false,
        errors: [
          {
            code: TransferErrorCode.PAYOUT_REWARDS_ERROR,
            message,
          },
        ],
      };
    }

    return { status: true };
  }
}
