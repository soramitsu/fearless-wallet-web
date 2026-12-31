import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { withLocalTransferLock } from '@extension-base/api/localTransferLock';
import { previousSendResponse, type ReportTransfer } from '@extension-base/api/previousSend';
import {
  admitTonSend,
  broadcastTonSend,
  getDefaultTonPendingSendStore,
  tonExternalMessageHash,
  type TonPendingSendStore,
} from '@extension-base/api/ton/pendingSends';
import { Address, beginCell, comment, external, internal, storeMessage, toNano, SendMode, type Cell } from '@ton/core';
import { APIItemState } from '@extension-base/api/types/networks';
import { TonProviderError, type TonDataProvider, type TonNetworkKind } from '@extension-base/services/ton-provider';
import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import { exportUniversalWalletSecret } from '@extension-base/services/keyring-service/UniversalWalletPassword';
import type { RequestCheckTransfer, ResponseCheckTransfer, TonTransferPlan } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import { tonRecipient } from '@/helpers/tonAddress';
import { deriveUniversalTonPair, TonKeyringError } from '@/util/tonKeyring';
import { TON_MAINNET, TON_TESTNET } from '@/consts/networks';
import { jettonUnits, tonWalletRaw } from '@/util/tonTransferPlan';
import { isTonMemo } from '@/util/tonMemo';
import { withRequestTimeout } from '@/util/endpointFailover';

interface TransferParams {
  tonTransferPlan?: TonTransferPlan;
  networkKey: string;
  from: string;
  /** The universal wallet's TON address shown in review. A dedicated TON wallet sends none. */
  tonSender?: string;
  tonMemo?: string;
  to: string;
  amount: string;
  assetId: string;
  callback?: ReportTransfer;
}

type TonSendOptions = {
  pendingStore?: TonPendingSendStore;
  /** Milliseconds. */
  now?: () => number;
};

export const MAX_TON_FEE = '0.02';
// How long the signed wallet message stays valid, as @ton/ton's default: held back longer, it can never be processed.
export const TON_TRANSFER_VALID_SECONDS = 60;
// The TON a jetton send gives the sender's own jetton wallet to pay for the transfer. TEP-74 reference jetton wallets
// refuse (exit code 709) less than twice their gas plus their storage reserve, about 0.03 TON before forward fees; the
// jetton wallet returns what it does not use to the response destination, the sender.
export const JETTON_TRANSFER_TON = '0.05';
// Passed on to the recipient with a memo: a jetton wallet delivers the memo only with some TON.
const JETTON_MEMO_FORWARD_NANOTONS = 1n;
// What a jetton send may cost in TON: the amount it gives the jetton wallet and the wallet's own fees.
export const MAX_JETTON_TRANSFER_FEE = '0.07';
// A quote waits this long to learn whether the recipient needs a memo. The form always explains memos, so no answer is no obstacle.
const MEMO_CHECK_TIMEOUT_MS = 3_000;
const MAX_MEMO_ANSWERS = 64;
const memoAnswers = new Map<string, boolean>();

function reviewRequired(): never {
  throw new Error('ton_transfer_review_required');
}

type TonRequest = Pick<RequestCheckTransfer, 'networkKey' | 'from' | 'to' | 'assetId' | 'amount' | 'tonTransferPlan' | 'tonMemo'>;

// The network's utility asset is native. A missing token wallet can never select that branch.
function resolveTonAsset({ networkKey, from, assetId }: TonRequest, state: State) {
  const key = networkKey.toLowerCase();
  const networks = Object.values(state.networkService.networkMap).filter((network) => network.name.toLowerCase() === key);
  const network = networks[0];
  const utility = network?.assets[0];
  if ((key !== TON_MAINNET && key !== TON_TESTNET) || networks.length !== 1 ||
    network.ecosystem !== 'ton' || !utility?.id || !utility.isUtility || utility.precision !== 9 ||
    !assetId || !from) reviewRequired();

  const account = state.keyringService.getSubstrateAddress(from);
  const groups = state.balanceService.balanceMap[account] ?? [];
  const rows = groups.flatMap(({ balances }) => balances).filter((r) =>
    r.id === assetId && r.name.toLowerCase() === key && (r.address === undefined || r.address === account));
  if (!account || rows.length !== 1) reviewRequired();

  const row = rows[0];
  const nativeId = utility.id;
  const precision = row.precision;
  if (assetId === nativeId) {
    if (!row.isUtility || (row.type !== 'normal' && row.type !== 'ton') ||
      precision !== 9 || row.walletAddress !== undefined) reviewRequired();

    return { account, nativeId, kind: 'native' as const, wallet: null, precision, fee: MAX_TON_FEE };
  }

  const wallet = tonWalletRaw(row.walletAddress);
  if (row.type !== 'jetton' || row.isUtility || row.address !== account || row.state !== APIItemState.READY ||
    !wallet || Address.parse(assetId).toString() !== assetId) reviewRequired();

  return { account, nativeId, kind: 'jetton' as const, wallet, precision, fee: MAX_JETTON_TRANSFER_FEE };
}

