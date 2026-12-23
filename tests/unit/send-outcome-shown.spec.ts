import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import Extension from '@extension-base/background/handlers/Extension';
import { signAndSendExtrinsic } from '@extension-base/api/substrate/shared/signAndSendExtrinsic';
import { signExtrinsic } from '@extension-base/api/substrate/shared/signExtrinsic';
import { forgetOnceShown, NOTHING_TO_TELL, type Shown, type UntilShown } from '@extension-base/utils/onceShown';
import type { ReportTransfer } from '@extension-base/api/previousSend';
import type State from '@extension-base/background/handlers/State';
import type { BasicTxResponse, Port, RequestTypes } from '@extension-base/background/types/types';
import { CrossChainSendLedger, type CrossChainSendRecords } from '@/cross-chain/sendLedger';

// The page's messaging and the background's handler, joined by a port, with the confirmation dialog on the page and
// one adapter per kind of send behind the handler.
type Listener = (...args: unknown[]) => void;
const { background, sends, wire } = vi.hoisted(() => ({
  background: { handle: undefined as unknown as (data: unknown) => void, disconnect: () => {} },
  sends: {
    transfer: undefined as unknown as (callback: ReportTransfer) => Promise<void>,
    report: undefined as unknown as (report: () => Shown) => Promise<unknown>,
  },
  wire: { toPage: undefined as unknown as (data: unknown) => void },
}));

vi.mock('@/consts/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/consts/global')>()), IS_EXTENSION: true, IS_EXTENSION_SMOKE: false,
}));
vi.mock('@extension-base/utils/crossenv', () => ({ chrome: { runtime: { connect: () => ({
  postMessage: (data: unknown) => background.handle(structuredClone(data)),
  onDisconnect: { addListener: (listener: () => void) => { background.disconnect = listener; } },
  onMessage: { addListener: (listener: (data: unknown) => void) => { wire.toPage = listener; } },
}) } } }));
vi.mock('@extension-base/api/substrate/transfer', () => ({
  makeTransfer: ({ callback }: { callback: ReportTransfer }) => sends.transfer(callback),
}));
vi.mock('@extension-base/api/substrate/crossChain', () => ({
  makeCrossChain: async ({ callback }: { callback: ReportTransfer }) => {
    const response = { status: true, transactionHash: 'ab'.repeat(32) };
    await sends.report(() => callback(response));
    return response;
  },
  refreshCrossChainOriginBalance: async () => undefined,
  assertCrossChainSignerCapability: () => undefined,
  crossChainSendOrigin: () => ({}),
}));
vi.mock('@extension-base/api/evm/transfer', () => ({
  quoteEvmCancel: async ({ report }: { report: () => Shown }) => {
    await sends.report(report);
    throw new Error('evm_previous_send_confirmed');
  },
  evmPreviousSendResponse: () => ({ status: false, errors: [] }),
}));
vi.mock('@extension-base/api/substrate/shared/signExtrinsic', () => ({ signExtrinsic: vi.fn(async () => undefined) }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: async () => ({}), set: async () => undefined } }));
vi.mock('@/cross-chain/requestValidation', () => ({
  validateReviewedCrossChainRequest: () => ({ action: 'crossChainXcm', xcmAssetId: 'dot', execution: {}, minimum: '0.01' }),
}));
vi.mock('@/cross-chain/quoteTokens', () => ({ crossChainQuoteTokens: { consume: () => undefined } }));
vi.mock('@/sora', () => ({ api: {
  // SoraClient hands the page's answer to the record of the operation; sora-send-in-doubt.spec.ts tests the real one.
  answering: async (shown: Shown) => {
    await sends.report(() => shown);
    return { status: true };
  },
} }));
vi.mock('@extension-base/api/bitcoin/transfer', () => ({ isBitcoinTransferNetwork: () => false, BitcoinTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/transfer', () => ({ isIrohaTransferNetwork: () => false, IrohaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/iroha/productionTransferCodec', () => ({}));
vi.mock('@extension-base/api/solana/transfer', () => ({ isSolanaTransferNetwork: () => false, SolanaTransactionStatusUnknownError: class extends Error {} }));
vi.mock('@extension-base/api/substrate/sora', () => ({}));
vi.mock('@extension-base/api/substrate/typeRegistry', () => ({}));
vi.mock('@extension-base/api/ton/transfer', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/utils', () => ({}));
vi.mock('@extension-base/services/wallet-connect-service/consts', () => ({}));
vi.mock('@extension-base/services/request-service/handlers/solanaSigning', () => ({}));
vi.mock('@extension-base/services/polkamarkt-service', () => ({}));
vi.mock('@extension-base/background/helpers/balance', () => ({}));
vi.mock('@extension-base/background/helpers', () => ({}));
vi.mock('@extension-base/background/handlers/utils', () => ({ getBalanceItem: () => ({}), isNativeEVMNetwork: (key: string) => key === 'ethereum' }));
vi.mock('@/helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers')>()),
  isNativeEVMNetwork: (key: string) => key === 'ethereum', getBalanceItem: () => ({}),
}));
vi.mock('@/defi/polkaswapExecutionGuard', () => ({}));
vi.mock('@extension-base/const', () => ({}));
vi.mock('@extension-base/background/handlers/ExtensionBase', () => ({
  default: class { constructor(protected state: State) {} },
}));

