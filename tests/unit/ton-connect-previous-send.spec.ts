import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { PreviousSendError } from '@extension-base/api/previousSend';
import { TonTransactionStatusUnknownError } from '@extension-base/api/ton/pendingSends';
import Extension from '@extension-base/background/handlers/Extension';
import { sitePagesGone } from '@extension-base/services/request-service/siteApprovals';
import { forgetOnceShown, type Shown } from '@extension-base/utils/onceShown';
import type State from '@extension-base/background/handlers/State';
import type { Port } from '@extension-base/background/types/types';
import type { TonRequestsSubjectPayload } from '@extension-base/services/request-service/types';
import FButton from '@/components/FButton.vue';

// The approval window and the background, joined by a port, for a website's TON request that an earlier TON transfer of
// the wallet stops: it went through, or may have, and nobody was told.
type Listener = (...args: unknown[]) => void;
const { background, mocks, wire } = vi.hoisted(() => ({
  background: { handle: undefined as unknown as (data: unknown) => void },
  mocks: { store: {} as Record<string, unknown>, notify: vi.fn(), push: vi.fn(async () => undefined), clipboard: vi.fn() },
  wire: { toPage: undefined as unknown as (data: unknown) => void },
}));

vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@extension-base/utils/crossenv', () => ({ chrome: { runtime: { connect: () => ({
  postMessage: (data: unknown) => background.handle(structuredClone(data)),
  onDisconnect: { addListener: () => undefined },
  onMessage: { addListener: (listener: (data: unknown) => void) => { wire.toPage = listener; } },
}) } } }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: async () => ({}), set: async () => undefined } }));
vi.mock('@/sora', () => ({}));
vi.mock('@extension-base/api/evm/transfer', () => ({}));
vi.mock('@extension-base/api/bitcoin/transfer', () => ({}));
vi.mock('@extension-base/api/iroha/transfer', () => ({}));
vi.mock('@extension-base/api/iroha/productionTransferCodec', () => ({}));
vi.mock('@extension-base/api/solana/transfer', () => ({}));
vi.mock('@extension-base/api/substrate/transfer', () => ({}));
vi.mock('@extension-base/api/substrate/sora', () => ({}));
vi.mock('@extension-base/api/substrate/crossChain', () => ({}));
vi.mock('@extension-base/api/substrate/typeRegistry', () => ({}));
vi.mock('@extension-base/api/ton/transfer', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/utils', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/consts', () => ({}));
vi.mock('@extension-base/services/request-service/handlers/solanaSigning', () => ({}));
vi.mock('@extension-base/services/polkamarkt-service', () => ({}));
vi.mock('@extension-base/background/helpers/balance', () => ({}));
vi.mock('@extension-base/background/helpers', () => ({}));
vi.mock('@extension-base/background/handlers/utils', () => ({}));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({}));
vi.mock('@extension-base/const', () => ({}));
vi.mock('@extension-base/background/handlers/ExtensionBase', () => ({
  default: class { constructor(protected state: State) {} },
}));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: async () => false }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: () => mocks.store }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ allNetworks: [] }) }));
vi.mock('@/stores/dappSigningKillSwitch', () => ({ useDappSigningKillSwitchStore: () => ({ vetoes: {} }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push, currentRoute: { value: { name: 'Transaction' } } }) }));
vi.mock('@/router/routes', () => ({ Components: { Wallet: 'Wallet', Transaction: 'Transaction' } }));
vi.mock('@/plugins/soramitsuUI', () => ({ useNotify: () => mocks.notify }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers')>()), setClipboard: mocks.clipboard,
}));

import Transaction from '@/screens/extension-ui/signing/Transaction.vue';
import { approveSign } from '@/extension/messaging/substrate-requests';

const HASH = 'ab'.repeat(32);
const TON = '0:' + '11'.repeat(32);
let visibility: DocumentVisibilityState = 'visible';
const windows: { unmount: () => void }[] = [];