function prepareTonTransfer(request: TonRequest, state: State): TonTransferPlan {
  const { networkKey, from, to, assetId, amount, tonMemo = '' } = request;
  const asset = resolveTonAsset(request, state);
  if (typeof amount !== 'string') reviewRequired();
  if (!isTonMemo(tonMemo)) throw new Error('Invalid TON memo');
  const units = jettonUnits(amount, asset.precision);
  if (units <= 0n || units >= 1n << 120n) throw new Error('Invalid TON transfer amount');

  // The form applies the same recipient check before it asks for a quote.
  if (!tonRecipient(to, networkKey)) throw new Error('Invalid TON recipient');
  const destination = Address.parse(to);
  if (Address.isFriendly(to) ? Address.parseFriendly(to).isTestOnly && networkKey.toLowerCase() === TON_MAINNET
    : destination.toRawString() !== to.toLowerCase()) throw new Error('Invalid TON recipient');
  if (destination.workChain < -128 || destination.workChain > 127) throw new Error('Invalid TON workchain');
  const dedicated = Address.isFriendly(from) || Address.isRaw(from);
  const sender = dedicated ? Address.parse(from) : tonAccount(state, from)?.walletContract.address;
  if (!sender || sender.workChain < -128 || sender.workChain > 127 ||
    (Address.isFriendly(from) && Address.parseFriendly(from).isTestOnly && networkKey.toLowerCase() === TON_MAINNET)) reviewRequired();

  return Object.freeze({
    networkKey, from, to, assetId, amount, ...asset, units: units.toString(), tonMemo,
    ...(!dedicated && { tonSender: sender.toRawString() }),
  });
}

export function quoteTonTransfer(request: RequestCheckTransfer, state: State): ResponseCheckTransfer {
  if (request.sendMax || !request.amount || request.amount === '0') {
    return { estimateFee: resolveTonAsset(request, state).fee, destEstimateFee: '0' };
  }

  const tonTransferPlan = prepareTonTransfer(request, state);

  return { estimateFee: tonTransferPlan.fee, destEstimateFee: '0', tonTransferPlan };
}

const memoAnswerKey = (plan: Pick<TonTransferPlan, 'networkKey' | 'to'>): string =>
  `${plan.networkKey.toLowerCase()} ${Address.parse(plan.to).toRawString()}`;

/** Whether the recipient of a payment without a memo is known to need one. False when that cannot be learned in time. */
export async function tonRecipientNeedsMemo(plan: TonTransferPlan | undefined, state: State): Promise<boolean> {
  if (!plan || plan.tonMemo || plan.to === plan.from) return false;
  const key = memoAnswerKey(plan);
  const known = memoAnswers.get(key);
  if (known !== undefined) return known;

  try {
    const provider = state.getTonApiMap[plan.networkKey.toLowerCase()]?.api;
    if (!provider) return false;

    return await withRequestTimeout(async () => {
      const answer = await provider.recipientRequiresMemo(Address.parse(plan.to));
      const [oldest] = memoAnswers.keys();
      if (memoAnswers.size >= MAX_MEMO_ANSWERS && oldest !== undefined) memoAnswers.delete(oldest);
      memoAnswers.set(key, answer);

      return answer;
    }, MEMO_CHECK_TIMEOUT_MS, () => new Error('ton_memo_check_timeout'));
  } catch {
    console.warn('[TON] Could not check whether the recipient needs a memo');

    return false;
  }
}

