import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base58Decode, base58Encode } from '@polkadot/util-crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { SYSTEM_PROGRAM_ADDRESS, makeSolanaTransfer } from '@extension-base/api/solana/transfer';
import Extension from '@extension-base/background/handlers/Extension';
import Tabs from '@extension-base/background/handlers/Tabs';
import SolanaRequestHandler from '@extension-base/services/request-service/handlers/SolanaRequestHandler';
import { SOLANA_GENESIS_HASHES } from '@extension-base/services/solana-rpc-service';
import { NOTHING_TO_TELL, type Shown } from '@extension-base/utils/onceShown';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import { storedItems } from './helpers/memoryStorage';
import { onFakeClock } from './helpers/fakeClock';
import type State from '@extension-base/background/handlers/State';
import type { BasicTxResponse, Port } from '@extension-base/background/types/types';
import type { RequestService } from '@extension-base/services/request-service';
import type { SolanaSignAndSendTransactionResponse } from '@extension-base/page/types';
import { CURRENT_WALLET_SECURITY_GENERATION } from '@/util/walletSecurity';

vi.mock('@polkadot/phishing', () => ({ checkIfDenied: vi.fn(async () => false) }));
vi.mock('@/sora/cosigner', () => ({ decryptForCosigner: vi.fn(), encryptForCosigners: vi.fn() }));
vi.mock('@extension-base/services', () => ({}));
vi.mock('@extension-base/stores/Storage', () => import('./helpers/memoryStorage'));
vi.mock('@extension-base/background/handlers', () => ({ state: {}, extension: {}, handlers: vi.fn() }));
vi.mock('@extension-base/utils/crossenv', () => ({
  chrome: { runtime: { getURL: (path: string) => `chrome-extension://fixture/${path}` } },
}));
vi.mock('@extension-base/services/send-kill-switch-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@extension-base/services/send-kill-switch-service')>()),
  assertSendCapability: async () => undefined,
}));

// A payment that a website asked the wallet to sign and send on Solana, from its approval to what the site and the user
// hear of it. Public, unfunded test keys; the nodes are stubs of `fetch`.
const url = 'https://shop.example';
const owner = vectors.vectors[0].expected.solana.address;
const shop = vectors.vectors[1].expected.solana.address;
const HEIGHT = 1_000;

/** What becomes of a broadcast: whether the network has it afterwards, and what the wallet hears. */
type Broadcast = 'accepted' | 'answer lost' | 'refused';
let chain: {
  height: number; blockhash: Uint8Array; pool: Set<string>; landed: Map<string, unknown>; sent: string[]; next: Broadcast; onSend?: () => void;
};
let clock = Date.UTC(2026, 11, 22);

const signatureOf = (transaction: string) => base58Encode(Buffer.from(transaction, 'base64').subarray(1, 65));
const node = async (_input: unknown, init?: RequestInit) => {
  const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
  const answer = (result: unknown) => Response.json({ id, jsonrpc: '2.0', result });
  const context = { slot: chain.height + 1 };

  switch (method) {
    case 'getGenesisHash': return answer(SOLANA_GENESIS_HASHES.mainnet);
    case 'getEpochInfo': return answer({ absoluteSlot: chain.height, blockHeight: chain.height });
    case 'getSignatureStatuses':
      return answer({ context, value: (params[0] as string[]).map((signature) => chain.landed.get(signature) ?? null) });
    case 'getAccountInfo':
      return answer({ context, value: { data: ['', 'base64'], executable: false, lamports: 5_000_000, owner: SYSTEM_PROGRAM_ADDRESS } });
    case 'getBalance': return answer({ context, value: 2_000_000_000 });
    case 'getMinimumBalanceForRentExemption': return answer(890_880);
    case 'getLatestBlockhash':
      return answer({ context, value: { blockhash: base58Encode(chain.blockhash), lastValidBlockHeight: chain.height + 150 } });
    case 'getRecentPrioritizationFees': return answer([]);
    case 'getFeeForMessage': return answer({ context, value: 5_000 });
    case 'simulateTransaction': return answer({ context, value: { err: null, logs: [] } });
    case 'sendTransaction': {
      const transaction = params[0] as string;

      if (chain.next === 'refused')
        return Response.json({ id, jsonrpc: '2.0', error: { code: -32002, message: 'Transaction simulation failed', data: { err: 'AccountNotFound' } } });
      if (!chain.sent.includes(transaction)) chain.sent.push(transaction);
      if (!chain.landed.has(signatureOf(transaction))) chain.pool.add(signatureOf(transaction));
      chain.onSend?.();

      return chain.next === 'answer lost' ? new Response('bad gateway', { status: 502 }) : answer(signatureOf(transaction));
    }
    default: throw new Error(`unexpected ${method}`);
  }
};
const land = () => {
  for (const signature of chain.pool) chain.landed.set(signature, { confirmationStatus: 'finalized', confirmations: null, err: null, slot: chain.height });
  chain.pool.clear();
};
/** Every blockhash used so far expires, and whatever waits is dropped. */
const expire = () => { chain.pool.clear(); chain.height += 1_000; };

