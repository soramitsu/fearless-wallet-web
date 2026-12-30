import { type StakingParams } from '@extension-base/services/staking-service/types';
import type { TokenGroup } from '@extension-base/background/types/types';
import type { ValidatorInfoFull } from '@/sora/types';
import { FPNumber } from '@/sora/number';
import { type NetworkName } from '@/interfaces';

// The popup submits on mount. Its request and receipt must survive a refresh
// of the editable form, the validator catalogue or the current fee schedule.
export type StakingConfirmation<T> = {
  tx: T;
  extrinsicType: string;
  amount?: string;
  fee: string;
  feeSymbol?: string;
  currency: { symbol: string };
  firstIcon: string;
};

// A fee-only operation needs no positive amount left to send after the fee.
export function canPayStakingFee(currency: TokenGroup | undefined, network: NetworkName, fee: string): boolean {
  const balance = currency?.balances?.find(item => item.isUtility && item.name.toLowerCase() === network.toLowerCase());
  if (!balance?.transferable || typeof fee !== 'string' || !/^\d+(?:\.\d+)?$/.test(fee)) return false;
  const { precision } = balance;
  if (!Number.isInteger(precision) || precision < 0 || precision > 255 || (fee.split('.')[1]?.length ?? 0) > precision) return false;
  const available = new FPNumber(balance.transferable, precision);
  return available.isFinity() && available.gte(new FPNumber(fee, precision));
}

export function recommendedValidatorAddresses(validators: ValidatorInfoFull[], limit: number): Set<string> {
  const result = new Set<string>();
  const identities = new Set<string>();
  if (!Number.isSafeInteger(limit) || limit <= 0) return result;
  const candidates = [...validators].filter((validator) =>
    validator.blocked !== true && validator.isSlashed === false && validator.isKnownGood === true &&
    validator.isOversubscribed === false && validator.identityKey && Number.isFinite(+validator.apy) && +validator.apy > 0
  ).sort((left, right) => +right.apy - +left.apy);
  for (const validator of candidates) {
    if (identities.has(validator.identityKey!)) continue;
    identities.add(validator.identityKey!);
    result.add(validator.address);
    if (result.size === limit) break;
  }
  return result;
}

const getDefaultStakingParams = (network: NetworkName): StakingParams => ({
  network,
  apy: 0,
  unbondPeriod: 0,
  maxNominations: 0,
  minBond: 0,
  maxNominatorRewardedPerValidator: 0,
  unbond: { sum: '0', unlocking: [] },
  redeemAmount: '0',
  validators: [],
  myValidators: [],
  stashAddress: '',
  stashName: '',
  payeeAddress: '',
  payeeName: '',
  controllerAddress: '',
  controllerName: '',
  isOtherPayee: false,
  isOtherController: false,
  isController: false,
  activeStake: '0',
  totalStake: '0',
  alerts: [],
});

export { getDefaultStakingParams };
