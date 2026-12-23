import { flushPromises, shallowMount } from '@vue/test-utils';
import { computed } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { captureConsole } from '../helpers/consoleOutput';
import PoolsPage from '@/screens/pools/PoolsPage.vue';

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  pools: { poolsItems: [], myPoolsItems: [], getPoolsParams: vi.fn(async () => undefined) },
}));

vi.mock('@/extension/messaging', () => ({ subscribeAccountLiquidity: mocks.subscribe, unsubscribePools: vi.fn() }));
vi.mock('@/stores/pools', () => ({ usePoolsStore: () => mocks.pools }));
vi.mock('@/util/useWalletRecovery', () => ({ useWalletRecovery: () => computed(() => false) }));
vi.mock('@/router/routes', () => ({ Components: { PoolDetails: 'PoolDetails', Wallet: 'Wallet' } }));
vi.mock('@/consts/global', () => ({ CONTENT_FORM_HEIGHT: 379, IS_EXTENSION: true, IS_PRODUCTION: true }));
vi.mock('@/screens/pools/PoolsSettings.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/screens/pools/PoolItem.vue', () => ({ default: { template: '<div />' } }));

// Public test values, standing for an account's liquidity positions.
const POSITIONS = [{ firstAddress: '0x02000000', secondAddress: '0x02000400', balance: '1250.5', poolTokensBalance: '98.7' }];

describe('liquidity pools page', () => {
  it('reloads the pools on a position update without printing the positions', async () => {
    const stub = { template: '<div><slot /></div>' };
    const wrapper = shallowMount(PoolsPage, {
      global: {
        mocks: { $t: (key: string) => key, $router: { push: vi.fn() } },
        stubs: { AboveForm: stub, ContentForm: stub, Scroll: stub, Loader: true },
      },
    });

    await flushPromises();
    expect(mocks.subscribe).toHaveBeenCalledOnce();
    const loads = mocks.pools.getPoolsParams.mock.calls.length;
    const lines = captureConsole();

    mocks.subscribe.mock.calls[0][0](POSITIONS);
    await flushPromises();

    expect(mocks.pools.getPoolsParams.mock.calls.length).toBe(loads + 1);
    expect(lines).toEqual([]);
    wrapper.unmount();
  });
});
