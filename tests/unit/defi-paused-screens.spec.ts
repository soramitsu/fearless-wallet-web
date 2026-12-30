import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DemeterPoolsResponse } from '@extension-base/services/pools-service/types';
import type { PolkamarktSnapshot } from '@/defi/polkamarkt/types';

enableAutoUnmount(afterEach);

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  farming: vi.fn(),
  mutateDemeter: vi.fn(),
  snapshot: vi.fn(),
  quote: vi.fn(),
  mutatePolkamarkt: vi.fn(),
  accounts: { accounts: [], selectedWallet: { address: 'alice' }, showPolkaswapAlert: false, hidePolkaswapAlert: vi.fn() },
}));
const accounts = reactive(mocks.accounts);
const route = reactive({ query: {} as Record<string, string>, params: {} as Record<string, string> });

vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/consts/global', () => ({ CONTENT_FORM_HEIGHT: 379, IS_EXTENSION: true }));
vi.mock('@/router/routes', () => ({ Components: { Pools: 'Pools', Polkamarkt: 'Polkamarkt' } }));
vi.mock('@/extension/messaging', () => ({
  getDemeterPools: mocks.farming,
  mutateDemeter: mocks.mutateDemeter,
  getPolkamarktSnapshot: mocks.snapshot,
  getPolkamarktQuote: mocks.quote,
  mutatePolkamarkt: mocks.mutatePolkamarkt,
}));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key, tc: (key: string) => key }) }));
vi.mock('@/stores/accounts', () => ({
  useAccountsStore: () => accounts,
}));

import FarmingPage from '@/screens/defi/FarmingPage.vue';
import PolkamarktPage from '@/screens/defi/polkamarkt/PolkamarktPage.vue';

const FButton = defineComponent({
  props: { text: { type: String, default: '' } },
  emits: ['click'],
  setup(props, { attrs, emit }) {
    return () => h('button', { ...attrs, type: 'button', onClick: () => emit('click') }, props.text);
  },
});

const stubs = {
  ContentForm: { template: '<main><slot /></main>' },
  Scroll: { template: '<div><slot /></div>' },
  Icon: true,
  Loader: true,
  Popup: { template: '<div class="popup"><slot /></div>' },
  FButton,
};

const pool = (key: string, pooledTokens: string, earnedRewards: string) => ({
  key,
  pooledTokens,
  earnedRewards,
  isFarm: true,
  isRemoved: false,
  baseAsset: { id: 'xor', symbol: 'XOR' },
  poolAsset: { id: 'val', symbol: 'VAL' },
  rewardAsset: { id: 'pswap', symbol: 'PSWAP' },
  apr: '12',
  tvl: '1000',
  depositFee: '0',
});

const catalog = (overrides: Partial<DemeterPoolsResponse>) =>
  ({
    available: true,
    canSign: true,
    actionsPaused: false,
    fees: { deposit: '0.1', withdraw: '0.1', claim: '0.1' },
    pools: [pool('position', '5', '2'), pool('open', '0', '0')],
    ...overrides,
  }) as unknown as DemeterPoolsResponse;

const mountFarming = async (response: DemeterPoolsResponse) => {
  mocks.farming.mockResolvedValue(response);
  const wrapper = mount(FarmingPage, { global: { stubs } });
  await flushPromises();

  return wrapper;
};

const actionButtons = (wrapper: Awaited<ReturnType<typeof mountFarming>>) =>
  wrapper.findAll('.pool-actions button').map((button) => ({
    label: button.text(),
    disabled: button.attributes('disabled') !== undefined,
  }));

const market = {
  id: '7',
  title: 'Will XOR close above 1?',
  category: 'Crypto',
  description: 'Resolves from the SORA runtime.',
  displayStatus: 'open',
  probability: '40',
  liquidityUsd: '100',
  volumeUsd: '50',
  closeBlock: '100',
  runtimeOnly: false,
};