import ConfirmationPasswordPopup from '@/screens/wallet&asset/ConfirmationPasswordPopup.vue';
import { makeTransfer } from '@/extension/messaging';

const ALICE = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const EVM = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const POLKADOT = '91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const held = { status: false, errors: [{ code: 'transferError', message: 'evm_previous_send_pending' }] } as BasicTxResponse;

/** A page's connection to the background, as `handlers/index.ts` answers it. */
function connect(extension: Extension) {
  const listeners = new Set<Listener>();
  const port = {
    postMessage: (data: unknown) => wire.toPage(structuredClone(data)),
    onDisconnect: { addListener: (listener: Listener) => listeners.add(listener), removeListener: (listener: Listener) => listeners.delete(listener) },
  } as unknown as Port;

  background.handle = (data) => {
    const { id, message, request } = data as { id: string; message: 'pri(accounts.makeTransfer)'; request: never };

    void extension.handle(id, message, request, port).then(
      (response) => port.postMessage({ id, response }),
      (error: Error) => port.postMessage({ id, error: error.message })
    );
  };

  return { listeners, port, close: () => [...listeners].forEach((listener) => listener()) };
}

function wallet() {
  const state = {
    keyringService: {
      isResetting: false, walletResetRevision: 0, unlockPair: () => true, getSubstrateAddress: (address: string) => address,
      getPair: () => pair, getAllAccounts: () => [{ address: ALICE, meta: { ethereumAddress: EVM } }], tonKeyring: { getAccounts: () => [] },
    },
    getAccountAddress: () => ALICE,
    actionCapabilityService: { isActionEnabled: () => true },
    subscriptionService: {
      createSubscription: (id: string, port?: Port) => (subscription: unknown) => port?.postMessage({ id, subscription } as never),
      cancelSubscription: () => true,
    },
    networkService: { networkMap: { polkadot: { chainId: POLKADOT }, ethereum: { chainId: '1' } } },
    balanceService: { getTokenBalance: () => ({ symbol: 'DOT', balances: [] }) },
    getEvmApi: () => ({ api: {} }),
    nftService: {
      sendNft: async (_request: unknown, shown: UntilShown) => {
        await sends.report(() => shown);
        return { status: true, hash: '0x' + 'ab'.repeat(32), errors: [] };
      },
    },
  };
  const pair = { meta: {} };
  const extension = new Extension(state as unknown as State);
  Object.assign(extension, { assertNormalWalletUse: () => undefined });

  return { extension, state };
}

let dialogs: { unmount: () => void }[] = [];

/** The confirmation dialog in a page of its own; it sends as soon as it opens. */
async function openDialog(extension: Extension, props: Record<string, unknown> = {}) {
  setActivePinia(createPinia());
  const page = connect(extension);
  const onClose = vi.fn();
  const dialog = mount(ConfirmationPasswordPopup, {
    props: {
      amount: '1', currency: { symbol: 'dot' }, extrinsicType: 'transfer', fee: '0.1',
      tx: { from: ALICE, networkKey: 'polkadot', assetId: 'dot' }, onClose, ...props,
    },
    global: {
      mocks: { $n: (value: number) => String(value), $router: { push: vi.fn() }, $i18n: { locale: 'en' }, $t: (key: string) => key },
      stubs: {
        ExternalLogo: true, FButton: { template: '<button />' }, Icon: true, Loader: true, SignMobile: true, Tooltip: true, SealFigure: true,
        Popup: { name: 'Popup', emits: ['handlerClose'], template: '<section><slot /></section>' },
      },
    },
  });
  await flushPromises();
  dialogs.push(dialog);

  return { ...page, dialog, onClose, dismiss: () => dialog.getComponent({ name: 'Popup' }).vm.$emit('handlerClose') };
}

let visibility: DocumentVisibilityState = 'visible';
const setVisibility = (value: DocumentVisibilityState) => {
  visibility = value;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});

afterEach(() => {
  dialogs.forEach((dialog) => dialog.unmount());
  dialogs = [];
  vi.restoreAllMocks();
});