export function requireTonTransferPlan(request: TonRequest, state: State): TonTransferPlan {
  const reviewed = request.tonTransferPlan;
  if (!reviewed) reviewRequired();
  const current = prepareTonTransfer(request, state);
  if (current.tonSender !== reviewed.tonSender) reviewRequired();
  for (const field of Object.keys(current) as (keyof TonTransferPlan)[]) {
    if (current[field] !== reviewed[field]) reviewRequired();
  }

  return current;
}

/**
 * Whether a TON transfer to `to` bounces, as in other TON wallets. A bounceable address asks for it, so a contract that
 * refuses the transfer sends the TON back instead of keeping it. Only an account with code can refuse: a transfer to
 * an address with nothing deployed, which is how a new wallet is funded, does not bounce. When the recipient cannot be
 * read, the address decides, so a refused transfer still comes back.
 */
async function bouncesTo(provider: TonDataProvider, to: string, destination: Address): Promise<boolean> {
  // A raw address carries no flag and counts as bounceable.
  if (Address.isFriendly(to) && !Address.parseFriendly(to).isBounceable) return false;

  try {
    const status = await provider.getAccountStatus(destination);

    return status === 'active' || status === 'frozen';
  } catch {
    console.warn('[TON] Could not read the recipient account; the transfer bounces as its address asks');

    return true;
  }
}

