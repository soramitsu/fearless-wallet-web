import { NOTHING_TO_TELL } from '@extension-base/utils/onceShown';
import { describe, expect, it, vi } from 'vitest';
import { Address, beginCell, comment, loadMessage, storeMessage, type Cell, type MessageRelaxed } from '@ton/core';
import { makeTonTransfer, quoteTonTransfer, tonRecipientNeedsMemo } from '@extension-base/api/ton/transfer';
import {
  createStorageTonPendingSendStore,
  isDefiniteTonBroadcastRefusal,
  TonTransactionStatusUnknownError,
} from '@extension-base/api/ton/pendingSends';
import { RegistryNodeTonProvider, TiTonProvider, TonProviderError } from '@extension-base/services/ton-provider';
import tiResponses from '../fixtures/ton/ti-responses-20261011.json';
import { memoryStorageBackend } from './helpers/tonPendingSends';
vi.mock('@extension-base/api/ton/pendingSends', async (importOriginal) =>
  (await import('./helpers/tonPendingSends')).tonPendingSendsWithMemoryDefault(importOriginal));

function setup(precision = 6, jetton = true, { recipientStatus = 'nonexist', to }: { recipientStatus?: string | Error; to?: string } = {}) {
  const owner = new Address(0, Buffer.alloc(32, 1));
  const recipient = new Address(0, Buffer.alloc(32, 2));
  const jettonWallet = new Address(0, Buffer.alloc(32, 3));
  const createTransfer = vi.fn((_params: { messages: MessageRelaxed[]; secretKey: Buffer; seqno: number; timeout?: number }) =>
    beginCell().endCell());
  const broadcast = vi.fn().mockResolvedValue(undefined);
  const decodeMnemonicVerified = vi.fn().mockResolvedValue('fixture mnemonic');
  const getAccountStatus = vi.fn(async () => {
    if (recipientStatus instanceof Error) throw recipientStatus;

    return recipientStatus;
  });
  const secretKey = new Uint8Array(64).fill(21);
  const mnemonicToKeyPair = vi.fn(async () => ({ secretKey }));
  const getWalletState = vi.fn(async () => ({ seqno: 1, deployed: true }));
  const networkKey = 'ton mainnet';
  const assetId = jetton ? new Address(0, Buffer.alloc(32, 5)).toString() : 'TON';
  const row = {
    walletAddress: jetton ? jettonWallet : undefined, precision: jetton ? precision : 9,
    type: jetton ? 'jetton' : 'normal', isUtility: !jetton, state: 'ready',
    id: assetId, name: networkKey, address: owner.toString(),
  };
  const balances = [row];
  const state = {
    networkService: { networkMap: { [networkKey]: {
      name: networkKey, ecosystem: 'ton', assets: [{ id: 'TON', precision: 9, isUtility: true }],
    } } },
    balanceService: { balanceMap: { [owner.toString()]: [{ balances }] } },
    getTonApiMap: { [networkKey]: { api: {
      broadcaster: async () => ({
        getWalletState,
        getAccountStatus,
        sendMessage: broadcast,
      }),
    } } },
    keyringService: { getSubstrateAddress: (a: string) => a, tonKeyring: {
      accountSubject: { value: { [owner.toString()]: {
        walletContract: { address: owner, createTransfer }, publicKey: Buffer.alloc(32),
      } } },
      decodeMnemonicVerified,
      mnemonicToKeyPair,
    } },
  };
  const request = { networkKey, from: owner.toString(), to: to ?? recipient.toString(), assetId, callback: () => NOTHING_TO_TELL };
  const quote = (amount: string) => quoteTonTransfer({ ...request, amount }, state as never);
  const send = async (amount: string) => makeTonTransfer({
    ...request, amount, tonTransferPlan: quote(amount).tonTransferPlan,
  }, state as never);

  return { broadcast, createTransfer, decodeMnemonicVerified, getAccountStatus, jettonWallet, recipient, send,
    state, owner, mnemonicToKeyPair, secretKey, getWalletState, request, quote, row, balances };
}

