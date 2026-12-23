import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoraSubmissionUnknownError, soraSubmissionUnknownResponse } from '@/sora/submission';
const mocks = vi.hoisted(() => ({ load: vi.fn(), mutate: vi.fn(), shown: vi.fn(async () => undefined), visible: Promise.resolve() }));
const route = reactive({ query: { position: 'second' } });
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/consts/global', () => ({ CONTENT_FORM_HEIGHT: 379, IS_EXTENSION: false }));
const accounts = reactive({ accounts: [], selectedWallet: { address: 'alice' } });
vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => accounts }));
vi.mock('@/router/routes', () => ({ Components: { Pools: 'Pools' } }));
vi.mock('@/extension/messaging', () => ({ getDemeterPools: mocks.load, mutateDemeter: mocks.mutate }));
vi.mock('@/extension/messaging/outcomeShown', () => ({ outcomeShown: mocks.shown, pageVisible: () => mocks.visible }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
import FarmingPage from '@/screens/defi/FarmingPage.vue';

describe('farming Manage destination', () => {
  it.each([
    { label: 'uncertain with hash', hash: `0x${'ab'.repeat(32)}`, definite: false },
    { label: 'uncertain without hash', hash: undefined, definite: false },
    { label: 'definite rejection', hash: undefined, definite: true },
  ])('uses the correct confirmation state for $label', async ({ hash, definite }) => {
    route.query.position = '';
    mocks.mutate.mockReset().mockResolvedValue(definite
      ? { status: false, errors: [{ message: 'SORA transaction was rejected' }] }
      : soraSubmissionUnknownResponse(new SoraSubmissionUnknownError(hash)));
    mocks.load.mockResolvedValue({
      available: true, canSign: true, fees: { claim: '0.01' },
      pools: [{
        key: 'position', pooledTokens: '1', earnedRewards: '1', isRemoved: false, isFarm: true,
        baseAsset: { id: 'xor', symbol: 'XOR' }, poolAsset: { id: 'val', symbol: 'VAL' },
        rewardAsset: { id: 'pswap', symbol: 'PSWAP' }, apr: null, tvl: null, depositFee: '0',
      }],
    });
    const wrapper = mount(FarmingPage, {
      global: {
        stubs: {
          ContentForm: { template: '<main><slot /></main>' }, Scroll: { template: '<div><slot /></div>' },
          Popup: { template: '<section><slot /></section>' }, Icon: true,
          FButton: { props: ['text', 'disabled'], template: '<button :disabled="disabled">{{ text }}</button>' },
        },
      },
    });
    await flushPromises();
    const button = (text: string) => wrapper.findAll('button').find((item) => item.text() === text)!;
    await button('farmingPage.claim').trigger('click');
    await button('farmingPage.review').trigger('click');
    await button('farmingPage.confirm').trigger('click');
    await flushPromises();

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    if (definite) {
      expect(wrapper.find('[data-testid="farmingSubmissionUnknown"]').exists()).toBe(false);
      expect(wrapper.get('.form-error').text()).toBe('farmingPage.fallback.transaction');
      expect(button('farmingPage.confirm').attributes('disabled')).toBeUndefined();
      // After correcting the cause, the user can explicitly submit again.
      mocks.mutate.mockResolvedValueOnce({ status: true });
      await button('farmingPage.confirm').trigger('click');
      await flushPromises();
      expect(mocks.mutate).toHaveBeenCalledTimes(2);
    } else {
      expect(wrapper.get('[data-testid="farmingSubmissionUnknown"]').text()).toContain('assets.transactionStatusUnknownDetails');
      expect(wrapper.find('.form-error').exists()).toBe(false);
      if (hash) expect(wrapper.get('[data-testid="farmingSubmissionHash"]').text()).toBe(hash.slice(2));
      else expect(wrapper.find('[data-testid="farmingSubmissionHash"]').exists()).toBe(false);
      expect(button('farmingPage.confirm').attributes('disabled')).toBeDefined();
      await button('farmingPage.confirm').trigger('click');
      expect(mocks.mutate).toHaveBeenCalledTimes(1);
    }
    wrapper.unmount();
  });

  it('focuses the exact loaded position without selecting a similarly named pool', async () => {
    route.query.position = 'second';
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    const pool = (key: string, pooledTokens = '1') => ({
      key,
      pooledTokens,
      earnedRewards: '0',
      isRemoved: false,
      baseAsset: { symbol: 'XOR' },
      poolAsset: { symbol: 'VAL' },
      rewardAsset: { symbol: 'PSWAP' },
      apr: null,
      tvl: null,
      depositFee: '0',
    });
    mocks.load.mockResolvedValue({
      available: true,
      canSign: false,
      pools: [pool('first'), pool('second'), pool('empty', '0.00')],
    });
    const wrapper = mount(FarmingPage, {
      attachTo: document.body,
      global: {
        stubs: {
          ContentForm: { template: '<main><slot /></main>' },
          Scroll: { template: '<div><slot /></div>' },
          Icon: true,
        },
      },
    });
    await flushPromises();
    expect(document.activeElement?.getAttribute('data-position-key')).toBe('second');
    expect(wrapper.findAll('[data-position-key]')).toHaveLength(2);
    expect(scroll).toHaveBeenCalled();
    route.query.position = 'first';
    await flushPromises();
    expect(document.activeElement?.getAttribute('data-position-key')).toBe('first');
    wrapper.unmount();
  });
});

describe('farming position review', () => {
  const pool = {
    key: 'alice-position', pooledTokens: '2', earnedRewards: '0.05', isRemoved: false, isFarm: true,
    baseAsset: { id: 'xor', symbol: 'XOR' }, poolAsset: { id: 'val', symbol: 'VAL', precision: 6 },
    rewardAsset: { id: 'pswap', symbol: 'PSWAP' }, apr: null, tvl: null, depositFee: '0.000000000000000001',
  };
  const catalog = {
    available: true, canSign: true, actionsPaused: false, pools: [pool],
    fees: { claim: '0.01', deposit: '0.02', withdraw: '0.03' },
  };
  const bob = { ...catalog, pools: [{ ...pool, key: 'bob-position' }] };
  const wrappers: { unmount(): void }[] = [];
  beforeEach(() => {
    accounts.selectedWallet.address = 'alice';
    route.query.position = '';
    mocks.load.mockReset().mockResolvedValue(catalog);
    mocks.mutate.mockReset().mockResolvedValue({ status: true });
    mocks.shown.mockClear();
    mocks.visible = Promise.resolve();
  });
  afterEach(() => {
    wrappers.splice(0).forEach(wrapper => wrapper.unmount());
    vi.useRealTimers();
  });
  async function screen() {
    const wrapper = mount(FarmingPage, {
      global: { stubs: {
        ContentForm: { template: '<main><slot /></main>' }, Scroll: { template: '<div><slot /></div>' },
        Popup: { template: '<section><slot /></section>' }, Icon: true, Loader: true,
        FButton: { props: ['text', 'disabled'], template: '<button :disabled="disabled">{{ text }}</button>' },
      } },
    });
    wrappers.push(wrapper);
    await flushPromises();
    const button = (name: string) => wrapper.findAll('button').find(item => item.text() === 'farmingPage.' + name)!;
    const click = (name: string) => button(name).trigger('click');
    return { wrapper, button, click };
  }

  it('releases a stalled read and ignores its reply after a retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let finish!: (result: typeof catalog) => void;
    mocks.load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(bob);
    const { wrapper, click } = await screen();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(wrapper.find('.capability-state').exists()).toBe(true);
    await click('refresh');
    await flushPromises();
    finish(catalog);
    await flushPromises();
    expect(wrapper.get('[data-position-key]').attributes('data-position-key')).toBe('bob-position');
  });

  it('uses the latest selected wallet when an older catalog resolves last', async () => {
    let finish!: (result: typeof catalog) => void;
    mocks.load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(bob);
    const { wrapper } = await screen();
    accounts.selectedWallet.address = 'bob';
    await flushPromises();
    finish(catalog);
    await flushPromises();
    expect(wrapper.get('[data-position-key]').attributes('data-position-key')).toBe('bob-position');
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it('clears a review and its position on a wallet change even when both wallets can sign', async () => {
    const { wrapper, click } = await screen();
    await click('claim');
    await click('review');
    expect(wrapper.get('.review-lines').text()).toContain('0.01 XOR');
    mocks.load.mockResolvedValueOnce(bob);
    accounts.selectedWallet.address = 'bob';
    await flushPromises();
    expect(wrapper.find('.action-form').exists()).toBe(false);
    expect(wrapper.get('[data-position-key]').attributes('data-position-key')).toBe('bob-position');
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('does not let an older submission close a new wallet’s review or unlock its pending request', async () => {
    let finish!: (result: { status: boolean }) => void;
    mocks.mutate.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, click, button } = await screen();
    await click('claim');
    await click('review');
    await click('confirm');
    expect(button('refresh').attributes('disabled')).toBeDefined();
    mocks.load.mockResolvedValueOnce(bob);
    accounts.selectedWallet.address = 'bob';
    await flushPromises();
    await click('claim');
    await click('review');
    await click('confirm');
    finish({ status: true });
    await flushPromises();
    expect(mocks.mutate.mock.calls.map(([request]) => request.walletAddress)).toEqual(['alice', 'bob']);
    expect(wrapper.find('.review-lines').exists()).toBe(true);
    expect(button('submitting').attributes('disabled')).toBeDefined();
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  describe('tells the background that its answer is on screen', () => {
    const stopped = { status: false, outcome: 'unknown', transactionHash: 'ab'.repeat(32), errors: [{ message: 'substrate_previous_send_unresolved' }] };
    async function confirmed(answer: object, meanwhile: (wrapper: Awaited<ReturnType<typeof screen>>['wrapper']) => void = () => undefined) {
      mocks.mutate.mockResolvedValueOnce(answer);
      const { wrapper, click } = await screen();
      await click('claim');
      await click('review');
      let show!: () => void;
      mocks.visible = new Promise<void>((resolve) => { show = resolve; });
      await click('confirm');
      await flushPromises();
      expect(mocks.shown).not.toHaveBeenCalled();
      meanwhile(wrapper);
      await flushPromises();
      show();
      await flushPromises();
    }

    it.each([['the operation went through', { status: true }], ['an earlier one stopped it', stopped]])('when %s', async (_case, answer) => {
      await confirmed(answer);
      expect(mocks.shown).toHaveBeenCalledExactlyOnceWith(answer);
    });

    it.each([['the operation went through', { status: true }], ['an earlier one stopped it', stopped]])(
      'but not after the page or the wallet was left, when %s', async (_case, answer) => {
        await confirmed(answer, (wrapper) => wrapper.unmount());
        await confirmed(answer, () => { accounts.selectedWallet.address = 'bob'; });
        expect(mocks.shown).not.toHaveBeenCalled();
      }
    );

    it('but not while the position it changed cannot be read', async () => {
      const { click } = await screen();
      await click('claim');
      await click('review');
      mocks.load.mockRejectedValueOnce(new Error('offline'));
      await click('confirm');
      await flushPromises();
      expect(mocks.shown).not.toHaveBeenCalled();
    });
  });

  it('closes an open review when a refresh reports paused actions', async () => {
    const { wrapper, click } = await screen();
    await click('claim');
    await click('review');
    mocks.load.mockResolvedValueOnce({ ...catalog, actionsPaused: true });
    await click('refresh');
    await flushPromises();
    expect(wrapper.find('.action-form').exists()).toBe(false);
    expect(wrapper.find('[data-testid="farmingPaused"]').exists()).toBe(true);
  });

  it.each(['2.000000000000000001', '0.0000000000000000001', '1.0000000000000000001'])(
    'blocks withdrawals above the position or below LP precision (%s)', async amount => {
      const { wrapper, click, button } = await screen();
      await click('withdraw');
      await wrapper.get('input').setValue(amount);
      expect(button('review').attributes('disabled')).toBeDefined();
    }
  );

  it.each(['0', '0.0000000000000000001', 'NaN', ''])('blocks a missing or invalid network fee %s', async claim => {
    mocks.load.mockResolvedValueOnce({ ...catalog, fees: { ...catalog.fees, claim } });
    const { button, click } = await screen();
    await click('claim');
    expect(button('review').attributes('disabled')).toBeDefined();
  });

  it('distinguishes zero-valued rewards and deposits from positions with funds', async () => {
    mocks.load.mockResolvedValueOnce({ ...catalog, pools: [
      { ...pool, earnedRewards: '0.00' }, { ...pool, key: 'other', pooledTokens: '0.00' },
    ] });
    const { wrapper } = await screen();
    const actions = wrapper.findAll('[data-position-key]').flatMap(card =>
      card.findAll('button').filter(item => item.attributes('disabled') !== undefined).map(item => item.text()));
    expect(actions).toEqual(['farmingPage.claim', 'farmingPage.withdraw']);
  });

  it('checks the LP codec limit without rounding by one atom', async () => {
    const { wrapper, click, button } = await screen();
    await click('deposit');
    await wrapper.get('input').setValue('340282366920938463463.374607431768211456');
    expect(button('review').attributes('disabled')).toBeDefined();
    await wrapper.get('input').setValue('340282366920938463463.374607431768211455');
    expect(button('review').attributes('disabled')).toBeUndefined();
  });

  it('accepts a full withdrawal and respects the precision of a non-LP position', async () => {
    mocks.load.mockResolvedValueOnce({ ...catalog, pools: [{ ...pool, isFarm: false, isRemoved: true }] });
    const { wrapper, click, button } = await screen();
    await click('withdraw');
    await wrapper.get('input').setValue('1.0000001');
    expect(button('review').attributes('disabled')).toBeDefined();
    await wrapper.get('input').setValue('2');
    await click('review');
    await click('confirm');
    expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ operation: 'withdraw', amount: '2' }));
  });

  it('shows the exact deposit percentage and submits the reviewed LP amount, fee and wallet', async () => {
    const { wrapper, click } = await screen();
    expect(wrapper.get('.pool-card').text()).toContain('0.0000000000000001%');
    await click('deposit');
    await wrapper.get('input').setValue('1.000000000000000001');
    await click('review');
    expect(wrapper.get('.review-lines').text()).toContain('0.0000000000000001%');
    await click('confirm');
    expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      walletAddress: 'alice', amount: '1.000000000000000001', expectedFee: '0.02',
      expectedDepositFee: '0.000000000000000001',
    }));
  });
});
