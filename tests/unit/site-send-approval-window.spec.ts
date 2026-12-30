import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import Checkbox from '@/components/Checkbox.vue';
import FButton from '@/components/FButton.vue';

// The approval window, joined to the background by a port, for a website's EVM or Solana payment, or a WalletConnect
// dApp's, that an earlier payment of the account stops.
type Message = { id: string; message: string; request: unknown };
const { mocks, wire } = vi.hoisted(() => ({
  mocks: { store: {} as Record<string, unknown>, notify: vi.fn(), sent: [] as { id: string; message: string; request: unknown }[], answers: [] as unknown[] },
  wire: { toPage: undefined as unknown as (data: unknown) => void },
}));

vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@extension-base/utils/crossenv', () => ({ chrome: { runtime: { connect: () => ({
  postMessage: (data: Message) => {
    mocks.sent.push(structuredClone(data));
    const response = data.message.endsWith('approve)') ? mocks.answers.shift() : true;
    void Promise.resolve().then(() => wire.toPage(structuredClone({ id: data.id, response })));
  },
  onDisconnect: { addListener: () => undefined },
  onMessage: { addListener: (listener: (data: unknown) => void) => { wire.toPage = listener; } },
}) } } }));
vi.mock('@polkadot/phishing', () => ({ checkIfDenied: async () => false }));
vi.mock('@/stores/extension', () => ({ useExtensionStore: () => mocks.store }));
vi.mock('@/stores/networks', () => ({ useNetworksStore: () => ({ allNetworks: [] }) }));
vi.mock('@/stores/dappSigningKillSwitch', () => ({ useDappSigningKillSwitchStore: () => ({ vetoes: {} }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn(), currentRoute: { value: { name: 'Transaction' } } }) }));
vi.mock('@/router/routes', () => ({ Components: { Wallet: 'Wallet', Transaction: 'Transaction' } }));
vi.mock('@/plugins/soramitsuUI', () => ({ useNotify: () => mocks.notify }));
vi.mock('@/locales/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

import Transaction from '@/screens/extension-ui/signing/Transaction.vue';
import { approveSign } from '@/extension/messaging/substrate-requests';
import { walletConnectRequestApprove } from '@/extension/messaging/wallet-connect-requests';

const OWNER = `0x${'11'.repeat(20)}`;
const SOLANA = '11111111111111111111111111111111';
const HASH = `0x${'ab'.repeat(32)}`;
const payment = [{ from: OWNER, to: `0x${'22'.repeat(20)}`, value: '0x1' }];
const network = { name: 'Ethereum', chainId: '1', genesisHash: '0x1234', symbol: 'ETH', decimals: 18 };
const account = { address: OWNER, name: 'Wallet', isMobile: false };
const url = 'https://shop.example';
const solanaTransaction = () => btoa(String.fromCharCode(
  1, ...new Uint8Array(64), 1, 0, 1, 3, ...new Uint8Array(32).fill(1), ...new Uint8Array(32).fill(2), ...new Uint8Array(32), ...new Uint8Array(32).fill(7),
  1, 2, 2, 0, 1, 12, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0
));
const queues = {
  EVM: { evm: { request: { id: 'request', url, account, network, method: 'eth_sendTransaction', data: payment } } },
  Solana: { solana: { request: {
    id: 'request', url, origin: url, ecosystem: 'solana', method: 'signAndSendTransaction', transactionBase64: solanaTransaction(),
    account: { address: SOLANA, publicKey: SOLANA, name: 'Wallet' },
  } } },
  WalletConnect: {},
};
let wrapper: ReturnType<typeof mount>;

async function openWindow(asker: keyof typeof queues) {
  mocks.store = reactive({
    signAllRequests: { substrate: [], evm: {}, solana: {}, ton: {}, ...queues[asker] },
    wcRequests: asker !== 'WalletConnect' ? [] : [{
      id: 7, topic: 'topic', approvalId: 'request', params: { chainId: 'eip155:1', request: { method: 'eth_sendTransaction', params: payment } },
      verifyContext: { verified: { origin: url, validation: 'UNKNOWN', verifyUrl: '' } },
      context: { session: { topic: 'topic', origin: url, peerPublicKey: 'peer', revision: 0 }, account, network },
    }],
    approveSign: ({ id, kind }: { id: string; kind: 'evm' | 'solana' }) => approveSign(id, kind),
  });
  wrapper = mount(Transaction, {
    attachTo: document.body,
    props: asker === 'WalletConnect' ? { walletConnect: true, approveWalletConnect: walletConnectRequestApprove } : {},
    global: { stubs: { AboveForm: { template: '<main><slot /></main>' }, FButton, Checkbox, Icon: true, WalletInfo: true } },
  });
  await flushPromises();
  const details = wrapper.find('details');

  if (details.exists()) {
    (details.element as HTMLDetailsElement).open = true;
    await details.trigger('toggle');
  }
  for (const box of wrapper.findAll('input[type="checkbox"]')) await box.setValue(true);
}
const approve = async (asker: keyof typeof queues) => {
  await wrapper.get(`[data-testid="${asker === 'WalletConnect' ? 'approveWalletConnectSigning' : 'approveSigning'}"] button`).trigger('click');
  await flushPromises();
};

beforeEach(() => {
  mocks.sent.length = 0;
  mocks.answers.length = 0;
  mocks.notify.mockReset();
});
afterEach(() => wrapper.unmount());

describe('a website’s payment that an earlier one of the account stops', () => {
  it.each([
    ['EVM', 'evm_previous_send_confirmed', 'assets.evmPreviousSendConfirmed'],
    ['EVM', 'evm_previous_send_pending', 'assets.evmPreviousSendPending'],
    ['EVM', 'evm_previous_send_unverified', 'assets.evmPreviousSendUnverified'],
    ['WalletConnect', 'evm_previous_send_confirmed', 'assets.evmPreviousSendConfirmed'],
    ['WalletConnect', 'evm_previous_send_cancelled', 'assets.evmPreviousSendCancelled'],
    ['Solana', 'solana_previous_send_confirmed', 'assets.evmPreviousSendConfirmed'],
    ['Solana', 'solana_previous_send_pending', 'assets.solanaPreviousSendPending'],
  ] as const)('is said in the approval window of %s with that one’s hash (%s), and sent when approved again', async (asker, code, text) => {
    mocks.answers.push(
      { status: false, outcome: 'unknown', transactionHash: HASH, errors: [{ code: 'transferError', message: code }] },
      true
    );
    await openWindow(asker);
    await approve(asker);

    expect(wrapper.get('[data-testid="previousSend"]').text()).toContain(text);
    expect(wrapper.get('[data-testid="previousSendHash"]').text()).toBe(HASH);
    expect(mocks.notify).not.toHaveBeenCalled();
    // The background may forget the earlier one now: this names the message it answered.
    const asked = mocks.sent.find(({ message }) => message.endsWith('approve)'))!;
    expect(mocks.sent.filter(({ message }) => message === 'pri(accounts.outcomeShown)').map(({ request }) => request)).toEqual([asked.id]);

    await approve(asker);
    expect(wrapper.find('[data-testid="previousSend"]').exists()).toBe(false);
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'signingReview.submitted' }));
  });
});
