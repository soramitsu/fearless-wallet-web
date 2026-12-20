import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimateFee, makeTransfer } from '@extension-base/api/substrate/transfer';
import { signAndSendExtrinsic } from '@extension-base/api/substrate/shared/signAndSendExtrinsic';
import { DOTSAMA_API_TIMEOUT } from '@extension-base/const/intervals';
import type State from '@extension-base/background/handlers/State';
import type { TokenGroup } from '@extension-base/background/types/types';

vi.mock('@extension-base/api/substrate/shared/signAndSendExtrinsic', () => ({ signAndSendExtrinsic: vi.fn() }));
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } }));

const network = 'Relay';
const balance = { name: network, id: 'token', symbol: 'TEST', type: 'normal', precision: 6 };
const token = { balances: [balance] } as unknown as TokenGroup;

function setup(group: TokenGroup = token) {
  const paymentInfo = vi.fn().mockResolvedValue({ partialFee: '9007199254740993' });
  const extrinsic = { paymentInfo };
  const transfer = vi.fn(() => extrinsic);
  const api = { isReady: Promise.resolve(), isReadyOrError: Promise.resolve(), tx: { balances: { transfer } } };
  const connection = { api };
  const keyringService = { getSubstrateAddress: () => 'sender', walletResetRevision: 0 };
  const state = {
    keyringService,
    balanceService: { getTokenBalance: () => group },
    getSubstrateApiMap: { relay: connection },
    networkService: {
      networksGithub: [{ name: network, assets: [{ precision: 18 }] }],
      getNetworkJson: () => ({ chainId: 'chain' }),
      // Every row of the group is a registered asset.
      assetsMap: group.balances,
    },
  } as unknown as State;
  const quote = () => estimateFee(network, 'recipient', '2', group, state, 'sender', balance.id);
  const send = (approvedMaxFee: string, unlockKey?: () => void) => makeTransfer({
    state, isMobile: false, networkKey: network, from: 'sender', to: 'recipient', assetId: balance.id,
    amount: '2', approvedMaxFee, unlockKey,
  });
  return { connection, extrinsic, keyringService, paymentInfo, quote, send, transfer };
}

describe('Substrate transfer pricing and confirmation', () => {
  afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

  // local-selection supplement: a symbol group can hold rows of other assets on the same network, and a group found
  // by id on another network can hold an unrelated row on this one. The send must use the requested asset's row.
  it('prices and sends the requested asset when another asset\'s row on the network comes first', async () => {
    const shadow = { name: network, id: 'other-token', symbol: 'TEST', type: 'normal', precision: 12 };
    const { quote, send, transfer } = setup({ balances: [shadow, balance] } as unknown as TokenGroup);
    expect(await quote()).toBe('0.009007199254740993');
    await send('1');
    expect(transfer.mock.calls).toEqual([['recipient', '2000000'], ['recipient', '2000000']]);
    expect(signAndSendExtrinsic).toHaveBeenCalledOnce();
  });

  it('sends nothing when the group holds only another asset\'s row on the network', async () => {
    const unrelated = { name: network, id: 'other-token', symbol: 'TEST', type: 'normal', precision: 12 };
    const elsewhere = { ...balance, name: 'Other network' };
    const { quote, send, transfer } = setup({ balances: [elsewhere, unrelated] } as unknown as TokenGroup);
    await expect(quote()).rejects.toThrow('transfer_fee_unavailable');
    await expect(send('1')).rejects.toThrow('transfer_fee_unavailable');
    expect(transfer).not.toHaveBeenCalled();
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();
  });

  it('asks for the sender’s fee and keeps each native unit, including above the safe integer limit', async () => {
    const { paymentInfo, quote } = setup();
    expect(await quote()).toBe('0.009007199254740993');
    expect(paymentInfo).toHaveBeenCalledExactlyOnceWith('sender');
  });

  it('keeps an explicit zero fee distinct from an unavailable price', async () => {
    const { paymentInfo, quote, send } = setup();
    paymentInfo.mockResolvedValue({ partialFee: '0' });
    expect(await quote()).toBe('0');
    await send('0');
    expect(signAndSendExtrinsic).toHaveBeenCalledOnce();
  });

  it.each([undefined, {}, { partialFee: '-1' }, { partialFee: 'NaN' }])('refuses invalid payment info %j', async (info) => {
    const { paymentInfo, quote } = setup();
    paymentInfo.mockResolvedValue(info);
    await expect(quote()).rejects.toThrow('transfer_fee_unavailable');
  });

  it('does not offer a free transfer when the node refuses to price it', async () => {
    const { paymentInfo, quote } = setup();
    paymentInfo.mockRejectedValue(new Error('node unavailable'));
    await expect(quote()).rejects.toThrow('transfer_fee_unavailable');
  });

  it('reports a missing API at quote and send time', async () => {
    const { connection, quote, send } = setup();
    connection.api = undefined;
    await expect(quote()).rejects.toThrow('transfer_fee_unavailable');
    await expect(send('1')).rejects.toThrow('transfer_fee_unavailable');
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();
  });

  it('opens the key only after the fee is within the approved one, and a key that does not open sends nothing', async () => {
    const { send } = setup();
    const unlockKey = vi.fn();
    await expect(send('0.009007199254740992', unlockKey)).rejects.toThrow('transfer_fee_changed');
    await expect(send('not a fee', unlockKey)).rejects.toThrow('transfer_fee_approval_required');
    expect(unlockKey).not.toHaveBeenCalled();

    unlockKey.mockImplementationOnce(() => { throw new Error('transfer_failed'); });
    await expect(send('0.009007199254740993', unlockKey)).rejects.toThrow('transfer_failed');
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();

    await send('0.009007199254740993', unlockKey);
    expect(unlockKey).toHaveBeenCalledTimes(2);
    expect(signAndSendExtrinsic).toHaveBeenCalledOnce();
  });

  it('rejects an increase by one native unit before signing', async () => {
    const { send } = setup();
    await expect(send('0.009007199254740992')).rejects.toThrow('transfer_fee_changed');
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();
  });

  it('prices the extrinsic that is actually signed when the fee falls', async () => {
    const { send, paymentInfo, transfer, extrinsic } = setup();
    await send('0.01');
    expect(transfer).toHaveBeenCalledExactlyOnceWith('recipient', '2000000');
    expect(paymentInfo).toHaveBeenCalledExactlyOnceWith('sender');
    expect(signAndSendExtrinsic).toHaveBeenCalledWith(expect.objectContaining({ extrinsic }), expect.anything());
  });

  it.each([undefined, '', 'NaN', '-2'])('rejects a missing or invalid approval %j', async (cap) => {
    const { send } = setup();
    await expect(send(cap)).rejects.toThrow('transfer_fee_approval_required');
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();
  });

  it('checks for a wallet reset while waiting for the price', async () => {
    const { send, keyringService, paymentInfo } = setup();
    paymentInfo.mockImplementation(async () => {
      keyringService.walletResetRevision++;
      return { partialFee: '1' };
    });
    await expect(send('1')).rejects.toThrow('Wallet changed');
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();
  });

  it('never resumes a timed-out send when the fee eventually arrives', async () => {
    vi.useFakeTimers();
    const { send, paymentInfo } = setup();
    let finish: () => void;
    paymentInfo.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ partialFee: '1' }); }));
    const outcome = send('1').then(() => 'sent', (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(DOTSAMA_API_TIMEOUT + 1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toBe('transfer_fee_unavailable');
    expect(signAndSendExtrinsic).not.toHaveBeenCalled();
  });
});
