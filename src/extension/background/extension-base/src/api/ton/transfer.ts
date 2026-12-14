import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { Address, beginCell, type Cell, external, internal, storeMessage, toNano, SendMode } from '@ton/core';
import { type BalanceItem } from '@extension-base/api/evm/types';
import { TonProviderError, type TonDataProvider } from '@extension-base/services/ton-provider';
import { exportUniversalWalletSecret } from '@extension-base/services/keyring-service/UniversalWalletPassword';
import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import type { BasicTxResponse } from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import { tonRecipient } from '@/helpers/tonAddress';
import { deriveUniversalTonPair, TonKeyringError } from '@/util/tonKeyring';

type HandleBasicTx = (data: BasicTxResponse) => void;

interface TransferParams {
  balance: BalanceItem;
  networkKey: string;
  from: string;
  tonSender?: string;
  to: string;
  amount: string;
  assetId: string;
  callback?: HandleBasicTx;
}

export const MAX_TON_FEE = '0.02';
// The TON a jetton send gives the sender's own jetton wallet to pay for the transfer. TEP-74 reference jetton wallets
// refuse (exit code 709) less than twice their gas plus their storage reserve, about 0.03 TON before forward fees; the
// jetton wallet returns what it does not use to the response destination, the sender.
export const JETTON_TRANSFER_TON = '0.05';
// What a jetton send may cost in TON: the amount it gives the jetton wallet and the wallet's own fees.
export const MAX_JETTON_TRANSFER_FEE = '0.07';

/** The most a send of this balance item costs in TON, which is what the Send screen checks the TON balance against. */
export function maxTonTransferFee(balance: Pick<BalanceItem, 'walletAddress'> | undefined): string {
  return balance?.walletAddress ? MAX_JETTON_TRANSFER_FEE : MAX_TON_FEE;
}

function jettonUnits(amount: string, precision: number): bigint {
  if (!Number.isInteger(precision) || precision < 0 || precision > 255) {
    throw new Error('ton_jetton_decimals_unknown');
  }
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new Error('Invalid jetton amount');

  const [whole, fraction = ''] = amount.split('.');
  const significantFraction = fraction.replace(/0+$/, '');
  if (significantFraction.length > precision) throw new Error('Jetton amount exceeds token precision');

  return BigInt(whole) * 10n ** BigInt(precision) + BigInt(significantFraction.padEnd(precision, '0') || '0');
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
  } catch (error) {
    console.warn('[TON] Could not read the recipient account; the transfer bounces as its address asks', error);

    return true;
  }
}

export async function makeTonTransfer(params: TransferParams, state: State): Promise<void> {
  const assertCurrent = captureWalletResetGuard(state);
  const {
    networkKey,
    from,
    to,
    balance: { walletAddress, precision },
    amount,
  } = params;

  const units = jettonUnits(amount, walletAddress ? precision : 9);
  if (units <= 0n || units >= 1n << 120n) throw new Error('Invalid TON transfer amount');

  const tokenAmount = walletAddress ? units : undefined;
  const destinationAddress = tonRecipient(to, networkKey);
  if (!destinationAddress) throw new Error('Invalid TON recipient');
  const { tonSender } = params;
  const provider = state.getTonApiMap[networkKey.toLowerCase()]?.api;

  if (!provider) throw new TonProviderError('ton_broadcast_unavailable', `no TON provider for ${networkKey}`);

  // The wallet state is read from, and the transfer sent through, one provider that proved it serves this network.
  // Without one, nothing is decrypted or signed.
  const broadcaster = await provider.broadcaster();

  assertCurrent();
  const { tonKeyring } = state.keyringService;
  const account = tonAccount(state, from);
  if (account?.universal?.tonAddress !== tonSender) throw new Error('ton_transfer_review_required');
  const sender = tonRecipient(tonSender ?? from, networkKey);
  if (!sender || !account || account.publicKey.length !== 32 || !account.walletContract.address.equals(sender)) {
    throw new Error('TON account address mismatch');
  }
  const { walletContract, universal } = account;
  const publicKey = Uint8Array.from(account.publicKey);
  // A vault migration can replace the record. Its address and public key
  // must still designate the same account after each asynchronous step.
  const assertSender = () => {
    assertCurrent();
    const current = tonAccount(state, from);
    if (current?.universal?.tonAddress !== tonSender) throw new Error('ton_transfer_review_required');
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

  const messageBody = tokenAmount === undefined ? undefined : beginCell()
    .storeUint(0x0f8a7ea5, 32) // opcode for jetton transfer
    .storeUint(0, 64) // query id
    .storeCoins(tokenAmount)
    .storeAddress(destinationAddress)
    .storeAddress(walletContract.address) // response destination
    .storeBit(0) // no custom payload
    .storeCoins(0) // forward amount - if >0, will send notification message
    .storeBit(0) // we store forwardPayload as a reference
    .endCell();

  const internalMessage = walletAddress
    ? internal({
        to: walletAddress,
        value: toNano(JETTON_TRANSFER_TON),
        // A jetton wallet that refuses the transfer sends the TON back.
        bounce: true,
        body: messageBody,
      })
    : internal({
        to: destinationAddress,
        value: units,
        body: 'ton transfer',
        bounce: await bouncesTo(broadcaster, to, destinationAddress),
      });

  assertSender();
  const { seqno, deployed } = await broadcaster.getWalletState(walletContract.address);
  assertSender();
  const universalKey = () => {
    if (!universal) throw new Error('ton_transfer_review_required');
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
  await broadcaster.sendMessage(externalMessageCell);

  params.callback?.({ status: true });
}

