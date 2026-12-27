import { Address, type Cell, SendMode, beginCell, external, internal, storeMessage } from '@ton/core';
import { sign } from '@ton/crypto';
import { verifiedUniversalTonPair } from '@extension-base/api/ton/universalSigning';
import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { withLocalTransferLock } from '@extension-base/api/localTransferLock';
import {
  admitTonSend,
  broadcastTonSend,
  getDefaultTonPendingSendStore,
  TON_SEND_HOLD_SECONDS,
  tonExternalMessageHash,
  type TonPendingSendStore,
  type TonTransactionStatusUnknownError,
} from '@extension-base/api/ton/pendingSends';
import { type Shown } from '@extension-base/utils/onceShown';
import { TonProviderError, type TonDataProvider, type TonNetworkKind } from '@extension-base/services/ton-provider';
import type { TonConnectNetwork } from '@/util/tonConnect/device';
import type State from '@extension-base/background/handlers/State';
import { IS_EXTENSION } from '@/consts/global';
import { TON_MAINNET, TON_TESTNET } from '@/consts/networks';
import { TonKeyringError } from '@/util/tonKeyring';
import {
  rawTonAddress,
  signDataSigningHash,
  tonProofSigningHash,
  walletStateInitBase64,
  type TonConnectSignData,
  type TonConnectTransaction,
} from '@/util/tonConnect/protocol';

/** Only public TON information is passed to the review screen and the dApp. */
export type TonConnectAccount = {
  address: string;
  name: string;
  publicKeyHex: string;
};

// The standalone wallet creates a universal wallet by default. Its signer is indexed by
// a primary account, but the connection and the approval must show only its TON address.
function* webTonAccounts(state: State, requested?: string) {
  if (IS_EXTENSION) return;
  for (const { address: primary, meta } of state.keyringService.getAccounts?.() ?? []) {
    const address = meta.tonAddress;
    if (typeof address !== 'string' || !address || (requested && address !== requested) ||
        meta.isMobile || meta.isExternal || meta.isMnemonicUnverified ||
        state.keyringService.tonKeyring.accountSubject.value[address]) continue;
    // Invalid legacy metadata on another account must not hide a valid signer.
    let account: ReturnType<typeof tonAccount>;
    try {
      account = tonAccount(state, primary);
    } catch {
      continue;
    }
    if (account?.universal?.tonAddress === address) yield { primary, address, account };
  }
}

function resolveTonAccount(state: State, address: string, allowUniversal: boolean) {
  if (state.keyringService.tonKeyring.accountSubject.value[address]) {
    const account = tonAccount(state, address);
    if (account) return { primary: address, account };
  }
  if (allowUniversal) {
    for (const match of webTonAccounts(state, address)) return match;
  }

  return undefined;
}

export function tonConnectAccounts(state: State): TonConnectAccount[] {
  const accounts = Object.values(state.keyringService.tonKeyring.accountSubject.value).map(({ address, name, publicKey }) => ({
    address,
    name: name ?? '',
    publicKeyHex: Buffer.from(publicKey).toString('hex'),
  }));
  for (const { primary, address, account } of webTonAccounts(state)) {
    if (accounts.some((candidate) => candidate.address === address)) continue;
    const entry = { address, name: account.universal?.name ?? '', publicKeyHex: Buffer.from(account.publicKey).toString('hex') };
    if (primary === state.currentAccount?.address) accounts.unshift(entry);
    else accounts.push(entry);
  }

  return accounts;
}

export function findTonConnectAccount(state: State, address: string): TonConnectAccount | undefined {
  return tonConnectAccounts(state).find((account) => account.address === address);
}

/** The `ton_addr` reply for a TON keyring wallet. */
export function tonAddressReply(state: State, address: string, network: TonConnectNetwork = '-239') {
  const account = resolveTonAccount(state, address, network === '-3')?.account;

  if (!account) throw new Error('TON account not found');

  return {
    name: 'ton_addr' as const,
    address: rawTonAddress(account.walletContract.address),
    network,
    publicKey: Buffer.from(account.publicKey).toString('hex'),
    walletStateInit: walletStateInitBase64(account.walletContract.init),
  };
}