describe('TON transfer signing boundary', () => {
  it.each([
    [true, '0'], [true, '0.000'], [true, (1n << 120n).toString()],
    [false, '0'], [false, '--1'], [false, '0x10'], [false, '1.0000000001'],
    [false, (1n << 120n).toString()], [false, '-1'], [false, ' 1 '],
  ] as const)('refuses the amount before opening a phrase (jetton %s, amount %s)', async (jetton, text) => {
    const { send, decodeMnemonicVerified, createTransfer, broadcast } = setup(0, jetton);
    const rejected = await send(text).then(() => false, () => true);
    expect(decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(rejected).toBe(true);
    expect(createTransfer).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each(['bad', new Address(0, Buffer.alloc(32, 2)).toRawString() + ':extra'])(
    'refuses an invalid recipient before opening a phrase (%s)', async (to) => {
      const { send, decodeMnemonicVerified } = setup(6, true, { to });
      const rejected = await send('1').then(() => false, () => true);
      expect(decodeMnemonicVerified).not.toHaveBeenCalled();
      expect(rejected).toBe(true);
    });

  it('checks wallet state before deriving a signing key', async () => {
    const { send, getWalletState, mnemonicToKeyPair } = setup();
    getWalletState.mockRejectedValueOnce(new Error('unavailable'));
    await expect(send('1')).rejects.toThrow('unavailable');
    expect(mnemonicToKeyPair).not.toHaveBeenCalled();
  });

  it('clears both key arrays before broadcast', async () => {
    const { send, createTransfer, broadcast, secretKey } = setup();
    createTransfer.mockImplementationOnce((args) => {
      expect(args.secretKey.every(b => b === 21)).toBe(true);
      return beginCell().endCell();
    });
    broadcast.mockImplementationOnce(async () => {
      expect(secretKey.every(b => b === 0)).toBe(true);
      expect(createTransfer.mock.calls[0][0].secretKey.every(b => b === 0)).toBe(true);
    });
    await send('1');
    expect(broadcast).toHaveBeenCalledOnce();
  });

  it('clears both key arrays on a signer exception', async () => {
    const { send, createTransfer, broadcast, secretKey } = setup();
    createTransfer.mockImplementationOnce(() => { throw new Error('signing failed'); });
    await expect(send('1')).rejects.toThrow('signing failed');
    expect(secretKey.every(b => b === 0)).toBe(true);
    expect(createTransfer.mock.calls[0][0].secretKey.every(b => b === 0)).toBe(true);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('clears a key that finishes deriving after authentication changes', async () => {
    const { send, state, secretKey, mnemonicToKeyPair, createTransfer } = setup();
    mnemonicToKeyPair.mockImplementationOnce(async () => {
      Object.assign(state.keyringService, { walletAuthenticationRevision: 1 });
      return { secretKey };
    });
    await expect(send('1')).rejects.toThrow('Wallet changed');
    expect(secretKey.every(b => b === 0)).toBe(true);
    expect(createTransfer).not.toHaveBeenCalled();
  });

  it('stops if a different public key replaces the sender during state lookup', async () => {
    const { send, state, owner, createTransfer, getWalletState, mnemonicToKeyPair } = setup();
    getWalletState.mockImplementationOnce(async () => {
      state.keyringService.tonKeyring.accountSubject.value[owner.toString()].publicKey.fill(22);
      return { seqno: 1, deployed: true };
    });
    const rejected = await send('1').then(() => false, () => true);
    expect(rejected).toBe(true);
    expect(mnemonicToKeyPair).not.toHaveBeenCalled();
    expect(createTransfer).not.toHaveBeenCalled();
  });

  it('withholds a signed message if the sender disappears during signing', async () => {
    const { send, state, owner, createTransfer, broadcast, secretKey } = setup();
    createTransfer.mockImplementationOnce(() => {
      Reflect.deleteProperty(state.keyringService.tonKeyring.accountSubject.value, owner.toString());
      return beginCell().endCell();
    });
    const rejected = await send('1').then(() => false, () => true);
    expect(broadcast).not.toHaveBeenCalled();
    expect(rejected).toBe(true);
    expect(secretKey.every(b => b === 0)).toBe(true);
  });

  it('keeps provider details out of bounce fallback warnings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { send } = setup(9, false, { recipientStatus: new Error('provider detail') });
      await send('1');
      expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('provider detail');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('TON transfer amounts', () => {
  it.each([
    [6, '1', 1_000_000n],
    [6, '1.123456', 1_123_456n],
    [6, '1.123456000', 1_123_456n],
    [9, '0.000000001', 1n],
    [0, '12', 12n],
    [18, '1.000000000000000001', 1_000_000_000_000_000_001n],
    [6, '9007199254740993.123456', 9_007_199_254_740_993_123_456n],
  ])('encodes a %i-decimal jetton amount %s exactly', async (precision, amount, units) => {
    const { broadcast, createTransfer, jettonWallet, send } = setup(precision);
    await send(amount);

    const message = createTransfer.mock.calls[0][0].messages[0];
    expect(message.info.type).toBe('internal');
    if (message.info.type !== 'internal') throw new Error('Expected an internal transfer');
    expect(message.info.dest.toRawString()).toBe(jettonWallet.toRawString());
    // Enough for a TEP-74 jetton wallet, which refuses less than about 0.03 TON; a refusal bounces it back.
    expect(message.info.value.coins).toBe(50_000_000n);
    expect(message.info.bounce).toBe(true);
    const body = message.body.beginParse();
    expect(body.loadUint(32)).toBe(0x0f8a7ea5);
    body.loadUintBig(64);
    expect(body.loadCoins()).toBe(units);
    expect(broadcast).toHaveBeenCalledOnce();
  });

  it.each([
    [6, '0.0000001'], [0, '1.1'], [6, '-1'], [6, '1e3'], [6, 'NaN'],
    [-1, '1'], [1.5, '1'], [256, '1'], [Number.NaN, '1'],
  ])('rejects invalid precision %s or amount %s before unlocking or signing', async (precision, amount) => {
    const { broadcast, createTransfer, decodeMnemonicVerified, send } = setup(precision);
    await expect(send(amount)).rejects.toThrow();
    expect(decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(createTransfer).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('keeps native TON in nanotons independently of token metadata', async () => {
    const { broadcast, createTransfer, recipient, send } = setup(6, false);
    await send('0.123456789');
    const message = createTransfer.mock.calls[0][0].messages[0];
    if (message.info.type !== 'internal') throw new Error('Expected an internal transfer');
    expect(message.info.dest.toRawString()).toBe(recipient.toRawString());
    expect(message.info.value.coins).toBe(123_456_789n);
    expect(message.info.bounce).toBe(false);
    expect(broadcast).toHaveBeenCalledOnce();
  });

  it('checks a jetton send against the TON it gives the jetton wallet as well as the fees', () => {
    expect(setup().quote('1').estimateFee).toBe('0.07');
    expect(setup(9, false).quote('1').estimateFee).toBe('0.02');
    const { quote, row } = setup();
    row.walletAddress = undefined;
    expect(() => quote('1')).toThrow('ton_transfer_review_required');
  });
});

describe('TON memo', () => {
  const firstMessage = ({ createTransfer }: ReturnType<typeof setup>) => createTransfer.mock.calls[0][0].messages[0];
  const pay = ({ request, state }: ReturnType<typeof setup>, tonMemo?: string, amount = '1') => makeTonTransfer({
    ...request, amount, tonMemo, tonTransferPlan: quoteTonTransfer({ ...request, amount, tonMemo }, state as never).tonTransferPlan,
  }, state as never);

  it('sends TON without any comment when no memo was entered', async () => {
    const payment = setup(9, false);
    await pay(payment);
    const { body } = firstMessage(payment);
    expect([body.bits.length, body.refs.length]).toEqual([0, 0]);
  });

  it.each(['104729', 'Счёт 42 – январь', 'm'.repeat(123)])('sends TON with exactly the reviewed memo (%s)', async (memo) => {
    const payment = setup(9, false);
    await pay(payment, memo);
    const { body } = firstMessage(payment);
    expect(body.equals(comment(memo))).toBe(true);
    expect(body.refs).toHaveLength(0);
  });

  it('passes the memo of a token payment on to the recipient, in the message its wallet delivers', async () => {
    const payment = setup();
    await pay(payment, '104729', '0.5');
    const { body, info } = firstMessage(payment);
    const fields = body.beginParse();
    expect([fields.loadUint(32), fields.loadUint(64), fields.loadCoins()]).toEqual([0x0f8a7ea5, 0, 500_000n]);
    expect(fields.loadAddress().toRawString()).toBe(payment.recipient.toRawString());
    expect(fields.loadAddress().toRawString()).toBe(payment.owner.toRawString());
    expect([fields.loadBit(), fields.loadCoins()]).toEqual([false, 1n]);
    expect(fields.loadMaybeRef()?.equals(comment('104729'))).toBe(true);
    fields.endParse();
    expect(info.type === 'internal' && info.value.coins).toBe(50_000_000n);
  });

  it('forwards nothing with a token payment that has no memo', async () => {
    const payment = setup();
    await pay(payment, undefined, '0.5');
    const fields = firstMessage(payment).body.beginParse().skip(96);
    fields.loadCoins();
    fields.loadAddress();
    fields.loadAddress();
    expect([fields.loadBit(), fields.loadCoins(), fields.loadBit()]).toEqual([false, 0n, false]);
    fields.endParse();
  });

  it.each([['m'.repeat(124)], ['ж'.repeat(62)], [' 104729'], ['104729\n']])('refuses to quote a memo it cannot send as shown (%j)', (memo) => {
    const { request, state } = setup(9, false);
    expect(() => quoteTonTransfer({ ...request, amount: '1', tonMemo: memo }, state as never)).toThrow('Invalid TON memo');
  });

  it.each([['another memo', '104729', '104728'], ['a removed memo', '104729', undefined], ['an added memo', undefined, '104729']])(
    'refuses %s after the review, before opening a phrase', async (_label, reviewed, sent) => {
      const { request, state, decodeMnemonicVerified, broadcast } = setup(9, false);
      const { tonTransferPlan } = quoteTonTransfer({ ...request, amount: '1', tonMemo: reviewed }, state as never);
      await expect(makeTonTransfer({ ...request, amount: '1', tonMemo: sent, tonTransferPlan }, state as never))
        .rejects.toThrow('ton_transfer_review_required');
      expect(decodeMnemonicVerified).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    });

  describe('for a recipient that credits payments only by their memo', () => {
    // Answers are remembered, so every case pays another recipient.
    const paying = (seed: number, recipientRequiresMemo: () => Promise<boolean>) => {
      const payment = setup(9, false, { to: new Address(0, Buffer.alloc(32, seed)).toString() });
      const ask = vi.fn(recipientRequiresMemo);
      Object.assign(payment.state.getTonApiMap['ton mainnet'].api, { recipientRequiresMemo: ask });
      const plan = (tonMemo?: string) =>
        quoteTonTransfer({ ...payment.request, amount: '1', tonMemo }, payment.state as never).tonTransferPlan;

      return { ...payment, ask, needs: (tonMemo?: string) => tonRecipientNeedsMemo(plan(tonMemo), payment.state as never), payment };
    };

    it('says so, asks once, and never signs a payment without one', async () => {
      const { ask, needs, payment, decodeMnemonicVerified, broadcast } = paying(61, async () => true);
      await expect(needs()).resolves.toBe(true);
      await expect(needs()).resolves.toBe(true);
      await expect(needs('104729')).resolves.toBe(false);
      expect(ask).toHaveBeenCalledOnce();
      await expect(pay(payment)).rejects.toThrow('ton_recipient_requires_memo');
      expect(decodeMnemonicVerified).not.toHaveBeenCalled();
      await pay(payment, '104729');
      expect(broadcast).toHaveBeenCalledOnce();
    });

    it('asks nothing about an ordinary recipient twice, nor about a quote without an amount', async () => {
      const { ask, needs, state } = paying(62, async () => false);
      await expect(needs()).resolves.toBe(false);
      await expect(needs()).resolves.toBe(false);
      await expect(tonRecipientNeedsMemo(undefined, state as never)).resolves.toBe(false);
      expect(ask).toHaveBeenCalledOnce();
    });

    it('does not hold up a quote when the answer fails or is late, and uses a late answer', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.useFakeTimers();
      try {
        const failing = paying(63, async () => { throw new Error('down'); });
        await expect(failing.needs()).resolves.toBe(false);
        await expect(failing.needs()).resolves.toBe(false);
        expect(failing.ask).toHaveBeenCalledTimes(2);

        let answer: (value: boolean) => void = () => undefined;
        const late = paying(64, () => new Promise((resolve) => { answer = resolve; }));
        const needs = late.needs();
        await vi.advanceTimersByTimeAsync(3_000);
        await expect(needs).resolves.toBe(false);
        answer(true);
        await vi.advanceTimersByTimeAsync(0);
        await expect(pay(late.payment)).rejects.toThrow('ton_recipient_requires_memo');
        expect(warn.mock.calls.flat().join(' ')).not.toContain(late.request.to);
      } finally {
        vi.useRealTimers();
        warn.mockRestore();
      }
    });
  });
});

describe('TON transfer bounce', () => {
  const recipient = new Address(0, Buffer.alloc(32, 2));

  async function nativeSend(to: string, recipientStatus: string | Error) {
    const { createTransfer, getAccountStatus, send } = setup(9, false, { recipientStatus, to });
    await send('1');
    const message = createTransfer.mock.calls[0][0].messages[0];
    if (message.info.type !== 'internal') throw new Error('Expected an internal transfer');

    return { bounce: message.info.bounce, getAccountStatus };
  }

  // A contract that refuses TON, such as a jetton master, sends it back; it used to keep it.
  it.each([
    ['active', true],
    ['frozen', true],
    ['uninitialized', false],
    ['nonexist', false],
  ])('bounces TON sent to a bounceable address only when the account there is deployed (%s)', async (status, bounce) => {
    expect((await nativeSend(recipient.toString({ bounceable: true }), status)).bounce).toBe(bounce);
  });

  it('never bounces TON sent to a non-bounceable address', async () => {
    const { bounce, getAccountStatus } = await nativeSend(recipient.toString({ bounceable: false }), 'active');

    expect(bounce).toBe(false);
    expect(getAccountStatus).not.toHaveBeenCalled();
  });

  it('treats a raw address as bounceable', async () => {
    expect((await nativeSend(recipient.toRawString(), 'active')).bounce).toBe(true);
  });

  it('bounces as the address asks when the recipient account cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect((await nativeSend(recipient.toString({ bounceable: true }), new Error('TI is down'))).bounce).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('TON secret lifetime', () => {
  it.each([true, false])('derives only from a fresh opening after provider reads (jetton %s)', async (jetton) => {
    const { send, decodeMnemonicVerified, mnemonicToKeyPair, getWalletState, getAccountStatus } = setup(6, jetton);
    decodeMnemonicVerified.mockResolvedValueOnce('discarded').mockResolvedValueOnce('fresh phrase');
    await send('1');
    expect(decodeMnemonicVerified).toHaveBeenCalledTimes(2);
    const [first, second] = decodeMnemonicVerified.mock.invocationCallOrder;
    expect(first).toBeLessThan(getWalletState.mock.invocationCallOrder[0]);
    if (!jetton) expect(first).toBeLessThan(getAccountStatus.mock.invocationCallOrder[0]);
    expect(getWalletState.mock.invocationCallOrder[0]).toBeLessThan(second);
    expect(mnemonicToKeyPair).toHaveBeenCalledExactlyOnceWith(['fresh', 'phrase'], undefined, new Uint8Array(32));
  });

  it('never falls back to the preflight phrase if opening fails after lookup', async () => {
    const { send, decodeMnemonicVerified, mnemonicToKeyPair, createTransfer, broadcast } = setup();
    decodeMnemonicVerified.mockResolvedValueOnce('discarded').mockRejectedValueOnce(new Error('locked'));
    await expect(send('1')).rejects.toThrow('locked');
    expect(mnemonicToKeyPair).not.toHaveBeenCalled();
    expect(createTransfer).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('rechecks authentication after reopening and before derivation', async () => {
    const { send, state, decodeMnemonicVerified, mnemonicToKeyPair, broadcast } = setup();
    decodeMnemonicVerified.mockResolvedValueOnce('discarded').mockImplementationOnce(async () => {
      Object.assign(state.keyringService, { walletAuthenticationRevision: 1 });
      return 'fresh phrase';
    });
    await expect(send('1')).rejects.toThrow('Wallet changed');
    expect(mnemonicToKeyPair).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('skips the second opening if lookup fails', async () => {
    const { send, decodeMnemonicVerified, getWalletState } = setup();
    getWalletState.mockRejectedValueOnce(new Error('offline'));
    await expect(send('1')).rejects.toThrow('offline');
    expect(decodeMnemonicVerified).toHaveBeenCalledOnce();
  });
});

describe('TON asset review', () => {
  it.each(['networkKey', 'from', 'account', 'to', 'assetId', 'nativeId', 'kind', 'wallet', 'precision', 'amount',
    'units', 'fee'])('rejects a changed %s before provider access', async field => {
    const { state, request, quote, decodeMnemonicVerified } = setup();
    const { tonTransferPlan } = quote('1');
    const select = vi.spyOn(state.getTonApiMap[request.networkKey].api, 'broadcaster');

    await expect(makeTonTransfer({
      ...request, amount: '1', tonTransferPlan: { ...tonTransferPlan!, [field]: 'changed' },
    }, state as never)).rejects.toThrow('ton_transfer_review_required');
    expect(select).not.toHaveBeenCalled();
    expect(decodeMnemonicVerified).not.toHaveBeenCalled();
  });

  it('requires a matching public plan for native TON and tokens, including after a Max estimate', async () => {
    for (const token of [true, false]) {
      const { state, request, quote, decodeMnemonicVerified } = setup(6, token);
      expect(quote('0').tonTransferPlan).toBeUndefined();
      expect(quoteTonTransfer({ ...request, sendMax: true, amount: '1' }, state as never).tonTransferPlan).toBeUndefined();
      await expect(makeTonTransfer({ ...request, amount: '1' }, state as never)).rejects.toThrow('ton_transfer_review_required');
      expect(decodeMnemonicVerified).not.toHaveBeenCalled();
    }
  });

  it.each(['missing', 'newWallet', 'scale', 'kind', 'stale', 'owner', 'duplicate', 'registry'])(
    'rejects %s on re-resolution without opening or signing', async edit => {
      const { state, request, quote, row, balances, decodeMnemonicVerified, broadcast } = setup();
      const { tonTransferPlan } = quote('1');
      expect(tonTransferPlan).toMatchObject({ kind: 'jetton', precision: 6, units: '1000000', fee: '0.07' });

      if (edit === 'missing') row.walletAddress = undefined;
      if (edit === 'newWallet') row.walletAddress = new Address(0, Buffer.alloc(32, 19));
      if (edit === 'scale') row.precision = 9;
      if (edit === 'kind') row.type = 'normal';
      if (edit === 'stale') row.state = 'error';
      if (edit === 'owner') row.address = 'other';
      if (edit === 'duplicate') balances.push({ ...row });
      if (edit === 'registry') state.networkService.networkMap[request.networkKey].assets[0].id = 'other';
      await expect(makeTonTransfer({ ...request, amount: '1', tonTransferPlan }, state as never))
        .rejects.toThrow('ton_transfer_review_required');
      expect(decodeMnemonicVerified).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    });

  it('selects the exact master despite an earlier native row and preserves the wallet across a JSON reload', async () => {
    const { row, balances, send, createTransfer, jettonWallet } = setup();
    balances.unshift({ ...row, id: 'TON', type: 'normal', precision: 9, walletAddress: undefined, isUtility: true });
    row.walletAddress = JSON.parse(JSON.stringify(row.walletAddress));
    await send('0.5');
    const { info, body } = createTransfer.mock.calls[0][0].messages[0];
    if (info.type !== 'internal') throw new Error('Expected internal jetton transfer');
    expect(info.dest.toRawString()).toBe(jettonWallet.toRawString());
    expect(info.value.coins).toBe(50_000_000n);
    expect(body.beginParse().skip(96).loadCoins()).toBe(500_000n);
  });

  it.each([[], Array(31).fill(0), Array(33).fill(0), [...Array(31).fill(0), 256],
    [...Array(31).fill(0), -1], [...Array(31).fill(0), 0.5], [...Array(31).fill(0), '0']].map(data => ({ data })))(
    'refuses malformed stored wallet bytes %#', ({ data }) => {
      const { row, quote } = setup();
      Object.assign(row, { walletAddress: { workChain: 0, hash: { type: 'Buffer', data } } });
      expect(() => quote('1')).toThrow('ton_transfer_review_required');
    });

  it('resolves lowercase requests against one canonical registry name and rejects ambiguous networks', () => {
    const { state, quote, request } = setup();
    const map = state.networkService.networkMap;
    const network = map[request.networkKey];
    delete map[request.networkKey];
    network.name = 'TON Mainnet';
    map[network.name] = network;
    expect(quote('1').tonTransferPlan?.networkKey).toBe(request.networkKey);
    map[request.networkKey] = { ...network, name: request.networkKey };
    expect(() => quote('1')).toThrow('ton_transfer_review_required');
  });

  it('does not trust an original plan mutated along with the balance after entry', async () => {
    const { state, request, row, quote, getWalletState, mnemonicToKeyPair, broadcast } = setup();
    const tonTransferPlan = { ...quote('1').tonTransferPlan! };
    getWalletState.mockImplementationOnce(async () => {
      row.precision = tonTransferPlan.precision = 9;
      tonTransferPlan.units = '1000000000';
      return { seqno: 1, deployed: true };
    });
    await expect(makeTonTransfer({ ...request, amount: '1', tonTransferPlan }, state as never))
      .rejects.toThrow('ton_transfer_review_required');
    expect(mnemonicToKeyPair).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('clears a key returned after the token wallet changed, without signing', async () => {
    const { row, send, secretKey, mnemonicToKeyPair, createTransfer, broadcast } = setup();
    mnemonicToKeyPair.mockImplementationOnce(async () => {
      row.walletAddress = undefined;
      return { secretKey };
    });
    await expect(send('1')).rejects.toThrow('ton_transfer_review_required');
    expect(secretKey.every(b => b === 0)).toBe(true);
    expect(createTransfer).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('withholds the message if the cache changes while signing', async () => {
    const { row, send, createTransfer, secretKey, broadcast } = setup();
    createTransfer.mockImplementationOnce(() => {
      row.precision = 9;
      return beginCell().endCell();
    });
    await expect(send('0.5')).rejects.toThrow('ton_transfer_review_required');
    expect(secretKey.every(b => b === 0)).toBe(true);
    expect(createTransfer.mock.calls[0][0].secretKey.every(b => b === 0)).toBe(true);
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('TON network checks', () => {
  it('rejects a test-only destination on mainnet before unlocking or signing', async () => {
    const to = new Address(0, Buffer.alloc(32, 2)).toString({ testOnly: true });
    const { broadcast, createTransfer, decodeMnemonicVerified, send } = setup(9, false, { to });
    await expect(send('1')).rejects.toThrow('Invalid TON recipient');
    expect(decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(createTransfer).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('rejects a universal sender address for a dedicated TON wallet before unlocking', async () => {
    const { broadcast, decodeMnemonicVerified, owner, quote, request, state } = setup(9, false);
    const { tonTransferPlan } = quote('1');
    await expect(makeTonTransfer({ ...request, amount: '1', tonTransferPlan, tonSender: owner.toString() }, state as never))
      .rejects.toThrow('ton_transfer_review_required');
    expect(decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('universal TON payments', () => {
  it.each(['ton mainnet', 'ton testnet'])('binds %s to the derived V4R2 sender and checks it again before signing', async (networkKey) => {
    const { deriveTonAccount } = await import('@/util/tonKeyring');
    const mnemonic = 'abandon '.repeat(11) + 'about';
    const passphrase = 'test-fixture';
    const ton = deriveTonAccount({ mnemonic, passphrase });
    const meta = { tonAddress: ton.address, tonPublicKeyHex: ton.publicKeyHex };
    const from = 'primary-account';
    const fixture = setup(9, false);
    const { state, recipient, row, createTransfer, broadcast, decodeMnemonicVerified } = fixture;
    const network = state.networkService.networkMap['ton mainnet'];
    network.name = networkKey;
    row.address = from;
    row.name = networkKey;
    state.balanceService.balanceMap[from] = [{ balances: [row] }];
    state.getTonApiMap[networkKey] = state.getTonApiMap['ton mainnet'];
    const exportMnemonic = vi.fn(() => ({ seed: mnemonic }));
    Object.assign(state.keyringService, {
      getAllMainAccounts: () => [{ address: from, meta }],
      exportMnemonic,
      universalWalletPassphraseCandidates: () => [passphrase],
    });
    Object.assign(state.keyringService.tonKeyring, {
      createContractV4: () => ({ address: Address.parse(ton.address), createTransfer }),
    });
    const to = recipient.toString({ testOnly: networkKey === 'ton testnet', bounceable: false });
    const request = { networkKey, from, to, amount: '0.5', assetId: 'TON' };
    const { tonTransferPlan } = quoteTonTransfer(request, state as never);
    expect(tonTransferPlan?.tonSender).toBe(Address.parse(ton.address).toRawString());
    expect(exportMnemonic).not.toHaveBeenCalled();
    const send = (tonSender = ton.address) => makeTonTransfer({ ...request, tonTransferPlan, tonSender }, state as never);
    // The form also names the universal TON address it showed. Another address, or none, needs a new review.
    await expect(send(to)).rejects.toThrow('ton_transfer_review_required');
    await expect(makeTonTransfer({ ...request, tonTransferPlan }, state as never)).rejects.toThrow('ton_transfer_review_required');
    expect(exportMnemonic).not.toHaveBeenCalled();
    await send();
    expect(decodeMnemonicVerified).not.toHaveBeenCalled();
    expect(broadcast).toHaveBeenCalledOnce();
    expect(createTransfer.mock.calls[0][0].secretKey.every(b => b === 0)).toBe(true);
    meta.tonAddress = recipient.toString();
    await expect(send()).rejects.toThrow('ton_transfer_review_required');
    expect(broadcast).toHaveBeenCalledOnce();
    expect(exportMnemonic).toHaveBeenCalledOnce();
  });
});

describe('TON send whose broadcast may have reached the network', () => {
  // Unix seconds at the first send. The wallet signs each message valid for 60 s.
  const T = 1_800_000_000;
  const timeout = () => new TonProviderError('ton_provider_request_failed', 'The operation was aborted');

  function inDoubt(backend = memoryStorageBackend()) {
    const ctx = setup(9, false);
    const store = createStorageTonPendingSendStore(backend as never);
    let clock = T * 1000;
    // Each signed body names its seqno and expiry, so every message has its own hash.
    ctx.createTransfer.mockImplementation(({ seqno, timeout: validUntil }) =>
      beginCell().storeUint(seqno, 32).storeUint(validUntil ?? 0, 32).endCell());
    const sendWith = (pendingStore = store, amount = '1') => makeTonTransfer(
      { ...ctx.request, amount, tonTransferPlan: ctx.quote(amount).tonTransferPlan }, ctx.state as never,
      { pendingStore, now: () => clock });
    const address = ctx.owner.toRawString();
    // TEP-467: what explorers find the sent external message by, computed here from the bytes that were sent.
    const sentHash = (call: number) => {
      const sent = loadMessage((ctx.broadcast.mock.calls[call][0] as Cell).beginParse());
      if (sent.info.type !== 'external-in') throw new Error('Expected an external message');
      return beginCell().store(storeMessage({ ...sent, info: { ...sent.info, importFee: 0n }, init: null }, { forceRef: true }))
        .endCell().hash().toString('hex');
    };

    return {
      ...ctx, backend, store, address, sentHash, sendWith,
      send: () => sendWith(),
      at: (seconds: number) => { clock = seconds * 1000; },
      recorded: () => store.get('mainnet', address),
    };
  }

  // The first send times out after it may have reached the network.
  async function firstInDoubt(ctx: ReturnType<typeof inDoubt>) {
    ctx.broadcast.mockRejectedValueOnce(timeout());
    const error = await ctx.send().then(() => undefined, (e: unknown) => e);
    return { error, hash: ctx.sentHash(0) };
  }

  it.each([
    ['a request timeout', timeout()],
    ['a dropped connection', new TonProviderError('ton_provider_request_failed', 'fetch failed')],
    ['a 502 from the gateway', new TonProviderError('ton_provider_request_failed', 'HTTP 502', 502)],
    ['a 500 from the node', new TonProviderError('ton_provider_request_failed', 'sendBoc: rejected', 500)],
    ['a 408', new TonProviderError('ton_provider_request_failed', 'HTTP 408', 408)],
    // A browser sends the POST again when a kept-alive connection drops, and shows only the answer to the second copy.
    ['a 429', new TonProviderError('ton_provider_request_failed', 'HTTP 429', 429)],
    ['a 400, as for a duplicate message', new TonProviderError('ton_provider_request_failed', 'HTTP 400', 400)],
    ['an unreadable answer', new TonProviderError('ton_provider_invalid_response', '/api/v2/jsonRPC: not JSON')],
    ['an error from the client library', new Error('socket hang up')],
  ])('reports %s as an unknown outcome with the message hash and records it', async (_name, failure) => {
    const ctx = inDoubt();
    ctx.broadcast.mockRejectedValueOnce(failure);
    const error = await ctx.send().then(() => undefined, (e: unknown) => e);
    const hash = ctx.sentHash(0);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(error).toBeInstanceOf(TonTransactionStatusUnknownError);
    expect(error).toMatchObject({ message: 'ton_broadcast_ambiguous', transactionHash: hash });
    expect(ctx.createTransfer.mock.calls[0][0]).toMatchObject({ seqno: 1, timeout: T + 60 });
    expect(await ctx.recorded()).toEqual({
      address: ctx.address, network: 'mainnet', seqno: 1, validUntil: T + 60, hash, recordedAt: T * 1000,
    });
  });

  it('reports once that a send went through when its page closed before the result', async () => {
    const ctx = inDoubt();
    const sendTo = (open: boolean) => makeTonTransfer(
      // Each send quotes first, as the form does. A quote settles nothing: it has no way to tell anyone.
      { ...ctx.request, amount: '1', tonTransferPlan: ctx.quote('1').tonTransferPlan, callback: () => (open ? NOTHING_TO_TELL : undefined) },
      ctx.state as never, { pendingStore: ctx.store, now: () => T * 1000 });

    await sendTo(false);
    const hash = ctx.sentHash(0);
    expect(await ctx.recorded()).toMatchObject({ hash });
    await expect(sendTo(true)).rejects.toThrow('ton_previous_send_pending');

    ctx.getWalletState.mockResolvedValue({ seqno: 2, deployed: true });
    for (const open of [false, true]) {
      expect(await ctx.recorded()).toMatchObject({ hash });
      await expect(sendTo(open)).rejects.toMatchObject({ message: 'ton_previous_send_processed', transactionHash: hash });
    }
    expect(await ctx.recorded()).toBeUndefined();
    expect(ctx.broadcast).toHaveBeenCalledOnce();

    await sendTo(true);
    expect(ctx.broadcast).toHaveBeenCalledTimes(2);
    expect(await ctx.recorded()).toBeUndefined();
  });

  it.each([
    ['a node that lags', T + 120],
    ['a phone clock that runs ahead', T + 86_400],
  ])('never forgets a message in silence because of %s', async (_case, at) => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    // The first message goes through, or did, but the wallet still reads the seqno before it.
    ctx.at(at);
    const sendTo = (open: boolean) => makeTonTransfer(
      { ...ctx.request, amount: '1', tonTransferPlan: ctx.quote('1').tonTransferPlan, callback: () => (open ? NOTHING_TO_TELL : undefined) },
      ctx.state as never, { pendingStore: ctx.store, now: () => at * 1000 });

    await expect(sendTo(false)).rejects.toMatchObject({ message: 'ton_previous_send_unverified', transactionHash: hash });
    expect(await ctx.recorded()).toMatchObject({ hash });
    // The node catches up before the next confirm: the user hears of the first one before anything is signed.
    ctx.getWalletState.mockResolvedValue({ seqno: 2, deployed: true });
    await expect(sendTo(true)).rejects.toMatchObject({ message: 'ton_previous_send_processed', transactionHash: hash });
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
    expect(ctx.broadcast).toHaveBeenCalledOnce();
  });

  it('writes the record before the message leaves the wallet, and removes it once the send succeeds', async () => {
    const ctx = inDoubt();
    ctx.broadcast.mockImplementationOnce(async () => {
      expect(await ctx.recorded()).toMatchObject({ seqno: 1, validUntil: T + 60, hash: ctx.sentHash(0) });
    });
    await ctx.send();
    expect(ctx.broadcast).toHaveBeenCalledOnce();
    expect(await ctx.recorded()).toBeUndefined();
  });

  it('refuses a retry and signs nothing while the seqno has not moved and the message has not expired', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    for (const seconds of [T + 1, T + 60, T + 119]) {
      ctx.at(seconds);
      await expect(ctx.send()).rejects.toThrow('ton_previous_send_pending');
    }
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
    expect(ctx.mnemonicToKeyPair).toHaveBeenCalledOnce();
    expect(ctx.broadcast).toHaveBeenCalledOnce();
    expect((await ctx.recorded())?.hash).toBe(hash);
  });

  it('reports once, with the earlier hash, that a message in doubt was processed, then lets the next send go', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    // The network processed the first message: the wallet's seqno moved on. A retry signed now would pay again.
    ctx.getWalletState.mockResolvedValue({ seqno: 2, deployed: true });
    ctx.at(T + 5);
    const reported = await ctx.send().then(() => undefined, (e: unknown) => e);
    expect(reported).toBeInstanceOf(TonTransactionStatusUnknownError);
    expect(reported).toMatchObject({ message: 'ton_previous_send_processed', transactionHash: hash });
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
    expect(ctx.broadcast).toHaveBeenCalledOnce();
    expect(await ctx.recorded()).toBeUndefined();

    await ctx.send();
    expect(ctx.createTransfer).toHaveBeenCalledTimes(2);
    expect(ctx.createTransfer.mock.calls[1][0].seqno).toBe(2);
    expect(ctx.broadcast).toHaveBeenCalledTimes(2);
  });

  it('reports once, with its hash, that a message in doubt seems to have expired, then lets the next send go', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    // valid_until is T + 60, and the margin 60 s. The node cannot say that its seqno is from after that time.
    ctx.at(T + 120);
    const reported = await ctx.send().then(() => undefined, (e: unknown) => e);
    expect(reported).toBeInstanceOf(TonTransactionStatusUnknownError);
    expect(reported).toMatchObject({ message: 'ton_previous_send_unverified', transactionHash: hash });
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
    expect(await ctx.recorded()).toBeUndefined();

    await ctx.send();
    expect(ctx.createTransfer).toHaveBeenCalledTimes(2);
    expect(ctx.createTransfer.mock.calls[1][0]).toMatchObject({ seqno: 1, timeout: T + 180 });
    expect(ctx.broadcast).toHaveBeenCalledTimes(2);
    expect(await ctx.recorded()).toBeUndefined();
  });

  it.each([
    // [valid_until, when the message was recorded, clock now, answer]: seconds after T, with an unchanged seqno.
    ['before it expires', 60, 0, 119, 'ton_previous_send_pending'],
    ['once it has expired', 60, 0, 120, 'ton_previous_send_unverified'],
    ['when a website asked for years', 10 * 365 * 86_400, 0, 359, 'ton_previous_send_pending'],
    ['six minutes after a website asked for years', 10 * 365 * 86_400, 0, 360, 'ton_previous_send_unverified'],
    ['when the clock was set back since', 60, 0, -1, 'ton_previous_send_unverified'],
  ])('holds back the next send no longer than a few minutes: %s', async (_case, validUntil, recordedAt, now, message) => {
    const ctx = inDoubt();
    await ctx.store.save({
      address: ctx.address, network: 'mainnet', seqno: 1, validUntil: T + validUntil, hash: 'ab'.repeat(32), recordedAt: (T + recordedAt) * 1000,
    });
    ctx.at(T + now);
    await expect(ctx.send()).rejects.toThrow(message);
    expect(ctx.createTransfer).not.toHaveBeenCalled();
  });

  it('refuses a retry and keeps the record when the seqno cannot be read', async () => {
    const ctx = inDoubt();
    const { hash } = await firstInDoubt(ctx);
    ctx.getWalletState.mockRejectedValueOnce(new Error('provider offline'));
    ctx.at(T + 600);
    await expect(ctx.send()).rejects.toThrow('ton_previous_send_pending');
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
    expect((await ctx.recorded())?.hash).toBe(hash);
  });

  // Another wallet app with the same phrase sent everything and deleted the account: its seqno starts at 0 again, and may
  // never reach the recorded one. Or the provider lags, and its seqno is not the wallet's.
  it.each([['a deleted account', 0, false], ['a provider that lags', 0, true]])(
    'holds the next send behind a lower seqno only as long as any other, then says so once (%s)', async (_name, seqno, deployed) => {
      const ctx = inDoubt();
      const { hash } = await firstInDoubt(ctx);
      ctx.getWalletState.mockResolvedValue({ seqno, deployed });
      for (const seconds of [T + 1, T + 119]) {
        ctx.at(seconds);
        await expect(ctx.send()).rejects.toThrow('ton_previous_send_pending');
        expect((await ctx.recorded())?.hash).toBe(hash);
      }
      ctx.at(T + 120);
      const reported = await ctx.send().then(() => undefined, (e: unknown) => e);
      expect(reported).toBeInstanceOf(TonTransactionStatusUnknownError);
      expect(reported).toMatchObject({ message: 'ton_previous_send_unverified', transactionHash: hash });
      expect(ctx.createTransfer).toHaveBeenCalledOnce();
      expect(await ctx.recorded()).toBeUndefined();

      // Signed with that very reading: a wallet whose seqno is another one refuses the message.
      await ctx.send();
      expect(ctx.createTransfer.mock.calls[1][0]).toMatchObject({ seqno });
      expect(ctx.broadcast).toHaveBeenCalledTimes(2);
    });

  it('keeps the record for a new store object over the same storage, as after a worker restart', async () => {
    const backend = memoryStorageBackend();
    const ctx = inDoubt(backend);
    const { hash } = await firstInDoubt(ctx);
    const restarted = createStorageTonPendingSendStore(backend as never);
    expect(await restarted.get('mainnet', ctx.address)).toMatchObject({ seqno: 1, validUntil: T + 60, hash });
    const retry = inDoubt(backend);
    await expect(retry.send()).rejects.toThrow('ton_previous_send_pending');
    expect(retry.createTransfer).not.toHaveBeenCalled();
  });

  it('is gated by a record a TON Connect send left for the same wallet and network', async () => {
    const ctx = inDoubt();
    await ctx.store.save({ address: ctx.address, network: 'mainnet', seqno: 1, validUntil: T + 300, hash: 'ab'.repeat(32), recordedAt: T * 1000 });
    await expect(ctx.send()).rejects.toThrow('ton_previous_send_pending');
    // The other network's journal entry is separate.
    expect(await ctx.store.get('testnet', ctx.address)).toBeUndefined();
    expect(ctx.createTransfer).not.toHaveBeenCalled();
  });

  it.each([
    ['an unverified provider', new TonProviderError('ton_provider_unverified', 'service-info not checked')],
    ['a read-only provider', new TonProviderError('ton_broadcast_unavailable', 'TI is read-only')],
    ['a refused API key', new TonProviderError('ton_provider_request_failed', 'HTTP 401', 401)],
  ])('reports a definite refusal by %s as a plain failure and keeps no record', async (_name, refusal) => {
    const ctx = inDoubt();
    ctx.broadcast.mockRejectedValueOnce(refusal);
    const error = await ctx.send().then(() => undefined, (e: unknown) => e);
    expect(error).toBe(refusal);
    expect(error).not.toBeInstanceOf(TonTransactionStatusUnknownError);
    expect(await ctx.recorded()).toBeUndefined();
    await ctx.send();
    expect(ctx.broadcast).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when the record cannot be written first, or the journal cannot be read', async () => {
    const ctx = inDoubt();
    const failing = { ...ctx.store, save: vi.fn(async () => { throw new Error('quota exceeded'); }) };
    await expect(ctx.sendWith(failing)).rejects.toThrow('ton_send_record_unavailable');
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
    expect(ctx.broadcast).not.toHaveBeenCalled();

    const damaged = inDoubt(memoryStorageBackend({ tonSendsInDoubt: 'damaged' }));
    await expect(damaged.send()).rejects.toThrow('ton_previous_send_pending');
    expect(damaged.createTransfer).not.toHaveBeenCalled();
    expect(damaged.backend.snapshot()).toEqual({ tonSendsInDoubt: 'damaged' });
  });

  it('refuses a second send from the wallet while the first is still running', async () => {
    const ctx = inDoubt();
    let release!: () => void;
    ctx.broadcast.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const first = ctx.send();
    await vi.waitFor(() => expect(ctx.broadcast).toHaveBeenCalledOnce());
    await expect(ctx.send()).rejects.toThrow('ton_previous_send_pending');
    release();
    await first;
    expect(ctx.createTransfer).toHaveBeenCalledOnce();
  });
});

describe('TON broadcast failures that prove nothing was sent', () => {
  const boc = beginCell().endCell();

  async function writableTi(answer: () => Promise<Response>) {
    const fetchFn = vi.fn(async (input: string) => new URL(input).pathname === '/api/indexer/v1/service-info'
      ? new Response(JSON.stringify({ ...tiResponses.sourceMainnetServiceInfo, readOnly: false }), { status: 200 })
      : answer());
    const provider = new TiTonProvider('https://ti.soramitsu.io', 'mainnet', fetchFn);
    await provider.verify();
    return provider;
  }

  it.each([
    ['HTTP 401', () => Promise.resolve(new Response('{}', { status: 401 })), true],
    ['HTTP 413', () => Promise.resolve(new Response('{}', { status: 413 })), true],
    // Each can answer a second copy that the browser sent after the first was taken.
    ['HTTP 429', () => Promise.resolve(new Response('{}', { status: 429 })), false],
    ['HTTP 400', () => Promise.resolve(new Response('{}', { status: 400 })), false],
    ['HTTP 403', () => Promise.resolve(new Response('{}', { status: 403 })), false],
    ['HTTP 422', () => Promise.resolve(new Response('{}', { status: 422 })), false],
    ['a JSON-RPC refusal with code 429', () => Promise.resolve(new Response(JSON.stringify({ ok: false, code: 429 }), { status: 200 })), false],
    ['HTTP 502', () => Promise.resolve(new Response('{}', { status: 502 })), false],
    ['a JSON-RPC answer with code 500', () => Promise.resolve(new Response(JSON.stringify({ ok: false, code: 500 }), { status: 200 })), false],
    ['a JSON-RPC answer without a code', () => Promise.resolve(new Response(JSON.stringify({ ok: false }), { status: 200 })), false],
    ['an answer that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 })), false],
    ['a network failure or timeout', () => Promise.reject(new TypeError('fetch failed')), false],
  ])('TI: %s is a definite refusal: %s', async (_name, answer, definite) => {
    const provider = await writableTi(answer);
    const error = await provider.sendMessage(boc).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(TonProviderError);
    expect(isDefiniteTonBroadcastRefusal(error)).toBe(definite);
  });

  it('TI: a read-only or unverified provider refuses before any request', async () => {
    const readOnly = new TiTonProvider('https://ti.soramitsu.io', 'mainnet', vi.fn(async () =>
      new Response(JSON.stringify({ ...tiResponses.sourceMainnetServiceInfo, readOnly: true }), { status: 200 })));
    await readOnly.verify();
    expect(isDefiniteTonBroadcastRefusal(await readOnly.sendMessage(boc).catch((e: unknown) => e))).toBe(true);
    const unverified = new TiTonProvider('https://ti.soramitsu.io', 'mainnet', vi.fn());
    expect(isDefiniteTonBroadcastRefusal(await unverified.sendMessage(boc).catch((e: unknown) => e))).toBe(true);
  });

  it.each([
    ['HTTP 401', new Error('no key, node detail', { cause: { status: 401 } }), 401, true],
    ['HTTP 429', new Error('rate limit, node detail', { cause: { status: 429 } }), 429, false],
    ['HTTP 400 "duplicate message"', new Error('duplicate message, node detail', { cause: { status: 400 } }), 400, false],
    ['HTTP 500', new Error('node detail', { cause: { status: 500 } }), 500, false],
    ['a network failure', new Error('node detail', { cause: new TypeError('fetch failed') }), undefined, false],
    ['an error without a cause', new Error('node detail'), undefined, false],
  ])('registry node: %s keeps only its status and is a definite refusal: %s', async (_name, failure, status, definite) => {
    const client = {
      blockchain: {
        getBlockchainMasterchainHead: vi.fn(async () => ({ globalId: -239 })),
        sendBlockchainMessage: vi.fn(async () => { throw failure; }),
      },
    };
    const provider = new RegistryNodeTonProvider('https://tonapi.io', 'mainnet', client as never);
    await provider.verify();
    const error = await provider.sendMessage(boc).then(() => undefined, (e: unknown) => e);
    expect(error).toMatchObject({ code: 'ton_provider_request_failed', status });
    expect(String((error as Error).message)).not.toContain('node detail');
    expect(isDefiniteTonBroadcastRefusal(error)).toBe(definite);
  });
});