const snapshot = (overrides: Partial<PolkamarktSnapshot>): PolkamarktSnapshot =>
  ({
    network: 'SORA Mainnet',
    collateral: 'KUSD',
    feeAsset: 'XOR',
    currentBlock: '10',
    markets: [market],
    history: [],
    positions: [],
    trades: [],
    claimable: [
      {
        marketId: '7',
        account: 'alice',
        status: 'resolved',
        yesShares: '0',
        noShares: '0',
        netCollateralPaid: '0',
        traderPayout: '1000000000000000000',
        creatorFees: '0',
        isCreator: false,
      },
    ],
    capabilities: {
      browse: true,
      quoteBuy: true,
      quoteSell: true,
      marketState: true,
      buy: false,
      sell: false,
      claimMarket: false,
      claimCreatorFees: false,
      reasons: [],
    },
    account: { address: 'alice', signable: true, hasKusd: true, hasXorForFees: true },
    indexerStale: false,
    warnings: [],
    actionsPaused: true,
    ...overrides,
  }) as PolkamarktSnapshot;

const mountPolkamarkt = async (response: PolkamarktSnapshot, marketId = '') => {
  route.params = marketId ? { marketId } : {};
  mocks.snapshot.mockResolvedValue(response);
  const wrapper = mount(PolkamarktPage, { global: { stubs } });
  await flushPromises();

  return wrapper;
};