/** A transfer to the shop, as its website builds it; each has a newer blockhash. */
function payment(lamports = 1, first: number[] = []): string {
  const transfer = [2, 0, 0, 0, lamports, 0, 0, 0, 0, 0, 0, 0];
  const instructions = [...(first.length ? [[2, 1, 1, first.length, ...first]] : []), [2, 2, 0, 1, transfer.length, ...transfer]];

  chain.blockhash = chain.blockhash.map((byte, index) => (index === 0 ? byte + 1 : byte));

  return Buffer.from(Uint8Array.from([
    1, ...new Uint8Array(64),
    1, 0, 1, 3, ...base58Decode(owner), ...base58Decode(shop), ...new Uint8Array(32), ...chain.blockhash,
    instructions.length, ...instructions.flat(),
  ])).toString('base64');
}
const ADVANCE_NONCE = [4, 0, 0, 0];
/** The same payment, whose fee a sponsor pays: its signature, the transaction's id, is there already. */
function sponsored(): { transaction: string; id: string } {
  const key = new Uint8Array(32).fill(5);
  const transfer = [2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
  const message = Uint8Array.from([
    2, 0, 1, 4, ...ed25519.getPublicKey(key), ...base58Decode(owner), ...base58Decode(shop), ...new Uint8Array(32), ...chain.blockhash,
    1, 3, 2, 1, 2, transfer.length, ...transfer,
  ]);
  const signature = ed25519.sign(message, key);

  return {
    id: base58Encode(signature),
    transaction: Buffer.from(Uint8Array.from([2, ...signature, ...new Uint8Array(64), ...message])).toString('base64'),
  };
}

type SolanaRecord = { signature: string; transactionBase64: string };
const journal = () => (storedItems.get('solanaPendingSends') ?? []) as SolanaRecord[];

let state: State;
let handler: SolanaRequestHandler;
let extension: Extension;
let tabs: Tabs;
let revoked: boolean;

function startWorker() {
  const accounts = [{ address: 'root', meta: {
    name: 'Public fixture', solanaAddress: owner, walletEcosystem: 'substrate', walletSecurityGeneration: CURRENT_WALLET_SECURITY_GENERATION,
  } }];
  const service = {
    popupOpen: vi.fn(),
    updateIcon: vi.fn(),
    getAuthList: async () => ({}),
    authRequestHandler: {
      getSigningAuthorizationRevision: () => 0,
      getSigningAuthorizationSnapshot: () => ({ authorization: { isAllowed: true, solanaAuthorizedAccount: owner }, revision: 0 }),
      assertSigningAuthorization: () => { if (revoked) throw new Error('Site authorization changed'); },
    },
  } as unknown as RequestService;

  revoked = false;
  handler = new SolanaRequestHandler(service);
  Object.assign(service, { solanaRequestHandler: handler, getSignRequest: (id: string) => handler.getSolanaSignRequest(id) });
  state = {
    requestService: service,
    getAuthInfo: async () => ({ isAllowed: true, solanaAuthorizedAccount: owner }),
    balanceService: { fetchBalance: vi.fn(async () => []) },
    networkService: { networkMap: { Solana: {
      active: true, assets: [], chainId: 'solana:mainnet', currentProvider: '', customNodes: [], ecosystem: 'solana', key: 'Solana', name: 'Solana', nodes: [], providers: {},
    } } },
    keyringService: {
      accountSubject: { value: { root: { json: accounts[0] } } },
      addressSubject: { value: {} },
      tonKeyring: { getAccounts: () => [] },
      getAllAccounts: () => accounts,
      getAddresses: () => [],
      getAddress: () => undefined,
      getPair: () => undefined,
      getPassword: () => '',
      getSubstrateAddress: () => 'root',
      isMobileAccount: () => false,
      exportMnemonic: () => ({ seed: vectors.vectors[0].mnemonic }),
    },
  } as unknown as State;
  extension = new Extension(state);
  tabs = new Tabs(state);
  vi.spyOn(tabs, 'solanaAccountsAuthorized').mockResolvedValue({ accounts: [{ address: owner, name: 'Public fixture', publicKey: owner }] } as never);
}

type Outcome = { approval: unknown; answer?: { value?: SolanaSignAndSendTransactionResponse; error?: unknown } };
type Window = 'visible' | 'hidden';
let messageId = 0;
/** Approves in the approval window. A visible one says when it has shown what the background answered. */
async function approveIn(window: Window, message: 'pri(signing.approve)', request: object): Promise<unknown> {
  const port = {
    postMessage: () => undefined, onDisconnect: { addListener: () => undefined, removeListener: () => undefined },
  } as unknown as Port;
  const id = `window-${++messageId}`;
  const answer = await onFakeClock(extension.handle(id, message, request as never, port)).catch((error: unknown) => error);

  if (window === 'visible' && typeof answer === 'object') await extension.handle(`${id}-shown`, 'pri(accounts.outcomeShown)', id as never, port);

  return answer;
}

/** A website asks for the payment and the user approves it. Its page can close while the transaction is sent. */
async function ask(transactionBase64 = payment(), page: 'open' | 'closes while it is sent' = 'open', window: Window = 'visible'): Promise<Outcome> {
  const closing = new AbortController();
  let answer: Outcome['answer'];

  void tabs.solanaSignAndSendTransaction(url, { origin: 'Shop', transactionBase64 } as never, closing.signal).then(
    (value) => { answer = { value: value as SolanaSignAndSendTransactionResponse }; },
    (error: unknown) => { answer = { error }; }
  );
  await vi.waitFor(() => expect(Object.keys(handler.signSolanaSubject.value)).toHaveLength(1));
  const [id] = Object.keys(handler.signSolanaSubject.value);

  if (page !== 'open') chain.onSend = () => closing.abort();
  const approval = await approveIn(window, 'pri(signing.approve)', { id, kind: 'solana' });

  chain.onSend = undefined;
  await vi.advanceTimersByTimeAsync(0);

  return { approval, answer };
}
const dropRequests = () => {
  for (const id of Object.keys(handler.signSolanaSubject.value)) handler.getSolanaSignRequest(id)?.reject(new Error('Cancelled'));
};

/** The user sends from the wallet itself. */
async function fromWallet() {
  const callback = vi.fn((_response: BasicTxResponse): Shown => NOTHING_TO_TELL);
  const outcome = await onFakeClock(makeSolanaTransfer(
    { amount: '0.1', approvedMaxFee: '1', assetId: 'SOL', callback, from: 'root', networkKey: 'Solana', state, to: shop }, undefined, { maxConfirmationWaitMs: 1 }
  )).then(() => 'sent', (error: Error) => error.message);

  return { outcome, told: callback.mock.calls.map(([response]) => response) };
}

const stopped = (code: string, transactionHash?: string) => expect.objectContaining({
  status: false, ...(transactionHash ? { transactionHash } : {}), errors: [expect.objectContaining({ message: `solana_previous_send_${code}` })],
});

const originalFlag = process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;
beforeEach(() => {
  process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = 'true';
  vi.useFakeTimers({ now: (clock += 24 * 3_600_000) });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', node);
  storedItems.clear();
  chain = { height: HEIGHT, blockhash: new Uint8Array(32).fill(7), pool: new Set(), landed: new Map(), sent: [], next: 'accepted' };
  startWorker();
});
afterEach(() => {
  dropRequests();
  if (originalFlag === undefined) delete process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;
  else process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = originalFlag;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a Solana payment a website asked for', () => {
  it('is not signed again after it landed and nobody was told: the approval says so once, then sends', async () => {
    expect((await ask(payment(), 'closes while it is sent')).approval).toBe(true);
    const [first] = chain.sent.map(signatureOf);

    expect(journal()).toEqual([expect.objectContaining({ signature: first })]);
    land();
    const again = await ask();

    expect(again.approval).toEqual(stopped('confirmed', first));
    // The request waits for the user, who knows now.
    expect(again.answer).toBeUndefined();
    expect(chain.sent).toHaveLength(1);
    dropRequests();

    expect(await ask()).toEqual({ approval: true, answer: { value: expect.objectContaining({ signature: signatureOf(chain.sent[1]) }) } });
    expect(journal()).toEqual([]);
  });

  it('is said to have landed until an open window has shown it', async () => {
    await ask(payment(), 'closes while it is sent');
    land();
    for (let time = 0; time < 2; time++) {
      expect((await ask(payment(), 'open', 'hidden')).approval).toEqual(stopped('confirmed'));
      dropRequests();
    }
    expect((await ask()).approval).toEqual(stopped('confirmed'));
    dropRequests();
    expect((await ask()).approval).toBe(true);
  });

  it.each(['accepted', 'answer lost'] as const)('holds the next payment while the first may still land (%s)', async (next) => {
    chain.next = next;
    await ask(payment(), 'closes while it is sent');
    const [first] = chain.sent.map(signatureOf);

    expect((await ask()).approval).toEqual(stopped('pending', first));
    dropRequests();
    expect(await fromWallet()).toMatchObject({ outcome: 'solana_previous_send_pending' });
    expect(chain.sent).toHaveLength(1);
  });

  it('stops the wallet’s own next send once, when nobody was told that the payment landed', async () => {
    await ask(payment(), 'closes while it is sent');
    land();

    expect(await fromWallet()).toMatchObject({ outcome: 'solana_previous_send_confirmed' });
    expect(chain.sent).toHaveLength(1);
    await fromWallet();
    expect(chain.sent).toHaveLength(2);
  });

  it('is recorded before it leaves, so a worker stopped meanwhile still remembers it', async () => {
    let atBroadcast: unknown;

    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      if (String(init?.body).includes('"sendTransaction"')) atBroadcast ??= structuredClone(storedItems.get('solanaPendingSends'));

      return node(input, init);
    });
    await ask();
    land();
    // The browser stopped the worker with the node's answer on its way: only what it had stored is left.
    storedItems.clear();
    if (atBroadcast) storedItems.set('solanaPendingSends', atBroadcast);
    startWorker();

    expect((await ask()).approval).toEqual(stopped('confirmed', signatureOf(chain.sent[0])));
    expect(chain.sent).toHaveLength(1);
  });

  it('is forgotten without a word once it can never land, or landed and failed', async () => {
    chain.next = 'answer lost';
    await ask(payment(), 'closes while it is sent');
    chain.next = 'accepted';
    expire();
    expect((await ask(payment(2), 'closes while it is sent')).approval).toBe(true);
    expect(journal().map(({ signature }) => signature)).toEqual([signatureOf(chain.sent[1])]);
    chain.landed.set(signatureOf(chain.sent[1]), { confirmationStatus: 'finalized', confirmations: null, err: { InstructionError: [0, 'Custom'] }, slot: 1 });
    expect((await ask(payment(3))).approval).toBe(true);
    expect(chain.sent).toHaveLength(3);
  });

  it('with a durable nonce, which does not expire, is told once instead of being forgotten', async () => {
    chain.next = 'answer lost';
    await ask(payment(1, ADVANCE_NONCE), 'closes while it is sent');
    chain.next = 'accepted';
    expire();

    expect((await ask()).approval).toEqual(stopped('unverified'));
    dropRequests();
    expect((await ask()).approval).toBe(true);
    expect(chain.sent).toHaveLength(2);
  });

  it('leaves no record once its website has the signature, so the next one is not held', async () => {
    for (const lamports of [1, 2]) expect((await ask(payment(lamports))).approval).toBe(true);
    expect(chain.sent).toHaveLength(2);
    expect(journal()).toEqual([]);
  });

  it('whose fee a sponsor pays is remembered by the sponsor’s signature, for the wallet’s own account', async () => {
    const { id, transaction } = sponsored();

    await ask(transaction, 'closes while it is sent');
    expect(journal()).toEqual([expect.objectContaining({ senderAddress: owner, signature: id })]);
    expect((await ask()).approval).toEqual(stopped('pending', id));
  });

  it('is refused by the nodes: the website hears that, and the next one is held until it can’t land any more', async () => {
    chain.next = 'refused';
    const refused = await ask();

    expect(refused.answer?.error).toBeDefined();
    chain.next = 'accepted';
    expect((await ask()).approval).toEqual(stopped('pending'));
    dropRequests();
    expire();
    expect((await ask()).approval).toBe(true);
    expect(chain.sent).toHaveLength(1);
  });

  it('is answered with its signature although the site’s access changed while it was sent', async () => {
    chain.onSend = () => { revoked = true; };
    const revoking = ask();

    expect(await revoking).toEqual({ approval: true, answer: { value: expect.objectContaining({ signature: signatureOf(chain.sent[0]) }) } });
  });
});
