import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InputsForm from '@/screens/pools/InputsForm.vue';
const boundary = vi.hoisted(() => ({ quote: vi.fn() }));
vi.mock('@/extension/messaging', () => ({ getAmountPoolValue: boundary.quote }));
// XOR and VAL have trusted registry prices of 2 and 3 (priced as the portfolio prices them; swap-pool-price.spec.ts).
const sora = vi.hoisted(() => ({ name: 'sora', ecosystem: 'substrate', assets: [{ id: 'xor', priceId: 'xor' }, { id: 'val', priceId: 'val' }] }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ getNetwork: () => sora, assetsPrice: { tokenPriceMap: { xor: 2, val: 3 } } }) }));
const wrappers: VueWrapper[] = [];
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
beforeEach(() => { boundary.quote.mockReset().mockImplementation(async ({ amount1, amount2, isExchangeB }) => String(isExchangeB ? +amount2 / 2 : +amount1 * 2)); });
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()));
function form(type = 'addLiquidity', extra = {}) {
  const poolParams = { network: 'sora', asset1: { id: 'xor', name: 'XOR', priceId: 'xor', reserve: '100', transferableAmount: '10', tokenBalance: '8' }, asset2: { id: 'val', name: 'VAL', priceId: 'val', reserve: '200', transferableAmount: '20', tokenBalance: '16' } };
  const wrapper: VueWrapper<InstanceType<typeof InputsForm>> = shallowMount(InputsForm, { props: { poolParams, extrinsicType: type, amount1: '', amount2: '', isExchangeB: false, fee: '0.1', currency1: { balances: [{ id: 'xor', name: 'sora', transferable: '10', isUtility: true, precision: 18 }] }, currency2: { balances: [{ id: 'val', name: 'sora', transferable: '20', isUtility: false, precision: 18 }] },
    'onUpdate:amount1': value => { void wrapper.setProps({ amount1: value }); }, 'onUpdate:amount2': value => { void wrapper.setProps({ amount2: value }); }, 'onUpdate:isExchangeB': value => { void wrapper.setProps({ isExchangeB: value }); }, ...extra,
  }, global: { stubs: { SelectInput: { name: 'SelectInput', props: ['amount', 'asset', 'totalAmount', 'value'], template: `<input :value="amount" @input="$emit('update:amount', $event.target.value)" />` }, Icon: true, EllipseButton: { template: '<button>Max</button>' }, Slider: true } } });
  wrappers.push(wrapper); return { wrapper, vm: wrapper.vm as any, poolParams };
}
async function enter(wrapper: VueWrapper, index: number, value: string) { await wrapper.findAll('input')[index].setValue(value); await flushPromises(); }