describe('DeFi screens paused by the release policy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accounts.selectedWallet.address = 'alice';
    accounts.showPolkaswapAlert = false;
    route.query = {};
    route.params = {};
  });

  describe('Demeter farming', () => {
    it('stays browse-only with a truthful paused notice instead of failing at submit', async () => {
      const wrapper = await mountFarming(catalog({ actionsPaused: true }));

      const notice = wrapper.get('[data-testid="farmingPaused"]');
      expect(notice.attributes('role')).toBe('status');
      expect(notice.text()).toContain('farmingPage.pausedTitle');
      expect(notice.text()).toContain('farmingPage.pausedBody');
      expect(wrapper.find('.signing-state').exists()).toBe(false);
      // Positions and pools stay visible; no action can be started.
      expect(wrapper.findAll('[data-position-key]')).toHaveLength(1);
      expect(actionButtons(wrapper).every(({ disabled }) => disabled)).toBe(true);
      expect(wrapper.find('.popup').exists()).toBe(false);
      expect(mocks.mutateDemeter).not.toHaveBeenCalled();

      await wrapper.get('[data-testid="farmingOpenPools"]').trigger('click');
      expect(mocks.push).toHaveBeenCalledWith({ name: 'Pools' });
      wrapper.unmount();
    });

    it('keeps actions available when the capability is on', async () => {
      const wrapper = await mountFarming(catalog({ actionsPaused: false }));

      expect(wrapper.find('[data-testid="farmingPaused"]').exists()).toBe(false);
      // The position card (deposit, withdraw, claim), then both active pools (deposit).
      expect(actionButtons(wrapper)).toEqual([
        { label: 'farmingPage.deposit', disabled: false },
        { label: 'farmingPage.withdraw', disabled: false },
        { label: 'farmingPage.claim', disabled: false },
        { label: 'farmingPage.deposit', disabled: false },
        { label: 'farmingPage.deposit', disabled: false },
      ]);
      wrapper.unmount();
    });

    it('still explains a watch-only wallet when nothing is paused', async () => {
      const wrapper = await mountFarming(catalog({ actionsPaused: false, canSign: false }));

      expect(wrapper.find('[data-testid="farmingPaused"]').exists()).toBe(false);
      expect(wrapper.get('.signing-state').text()).toContain('farmingPage.browseOnly');
      expect(actionButtons(wrapper).every(({ disabled }) => disabled)).toBe(true);
      wrapper.unmount();
    });
  });

  describe('Polkamarkt', () => {
    const active = () => snapshot({
      actionsPaused: false,
      capabilities: { ...snapshot({}).capabilities, buy: true, sell: true, claimMarket: true },
    });
    const quote = {
      marketId: '7', mode: 'buy', outcome: 'Yes', amount: '1',
      resultAmount: '2.000000000000000002', minimumResult: '1.980000000000000001',
      feeAmount: '0.001000000000000001', networkFee: '0.010000000000000001',
    };

    it('honors the paused state even if a cached claim capability says it is enabled', async () => {
      const wrapper = await mountPolkamarkt({ ...active(), actionsPaused: true }, '7');
      const claim = wrapper.get('.claim-card button');
      expect(claim.attributes('disabled')).toBeDefined();
      await claim.trigger('click');
      expect(mocks.mutatePolkamarkt).not.toHaveBeenCalled();
    });

    it('prevents stale actions during a refresh and after it fails, then recovers on retry', async () => {
      const wrapper = await mountPolkamarkt(active(), '7');
      await wrapper.get('.trade-ticket input').setValue('1');
      const late = Promise.withResolvers<PolkamarktSnapshot>();
      mocks.snapshot.mockReturnValueOnce(late.promise);
      await wrapper.get('.refresh').trigger('click');
      expect(wrapper.get('.claim-card button').attributes('disabled')).toBeDefined();
      expect(wrapper.get('.trade-ticket button.primary').attributes('disabled')).toBeDefined();
      late.reject(new Error('private endpoint detail'));
      await flushPromises();
      expect(wrapper.text()).toContain('polkamarktPage.loadErrorTitle');
      expect(wrapper.text()).not.toContain('private endpoint');
      expect(wrapper.get('.claim-card button').attributes('disabled')).toBeDefined();
      await wrapper.get('.refresh').trigger('click');
      await flushPromises();
      expect(wrapper.text()).not.toContain('polkamarktPage.loadErrorTitle');
      expect(wrapper.get('.claim-card button').attributes('disabled')).toBeUndefined();
      wrapper.unmount();
    });

    it('keeps the submitted outcome visible when a post-claim reload fails', async () => {
      const wrapper = await mountPolkamarkt(active(), '7');
      mocks.mutatePolkamarkt.mockResolvedValueOnce({ status: true });
      mocks.snapshot.mockRejectedValueOnce(new Error('offline'));
      await wrapper.get('.claim-card button').trigger('click');
      await flushPromises();
      expect(wrapper.text()).toContain('polkamarktPage.transactionSubmitted');
      expect(wrapper.text()).toContain('polkamarktPage.loadErrorTitle');
      expect(wrapper.text()).not.toContain('polkamarktPage.fallback.dataError');
      expect(wrapper.get('.claim-card button').attributes('disabled')).toBeDefined();
      wrapper.unmount();
    });

    it('shows an unavailable route even when other markets loaded successfully', async () => {
      const wrapper = await mountPolkamarkt(active(), '999');
      expect(wrapper.text()).toContain('polkamarktPage.marketUnavailable');
      expect(wrapper.find('.trade-ticket').exists()).toBe(false);
      wrapper.unmount();
    });

    it('offers retry after stalled initial reads and ignores late responses', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const late = Promise.withResolvers<PolkamarktSnapshot>();
      mocks.snapshot.mockReturnValueOnce(late.promise);
      const wrapper = await mountPolkamarkt(active(), '7');
      try {
        await vi.advanceTimersByTimeAsync(30_001);
        expect(wrapper.find('[data-testid="polkamarkt-error"]').exists()).toBe(true);
        await wrapper.get('.refresh').trigger('click');
        await flushPromises();
        late.resolve(snapshot({ markets: [] }));
        await flushPromises();
        expect(wrapper.find('.trade-ticket').exists()).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        wrapper.unmount();
        vi.useRealTimers();
      }
    });

    it('expires a stalled quote without blocking a new order', async () => {
      const wrapper = await mountPolkamarkt(active(), '7');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        mocks.quote.mockReturnValueOnce(new Promise(() => {}));
        await wrapper.get('.trade-ticket input').setValue('1');
        await wrapper.get('.trade-ticket button.primary').trigger('click');
        await vi.advanceTimersByTimeAsync(30_001);
        expect(wrapper.text()).toContain('polkamarktPage.fallback.quote');
        expect(wrapper.get('.trade-ticket button.primary').attributes('disabled')).toBeUndefined();
      } finally {
        wrapper.unmount();
        vi.useRealTimers();
      }
    });

    it.each(['0.0', '01', '0.0000000000000000001', '340282366920938463463.374607431768211456'])(
      'blocks an unrepresentable quote amount %s', async (amount) => {
        const wrapper = await mountPolkamarkt(active(), '7');
        await wrapper.get('.trade-ticket input').setValue(amount);
        expect(wrapper.get('.trade-ticket button.primary').attributes('disabled')).toBeDefined();
        wrapper.unmount();
      }
    );

    it('displays exact fees and minimums and includes reviewed amounts in one confirmation', async () => {
      const wrapper = await mountPolkamarkt(active(), '7');
      mocks.quote.mockResolvedValueOnce(quote);
      const submit = Promise.withResolvers<{ status: boolean }>();
      mocks.mutatePolkamarkt.mockReturnValueOnce(submit.promise);
      await wrapper.get('.trade-ticket input').setValue('1.00');
      await wrapper.get('.trade-ticket button.primary').trigger('click');
      await flushPromises();
      const preview = wrapper.get('.quote-preview');
      for (const value of [quote.minimumResult, quote.networkFee, quote.feeAmount]) expect(preview.text()).toContain(value);
      const confirm = preview.get('button');
      await Promise.all([confirm.trigger('click'), confirm.trigger('click')]);
      expect(mocks.mutatePolkamarkt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        minimumResult: quote.minimumResult, feeAmount: quote.feeAmount, networkFee: quote.networkFee,
      }));
      expect(wrapper.get('.trade-ticket button.primary').attributes('disabled')).toBeDefined();
      submit.resolve({ status: false });
      await flushPromises();
      expect(wrapper.find('.quote-preview').exists()).toBe(false);
      wrapper.unmount();
    });

    it('does not offer immediate repeat claims after an uncertain submission', async () => {
      const wrapper = await mountPolkamarkt(active(), '7');
      mocks.mutatePolkamarkt.mockResolvedValueOnce({ status: false, outcome: 'unknown' });
      await wrapper.get('.claim-card button').trigger('click');
      await flushPromises();
      expect(wrapper.text()).toContain('assets.transactionStatusUnknownDetails');
      expect(wrapper.get('.claim-card button').attributes('disabled')).toBeDefined();
      await wrapper.get('.refresh').trigger('click');
      await flushPromises();
      expect(wrapper.get('.claim-card button').attributes('disabled')).toBeUndefined();
      expect(mocks.mutatePolkamarkt).toHaveBeenCalledOnce();
      wrapper.unmount();
    });

    it('converts indexed position and trade amounts from base units once', async () => {
      const wrapper = await mountPolkamarkt(snapshot({
        positions: [{ id: 'p', marketId: '7', shares: '1800000000000000000', isCreator: false }],
        trades: [{ id: 't', marketId: '7', collateral: '1250000000000000000' }],
      }));
      const tabs = wrapper.findAll('.view-tabs button');
      await tabs[1].trigger('click');
      expect(wrapper.get('.position-row span:last-child strong').text()).toBe('1.8 polkamarktPage.shares');
      await tabs[2].trigger('click');
      expect(wrapper.get('.position-row span:last-child strong').text()).toBe('1.25');
      wrapper.unmount();
    });

    it('shows a positive trader payout when the alternate payout field is zero', async () => {
      const response = snapshot({});
      response.claimable[0].claimablePayout = '0';
      const wrapper = await mountPolkamarkt(response, '7');
      expect(wrapper.get('.claim-card').text()).toContain('1 KUSD');
      wrapper.unmount();
    });

    it('drops an in-flight quote when a different amount is entered', async () => {
      const wrapper = await mountPolkamarkt(snapshot({
        actionsPaused: false,
        capabilities: { ...snapshot({}).capabilities, buy: true },
      }), '7');
      const late = Promise.withResolvers<unknown>();
      mocks.quote.mockReturnValueOnce(late.promise);
      await wrapper.get('.trade-ticket input').setValue('1');
      await wrapper.get('.trade-ticket button.primary').trigger('click');
      expect(mocks.quote).toHaveBeenCalledOnce();
      await wrapper.get('.trade-ticket input').setValue('2');
      late.resolve({ resultAmount: '1', feeAmount: '0.1', networkFee: '0.1', minimumResult: '0.9' });
      await flushPromises();
      expect(wrapper.find('.quote-preview').exists()).toBe(false);
      expect(wrapper.get('.trade-ticket button.primary').attributes('disabled')).toBeUndefined();
      wrapper.unmount();
    });

    it('removes the old wallet claims immediately and ignores its delayed market refresh', async () => {
      const wrapper = await mountPolkamarkt(snapshot({}), '7');
      const late = Promise.withResolvers<PolkamarktSnapshot>();
      const current = Promise.withResolvers<PolkamarktSnapshot>();
      mocks.snapshot.mockReturnValueOnce(late.promise).mockReturnValueOnce(current.promise);
      await wrapper.get('.refresh').trigger('click');
      accounts.selectedWallet.address = 'bob';
      await flushPromises();
      expect(wrapper.find('.claim-card').exists()).toBe(false);
      current.resolve(snapshot({ claimable: [], markets: [{ ...snapshot({}).markets[0], title: 'Current market' }] }));
      await flushPromises();
      late.resolve(snapshot({}));
      await flushPromises();
      expect(wrapper.get('h1').text()).toBe('Current market');
      expect(wrapper.find('.claim-card').exists()).toBe(false);
      wrapper.unmount();
    });

    it('says trading is paused instead of reporting unavailable market data', async () => {
      const wrapper = await mountPolkamarkt(snapshot({}));

      const notice = wrapper.get('[data-testid="polkamarkt-paused"]');
      expect(notice.text()).toContain('polkamarktPage.pausedTitle');
      expect(notice.text()).toContain('polkamarktPage.pausedBody');
      expect(wrapper.find('[data-testid="polkamarkt-capability-state"]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain('polkamarktPage.fallback.dataError');
      expect(wrapper.find('[data-testid="polkamarkt-market-7"]').exists()).toBe(true);
      wrapper.unmount();
    });

    it('gives the paused reason for trading and claims on a market', async () => {
      const wrapper = await mountPolkamarkt(snapshot({}), '7');

      expect(wrapper.get('.trade-ticket .inline-reason').text()).toBe('polkamarktPage.actionReason.paused');
      expect(wrapper.text()).not.toContain('polkamarktPage.fallback.capability');
      expect(wrapper.get('.trade-ticket button.primary').attributes('disabled')).toBeDefined();

      const claims = wrapper.get('.claim-card');
      expect(claims.get('.inline-reason').text()).toBe('polkamarktPage.actionReason.paused');
      expect(claims.findAll('button').every((button) => button.attributes('disabled') !== undefined)).toBe(true);
      wrapper.unmount();
    });

    it('does not ask for the trading disclaimer while trading is paused', async () => {
      mocks.accounts.showPolkaswapAlert = true;
      const wrapper = await mountPolkamarkt(snapshot({ actionsPaused: true }), '7');

      expect(wrapper.find('[data-testid="polkamarkt-paused"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="polkamarkt-disclaimer-gate"]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain('polkamarktPage.risk.agreement');
      // The paused reason wins over the disclaimer reason, and no consent is recorded from here.
      expect(wrapper.get('.trade-ticket .inline-reason').text()).toBe('polkamarktPage.actionReason.paused');
      expect(mocks.accounts.hidePolkaswapAlert).not.toHaveBeenCalled();
      wrapper.unmount();
    });

    it('asks for the trading disclaimer once trading is live', async () => {
      mocks.accounts.showPolkaswapAlert = true;
      const wrapper = await mountPolkamarkt(
        snapshot({
          actionsPaused: false,
          capabilities: { ...snapshot({}).capabilities, buy: true, sell: true, claimMarket: true },
        })
      );

      const gate = wrapper.get('[data-testid="polkamarkt-disclaimer-gate"]');
      await gate.get('input[type="checkbox"]').setValue(true);
      await gate.get('button').trigger('click');
      expect(mocks.accounts.hidePolkaswapAlert).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    });

    it('still reports a real data problem when nothing is paused', async () => {
      const wrapper = await mountPolkamarkt(
        snapshot({
          actionsPaused: false,
          warnings: ['Polkamarkt indexer is unavailable.'],
          capabilities: { ...snapshot({}).capabilities, buy: true, sell: true, claimMarket: true },
        })
      );

      expect(wrapper.find('[data-testid="polkamarkt-paused"]').exists()).toBe(false);
      expect(wrapper.get('[data-testid="polkamarkt-capability-state"]').text()).toContain(
        'polkamarktPage.fallback.dataError'
      );
      wrapper.unmount();
    });
  });
});
