import { describe, expect, it, vi } from 'vitest';
import { Address, beginCell, type MessageRelaxed } from '@ton/core';
import { makeTonTransfer, quoteTonTransfer } from '@extension-base/api/ton/transfer';

function setup(precision = 6, jetton = true, { recipientStatus = 'nonexist', to }: { recipientStatus?: string | Error; to?: string } = {}) {
  const owner = new Address(0, Buffer.alloc(32, 1));
  const recipient = new Address(0, Buffer.alloc(32, 2));
  const jettonWallet = new Address(0, Buffer.alloc(32, 3));
  const createTransfer = vi.fn((_params: { messages: MessageRelaxed[]; secretKey: Buffer }) => beginCell().endCell());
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
  const request = { networkKey, from: owner.toString(), to: to ?? recipient.toString(), assetId };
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