describe('liquidity amount inputs', () => {
  it('quotes proportional add-liquidity amounts from either side and displays fiat cost', async () => {
    const { wrapper, vm } = form(); await enter(wrapper, 0, '3');
    expect(wrapper.props('amount2')).toBe('6'); expect(vm.value1.toString()).toBe('6'); expect(vm.value2.toString()).toBe('18'); expect(vm.transferableAmount1).toBe('10');
    await enter(wrapper, 1, '8'); expect(wrapper.props('amount1')).toBe('4'); expect(wrapper.props('isExchangeB')).toBe(true);
    await enter(wrapper, 1, ''); expect(wrapper.props('amount1')).toBe('0'); expect(boundary.quote).not.toHaveBeenCalled();
  });
  it('preserves the other amount when creating a pool with no reserves', async () => {
    const { wrapper, poolParams } = form(); await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, reserve: '0' }, asset2: { ...poolParams.asset2, reserve: '0' } } });
    await enter(wrapper, 0, '2'); expect(wrapper.props('amount2')).toBe(''); await enter(wrapper, 1, '5'); expect(wrapper.props('amount1')).toBe('2');
  });
  it('reserves the network fee for utility-token Max and uses the full non-utility balance', async () => {
    const { wrapper, vm } = form(); vm.setMax(false); await flushPromises(); expect(wrapper.props('amount1')).toBe('9.9'); expect(wrapper.props('amount2')).toBe('19.8');
    vm.setMax(true); await flushPromises(); expect(wrapper.props('amount2')).toBe('20'); expect(wrapper.props('amount1')).toBe('10');
  });
  it.each([0, 1])('quotes withdrawal input %s and derives the percentage of available liquidity', async index => {
    const { wrapper, vm } = form('removeLiquidity'); await enter(wrapper, index, index ? '8' : '4');
    expect(wrapper.props('amount1')).toBe('4'); expect(wrapper.props('amount2')).toBe('8'); expect(vm.percent).toBe(50);
    expect(boundary.quote).toHaveBeenLastCalledWith(expect.objectContaining({ assetId1: 'xor', assetId2: 'val', networkName: 'sora', isExchangeB: Boolean(index) }));
  });
  it('sets both withdrawal amounts with the slider and recomputes on available-balance changes', async () => {
    const { wrapper, vm, poolParams } = form('removeLiquidity'); vm.updatePercent(25); await flushPromises();
    expect(wrapper.props('amount1')).toBe('2'); expect(wrapper.props('amount2')).toBe('4'); expect(boundary.quote).not.toHaveBeenCalled();
    await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, tokenBalance: '12' }, asset2: { ...poolParams.asset2, tokenBalance: '24' } } }); await flushPromises();
    expect(wrapper.props('amount1')).toBe('3'); expect(wrapper.props('amount2')).toBe('6');
    vm.setMax(false); await flushPromises(); expect(wrapper.props('amount1')).toBe('12'); expect(vm.percentIsMax).toBe(true);
  });
  it.each([0, 1])('clamps a withdrawal exceeding balance on input %s to Max', async index => {
    const { wrapper, vm } = form('removeLiquidity'); await enter(wrapper, index, '999');
    expect(wrapper.props('amount1')).toBe('8'); expect(wrapper.props('amount2')).toBe('16'); expect(vm.percent).toBe(100);
  });
  it('ignores stale withdrawal quotes after the user edits again', async () => {
    const old = deferred<string>(), current = deferred<string>(); boundary.quote.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const { wrapper } = form('removeLiquidity'); await enter(wrapper, 0, '1'); await enter(wrapper, 0, '3');
    current.resolve('6'); await flushPromises(); old.resolve('2'); await flushPromises(); expect(wrapper.props('amount2')).toBe('6');
  });
  it('ignores an outstanding quote when the user moves the percentage slider', async () => {
    const pending = deferred<string>(); boundary.quote.mockReturnValueOnce(pending.promise);
    const { wrapper, vm } = form('removeLiquidity'); await enter(wrapper, 0, '1'); vm.updatePercent(50); await flushPromises();
    pending.resolve('2'); await flushPromises(); expect(wrapper.props('amount1')).toBe('4'); expect(wrapper.props('amount2')).toBe('8');
  });
  it('contains quote failures and clears the derived amount', async () => {
    boundary.quote.mockRejectedValueOnce(new Error('offline'));
    const { wrapper } = form('removeLiquidity'); await enter(wrapper, 0, '1'); expect(wrapper.props('amount2')).toBe('');
  });
  it('keeps zero-liquidity percentages finite', async () => {
    const { wrapper, vm, poolParams } = form('removeLiquidity'); await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, tokenBalance: '0' }, asset2: { ...poolParams.asset2, tokenBalance: '0' } } });
    await wrapper.setProps({ amount1: '0' }); await flushPromises(); expect(vm.percent).toBe(0); expect(wrapper.props('amount2')).toBe('0');
  });
  it('does not publish an outstanding quote after unmount', async () => {
    const pending = deferred<string>(); boundary.quote.mockReturnValueOnce(pending.promise);
    const { wrapper } = form('removeLiquidity'); await enter(wrapper, 0, '1'); wrapper.unmount(); const count = wrapper.emitted('update:amount2')?.length ?? 0;
    pending.resolve('2'); await flushPromises(); expect(wrapper.emitted('update:amount2')?.length ?? 0).toBe(count);
  });

  it('uses the token precision for a proportional deposit and recalculates when reserves move', async () => {
    const { wrapper, poolParams } = form('addLiquidity', {
      currency2: { balances: [{ name: 'sora', precision: 6 }] },
    });
    await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, reserve: '3' } } });
    await enter(wrapper, 0, '1');
    expect(wrapper.props('amount2')).toBe('66.666666');
    await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, reserve: '20' } } });
    await flushPromises();
    expect(wrapper.props('amount2')).toBe('10');
  });

  it('recalculates an existing deposit even when only the reserve ratio changes', async () => {
    const { wrapper, poolParams } = form();
    await enter(wrapper, 1, '8');
    await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, reserve: '50' } } });
    await flushPromises();
    expect(wrapper.props('amount1')).toBe('2');
    expect(wrapper.props('amount2')).toBe('8');
  });

  it('keeps the smallest representable amount when two tiny reserves cancel', async () => {
    const { wrapper, poolParams } = form();
    const unit = '0.000000000000000001';
    await wrapper.setProps({ poolParams: {
      ...poolParams, asset1: { ...poolParams.asset1, reserve: unit }, asset2: { ...poolParams.asset2, reserve: unit },
    } });
    await enter(wrapper, 0, unit);
    expect(wrapper.props('amount2')).toBe(unit);
  });

  it('keeps Max exact above the safe integer limit', async () => {
    const { wrapper, vm } = form('addLiquidity', {
      currency1: { balances: [{ name: 'sora', precision: 18, transferable: '9007199254740993.000000000000000002', isUtility: true }] },
      fee: '0.000000000000000001',
    });
    vm.setMax(false);
    await flushPromises();
    expect(wrapper.props('amount1')).toBe('9007199254740993.000000000000000001');
    expect(wrapper.props('amount2')).toBe('18014398509481986.000000000000000002');
  });

  it('derives both amounts from a single burn for a partial withdrawal with indivisible tokens', async () => {
    const { wrapper, vm, poolParams } = form('removeLiquidity', {
      currency1: { balances: [{ name: 'sora', precision: 0 }] },
      currency2: { balances: [{ name: 'sora', precision: 6 }] },
    });
    await wrapper.setProps({ poolParams: {
      ...poolParams, position: { reserveA: '3', reserveB: '1000001', available: '10000', supply: '10000' },
      asset1: { ...poolParams.asset1, tokenBalance: '3' }, asset2: { ...poolParams.asset2, tokenBalance: '1.000001' },
    } });
    vm.updatePercent(50);
    await flushPromises();
    expect(wrapper.props('amount1')).toBe('1');
    expect(wrapper.props('amount2')).toBe('0.454545');
    expect(wrapper.emitted('update:withdrawalPercent')?.at(-1)).toEqual([50]);
    await enter(wrapper, 0, '3');
    expect(wrapper.props('amount2')).toBe('1.000001');
    expect(wrapper.emitted('update:withdrawalPercent')?.at(-1)).toEqual([100]);
    await enter(wrapper, 0, '1');
    expect(wrapper.emitted('update:withdrawalPercent')?.at(-1)).toEqual([undefined]);
  });

  it('rounds percentage withdrawals down to each token’s smallest unit', async () => {
    const { wrapper, vm, poolParams } = form('removeLiquidity', {
      currency1: { balances: [{ name: 'sora', precision: 0 }] },
      currency2: { balances: [{ name: 'sora', precision: 6 }] },
    });
    await wrapper.setProps({ poolParams: {
      ...poolParams, asset1: { ...poolParams.asset1, tokenBalance: '3' }, asset2: { ...poolParams.asset2, tokenBalance: '1.000001' },
    } });
    vm.updatePercent(50);
    await flushPromises();
    expect(wrapper.props('amount1')).toBe('1');
    expect(wrapper.props('amount2')).toBe('0.5');
    vm.updatePercent(100);
    await flushPromises();
    expect(wrapper.props('amount2')).toBe('1.000001');
  });

  it('does not show Max for a partial withdrawal that rounds to 100 percent', async () => {
    const { wrapper, vm } = form('removeLiquidity');
    await enter(wrapper, 0, '7.999');
    expect(vm.percent).toBeLessThan(100);
    expect(vm.percentIsMax).toBe(false);
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(wrapper.props('amount1')).toBe('8');
    expect(wrapper.props('amount2')).toBe('16');
  });

  it.each([0, 1])('clears the previous amount and percentage while withdrawal %s is pending', async index => {
    const { wrapper, vm } = form('removeLiquidity');
    await enter(wrapper, index, index ? '8' : '4');
    const pending = deferred<string>();
    boundary.quote.mockReturnValueOnce(pending.promise);
    await enter(wrapper, index, index ? '4' : '2');
    expect(wrapper.props(index ? 'amount1' : 'amount2')).toBe('');
    expect(vm.percent).toBe(0);
    pending.resolve(index ? '2' : '4');
    await flushPromises();
    expect(wrapper.props('amount1')).toBe('2');
    expect(wrapper.props('amount2')).toBe('4');
    expect(vm.percent).toBe(25);
  });

  it('discards an old quote when the pool position changes while it is pending', async () => {
    const pending = deferred<string>();
    boundary.quote.mockReturnValueOnce(pending.promise).mockResolvedValueOnce('3');
    const { wrapper, vm, poolParams } = form('removeLiquidity');
    await enter(wrapper, 0, '1');
    await wrapper.setProps({ poolParams: { ...poolParams, asset1: { ...poolParams.asset1, tokenBalance: '4' } } });
    await flushPromises();
    pending.resolve('2');
    await flushPromises();
    expect(wrapper.props('amount2')).toBe('3');
    expect(vm.percent).toBe(25);
  });

  it.each(['NaN', 'Infinity', '-2', 'not a quote'])('discards invalid withdrawal responses (%s)', async reply => {
    boundary.quote.mockResolvedValueOnce(reply);
    const { wrapper, vm } = form('removeLiquidity');
    await enter(wrapper, 1, '2');
    expect(wrapper.props('amount1')).toBe('');
    expect(vm.percent).toBe(0);
  });

  it('lets the user retry the same withdrawal after a quote fails', async () => {
    const { wrapper, vm } = form('removeLiquidity');
    boundary.quote.mockRejectedValueOnce(new Error('offline'));
    await enter(wrapper, 0, '1');
    await enter(wrapper, 0, '');
    expect(vm.percent).toBe(0);
    expect(boundary.quote).toHaveBeenCalledOnce();
    await enter(wrapper, 0, '1');
    expect(wrapper.props('amount2')).toBe('2');
  });

  it('ignores an expired quote even when the field still matches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = deferred<string>();
      boundary.quote.mockReturnValueOnce(pending.promise);
      const { wrapper, vm } = form('removeLiquidity');
      await enter(wrapper, 0, '1');
      await vi.advanceTimersByTimeAsync(30_001);
      pending.resolve('2');
      await flushPromises();
      expect(wrapper.props('amount2')).toBe('');
      expect(vm.percent).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not accept a withdrawal response smaller than a token unit', async () => {
    boundary.quote.mockResolvedValueOnce('0.0000001');
    const { wrapper, vm } = form('removeLiquidity', { currency2: { balances: [{ name: 'sora', precision: 6 }] } });
    await enter(wrapper, 0, '1');
    expect(wrapper.props('amount2')).toBe('');
    expect(vm.percent).toBe(0);
  });
});