export async function makeTonTransfer(
  params: TransferParams,
  state: State,
  { pendingStore = getDefaultTonPendingSendStore(), now = Date.now }: TonSendOptions = {}
): Promise<void> {
  const assertCurrent = captureWalletResetGuard(state);
  const plan = requireTonTransferPlan(params, state);
  const { networkKey, from, to, wallet, tonMemo } = plan;
  // The answer may have come after the quote. Nothing is decrypted or signed for a payment that would not be credited.
  if (!tonMemo && memoAnswers.get(memoAnswerKey(plan))) throw new Error('ton_recipient_requires_memo');
  const units = BigInt(plan.units);
  const tokenAmount = plan.kind === 'jetton' ? units : undefined;
  const destinationAddress = tonRecipient(to, networkKey);
  if (!destinationAddress) throw new Error('Invalid TON recipient');
  const jettonWallet = wallet === null ? undefined : Address.parseRaw(wallet);
  const currentRequest = { ...plan, tonTransferPlan: plan };
  // The form names the universal TON address the user reviewed. A dedicated TON wallet names none.
  const { tonSender } = params;
  const provider = state.getTonApiMap[networkKey.toLowerCase()]?.api;

  if (!provider) throw new TonProviderError('ton_broadcast_unavailable', `no TON provider for ${networkKey}`);

  // The wallet state is read from, and the transfer sent through, one provider that proved it serves this network.
  // Without one, nothing is decrypted or signed.
  const broadcaster = await provider.broadcaster();

  assertCurrent();
  const { tonKeyring } = state.keyringService;
  const account = tonAccount(state, from);
  if (account?.universal?.tonAddress !== tonSender) reviewRequired();
  const sender = Address.parse(plan.tonSender ?? from);
  if (!account || account.publicKey.length !== 32 || !account.walletContract.address.equals(sender)) {
    throw new Error('TON account address mismatch');
  }
  const { walletContract, universal } = account;
  if (!!universal !== !!plan.tonSender) reviewRequired();
  const publicKey = Uint8Array.from(account.publicKey);
  // A vault migration can replace the record. Its address and public key
  // must still designate the same account after each asynchronous step.
  const assertSender = () => {
    assertCurrent();
    requireTonTransferPlan(currentRequest, state);
    const current = tonAccount(state, from);
    if (current?.universal?.tonAddress !== tonSender) reviewRequired();
    if (state.keyringService.tonKeyring !== tonKeyring || !current || !current.walletContract.address.equals(sender) ||
      !walletContract.address.equals(sender) || current.publicKey.length !== publicKey.length ||
      !publicKey.every((b, i) => current.publicKey[i] === b)) throw new Error('TON account changed');
  };
  assertSender();
  // Rejects with ton_seed_needs_previous_password, before the wallet is read or anything is sent, when the phrase
  // does not open with the current master password.
  // Discard the phrase before either provider read can suspend this handler.
  if (!universal) await tonKeyring.decodeMnemonicVerified(from).then(() => undefined);
  assertSender();

  const memo = tonMemo ? comment(tonMemo) : undefined;
  const messageBody = tokenAmount === undefined ? undefined : beginCell()
    .storeUint(0x0f8a7ea5, 32) // opcode for jetton transfer
    .storeUint(0, 64) // query id
    .storeCoins(tokenAmount)
    .storeAddress(destinationAddress)
    .storeAddress(walletContract.address) // response destination
    .storeBit(0) // no custom payload
    .storeCoins(memo ? JETTON_MEMO_FORWARD_NANOTONS : 0n) // forward amount: above 0, the recipient is notified
    .storeMaybeRef(memo) // forward payload, as a reference
    .endCell();

  const internalMessage = jettonWallet
    ? internal({
        to: jettonWallet,
        value: toNano(JETTON_TRANSFER_TON),
        // A jetton wallet that refuses the transfer sends the TON back.
        bounce: true,
        body: messageBody,
      })
    : internal({
        to: destinationAddress,
        value: units,
        body: memo,
        bounce: await bouncesTo(broadcaster, to, destinationAddress),
      });

  const network: TonNetworkKind = networkKey.toLowerCase() === TON_TESTNET ? 'testnet' : 'mainnet';
  const address = walletContract.address.toRawString();

  // One send per wallet and network at a time; the record of an earlier one that may have reached the network gates it.
  await withLocalTransferLock(`ton:${network}:${address}`, 'ton_previous_send_pending', async () => {
    assertSender();
    const { seqno, deployed } = await admitTonSend({
      store: pendingStore,
      network,
      address,
      lookup: () => broadcaster.getWalletState(walletContract.address),
      afterLookup: assertSender,
      nowSeconds: () => Math.floor(now() / 1000),
      report: (error) => params.callback?.(previousSendResponse(error)),
    });
    assertSender();
    const universalKey = () => {
      if (!universal) reviewRequired();
      const { seed, passphrase } = exportUniversalWalletSecret(
        state.keyringService, { address: from, walletEcosystem: universal.walletEcosystem }, 'ton', universal
      );
      const pair = deriveUniversalTonPair({ mnemonic: seed, passphrase });
      if (!publicKey.every((b, i) => pair.publicKey[i] === b)) {
        pair.secretKey.fill(0);
        throw new TonKeyringError('ton_key_mismatch');
      }
      return pair;
    };
    const { secretKey } = universal ? universalKey() : await tonKeyring.decodeMnemonicVerified(from).then((seed) => {
      assertSender();
      return tonKeyring.mnemonicToKeyPair(seed.split(' '), undefined, publicKey)
        .catch((error: unknown) => {
          if (error instanceof TonKeyringError && error.code === 'account_key_mismatch') throw new TonKeyringError('ton_key_mismatch');

          throw error;
        });
    });
    const validUntil = Math.floor(now() / 1000) + TON_TRANSFER_VALID_SECONDS;
    // The signer is synchronous. Clear both mutable keys before serialization
    // or broadcast, including on cancellation and exceptional exits.
    let body: Cell;
    try {
      assertSender();
      const signingKey = Buffer.from(secretKey);
      try {
        body = walletContract.createTransfer({
          seqno,
          secretKey: signingKey,
          messages: [internalMessage],
          sendMode: SendMode.PAY_GAS_SEPARATELY + SendMode.IGNORE_ERRORS,
          timeout: validUntil,
        });
      } finally {
        signingKey.fill(0);
      }
    } finally {
      secretKey.fill(0);
    }

    // A wallet that has only ever received funds is not deployed yet: its first transfer carries its code.
    const externalMessage = external({
      to: walletContract.address,
      init: deployed ? undefined : walletContract.init,
      body,
    });

    const externalMessageCell = beginCell().store(storeMessage(externalMessage)).endCell();

    assertSender();
    await broadcastTonSend({
      store: pendingStore,
      record: { address, network, seqno, validUntil, hash: tonExternalMessageHash(walletContract.address, body), recordedAt: now() },
      beforeSend: assertSender,
      send: () => broadcaster.sendMessage(externalMessageCell),
      report: () => params.callback?.({ status: true }),
    });
  });
}
