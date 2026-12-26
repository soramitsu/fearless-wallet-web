import { makeIrohaTransfer, type IrohaTransferCodec } from '@extension-base/api/iroha/transfer';
import {
  IrohaToriiWalletClient,
  IrohaTransactionRejectedError,
  IrohaTransactionStatusUnknownError,
} from '@extension-base/services/iroha-torii-service';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import { irohaNodeCapabilities, PUBLIC_ROUTE } from '../helpers/irohaRouting';
import type State from '@extension-base/background/handlers/State';
import type { BasicTxResponse } from '@extension-base/background/types/types';
import type { UntilShown } from '@extension-base/utils/onceShown';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { encodeIrohaI105Address, irohaDataModel } from '@/util/iroha';
import { WalletEcosystem } from '@/interfaces';

const journal = vi.hoisted(() => ({ saved: {} as Record<string, unknown>, fail: false }));

vi.mock('@extension-base/stores/Storage', () => ({
  storage: {
    get: async () => structuredClone(journal.saved),
    set: async (value: Record<string, unknown>) => {
      if (journal.fail) throw new Error('disk full: secret address');
      Object.assign(journal.saved, structuredClone(value));
    },
  },
}));

const TAIRA = UNIVERSAL_WALLET_IROHA_NETWORKS.taira;
const XOR = TAIRA.nativeAsset.id;
const [sender, recipient] = vectors.vectors.map(({ expected: { iroha: { taira: { publicKeyHex } } } }) => ({
  publicKeyHex,
  i105: encodeIrohaI105Address(publicKeyHex, 'taira'),
  retired: encodeIrohaI105Address(publicKeyHex, 'taira', 4),
}));
const START = 1_792_674_000_000;
/** Its time to live and the margin for the clocks. */
const HOLD_MS = 120_000;

type Status = { kind: string; from?: 'state' | 'cache' | 'queue' } | 'missing' | 'offline';

const APPLIED: Status = { kind: 'Applied' };
const saved = () => Object.values((journal.saved.irohaSendsInDoubt ?? {}) as Record<string, { hash: string }>);
/** A page that never shows what it was told, as one that was closed. */
const closedPage = () => ({ onScreen: new Promise<void>(() => undefined) });
const openPage = () => ({ onScreen: Promise.resolve() });

/** One wallet with one Taira account, and a Torii that says `answer` about every transaction. */
function wallet() {
  const signed: string[] = [];
  const submitted: { recorded: string[] }[] = [];
  const torii = { answer: 'missing' as Status, submit: undefined as undefined | (() => Response) };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', ...(body && typeof body === 'object' && 'items' in body ? PUBLIC_ROUTE : {}) },
    status,
  });
  const fetchFn = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input.toString());
    const path = decodeURIComponent(url.pathname);

    if (path === '/v1/explorer/blocks/1') return json({ hash: TAIRA.networkId, height: 1, prev_block_hash: null });
    if (path === '/v1/node/capabilities') return json(irohaNodeCapabilities());
    if (path === '/v1/parameters') return json({ custom: { root_fees_v1: { payload: {
      base_fee: '0.01', fee_asset_id: XOR, per_byte_fee: '0', per_gas_unit_fee: '0', per_instruction_fee: '0',
    } } } });
    if (path.startsWith('/v1/assets/definitions/')) return json({ id: XOR, spec: { scale: 9 } });
    if (path === `/v1/accounts/${sender.i105}`) return json({ account_id: sender.i105, controller: { status: 'recorded' } });
    if (path.endsWith('/assets')) return json({
      items: [{ account_id: sender.i105, asset: XOR, quantity: '100', scope: 'global' }], next_cursor: null,
    });
    if (init.method === 'POST') {
      submitted.push({ recorded: saved().map(({ hash }) => hash) });
      const hash = signed.at(-1);

      return torii.submit?.() ?? json({ payload: { entrypoint_hash: hash, signed_transaction_hash: hash } }, 202);
    }
    if (torii.answer === 'offline') throw new TypeError('Failed to fetch');
    if (torii.answer === 'missing') return json({ code: 'pipeline_transaction_status_not_found', message: 'none' }, 404);
    const { kind, from = 'state' } = torii.answer;

    return json({ hash: url.searchParams.get('hash'), scope: 'global', resolved_from: from, status: { kind, block_height: 7 } });
  };
  const codec: IrohaTransferCodec = {
    buildAndSignTransfer: async () => {
      signed.push(`${(signed.length + 1).toString(16).padStart(63, '0')}1`);

      return { signedTransaction: Uint8Array.of(1, signed.length), signedTransactionHashHex: signed.at(-1)! };
    },
  };
  const state = {
    balanceService: { fetchBalance: async () => [] },
    keyringService: {
      exportMnemonic: () => ({ seed: vectors.vectors[0].mnemonic }),
      getAllAccounts: () => [{ address: 'account', meta: {
        irohaAddress: sender.i105, irohaPublicKeyHex: sender.publicKeyHex, walletEcosystem: WalletEcosystem.Iroha,
      } }],
    },
    networkService: { networkMap: { Taira: { chainId: TAIRA.chainId, ecosystem: 'iroha', name: 'Taira' } } },
  } as unknown as State;
  const client = new IrohaToriiWalletClient({ baseUrl: TAIRA.toriiBaseUrl, fetchFn, network: 'taira' });
  /** Confirms the same transfer and runs it to its end: `sent`, or the error, and what the page was told. */
  const confirm = async (page?: () => UntilShown) => {
    const told: BasicTxResponse[] = [];
    const outcome = makeIrohaTransfer({
      amount: '5', approvedMaxFee: '0.01', assetId: XOR, from: sender.i105, networkKey: 'Taira', state, to: recipient.i105,
      callback: page && ((response) => { told.push(response); return page(); }),
    }, codec, () => 0, client).then(() => 'sent', (error: Error) => error);

    await vi.runAllTimersAsync();

    return { outcome: await outcome, told };
  };

  return { confirm, signed, submitted, torii };
}