describe('the record of a send', () => {
  it.each([
    ['stays when nobody shows its outcome', undefined, 0],
    ['stays when a caller answers something else', true as unknown as Shown, 0],
    ['stays while a page has yet to show it', { onScreen: new Promise<void>(() => {}) }, 0],
    ['goes when a page showed it', { onScreen: Promise.resolve() }, 1],
    ['goes when there is nothing to tell', NOTHING_TO_TELL, 1],
  ])('%s', async (_case, shown, times) => {
    const forget = vi.fn(async () => undefined);
    await forgetOnceShown(shown, forget);
    await flushPromises();
    expect(forget).toHaveBeenCalledTimes(times);
  });
});

describe('a send is forgotten only once its outcome was on a screen', () => {
  // The EVM cancel starts from a send that an earlier one holds, and asks what the cancel would cost.
  const kinds = [
    ['transfer', {}],
    ['crossChain', { extrinsicType: 'crossChain', tx: {
      from: ALICE, originNet: 'polkadot', destinationNet: 'asset-hub', amount: '1',
      expectedOriginFee: '0.01', expectedDestinationFee: '0.001', expectedExecutionFingerprint: 'quote',
    } }],
    ['nft', { extrinsicType: 'nft', tx: { network: 'ethereum' } }],
    ['evmCancel', { tx: { from: EVM, networkKey: 'ethereum' } }],
    ['staking', { extrinsicType: 'bondExtra' }],
    ['pool', { extrinsicType: 'addLiquidity' }],
    ['swap', { extrinsicType: 'swap' }],
  ] as const;

  /** A dialog whose send, or cancel, has gone out and waits for its outcome. */
  async function waiting(kind: string, props: Record<string, unknown>) {
    const { extension, state } = wallet();
    const forget = vi.fn(async () => undefined);
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });

    const reported = vi.fn();
    sends.report = async (report) => {
      await settled;
      reported();
      await forgetOnceShown(report(), forget);
    };
    sends.transfer = (callback) => sends.report(() => callback({ status: true })) as Promise<void>;
    if (kind === 'evmCancel') Object.assign(extension, { makeTransfer: async () => held });
    const page = await openDialog(extension, props);

    if (kind === 'evmCancel') {
      await page.dialog.get('[data-testid="evmCancelPreviousSendBtn"]').trigger('click');
      await flushPromises();
    }

    return { ...page, extension, forget, state, settle: async () => {
      settle();
      await flushPromises();
      expect(reported).toHaveBeenCalledOnce();
    } };
  }

  describe.each(kinds)('%s', (kind, props) => {
    it('goes when the page shows it', async () => {
      const { forget, settle, listeners } = await waiting(kind, props);
      expect(forget).not.toHaveBeenCalled();
      await settle();
      expect(forget).toHaveBeenCalledOnce();
      expect(listeners.size).toBeLessThanOrEqual(1);
    });

    it.each([
      ['the user closes the dialog', ({ dismiss }) => dismiss()],
      ['the dialog goes away without being closed', ({ dialog }) => dialog.unmount()],
      ['the page closes', ({ close }) => close()],
    ] as [string, (page: Awaited<ReturnType<typeof waiting>>) => void][])('stays when %s first', async (_case, leave) => {
      const sent = await waiting(kind, props);
      leave(sent);
      await flushPromises();
      await sent.settle();
      expect(sent.forget).not.toHaveBeenCalled();
    });

    it('stays in a hidden tab until the user is back', async () => {
      const { forget, settle } = await waiting(kind, props);
      setVisibility('hidden');
      await settle();
      expect(forget).not.toHaveBeenCalled();
      setVisibility('visible');
      await flushPromises();
      expect(forget).toHaveBeenCalledOnce();
    });

    it('stays in a hidden tab whose dialog closes before the user is back', async () => {
      const { dialog, forget, settle } = await waiting(kind, props);
      setVisibility('hidden');
      await settle();
      dialog.unmount();
      setVisibility('visible');
      await flushPromises();
      expect(forget).not.toHaveBeenCalled();
    });
  });

  it('counts the message of the same page about the same request only, also in the web wallet', async () => {
    const { extension, state } = wallet();
    const forget = vi.fn(async () => undefined);
    sends.transfer = (callback) => forgetOnceShown(callback({ status: true }), forget);
    const send = (id: string, port?: Port) =>
      extension.handle(id, 'pri(accounts.makeTransfer)', { from: ALICE, networkKey: 'polkadot' } as RequestTypes['pri(accounts.makeTransfer)'], port);
    const shown = async (id: string, port?: Port) => {
      const known = await extension.handle('ack', 'pri(accounts.outcomeShown)', id, port);
      await flushPromises();
      return known;
    };
    const { port } = connect(extension);
    const { port: other } = connect(extension);

    wire.toPage = () => undefined;
    await send('fw.a.1', port);
    // Another page naming the same request, another request of the page, and a web window's request of that name.
    expect(await shown('fw.a.1', other)).toBe(false);
    expect(await shown('fw.a.2', port)).toBe(false);
    expect(await shown('fw.a.1')).toBe(false);
    expect(forget).not.toHaveBeenCalled();
    expect(await shown('fw.a.1', port)).toBe(true);
    expect(forget).toHaveBeenCalledOnce();
    expect(await shown('fw.a.1', port)).toBe(false);

    // The web wallet's worker has no port: the request id names the window.
    await send('fw.b.1');
    // A wallet that locked meanwhile still takes the message: the outcome was shown before.
    Object.assign(state.keyringService, { keyringIsLocked: true });
    expect(await shown('fw.c.1')).toBe(false);
    expect(await shown('fw.b.1')).toBe(true);
    expect(forget).toHaveBeenCalledTimes(2);
  });

  it('never counts an outcome that the page made up after losing the background', async () => {
    const { extension } = wallet();
    sends.transfer = () => new Promise(() => {});
    connect(extension);
    const pending = makeTransfer({ from: ALICE, networkKey: 'polkadot' } as RequestTypes['pri(accounts.makeTransfer)'], vi.fn());

    background.disconnect();
    await expect(pending).resolves.toMatchObject({ outcome: 'unknown' });
  });
});