// Capture one sender before the first await. A vault migration may replace
// the record with an equivalent one while the phrase is being verified.
function captureTonSigner(state: State, address: string, allowUniversal = false) {
  const assertCurrent = captureWalletResetGuard(state);
  const { tonKeyring } = state.keyringService;
  const resolved = resolveTonAccount(state, address, allowUniversal);
  const account = resolved?.account;
  const sender = Address.parse(address);

  if (!resolved || !account || account.publicKey.length !== 32 || !account.walletContract.address.equals(sender)) {
    throw new Error('TON account not found');
  }

  const { primary } = resolved;
  const { walletContract, universal } = account;
  const publicKey = Buffer.from(account.publicKey);
  const assertSender = () => {
    assertCurrent();
    const live = resolveTonAccount(state, address, allowUniversal);
    if (!live || live.primary !== primary) throw new Error('TON account changed');
    const current = live.account;
    if (state.keyringService.tonKeyring !== tonKeyring || !current || !current.walletContract.address.equals(sender) ||
      !walletContract.address.equals(sender) || current.publicKey.length !== publicKey.length ||
      !publicKey.every((byte, i) => byte === current.publicKey[i])) throw new Error('TON account changed');
  };

  return { state, address, primary, universal, tonKeyring, walletContract, publicKey, assertSender };
}

// All three signing callbacks are synchronous. Clear both mutable views
// before returning a signature or allowing a signed body to be sent.
async function withTonSecretKey<T extends string | Cell | { name: 'ton_proof' }>(
  signer: ReturnType<typeof captureTonSigner>,
  use: (secretKey: Buffer) => T
): Promise<T> {
  const { state, address, primary, universal, tonKeyring, publicKey, assertSender } = signer;
  const { secretKey } = universal ? verifiedUniversalTonPair(state, primary, universal, publicKey) : await tonKeyring.decodeMnemonicVerified(address).then((seed) => {
    assertSender();
    return tonKeyring.mnemonicToKeyPair(seed.split(' '), undefined, publicKey)
      .catch((error: unknown) => {
        if (error instanceof TonKeyringError && error.code === 'account_key_mismatch') throw new TonKeyringError('ton_key_mismatch');

        throw error;
      });
  });

  let signed: T;
  try {
    assertSender();
    const key = Buffer.from(secretKey);
    try {
      signed = use(key);
    } finally {
      key.fill(0);
    }
  } finally {
    secretKey.fill(0);
  }

  assertSender();
  return signed;
}

export async function signTonProof(
  state: State,
  input: { address: string; domain: string; timestamp: number; payload: string }
) {
  return withTonSecretKey(captureTonSigner(state, input.address), (secretKey) => {
    const hash = tonProofSigningHash({
      address: Address.parse(input.address),
      domain: input.domain,
      timestamp: input.timestamp,
      payload: input.payload,
    });

    return {
      name: 'ton_proof' as const,
      proof: {
        timestamp: input.timestamp,
        domain: { lengthBytes: new TextEncoder().encode(input.domain).length, value: input.domain },
        payload: input.payload,
        signature: sign(Buffer.from(hash), secretKey).toString('base64'),
      },
    };
  });
}

export async function signTonData(
  state: State,
  input: { address: string; domain: string; timestamp: number; data: TonConnectSignData }
): Promise<string> {
  return withTonSecretKey(captureTonSigner(state, input.address), (secretKey) =>
    sign(
      Buffer.from(
        signDataSigningHash({
          address: Address.parse(input.address),
          domain: input.domain,
          timestamp: input.timestamp,
          data: input.data,
        })
      ),
      secretKey
    ).toString('base64')
  );
}