const stopped = (code: string) => expect.objectContaining({ message: code });

describe('an Iroha transfer whose outcome the user has not seen', () => {
  beforeEach(() => {
    process.env.VUE_APP_ENABLE_IROHA_TRANSFERS = 'true';
    journal.saved = {};
    journal.fail = false;
    vi.useFakeTimers({ now: START });
  });

  afterEach(() => {
    delete process.env.VUE_APP_ENABLE_IROHA_TRANSFERS;
    vi.useRealTimers();
  });

  // The Lean counterexample TOLimits.irohaPaysTwice.
  it('is told of before the same transfer is paid again', async () => {
    const { confirm, signed, submitted, torii } = wallet();

    torii.answer = APPLIED;
    expect(await confirm(closedPage)).toMatchObject({ outcome: 'sent' });

    // A page that closes again before it shows the stop, and a caller without a page, change nothing.
    for (const page of [closedPage, undefined, openPage]) {
      expect(await confirm(page)).toEqual({
        outcome: stopped('iroha_previous_send_confirmed'),
        told: page ? [{ status: false, transactionHash: signed[0], errors: [expect.objectContaining({ message: 'iroha_previous_send_confirmed' })] }] : [],
      });
    }
    expect(submitted).toHaveLength(1);

    expect(await confirm(openPage)).toMatchObject({ outcome: 'sent' });
    expect(submitted).toHaveLength(2);
    expect(saved()).toEqual([]);
  });

  it('is recorded before it leaves the wallet, and does not leave when that fails', async () => {
    const { confirm, signed, submitted, torii } = wallet();

    torii.answer = APPLIED;
    journal.fail = true;
    expect((await confirm(openPage)).outcome).toEqual(stopped('iroha_send_record_unavailable'));
    expect(submitted).toEqual([]);

    journal.fail = false;
    expect((await confirm(openPage)).outcome).toBe('sent');
    expect(submitted).toEqual([{ recorded: [signed[1]] }]);
  });

  it.each<[string, Status]>([
    ['no status', 'missing'],
    ['no answer', 'offline'],
    ['a queued transaction', { kind: 'Queued', from: 'queue' }],
    ['a cached success', { kind: 'Applied', from: 'cache' }],
    ['a cached rejection', { kind: 'Rejected', from: 'cache' }],
    ['an expiry of the queue', { kind: 'Expired', from: 'cache' }],
    ['a commit that is not applied', { kind: 'Committed' }],
  ])('holds the next one while it may still be applied, then is told of once, with %s', async (_case, answer) => {
    const { confirm, signed, submitted, torii } = wallet();

    torii.answer = answer;
    expect((await confirm(openPage)).outcome).toBeInstanceOf(IrohaTransactionStatusUnknownError);

    vi.setSystemTime(START + HOLD_MS - 1);
    expect(await confirm(openPage)).toEqual({ outcome: stopped('iroha_previous_send_pending'), told: [] });

    vi.setSystemTime(START + HOLD_MS);
    expect(await confirm(openPage)).toEqual({
      outcome: stopped('iroha_previous_send_unverified'),
      told: [{ status: false, outcome: 'unknown', transactionHash: signed[0], errors: [expect.objectContaining({ message: 'iroha_previous_send_unverified' })] }],
    });
    expect(submitted).toHaveLength(1);

    torii.answer = APPLIED;
    expect((await confirm(openPage)).outcome).toBe('sent');
    expect(submitted).toHaveLength(2);
  });

  it('does not hold the account for good after the clock was set back', async () => {
    const { confirm, torii } = wallet();

    await confirm(openPage);
    vi.setSystemTime(START - 86_400_000);
    expect((await confirm(openPage)).outcome).toEqual(stopped('iroha_previous_send_unverified'));
    torii.answer = APPLIED;
    expect((await confirm(openPage)).outcome).toBe('sent');
  });

  it.each(['Rejected', 'Expired'])('holds nothing back once the ledger says %s', async (kind) => {
    const { confirm, submitted, torii } = wallet();

    await confirm(closedPage);
    expect(saved()).toHaveLength(1);
    torii.answer = { kind };
    // The earlier one goes in silence; the new one is rejected too and leaves nothing behind.
    expect(await confirm(openPage)).toEqual({ outcome: expect.any(IrohaTransactionRejectedError), told: [] });
    expect(submitted).toHaveLength(2);
    expect(saved()).toEqual([]);
  });

  const refusal = (status: number, code: string) => () => new Response(JSON.stringify({ code, message: 'refused' }), {
    headers: { 'content-type': 'application/json' }, status,
  });

  it('leaves no record when Torii cannot read it', async () => {
    const { confirm, torii } = wallet();

    torii.submit = refusal(400, 'invalid_transaction_payload');
    expect((await confirm(openPage)).outcome).toEqual(stopped('refused'));
    expect(saved()).toEqual([]);
  });

  it.each([[429, 'queue_full'], [422, 'queue_nexus_fee_rejected']])(
    'keeps its record after HTTP %i, which can answer a second copy of it, until the ledger says what became of it',
    async (status, code) => {
      const { confirm, signed, submitted, torii } = wallet();

      torii.submit = refusal(status, code);
      expect((await confirm(openPage)).outcome).toBeInstanceOf(IrohaTransactionStatusUnknownError);
      expect(saved()).toEqual([expect.objectContaining({ hash: signed[0] })]);

      torii.answer = APPLIED;
      expect((await confirm(openPage)).outcome).toEqual(stopped('iroha_previous_send_confirmed'));
      expect(submitted).toHaveLength(1);
    }
  );

  it('lets one transfer of the account run at a time', async () => {
    const { confirm, submitted, torii } = wallet();

    torii.answer = APPLIED;
    const outcomes = (await Promise.all([confirm(openPage), confirm(openPage)])).map(({ outcome }) => outcome);

    expect(outcomes).toEqual(['sent', stopped('iroha_previous_send_pending')]);
    expect(submitted).toHaveLength(1);
  });

  // This file also runs with Taira on data model 5: iroha-send-in-doubt-dm5.spec.ts.
  it.runIf(irohaDataModel('taira') === 5)('holds the account for a transfer recorded under its address from before the network changed format', async () => {
    const { confirm, signed, submitted, torii } = wallet();
    const retired = sender.retired;
    const record = { address: retired, network: 'taira', hash: `${'ab'.repeat(31)}a1`, createdAt: START };
    const other = { ...record, address: recipient.retired };

    journal.saved = { irohaSendsInDoubt: {
      [JSON.stringify(['taira', retired])]: record, [JSON.stringify(['taira', other.address])]: other,
    } };
    expect((await confirm(openPage)).outcome).toEqual(stopped('iroha_previous_send_pending'));
    expect(signed).toEqual([]);

    vi.setSystemTime(START + HOLD_MS);
    expect(await confirm(openPage)).toEqual({
      outcome: stopped('iroha_previous_send_unverified'),
      told: [expect.objectContaining({ outcome: 'unknown', transactionHash: record.hash })],
    });
    torii.answer = APPLIED;
    expect((await confirm(openPage)).outcome).toBe('sent');
    expect(submitted).toHaveLength(1);
    // Another account's record stays, under the address it was made with.
    expect(saved()).toEqual([other]);
  });

  it('keeps the records of other accounts, and signs nothing while the journal cannot be read', async () => {
    const { confirm, signed, torii } = wallet();
    const other = { '["nexus","someone"]': { address: 'someone', network: 'nexus', hash: 'ab'.repeat(32), createdAt: START } };

    journal.saved = { irohaSendsInDoubt: other };
    torii.answer = APPLIED;
    expect((await confirm(openPage)).outcome).toBe('sent');
    expect(journal.saved).toEqual({ irohaSendsInDoubt: other });

    for (const damaged of ['text', { [JSON.stringify(['taira', sender.i105])]: { hash: 'ab'.repeat(32) } }]) {
      journal.saved = { irohaSendsInDoubt: damaged };
      expect((await confirm(openPage)).outcome).toEqual(stopped('iroha_previous_send_pending'));
    }
    expect(signed).toHaveLength(1);
  });
});