/** The window with one website's transfer in it. The earlier transfer has a record until `forget` is called. */
async function approvalWindow(code: 'ton_previous_send_processed' | 'ton_previous_send_unverified' = 'ton_previous_send_processed') {
  const request = {
    id: 'ton-1', ecosystem: 'ton', method: 'sendTransaction', url: 'https://app.example', network: '-239',
    account: { address: TON, name: 'Wallet' }, messages: [{ to: TON, bounce: false, amount: '1000000000', kind: 'transfer', deploysContract: false }],
  };
  const queue: Record<string, TonRequestsSubjectPayload> = {};
  const resolve = vi.fn(() => { delete queue[request.id]; });
  const reject = vi.fn(() => { delete queue[request.id]; });
  const queued = { ...request, resolve, reject } as unknown as TonRequestsSubjectPayload;
  queue[request.id] = queued;
  let recorded = true;
  const forget = vi.fn(async () => { recorded = false; });
  const approveSigning = vi.fn(async (_request: unknown, _current: () => void, report: (error: TonTransactionStatusUnknownError) => Shown) => {
    if (recorded) {
      const error = new TonTransactionStatusUnknownError(HASH, code);
      await forgetOnceShown(report(error), forget);
      throw error;
    }
    return { method: 'sendTransaction', boc: 'te6' };
  });
  const extension = new Extension({
    keyringService: { getAllAccounts: () => [], tonKeyring: { getAccounts: () => [] } },
    requestService: { getSignRequest: (id: string) => queue[id] },
    tonConnectService: { approveSigning },
  } as unknown as State);
  Object.assign(extension, { assertNormalWalletUse: () => undefined });
  const listeners = new Set<Listener>();
  const port = {
    postMessage: (data: unknown) => wire.toPage(structuredClone(data)),
    onDisconnect: { addListener: (listener: Listener) => listeners.add(listener), removeListener: (listener: Listener) => listeners.delete(listener) },
  } as unknown as Port;
  background.handle = (data) => {
    const { id, message, request: payload } = data as { id: string; message: 'pri(signing.approve)'; request: never };
    void extension.handle(id, message, payload, port).then(
      (response) => port.postMessage({ id, response } as never),
      (error: Error) => port.postMessage({ id, error: error.message } as never)
    );
  };
  mocks.store = reactive({
    signAllRequests: { substrate: [], evm: {}, solana: {}, ton: { [request.id]: request } },
    approveSign: ({ id, kind }: { id: string; kind: 'ton' }) => approveSign(id, kind),
  });
  const wrapper = mount(Transaction, { attachTo: document.body, global: { stubs: {
    AboveForm: { template: '<main><slot /></main>' }, FButton, Checkbox: true, Icon: true, WalletInfo: true,
  } } });
  windows.push(wrapper);
  await flushPromises();
  const approve = async () => {
    await wrapper.get('[data-testid="approveSigning"] button').trigger('click');
    await flushPromises();
  };

  return { approve, approveSigning, close: () => [...listeners].forEach((listener) => listener()), forget, queued, reject, resolve, wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  windows.splice(0).forEach((wrapper) => wrapper.unmount());
  vi.restoreAllMocks();
});

describe('a website’s TON request that an earlier transfer of the wallet stops', () => {
  it.each([
    ['went through', 'ton_previous_send_processed', 'assets.tonPreviousSendProcessed'],
    ['may have gone through', 'ton_previous_send_unverified', 'assets.evmPreviousSendUnverified'],
  ] as const)('says which transfer %s, then sends when the user approves again', async (_case, code, text) => {
    const { approve, approveSigning, forget, reject, resolve, wrapper } = await approvalWindow(code);

    await approve();
    expect(wrapper.get('[data-testid="previousSend"]').text()).toContain(text);
    expect(wrapper.get('[data-testid="previousSendHash"]').text()).toBe(HASH);
    await wrapper.get('[data-testid="copyPreviousSendHash"] button').trigger('click');
    expect(mocks.clipboard).toHaveBeenCalledExactlyOnceWith(HASH);
    expect(forget).toHaveBeenCalledOnce();
    // The website has no answer yet, and the window keeps its request.
    expect(resolve).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();

    await approve();
    expect(wrapper.find('[data-testid="previousSend"]').exists()).toBe(false);
    expect(approveSigning).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ method: 'sendTransaction', boc: 'te6' });
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'signingReview.submitted' }));
  });

  it.each([
    ['with its hash', new PreviousSendError('ton_previous_send_pending', HASH), HASH],
    ['without one when the wallet does not know it', new Error('ton_previous_send_pending'), undefined],
  ])('says that a transfer is still being checked, %s, and keeps the request', async (_case, error, hash) => {
    const { approve, approveSigning, forget, reject, resolve, wrapper } = await approvalWindow();
    approveSigning.mockRejectedValueOnce(error);

    await approve();
    expect(wrapper.get('[data-testid="previousSend"]').text()).toContain('assets.tonPreviousSendPending');
    expect(wrapper.find('[data-testid="previousSendHash"]').exists()).toBe(hash !== undefined);
    if (hash) expect(wrapper.get('[data-testid="previousSendHash"]').text()).toBe(hash);
    expect(wrapper.find('[data-testid="copyPreviousSendHash"]').exists()).toBe(hash !== undefined);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(reject).not.toHaveBeenCalled();
  });

  it('keeps the earlier transfer while the window is hidden, and when it closes first', async () => {
    const { approve, forget, wrapper } = await approvalWindow();
    const setVisibility = async (value: DocumentVisibilityState) => {
      visibility = value;
      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
    };

    visibility = 'hidden';
    await approve();
    expect(forget).not.toHaveBeenCalled();
    await setVisibility('visible');
    expect(forget).toHaveBeenCalledOnce();

    const closed = await approvalWindow();
    visibility = 'hidden';
    await closed.approve();
    closed.wrapper.unmount();
    await setVisibility('visible');
    expect(closed.forget).not.toHaveBeenCalled();
    expect(wrapper.exists()).toBe(true);
  });

  it('ends the request when its page closed meanwhile', async () => {
    const { approve, approveSigning, forget, queued, reject, wrapper } = await approvalWindow();
    const stop = approveSigning.getMockImplementation()!;
    approveSigning.mockImplementationOnce(async (...args) => {
      sitePagesGone.add(queued);
      return stop(...args);
    });

    await approve();
    expect(reject).toHaveBeenCalledOnce();
    expect(wrapper.find('[data-testid="previousSend"]').exists()).toBe(false);
    expect(forget).not.toHaveBeenCalled();
  });
});