/** Use the provider for the reviewed connection even if the portfolio is showing another network. */
async function tonBroadcaster(state: State, approved: TonConnectNetwork): Promise<TonDataProvider> {
  const key = approved === '-3' ? TON_TESTNET : TON_MAINNET;
  const network = state.networkService.networkValues.find(({ name }) => name.toLowerCase() === key);
  if (!network) throw new TonProviderError('ton_broadcast_unavailable', 'The connected TON network is unavailable');

  if (!state.getTonApiMap[key]) await state.networkService.tonApiHandler.initApi(network);

  const router = state.getTonApiMap[key]?.api;

  if (!router) throw new TonProviderError('ton_broadcast_unavailable', 'no TON provider');

  return router.broadcaster();
}

/**
 * Signs the reviewed messages with send mode 3 (pay fees separately, ignore errors), as TON Connect specifies, and
 * sends them. The wallet message expires at the request's `valid_until`, but at most `TON_SEND_HOLD_SECONDS` after it was
 * signed. The dApp gets the signed message and anyone can read it on chain. When another wallet app with the same phrase
 * sends everything and deletes the account, its seqno starts at 0 again, so a message that is still valid then pays a
 * second time. `beforeSend` runs right before the message leaves: from then on a cancel cannot stop it. Returns the
 * base64 BoC of the external message, which TON Connect hands back to the dApp.
 *
 * The wallet's Send screen and this path share one record per wallet and network: a message whose broadcast may have
 * reached the network stops every new send from the wallet until its seqno settles it (see `admitTonSend`).
 * `reportPrevious` tells the approval window of an earlier message that was processed or may have been, before this
 * stops for it; `reportSent` names who tells the user of this one.
 */
export async function sendTonConnectTransaction(
  state: State,
  address: string,
  transaction: TonConnectTransaction,
  beforeSend: () => void,
  reportPrevious: (error: TonTransactionStatusUnknownError) => Shown,
  reportSent: () => Shown,
  now: () => number = () => Math.floor(Date.now() / 1000),
  approved: TonConnectNetwork = '-239',
  pendingStore: TonPendingSendStore = getDefaultTonPendingSendStore()
): Promise<string> {
  const signer = captureTonSigner(state, address, approved === '-3');
  const { walletContract, assertSender } = signer;
  if (transaction.network !== undefined && transaction.network !== approved) throw new Error('TON network changed');
  const broadcaster = await tonBroadcaster(state, approved);
  const network: TonNetworkKind = approved === '-3' ? 'testnet' : 'mainnet';
  const sender = walletContract.address.toRawString();

  return withLocalTransferLock(`ton:${network}:${sender}`, 'ton_previous_send_pending', async () => {
    assertSender();
    const { seqno, deployed } = await admitTonSend({
      store: pendingStore,
      network,
      address: sender,
      lookup: () => broadcaster.getWalletState(walletContract.address),
      afterLookup: assertSender,
      nowSeconds: now,
      report: reportPrevious,
    });
    assertSender();

    let validUntil = 0;
    const body = await withTonSecretKey(signer, (secretKey) => {
      const signedAt = now();
      const timeout = Math.min(transaction.validUntil ?? Infinity, signedAt + TON_SEND_HOLD_SECONDS);

      if (timeout <= signedAt) throw new Error('The request has expired');
      validUntil = timeout;

      return walletContract.createTransfer({
        seqno,
        secretKey,
        timeout,
        sendMode: SendMode.PAY_GAS_SEPARATELY + SendMode.IGNORE_ERRORS,
        messages: transaction.messages.map((message) =>
          internal({
            to: message.destination,
            value: message.amount,
            bounce: message.bounce,
            body: message.payload,
            init: message.stateInit,
          })
        ),
      });
    });

    const externalMessage = beginCell()
      .store(
        storeMessage(
          external({
            to: walletContract.address,
            init: deployed ? undefined : walletContract.init,
            body,
          })
        )
      )
      .endCell();

    assertSender();
    await broadcastTonSend({
      store: pendingStore,
      record: { address: sender, network, seqno, validUntil, hash: tonExternalMessageHash(walletContract.address, body), recordedAt: now() * 1000 },
      beforeSend: () => {
        assertSender();
        beforeSend();
      },
      send: () => broadcaster.sendMessage(externalMessage),
      report: reportSent,
    });

    return externalMessage.toBoc().toString('base64');
  });
}