describe('a Substrate transfer from the dialog', () => {
  const HASH = 'ab'.repeat(32);
  let chain: { head: number; nonce: number; fail: boolean };
  let stored: CrossChainSendRecords | undefined;
  let land: (() => void)[];

  /** Alice's DOT transfer through the real signer path and record: it lands when the test says so. */
  function substrateWallet() {
    chain = { head: 1_000, nonce: 7, fail: false };
    stored = undefined;
    land = [];
    vi.mocked(signExtrinsic).mockClear();
    const ledger = new CrossChainSendLedger({
      load: async () => stored,
      save: async (records) => { stored = structuredClone(records); },
    });
    const read = <T>(value: () => T) => async () => {
      if (chain.fail) throw new Error('No response received from RPC endpoint in 60s');
      return value();
    };
    const api = {
      rpc: { chain: { getHeader: read(() => ({ number: { toNumber: () => chain.head } })) } },
      query: { system: { account: read(() => ({ nonce: { toNumber: () => chain.nonce } })) } },
    };
    const { extension, state } = wallet();

    sends.transfer = (callback) => {
      const nonce = chain.nonce;
      const hash = nonce === 7 ? HASH : 'cd'.repeat(32);
      const extrinsic = {
        hash: { toHex: () => `0x${hash}` },
        nonce: { toNumber: () => nonce },
        era: { isMortalEra: true, asMortalEra: { period: { toNumber: () => 64 }, death: (block: number) => Math.floor((block - 40) / 64) * 64 + 104 } },
        registry: {},
        send: async (update: (result: unknown) => void) => {
          land.push(() => {
            chain.nonce = nonce + 1;
            update({
              status: { type: 'Finalized', isFinalized: true },
              events: [{ event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } }],
            });
          });
          return () => undefined;
        },
      };

      return signAndSendExtrinsic({
        address: ALICE, apiProps: { api } as never, callback, chainId: POLKADOT, extrinsic: extrinsic as never, isMobile: false,
      }, state as unknown as State, ledger);
    };

    return extension;
  }

  const records = () => Object.values(stored ?? {}).map(({ hash }) => hash);
  const landed = async () => { land.shift()!(); await flushPromises(); };

  it.each([
    ['is closed while it is sent', ({ dismiss }) => dismiss()],
    ['is locked away while it is sent', ({ dialog }) => dialog.unmount()],
  ] as [string, (page: Awaited<ReturnType<typeof openDialog>>) => void][])(
    'that %s is reported by the next one, and the one after that is sent', async (_case, leave) => {
      const extension = substrateWallet();
      leave(await openDialog(extension));
      await landed();
      expect(records()).toEqual([HASH]);

      const next = await openDialog(extension);
      expect(next.dialog.get('[data-testid="unknownTransactionHash"]').text()).toBe(HASH);
      expect(signExtrinsic).toHaveBeenCalledOnce();
      expect(records()).toEqual([]);
      next.dismiss();

      const last = await openDialog(extension);
      await landed();
      expect(last.dialog.props('extrinsicType')).toBe('transfer');
      expect(signExtrinsic).toHaveBeenCalledTimes(2);
      expect(records()).toEqual([]);
    });

  it('that was shown does not stop the next one', async () => {
    const extension = substrateWallet();
    const first = await openDialog(extension);
    await landed();
    expect(records()).toEqual([]);
    first.dismiss();
    await openDialog(extension);
    expect(signExtrinsic).toHaveBeenCalledTimes(2);
  });
});
