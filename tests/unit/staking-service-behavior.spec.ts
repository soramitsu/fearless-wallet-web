import { encodeAddress } from '@polkadot/util-crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StakingService } from '@extension-base/services/staking-service';
import { TransferErrorCode } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import { SoraSubmissionUnknownError } from '@/sora/submission';
const boundary = vi.hoisted(() => ({ staking: {} as Record<string, ReturnType<typeof vi.fn>>, storage: vi.fn(), connected: false }));
vi.mock('@/sora', async () => ({ FPNumber: (await import('@/sora/number')).FPNumber, api: { get connected() { return boundary.connected; }, staking: boundary.staking, formatAddress: (value: string) => value } }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: boundary.storage } }));
vi.mock('@/extension/background/extension-base/src/background/handlers/utils', () => ({ getUtilityProps: () => ({ precision: 3 }) }));
const operations = [
  ['bondAndNominate', 'bondAndNominate', { amount: '2', from: 'alice', payoutAddress: '', validators: ['v1'] }, { value: '2', controller: 'alice', payee: 'alice', validators: ['v1'] }, TransferErrorCode.BOND_ERROR],
  ['bondExtra', 'bondExtra', { amount: '2' }, { value: '2' }, TransferErrorCode.BONDEXTRA_ERROR],
  ['unbond', 'unbond', { amount: '2' }, { value: '2' }, TransferErrorCode.UNBOND_ERROR],
  ['rebond', 'rebond', { amount: '2' }, { value: '2' }, TransferErrorCode.REBOND_ERROR],
  ['withdrawUnbonded', 'withdrawUnbonded', { amount: '2' }, { value: '2' }, TransferErrorCode.REDEEM_ERROR],
  ['setControllerAccount', 'setController', { controllerAddress: 'bob' }, { address: 'bob' }, TransferErrorCode.SET_CONTROLLER_ERROR],
  ['nominate', 'nominate', { validators: ['v1'] }, { validators: ['v1'] }, TransferErrorCode.NOMINATE_ERROR],
  ['setPayee', 'setPayee', { payee: 'bob' }, { payee: 'bob' }, TransferErrorCode.SET_PAYEE_ERROR],
] as const;
let service: StakingService;
beforeEach(() => {
  boundary.connected = false;
  for (const name of [...operations.map(row => row[1]), 'getStashByController', 'getMyStakingInfo', 'getCurrentEra', 'getNominations', 'getElectedValidators', 'getNominatorsReward', 'getValidatorsInfo', 'getMinNominatorBond', 'getMaxNominations', 'getEraHours', 'getUnbondPeriod', 'getMaxNominatorRewardedPerValidator', 'getNominateNetworkFee', 'getBondAndNominateNetworkFee']) boundary.staking[name] = vi.fn();
  boundary.staking.getStashByController.mockResolvedValue(''); boundary.staking.getCurrentEra.mockResolvedValue(12); boundary.staking.getNominations.mockResolvedValue({ submittedIn: 11 });
  boundary.staking.getElectedValidators.mockResolvedValue([]); boundary.staking.getMaxNominatorRewardedPerValidator.mockReturnValue(2); boundary.staking.getMinNominatorBond.mockResolvedValue(1);
  boundary.storage.mockReset().mockResolvedValue({ addressBook: { sora: [{ address: 'controller', name: 'Contact controller' }, { address: 'payee', name: 'Contact payee' }] } });
  service = new StakingService({ getCurrentAddress: () => 'alice', formatAddress: ({ address }: { address: string }) => address, isSameAddress: (a: { address: string }, b: { address: string }) => a.address === b.address,
    keyringService: { getAccountName: (address: string) => address === 'alice' ? 'Alice' : undefined, getSubstrateAddress: (address: string) => address, getEthereumAddress: () => '' }, getSubstrateApiMap: { sora: { api: { isReady: Promise.resolve(true) } } },
  } as unknown as State);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('staking operation outcomes', () => {
  for (const [method, sdkMethod, params, expected, code] of operations) {
    it(`${method} forwards the approved payload`, async () => {
      await expect(service[method](params as never)).resolves.toEqual({ status: true });
      expect(boundary.staking[sdkMethod]).toHaveBeenCalledExactlyOnceWith(expected);
    });
    it(`${method} reports a rejected operation with its own error code`, async () => {
      boundary.staking[sdkMethod].mockRejectedValueOnce(new Error('dispatch rejected'));
      await expect(service[method](params as never)).resolves.toMatchObject({ status: false, errors: [{ code, message: expect.stringContaining('dispatch rejected') }] });
    });
    it(`${method} preserves an unknown broadcast outcome rather than inviting a blind retry`, async () => {
      boundary.staking[sdkMethod].mockRejectedValueOnce(new SoraSubmissionUnknownError('0x' + 'ab'.repeat(32)));
      await expect(service[method](params as never)).resolves.toEqual({ status: false, outcome: 'unknown', transactionHash: 'ab'.repeat(32), errors: [{ message: 'sora_broadcast_ambiguous' }] });
    });
  }
  it('preserves an explicitly selected payout recipient', async () => {
    await service.bondAndNominate({ amount: '2', from: 'alice', payoutAddress: 'payee', validators: ['v1'] } as never);
    expect(boundary.staking.bondAndNominate).toHaveBeenCalledWith(expect.objectContaining({ payee: 'payee' }));
  });
  it.each([['', 'alice'], ['payee', 'payee']])('quotes the same payout destination as submission for "%s"', async (payoutAddress, payee) => {
    boundary.staking.getBondAndNominateNetworkFee.mockResolvedValue('125');
    const request = { networkName: 'sora', from: 'alice', payoutAddress, amount: '2', validators: ['v1'], isMobile: false };
    await service.getBondAndNominateNetworkFee(request);
    expect(boundary.staking.getBondAndNominateNetworkFee).toHaveBeenCalledExactlyOnceWith({
      validators: request.validators, controller: request.from, payee, value: request.amount,
    });
  });
  it('converts runtime fees at the chain precision and retains controller and validator arguments', async () => {
    boundary.staking.getNominateNetworkFee.mockResolvedValue('125'); boundary.staking.getBondAndNominateNetworkFee.mockResolvedValue('250');
    expect(await service.getNominateNetworkFee({ network: 'sora', validators: ['v1'] })).toBe('0.125');
    expect(await service.getBondAndNominateNetworkFee({ networkName: 'sora', from: 'alice', payoutAddress: 'payee', amount: '2', validators: ['v1'], isMobile: false })).toBe('0.25');
    expect(boundary.staking.getBondAndNominateNetworkFee).toHaveBeenCalledWith({ validators: ['v1'], controller: 'alice', payee: 'payee', value: '2' });
  });
});

describe('validator and reward data', () => {
  it('formats validator identity, fallback labels and codec stakes', async () => {
    boundary.staking.getValidatorsInfo.mockResolvedValue([
      { address: 'v1', identity: { info: { display: 'Validator one', twitter: '@one' } }, stake: { total: '12345', own: '1000' } },
      { address: 'v2', identity: { info: { legal: 'Validator two', web: 'https://two.example' } }, stake: { total: '2345' } },
      { address: 'v3', stake: { total: '0' } },
    ]);
    const validators = await service.getValidators('sora');
    expect(validators[0]).toMatchObject({ name: 'Validator one', description: '@one', stake: { total: '12.345', own: '1' } });
    expect(validators[1]).toMatchObject({ name: 'Validator two', description: 'https://two.example' });
    expect(validators[2].description).toBe('no validator info'); expect(validators[2].name).toBeTruthy();
    expect(service.getValidatorsInformation(['v2'], validators)).toEqual([validators[1]]);
  });
  it('returns safe defaults when a requested runtime is unavailable', async () => {
    const [params] = await service.getStakingParams({ networks: ['missing'] });
    expect(params).toMatchObject({ network: 'missing', apy: 0, minBond: 0, validators: [], activeStake: '0' });
    expect(boundary.staking.getValidatorsInfo).not.toHaveBeenCalled();
  });
  it('reports unavailable position data when SORA is missing or disconnected', async () => {
    const request = { networks: ['sora'], requirePositions: true };
    await expect(service.getStakingParams({ ...request, networks: ['missing'] })).rejects.toThrow('Staking positions unavailable');
    await expect(service.getStakingParams(request)).rejects.toThrow('Staking positions unavailable');
    expect(boundary.staking.getValidatorsInfo).not.toHaveBeenCalled();

    boundary.connected = true;
    boundary.staking.getValidatorsInfo.mockResolvedValue([]);
    boundary.staking.getMyStakingInfo.mockResolvedValue({ controller: 'alice', payee: 'payee', myValidators: [], totalStake: '0', redeemAmount: '0' });
    await expect(service.getStakingParams(request)).resolves.toMatchObject([{ network: 'sora', totalStake: '0' }]);
  });
  it('sums rewards exactly across eras and preserves each payout validator', async () => {
    boundary.staking.getNominatorsReward.mockResolvedValue([{ era: '10', validators: [{ address: 'v1', value: '0.1' }, { address: 'v2', value: '0.2' }] }, { era: '11', validators: [{ address: 'v1', value: '0.3' }] }]);
    boundary.staking.getValidatorsInfo.mockResolvedValue([{ address: 'v1', stake: {} }, { address: 'v2', stake: {} }]);
    expect(await service.getRewards({ address: 'alice', network: 'sora' })).toMatchObject({ sum: '0.6', payouts: [{ era: '10', validators: ['v1','v2'] }, { era: '11', validators: ['v1'] }], validators: [{ address: 'v1', rewards: '0.4' }, { address: 'v2', rewards: '0.2' }] });
    boundary.staking.getNominatorsReward.mockResolvedValue([]);
    expect(await service.getRewards({ address: 'alice', network: 'sora' })).toMatchObject({ sum: '0', payouts: [], validators: [] });
  });
  it.each([true, false])('preserves exact VAL claim pages and respects single-call requirements (%s)', async directOnly => {
    boundary.staking.getNominatorsReward.mockResolvedValue([0, 2].map(page => ({
      era: '11', page, directOnly, validators: [{ address: 'v1', value: page ? '0.2' : '0.1' }],
    })));
    const result = await service.getRewards({ address: 'alice', network: 'sora' });
    const payouts = [0, 2].map(page => ({ era: '11', validators: ['v1'], page }));
    expect(result.payouts).toEqual(payouts);
    expect(result.sum).toBe('0.3');
    expect(result.individual).toEqual(directOnly ? [
      { payouts: [payouts[0]], sum: '0.1', validators: [{ address: 'v1', rewards: '0.1' }] },
      { payouts: [payouts[1]], sum: '0.2', validators: [{ address: 'v1', rewards: '0.2' }] },
    ] : undefined);
  });

  it('keeps historic validator IDs and rewards independently of the current validator list', async () => {
    boundary.staking.getNominatorsReward.mockResolvedValue([
      { era: '10', validators: [{ address: 'retired', value: '0.000000000000000001' }] },
      { era: '11', validators: [{ address: 'retired', value: '3' }, { address: 'active', value: '4' }] },
    ]);
    boundary.staking.getValidatorsInfo.mockResolvedValue([{ address: 'active', stake: {} }]);
    const rewards = await service.getRewards({ address: 'alice', network: 'sora' });
    expect(rewards.validators).toMatchObject([
      { address: 'retired', rewards: '3.000000000000000001' }, { address: 'active', rewards: '4' },
    ]);
    expect(rewards.sum).toBe('7.000000000000000001');
    expect(rewards.payouts[1].validators).toEqual(['retired', 'active']);
    expect(boundary.staking.getValidatorsInfo).not.toHaveBeenCalled();
  });

  it.each([true, false])('does not require current validator metadata to read rewards (empty %s)', async empty => {
    boundary.staking.getNominatorsReward.mockResolvedValue(empty ? [] : [
      { era: '3', validators: [{ address: 'retired', value: '1' }] },
    ]);
    boundary.staking.getValidatorsInfo.mockRejectedValue(new Error('metadata unavailable'));
    await expect(service.getRewards({ address: 'alice', network: 'sora' })).resolves.toMatchObject({
      sum: empty ? '0' : '1', validators: empty ? [] : [{ address: 'retired', rewards: '1' }],
    });
    expect(boundary.staking.getValidatorsInfo).not.toHaveBeenCalled();
  });

  it('separates active, waiting, inactive and oversubscribed nominations', async () => {
    boundary.staking.getElectedValidators.mockResolvedValue([
      { address: 'active', total: '100', others: [{ who: 'alice', value: '10' }] },
      { address: 'waiting', total: '0', others: [] },
      { address: 'inactive', total: '100', others: [{ who: 'other', value: '100' }] },
      { address: 'crowded', total: '100', others: [{ who: 'alice', value: '1' }, { who: 'other1', value: '10' }, { who: 'other2', value: '20' }] },
    ]);
    expect(await service.getValidatorsStatuses('alice', 'sora', ['active','waiting','inactive','crowded'])).toEqual({ validatorsActive: ['active'], validatorsWaiting: ['waiting'], validatorsInactive: ['inactive'], validatorsOversubscribed: ['crowded'] });
  });
  it('skips era, nomination and exposure reads for a wallet with no nominations', async () => {
    expect(await service.getValidatorsStatuses('alice', 'sora', [])).toEqual({
      validatorsActive: [], validatorsInactive: [], validatorsWaiting: [], validatorsOversubscribed: [],
    });
    expect(boundary.staking.getCurrentEra).not.toHaveBeenCalled();
    expect(boundary.staking.getNominations).not.toHaveBeenCalled();
    expect(boundary.staking.getElectedValidators).not.toHaveBeenCalled();
  });

  it('matches a stable exact-integer sort at every reward cutoff', async () => {
    const unit = 2n ** 100n;
    const members = ['first', 'alice', 'later', 'alice', 'last'];
    for (const stakes of [
      [unit, unit, unit + 1n, unit, 0n],
      [unit + 1n, unit, unit + 1n, unit + 2n, unit + 2n],
      [0n, 0n, 0n, 0n, 0n],
    ]) {
      const others = members.map((who, i) => ({ who, value: String(stakes[i]) }));
      const ranked = others.toSorted((a, b) => {
        const difference = BigInt(b.value) - BigInt(a.value);
        return difference < 0n ? -1 : difference > 0n ? 1 : 0;
      });
      boundary.staking.getElectedValidators.mockResolvedValue([{ address: 'val', total: '1', others }]);
      for (let limit = 0; limit <= others.length; limit++) {
        boundary.staking.getMaxNominatorRewardedPerValidator.mockReturnValue(limit);
        const statuses = await service.getValidatorsStatuses('alice', 'sora', ['val']);
        const paid = limit === 0 || ranked.findIndex(({ who }) => who === 'alice') < limit;
        expect(statuses.validatorsActive).toEqual(paid ? ['val'] : []);
        expect(statuses.validatorsOversubscribed).toEqual(paid ? [] : ['val']);
      }
    }
  });

  it('preserves election and nomination order and compares encoded accounts case-sensitively', async () => {
    const others = [{ who: 'other', value: '2' }, { who: 'alice', value: '1' }];
    boundary.staking.getMaxNominatorRewardedPerValidator.mockReturnValue(1);
    boundary.staking.getElectedValidators.mockResolvedValue([
      { address: 'A', total: '3', others },
      { address: 'B', total: '3', others },
      { address: 'C', total: '1', others: [{ who: 'Alice', value: '1' }] },
    ]);
    expect(await service.getValidatorsStatuses('alice', 'sora', ['C', 'B', 'a', 'A'])).toEqual({
      validatorsOversubscribed: ['A', 'B'], validatorsInactive: ['C', 'a'], validatorsActive: [], validatorsWaiting: [],
    });
  });

  it('never calls a nominee absent from the elected set active', async () => {
    expect(await service.getValidatorsStatuses('alice', 'sora', ['unelected'])).toMatchObject({ validatorsActive: [], validatorsInactive: ['unelected'] });
    boundary.staking.getNominations.mockResolvedValue({ submittedIn: 12 });
    expect(await service.getValidatorsStatuses('alice', 'sora', ['unelected'])).toMatchObject({ validatorsActive: [], validatorsWaiting: ['unelected'] });
  });
  it('uses the runtime minimum when validators or nominator positions are absent', async () => {
    expect(await service.getMinNominatorBond([], 'sora')).toBe(1);
    expect(await service.getMinNominatorBond([{ isOversubscribed: true, nominators: [] }] as never, 'sora')).toBe(1);
    expect(await service.getMinNominatorBond([{ isOversubscribed: false, nominators: [] }] as never, 'sora')).toBe(1);
    expect(await service.getMinNominatorBond([{ isOversubscribed: true, nominators: [{ value: '1000' }] }, { isOversubscribed: true, nominators: [{ value: '2000' }] }] as never, 'sora')).toBe(1.001);
  });
  it('adds one base unit before converting the minimum bond to display precision', async () => {
    const cutoff = 9007199254740993n;
    const info = [{ isOversubscribed: true, nominators: [{ value: cutoff.toString() }] }];
    expect(await service.getMinNominatorBond(info as never, 'sora')).toBe(9007199254740.994);
  });
  it('resolves stash, controller and payee names and emits exact validator statuses', async () => {
    boundary.staking.getStashByController.mockResolvedValue('alice');
    boundary.staking.getMyStakingInfo.mockResolvedValue({ controller: 'controller', payee: 'payee', myValidators: ['v1'], totalStake: '10', redeemAmount: '0' });
    vi.spyOn(service, 'getValidatorsStatuses').mockResolvedValue({ validatorsActive: [], validatorsInactive: [], validatorsWaiting: [], validatorsOversubscribed: ['v1'] });
    const info = await service.getMyStakingInfo('sora', [{ address: 'v1' }] as never, 1);
    expect(info).toMatchObject({ stashAddress: 'alice', stashName: 'Alice', controllerName: 'Contact controller', payeeName: 'Contact payee', isOtherController: true, isOtherPayee: true, myValidators: [{ address: 'v1', status: 'oversubscribed', isOversubscribed: true }] });
  });
  it.each(['Stash', 'Staked', 'Controller'])('resolves controller-owned %s payout names to the actual wallet', async payee => {
    boundary.staking.getStashByController.mockResolvedValue('stash');
    boundary.staking.getMyStakingInfo.mockResolvedValue({ controller: 'alice', payee, myValidators: [], totalStake: '10', redeemAmount: '0' });
    const info = await service.getMyStakingInfo('sora', [], 1);
    expect(info.isController).toBe(true); expect(info.payeeAddress).toBe(payee === 'Controller' ? 'alice' : 'stash');
    expect(info.controllerName).toBe('Alice');
  });
  it.each([
    [{ redeemAmount: '2', totalStake: '0', myValidators: [] }, ['redeem','bondMoreTokens','emptyValidators']],
    [{ redeemAmount: '0', totalStake: '10', myValidators: [{ isActive: false, isWaiting: false }] }, ['emptyElectedValidators']],
    [{ redeemAmount: '0', totalStake: '10', myValidators: [{ isWaiting: true }] }, ['waitingForNextEra']],
    [{ redeemAmount: '0', totalStake: '10', myValidators: [{ isActive: true }] }, []],
  ])('shows only actionable alerts for %s', (info, names) => {
    expect(service.getALerts(info as never, 1).map(alert => alert.name)).toEqual(names);
  });
});

describe('staking account labels', () => {
  const key = (index: number, prefix = 69) => encodeAddress(new Uint8Array(32).fill(index), prefix);
  const stash = key(1);
  const controller = key(2);
  const payee = key(3);
  const info = (destination = payee, manager = controller) => {
    boundary.staking.getMyStakingInfo.mockResolvedValue({
      controller: manager, payee: destination, myValidators: [], totalStake: '10', redeemAmount: '0',
    });
    return service.getMyStakingInfo('sora mainnet', [], 1);
  };

  it('prefers wallet names and local labels over shared entries across SS58 prefixes', async () => {
    boundary.storage.mockResolvedValue({ addressBook: {
      all: [
        { name: 'Shared controller', address: key(2, 42) },
        { name: ' Shared payee ', address: key(3, 42) },
      ],
      'Sora Mainnet': [
        { name: 'Contact', address: 'alice' },
        { name: 'Local controller', address: key(2, 0) },
      ],
      'SORA test': [{ name: 'Wrong network', address: payee }],
    } });
    expect(await info()).toMatchObject({
      stashName: 'Alice', controllerName: 'Local controller', payeeName: 'Shared payee',
      controllerAddress: controller, payeeAddress: payee, isOtherPayee: true,
    });
  });

  it('ignores malformed entries, blank names and addresses with incorrect case', async () => {
    boundary.storage.mockResolvedValue({ addressBook: {
      'sora mainnet': [
        null, { address: 7 }, { address: payee, name: {} }, { address: payee, name: '  ' },
        { address: payee.toLowerCase(), name: 'Incorrect' }, { address: payee, name: 'Payee' },
      ],
      all: [{ address: controller, name: 'Controller contact' }],
    } });
    expect(await info()).toMatchObject({ controllerName: 'Controller contact', payeeName: 'Payee' });
  });

  it.each([undefined, null, 'broken', { 'sora mainnet': {}, all: null }])(
    'keeps staking data when the address book is absent or malformed (%j)', async (addressBook) => {
      boundary.storage.mockResolvedValue({ addressBook });
      expect(await info()).toMatchObject({ stashName: 'Alice', controllerName: controller, payeeName: payee, totalStake: '10' });
    },
  );

  it('keeps staking data on a failed storage read', async () => {
    boundary.storage.mockRejectedValue(new Error('storage unavailable'));
    expect(await info()).toMatchObject({ stashName: 'Alice', controllerName: controller, payeeName: payee });
  });

  it('does not let an unresponsive address book block staking positions', async () => {
    vi.useFakeTimers();
    try {
      const read = Promise.withResolvers<object>();
      boundary.storage.mockReturnValue(read.promise);
      const pending = info();
      await vi.advanceTimersByTimeAsync(3_000);
      const result = await Promise.race([pending, Promise.resolve('still pending')]);
      read.resolve({ addressBook: {} });
      await pending;
      expect(result).toMatchObject({ stashName: 'Alice', payeeName: payee });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['Staked', 'Stash'])('resolves the %s reward role while viewing the stash account', async (role) => {
    expect(await info(role)).toMatchObject({
      payee: role, payeeAddress: 'alice', payeeName: 'Alice', isOtherPayee: false, isOtherController: true,
    });
  });

  it('resolves a distinct controller as the payee while viewing the stash account', async () => {
    boundary.storage.mockResolvedValue({ addressBook: { all: [{ address: key(2, 42), name: 'Manager' }] } });
    expect(await info('Controller')).toMatchObject({
      payee: 'Controller', payeeAddress: controller, controllerName: 'Manager', payeeName: 'Manager', isOtherPayee: true,
    });
  });

  it('treats a differently prefixed stash payout as the same account when viewing its controller', async () => {
    boundary.staking.getStashByController.mockResolvedValue(stash);
    boundary.storage.mockResolvedValue({ addressBook: { all: [{ address: key(1, 0), name: 'Stash contact' }] } });
    expect(await info(key(1, 42), 'alice')).toMatchObject({
      stashName: 'Stash contact', payeeName: 'Stash contact', isController: true, isOtherPayee: false,
    });
  });

  it('never offers the None payout role as a history address', async () => {
    expect(await info('None')).toMatchObject({ payee: 'None', payeeAddress: '', payeeName: 'None', isOtherPayee: false });
  });
});
