import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { withLocalTransferLock } from '@extension-base/api/localTransferLock';
import { stopForPreviousSend, type ReportTransfer } from '@extension-base/api/previousSend';
import {
  SolanaBroadcastError,
  createClusterBoundSolanaRpcClient,
  type SolanaLatestBlockhash,
  type SolanaParsedAccount,
  type SolanaRpcClient,
  type SolanaRpcNetwork,
} from '@extension-base/services/solana-rpc-service';
import { assertSendCapability } from '@extension-base/services/send-kill-switch-service';
import { forgetOnceShown } from '@extension-base/utils/onceShown';
import { type BalanceItem } from '@extension-base/api/evm/types';
import { type ResponseSolanaTransferQuote, type SolanaTokenPlan } from '@extension-base/background/types/types';
import { exportUniversalWalletSecret } from '@extension-base/services/keyring-service/UniversalWalletPassword';
import {
  getDefaultSolanaPendingSendStore,
  isConfirmedSolanaStatus,
  legacySolanaPendingSender,
  resolveSolanaPendingSends,
  SOLANA_EXPIRY_PROOF_HOSTS,
  type SolanaPendingSendStore,
  type SolanaPendingSend,
} from './pendingSends';
import {
  allocateTokenDebits,
  assertTokenPlan,
  parseTokenAccount,
  readTokenSources,
  SOLANA_TOKEN_ACCOUNT_BYTES,
  supportedTokenAccountLayout,
  TOKEN_2022_ASSOCIATED_BYTES,
  type SolanaTokenTransferMetadata,
  type TokenDebit,
} from './tokenSources';
import type State from '@extension-base/background/handlers/State';
import type { FWKeyringMeta, NetworkJson } from '@extension-base/types';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  SPL_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  concatBytes,
  decodeSolanaPubkey,
  deriveAssociatedTokenAddress,
  isOnEd25519Curve,
} from '@/util/solanaAddress';
import { isSameString } from '@/helpers';
import { WalletEcosystem, type NetworkName } from '@/interfaces';
import { deriveSolanaAccount } from '@/util/solanaKeyring';
import { getSolanaNetworkKind, getSolanaRpcUrls } from '@/util/solanaRpcUrl';
import {
  getSolanaSerializedMessageBase64,
  signSolanaSerializedTransaction,
  type SignedSolanaTransaction,
} from '@/util/solanaTransaction';

const LAMPORTS_PER_SOL = 1_000_000_000n;
const MAX_U64 = 18_446_744_073_709_551_615n;
const SOLANA_DECIMALS = 9;
const SOLANA_TRANSFER_INSTRUCTION = 2;
const SOLANA_TRANSFER_DATA_LENGTH = 12;
const SOLANA_TOKEN_TRANSFER_CHECKED_INSTRUCTION = 12;
const SOLANA_TOKEN_TRANSFER_CHECKED_DATA_LENGTH = 10;
const SOLANA_SET_COMPUTE_UNIT_LIMIT_INSTRUCTION = 2;
const SOLANA_SET_COMPUTE_UNIT_PRICE_INSTRUCTION = 3;
const SOLANA_SIGNATURE_BYTES = 64;
const SOLANA_BASE_FEE_LAMPORTS_PER_SIGNATURE = 5_000n;
const SYSTEM_PROGRAM_ADDRESS = '11111111111111111111111111111111';
const COMPUTE_BUDGET_PROGRAM_ADDRESS = 'ComputeBudget111111111111111111111111111111';
const DEFAULT_SEND_MAX_RETRIES = 3;

// Fixed compute budgets keep the quoted fee identical to the fee the send pays.
// They sit well above what these instructions consume; the signed simulation
// before broadcast still refuses anything that would exceed them.
const SOLANA_COMPUTE_UNIT_LIMITS = Object.freeze({
  native: 1_000,
  splToken: 20_000,
  splTokenWithAccountCreation: 60_000,
});
// Priority fee per compute unit, from recent fees on the accounts the transfer
// writes, bounded so a faulty RPC cannot inflate it.
export const SOLANA_MIN_COMPUTE_UNIT_PRICE = 1_000;
export const SOLANA_MAX_COMPUTE_UNIT_PRICE = 2_000_000;
const SOLANA_DEFAULT_COMPUTE_UNIT_PRICE = 50_000;
const SOLANA_PRIORITY_FEE_PERCENTILE = 0.75;

const SIGNATURE_POLL_INTERVAL_MS = 1_000;
const REBROADCAST_EVERY_POLLS = 2;
const EXPIRY_CHECK_EVERY_POLLS = 3;
const MAX_CONFIRMATION_WAIT_MS = 120_000;


type SolanaTransferParams = {
  amount: string;
  /** The total cost (fees plus any account-creation deposit) the user reviewed on the Send screen, in SOL. */
  approvedMaxFee?: string;
  assetId?: string;
  callback?: ReportTransfer;
  from: string;
  networkKey: NetworkName;
  solanaComputeUnitPriceMicroLamports?: number;
  solanaTokenPlan?: SolanaTokenPlan;
  state: State;
  to: string;
};

type SolanaTransferSource = {
  accountAddress: string;
  mnemonicOrSeed: string;
  /** The wallet password when it opens this account; '' for every account the words alone open. */
  passphrase: string;
  solanaAddress: string;
  walletEcosystem?: WalletEcosystem;
};

type SolanaTransferClient = Pick<
  SolanaRpcClient,
  | 'getAccountInfo'
  | 'getBalance'
  | 'getFeeForMessage'
  | 'getLatestBlockhash'
  | 'getMinimumBalanceForRentExemption'
  | 'getMultipleAccounts'
  | 'getRecentPrioritizationFees'
  | 'getSignatureStatuses'
  | 'resolveSignatures'
  | 'sendRawTransaction'
  | 'simulateTransaction'
>;

type SolanaTransferKind = 'native' | 'spl-token';

/**
 * Where the transferred asset lands. SOL always goes to a wallet. A token goes
 * to the wallet's associated token account (created when missing), or straight
 * into an existing token account of the same mint when that is what the user
 * pasted.
 */
type SolanaTransferDestination =
  | { createTokenAccount: false; kind: 'wallet'; recipientExists: boolean }
  | { createTokenAccount: boolean; kind: 'wallet-token-account'; tokenAccount: string }
  | { createTokenAccount: false; kind: 'token-account'; tokenAccount: string };

type PreparedSolanaTransfer = {
  accountCreationLamports: bigint;
  amountBaseUnits: bigint;
  assetId?: string;
  blockhash: SolanaLatestBlockhash;
  computeUnitLimit: number;
  computeUnitPriceMicroLamports: number;
  destination: SolanaTransferDestination;
  feeLamports: bigint;
  maxSendableBaseUnits: bigint;
  network: SolanaRpcNetwork;
  networkKey: NetworkName;
  recipient: string;
  rpcUrl: string;
  signed: SignedSolanaTransaction;
  source: SolanaTransferSource;
  token?: SolanaTokenTransferMetadata;
  tokenPlan?: SolanaTokenPlan;
  transferKind: SolanaTransferKind;
  unsignedTransaction: Uint8Array;
};

type SolanaComputeBudget = {
  unitLimit: number;
  unitPriceMicroLamports: number;
};

type SolanaSystemTransferPayload = {
  computeBudget?: SolanaComputeBudget;
  from: string;
  lamports: bigint;
  recentBlockhash: string;
  to: string;
};

type SolanaSplTokenTransferPayload = {
  computeBudget?: SolanaComputeBudget;
  /** Defaults to creating the recipient's associated token account idempotently. */
  createDestinationAccount?: boolean;
  decimals: number;
  /** An existing token account to credit instead of the owner's associated one. */
  destinationTokenAccount?: string;
  from: string;
  mint: string;
  recentBlockhash: string;
  toOwner: string;
  tokenProgramId: string;
} & ({ amount: bigint; sourceTokenAccount: string } | { debits: TokenDebit[] });

type LegacyInstructionAccountMeta = {
  address: string;
  isSigner: boolean;
  isWritable: boolean;
};

type LegacyInstruction = {
  accounts: LegacyInstructionAccountMeta[];
  data: Uint8Array;
  programAddress: string;
};

type LegacyTransactionPayload = {
  feePayer: string;
  instructions: LegacyInstruction[];
  recentBlockhash: string;
};

type LegacyAccountMeta = LegacyInstructionAccountMeta & {
  bytes: Uint8Array;
  order: number;
};

type SolanaSendOptions = {
  maxConfirmationWaitMs?: number;
  now?: () => number;
  pendingStore?: SolanaPendingSendStore;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

class SolanaTransferError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'SolanaTransferError';
  }
}

/**
 * The network has not settled the broadcast. `transactionHash` is the signature the user checks before sending
 * again; the signed bytes stay recorded, so a later send first resolves them.
 */
class SolanaTransactionStatusUnknownError extends Error {
  constructor(readonly transactionHash: string, code = 'solana_broadcast_ambiguous') {
    super(code);
    this.name = 'SolanaTransactionStatusUnknownError';
  }
}

function isSolanaTransferNetwork(network: NetworkJson | undefined): boolean {
  return network?.ecosystem === WalletEcosystem.Solana;
}

/**
 * Fee, account-creation deposit and the largest sendable amount for the Send
 * screen. Without an amount only the fee and maximum are quoted; recipient and
 * balance problems come back as `unavailableReason` instead of throwing.
 */
async function quoteSolanaTransfer(
  params: Omit<SolanaTransferParams, 'callback'>,
  client?: SolanaTransferClient
): Promise<ResponseSolanaTransferQuote & { fee: string }> {
  await assertSendCapability(params.state, 'solanaSend');

  const plan = await planSolanaTransfer(params, client, { quote: true });

  return {
    accountCreationDeposit: lamportsToSolString(plan.accountCreationLamports),
    baseFee: lamportsToSolString(plan.baseFeeLamports),
    computeUnitLimit: plan.computeUnitLimit,
    computeUnitPriceMicroLamports: plan.computeUnitPriceMicroLamports,
    fee: lamportsToSolString(plan.feeLamports + plan.accountCreationLamports),
    maxSendable: baseUnitsToDecimalString(plan.maxSendableBaseUnits, plan.decimals),
    priorityFee: lamportsToSolString(plan.feeLamports - plan.baseFeeLamports),
    recipientIsTokenAccount: plan.destination.kind === 'token-account',
    tokenPlan: plan.tokenPlan,
    tokenSourceLimitReached: plan.tokenSourceLimitReached,
    unavailableReason: plan.unavailableReason,
  };
}

async function estimateSolanaTransferFee(
  params: SolanaTransferParams,
  client?: SolanaTransferClient
): Promise<string> {
  const plan = await planSolanaTransfer(params, client, { quote: false });

  return lamportsToSolString(plan.feeLamports + plan.accountCreationLamports);
}

async function makeSolanaTransfer(
  params: SolanaTransferParams,
  client?: SolanaTransferClient,
  {
    maxConfirmationWaitMs = MAX_CONFIRMATION_WAIT_MS,
    now = Date.now,
    pendingStore = getDefaultSolanaPendingSendStore(),
    pollIntervalMs = SIGNATURE_POLL_INTERVAL_MS,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: SolanaSendOptions = {}
): Promise<void> {
  const assertCurrent = captureWalletResetGuard(params.state);
  await assertSendCapability(params.state, 'solanaSend');
  assertCurrent();
  if (typeof params.approvedMaxFee !== 'string') throw new Error('transfer_fee_approval_required');

  const approvedMaxFeeLamports = solanaAmountToLamports(params.approvedMaxFee);

  const networkJson = params.state.networkService.networkMap[params.networkKey];
  const transferClient = client ?? createSolanaTransferClient(networkJson);
  const source = resolveSolanaTransferSource(params.state, params.from);
  const network = getSolanaNetworkKind(networkJson);
  return withLocalTransferLock(`solana:${network}:${source.solanaAddress}`, 'solana_previous_send_pending', async () => {
    const senderOf = (record: SolanaPendingSend): string | undefined => {
      const verified = legacySolanaPendingSender(record);
      if (record.senderAddress !== undefined) return verified === record.senderAddress ? verified : undefined;
      return verified;
    };
    const records = (await pendingStore.list()).filter(record => record.network === network);
    const senders = new Map(records.map(record => [record, senderOf(record)]));
    const unknown = records.filter(record => senders.get(record) === undefined);
    const forget = (sends: SolanaPendingSend[]) => pendingStore.remove(sends.map(({ signature }) => signature), network);
    const requireSettled = async (sends: SolanaPendingSend[], rebroadcast: boolean) => {
      const { paid, resolved, unresolved, unverified } =
        await resolveSolanaPendingSends(sends, transferClient, assertCurrent, rebroadcast, now);

      if (resolved.length) await forget(resolved);
      // A Solana transaction cannot conflict with an earlier one, so a new send waits
      // until the previous one has landed or expired.
      if (unresolved.length) throw new Error('solana_previous_send_pending');
      // An earlier send too old (or undated) for its expiry to be corroborated may have landed. Its record is released
      // so sends are never blocked for good, but this send stops: the user checks the history before sending again.
      if (unverified.length) {
        await stopForPreviousSend('solana_previous_send_unverified', params.callback, () => forget(unverified));
      }
      // Its result never reached the user, who may be about to pay the same again: say so once, then the next send goes.
      if (paid.length) {
        await stopForPreviousSend('solana_previous_send_confirmed', params.callback, () => forget([paid[0]]), paid[0].signature);
      }
    };

    // Unknown legacy ownership may be resolved by reads, never by rebroadcast
    // from a different selected account. An unresolved record blocks new sends.
    await requireSettled(unknown, false);
    await requireSettled(records.filter(record => senders.get(record) === source.solanaAddress), true);

    assertCurrent();
    const prepared = await prepareSolanaTransfer(params, transferClient, assertCurrent, approvedMaxFeeLamports);
    assertCurrent();
    const signature = prepared.signed.signatureBase58;
    const transactionBase64 = prepared.signed.signedTransactionBase64;
    // Once the outcome is settled, failing to forget the record must not change what is reported: a record left
    // behind is resolved and removed again by the next send.
    const forgetRecord = (): Promise<void> =>
      // A fixed message: storage errors can carry the signature.
      pendingStore.remove([signature], network).catch(() => {
        console.warn('Failed to clear a settled Solana pending send');
      });
    const simulation = await transferClient.simulateTransaction(transactionBase64, {
      commitment: 'confirmed',
      replaceRecentBlockhash: false,
      sigVerify: true,
    });

    if (simulation.value.err !== null) throw new Error('solana_simulation_failed');

    assertCurrent();
    // Recorded before broadcast so a stopped service worker still finds it.
    await pendingStore.save({
      accountAddress: source.accountAddress,
      senderAddress: source.solanaAddress,
      createdAt: now(),
      lastValidBlockHeight: prepared.blockhash.lastValidBlockHeight,
      network,
      signature,
      transactionBase64,
    });

    // A durable record survives reset even when this attempt did not submit it.
    // Only a proven chain outcome (or a refusal that judged the request alone) removes it.
    assertCurrent();
    try {
      const broadcastSignature = await transferClient.sendRawTransaction(transactionBase64, {
        maxRetries: DEFAULT_SEND_MAX_RETRIES,
        preflightCommitment: 'confirmed',
        skipPreflight: false,
      }, assertCurrent);

      // A node answering with someone else's signature is broken; whether it
      // relayed ours is unknown, so the record stays until the next send resolves it.
      if (broadcastSignature !== signature) {
        throw new SolanaTransactionStatusUnknownError(signature, 'solana_broadcast_signature_mismatch');
      }
    } catch (error) {
      if (error instanceof SolanaBroadcastError && !error.ambiguous) {
        // Every node that answered refused the transaction before relaying it. When one judged it by its own state,
        // another may have taken it: the record then stays until the blockhash expires.
        await (error.neverTaken ? forgetRecord() : pendingStore.refuse(signature, network).catch(() => undefined));
        throw new Error('solana_simulation_failed', { cause: error });
      }
      if (error instanceof SolanaTransactionStatusUnknownError) throw error;
      // Anything else (a timeout, throttling, every node unreachable, a refusal
      // after a post that may have been relayed) is ambiguous: keep polling the
      // signature and rebroadcasting the same bytes until it lands or expires.
    }

    const outcome = await waitForSolanaSignature({
      assertCurrent,
      client: transferClient,
      lastValidBlockHeight: prepared.blockhash.lastValidBlockHeight,
      maxWaitMs: maxConfirmationWaitMs,
      now,
      pollIntervalMs,
      signature,
      sleep,
      transactionBase64,
    });

    if (outcome === 'failed' || outcome === 'expired') await forgetRecord();
    if (outcome === 'failed') throw new Error('solana_transaction_failed');
    if (outcome === 'expired') throw new Error('solana_transaction_expired');
    if (outcome === 'pending') throw new SolanaTransactionStatusUnknownError(signature);

    // A page closed before the result leaves the record, so the next send says that this one went through.
    await forgetOnceShown(params.callback?.({ status: true }), forgetRecord);

    setTimeout(() => {
      params.state.balanceService
        .fetchBalance({
          address: prepared.source.accountAddress,
          ethereumAddress: '',
          solanaAddress: prepared.source.solanaAddress,
          solanaNetworks: [prepared.networkKey],
          walletEcosystem: WalletEcosystem.Solana,
        })
        .catch(() => console.warn('Failed to refresh Solana balance after transfer'));
    }, 8000);
  });
}

/**
 * Polls the signature until the network confirms it, reports it failed, or its
 * blockhash expires; rebroadcasts the identical signed bytes meanwhile.
 */
async function waitForSolanaSignature({
  assertCurrent,
  client,
  lastValidBlockHeight,
  maxWaitMs,
  now,
  pollIntervalMs,
  signature,
  sleep,
  transactionBase64,
}: {
  assertCurrent?: () => void;
  client: Pick<SolanaTransferClient, 'getSignatureStatuses' | 'resolveSignatures' | 'sendRawTransaction'>;
  lastValidBlockHeight: number;
  maxWaitMs: number;
  now: () => number;
  pollIntervalMs: number;
  signature: string;
  sleep: (ms: number) => Promise<void>;
  transactionBase64: string;
}): Promise<'confirmed' | 'expired' | 'failed' | 'pending'> {
  const deadline = now() + maxWaitMs;

  for (let poll = 0; ; poll += 1) {
    assertCurrent?.();
    try {
      const [status] = await client.getSignatureStatuses([signature]);

      // A `processed` result, failed or not, can still be rolled back with its
      // fork and the same bytes land elsewhere, so only a confirmed one counts.
      if (status && isConfirmedSolanaStatus(status)) return status.err ? 'failed' : 'confirmed';
      if (!status && poll % EXPIRY_CHECK_EVERY_POLLS === EXPIRY_CHECK_EVERY_POLLS - 1) {
        // Expired only when two distinct hosts have each finalized past the last valid block and, from a state at
        // least that recent, still have no trace of it. With one host's proof the send stays open, and its record holds
        // the next send (`resolveSolanaPendingSends`). A trace that is not confirmed yet is followed by the next polls.
        const [resolution] = await client.resolveSignatures([{ lastValidBlockHeight, signature }]);

        if (resolution?.state === 'expired' && resolution.provingHosts >= SOLANA_EXPIRY_PROOF_HOSTS) return 'expired';
        if (resolution?.state === 'landed') return resolution.status.err ? 'failed' : 'confirmed';
      }
      if (!status && poll % REBROADCAST_EVERY_POLLS === REBROADCAST_EVERY_POLLS - 1) {
        assertCurrent?.();
        await client.sendRawTransaction(transactionBase64, { maxRetries: 0, skipPreflight: true }, assertCurrent).catch(() => undefined);
      }
    } catch {
      assertCurrent?.();
      // An RPC hiccup is not an outcome; keep polling until the deadline.
    }

    if (now() >= deadline) return 'pending';

    await sleep(pollIntervalMs);
  }
}

async function prepareSolanaTransferForTest(
  params: SolanaTransferParams,
  client: SolanaTransferClient
): Promise<PreparedSolanaTransfer> {
  return prepareSolanaTransfer(params, client);
}

async function prepareSolanaTransfer(
  params: SolanaTransferParams,
  client?: SolanaTransferClient,
  assertCurrent?: () => void,
  approvedMaxFeeLamports?: bigint
): Promise<PreparedSolanaTransfer> {
  const plan = await planSolanaTransfer(params, client, { quote: false });
  assertCurrent?.();
  assertTokenPlan(params.solanaTokenPlan, plan.tokenPlan);
  // A disappearing destination or a larger compute budget can increase the cost.
  if (approvedMaxFeeLamports !== undefined && plan.feeLamports + plan.accountCreationLamports > approvedMaxFeeLamports) {
    throw new Error('transfer_fee_changed');
  }
  const signed = signSolanaSerializedTransaction({
    expectedSigner: plan.source.solanaAddress,
    mnemonic: plan.source.mnemonicOrSeed,
    passphrase: plan.source.passphrase,
    transaction: plan.unsignedTransaction,
  });

  return {
    accountCreationLamports: plan.accountCreationLamports,
    amountBaseUnits: plan.amountBaseUnits,
    assetId: params.assetId,
    blockhash: plan.blockhash,
    computeUnitLimit: plan.computeUnitLimit,
    computeUnitPriceMicroLamports: plan.computeUnitPriceMicroLamports,
    destination: plan.destination,
    feeLamports: plan.feeLamports,
    maxSendableBaseUnits: plan.maxSendableBaseUnits,
    network: plan.network,
    networkKey: params.networkKey,
    recipient: plan.recipient,
    rpcUrl: plan.rpcUrl,
    signed,
    source: plan.source,
    token: plan.token,
    tokenPlan: plan.tokenPlan,
    transferKind: plan.transferKind,
    unsignedTransaction: plan.unsignedTransaction,
  };
}

type SolanaTransferPlan = Omit<PreparedSolanaTransfer, 'assetId' | 'networkKey' | 'signed'> & {
  baseFeeLamports: bigint;
  tokenSourceLimitReached?: boolean;
  decimals: number;
  unavailableReason?: string;
};

/**
 * Builds the unsigned transfer and checks everything the network would refuse
 * or that would lose funds: recipient type, rent-exempt minimums, the token
 * account the recipient needs, the fee and the balance.
 */
async function planSolanaTransfer(
  { amount, assetId, from, networkKey, solanaComputeUnitPriceMicroLamports, state, to }: Omit<SolanaTransferParams, 'callback'>,
  client: SolanaTransferClient | undefined,
  { quote }: { quote: boolean }
): Promise<SolanaTransferPlan> {
  const networkJson = state.networkService.networkMap[networkKey];

  if (!isSolanaTransferNetwork(networkJson)) throw new Error('unsupported_solana_network');

  const network = getSolanaNetworkKind(networkJson);
  const rpcUrl = getSolanaRpcUrl(networkJson);
  const transferClient = client ?? createSolanaTransferClient(networkJson);
  const source = resolveSolanaTransferSource(state, from);
  const recipient = normalizeSolanaAddress(to, 'invalid_solana_recipient');
  const asset = resolveSolanaTransferAsset({ amount, assetId, networkKey, quote, source, state });
  const failures: string[] = [];
  const fail = (code: string) => {
    if (!quote) throw new Error(code);
    failures.push(code);
  };
  const [recipientAccount, balance, rentExemptMinimum, latestBlockhash] = await Promise.all([
    transferClient.getAccountInfo(recipient),
    transferClient.getBalance(source.solanaAddress),
    transferClient.getMinimumBalanceForRentExemption(0),
    transferClient.getLatestBlockhash('confirmed'),
  ]);
  const token2022 = asset.kind === 'spl-token' && asset.token.tokenProgramId === TOKEN_2022_PROGRAM_ADDRESS;
  const funds = asset.kind === 'spl-token'
    ? await readTokenSources(transferClient, asset.token, source.solanaAddress)
    : undefined;
  const blockhash = latestBlockhash.value;
  const balanceLamports = BigInt(balance);
  const rentLamports = BigInt(rentExemptMinimum);
  let destination: SolanaTransferDestination;

  try {
    destination = await resolveSolanaDestination({ asset, client: transferClient, recipient, recipientAccount });
  } catch (error) {
    if (!(error instanceof SolanaTransferError)) throw error;
    if (!quote) throw new Error(error.code, { cause: error });

    // A quote still prices the transfer; the recipient problem is reported.
    failures.push(error.code);
    destination = { createTokenAccount: false, kind: 'wallet', recipientExists: true };
  }

  const accountCreationLamports = destination.createTokenAccount
    ? BigInt(await transferClient.getMinimumBalanceForRentExemption(token2022 ? TOKEN_2022_ASSOCIATED_BYTES : SOLANA_TOKEN_ACCOUNT_BYTES))
    : 0n;
  if (funds && asset.amountBaseUnits !== undefined && asset.amountBaseUnits > funds.maximum) {
    fail(funds.limited ? 'solana_token_source_limit' : 'solana_insufficient_token_balance');
  }
  // Price Max with its real instruction count. For an unaffordable quote, show the
  // cost of the largest possible payment. A send has already failed above.
  const requested = asset.amountBaseUnits ?? funds?.maximum ?? 1n;
  let amountForBuild = funds && requested > funds.maximum ? funds.maximum : requested;
  let debits = funds ? allocateTokenDebits(funds.sources, amountForBuild) : [];
  if (destination.kind !== 'wallet' && debits.some(({ address }) => address === destination.tokenAccount)) {
    // Before a recipient is entered the form uses the sender's own wallet for fee estimation.
    if (!quote || recipient !== source.solanaAddress) fail('invalid_solana_recipient');
  }
  const computeUnitPriceMicroLamports = await resolveComputeUnitPrice({
    client: transferClient,
    quoted: solanaComputeUnitPriceMicroLamports,
    writableAccounts: [
      source.solanaAddress,
      ...(asset.kind === 'native'
        ? [recipient]
        : [...debits.map(({ address }) => address), ...(destination.kind === 'wallet' ? [] : [destination.tokenAccount])]),
    ],
  });
  async function pricePayment(payment: TokenDebit[]) {
    const computeUnitLimit = payment.length
      ? tokenComputeLimit(destination.createTokenAccount, payment.length)
      : SOLANA_COMPUTE_UNIT_LIMITS.native;
    const computeBudget = { unitLimit: computeUnitLimit, unitPriceMicroLamports: computeUnitPriceMicroLamports };
    const unsignedTransaction = asset.kind === 'native'
      ? createSolanaSystemTransferTransaction({
          computeBudget,
          from: source.solanaAddress,
          lamports: amountForBuild,
          recentBlockhash: blockhash.blockhash,
          to: recipient,
        })
      : createSolanaSplTokenTransferTransaction({
          computeBudget,
          createDestinationAccount: destination.createTokenAccount,
          debits: payment,
          decimals: asset.token.decimals,
          destinationTokenAccount: destination.kind === 'token-account' ? destination.tokenAccount : undefined,
          from: source.solanaAddress,
          mint: asset.token.mint,
          recentBlockhash: blockhash.blockhash,
          toOwner: recipient,
          tokenProgramId: asset.token.tokenProgramId,
        });
    const { value: fee } = await transferClient.getFeeForMessage(
      getSolanaSerializedMessageBase64(unsignedTransaction),
      'confirmed'
    );
    if (fee === null) throw new Error('solana_fee_unavailable');
    return { computeUnitLimit, feeLamports: BigInt(fee), unsignedTransaction };
  }

  let { computeUnitLimit, feeLamports, unsignedTransaction } = await pricePayment(debits);
  const recipientExists = destination.kind === 'wallet' ? destination.recipientExists : true;
  let maxSendableBaseUnits: bigint;

  if (asset.kind === 'native') {
    const maxLamports = balanceLamports - feeLamports;

    maxSendableBaseUnits = maxLamports > 0n && (recipientExists || maxLamports >= rentLamports) ? maxLamports : 0n;
  } else {
    // Every plan has exactly one signature. Only the priority fee changes
    // when paying from a different number of accounts at the same price.
    const priorityFee = (limit: number) => (BigInt(limit) * BigInt(computeUnitPriceMicroLamports) + 999_999n) / 1_000_000n;
    const afterBaseFee = balanceLamports - accountCreationLamports - feeLamports + priorityFee(computeUnitLimit);
    maxSendableBaseUnits = 0n;
    let available = 0n;
    for (const [index, account] of (funds?.sources ?? []).entries()) {
      available += account.amount;
      const remaining = afterBaseFee - priorityFee(tokenComputeLimit(destination.createTokenAccount, index + 1));
      if (remaining === 0n || remaining >= rentLamports) maxSendableBaseUnits = available;
    }
    // The user may have enough SOL for some accounts but not all. Reprice
    // Max at the affordable count so the review describes the exact payment.
    if (funds && asset.amountBaseUnits === undefined && maxSendableBaseUnits > 0n && maxSendableBaseUnits < funds.maximum) {
      amountForBuild = maxSendableBaseUnits;
      debits = allocateTokenDebits(funds.sources, amountForBuild);
      ({ computeUnitLimit, feeLamports, unsignedTransaction } = await pricePayment(debits));
    }
  }

  const solCost = feeLamports + accountCreationLamports + (asset.kind === 'native' ? asset.amountBaseUnits ?? 0n : 0n);
  const remainingLamports = balanceLamports - solCost;
  if (asset.amountBaseUnits !== undefined || (funds && maxSendableBaseUnits > 0n)) {
    if (remainingLamports < 0n) fail(asset.kind === 'native' ? 'solana_insufficient_funds' : 'solana_insufficient_sol_for_fee');
    else if (remainingLamports > 0n && remainingLamports < rentLamports) fail('solana_sender_below_rent');
    if (asset.kind === 'native' && !recipientExists && asset.amountBaseUnits < rentLamports) {
      fail('solana_amount_below_rent');
    }
  }

  const tokenPlan = asset.kind === 'spl-token' && destination.kind !== 'wallet' && !failures.length && maxSendableBaseUnits > 0n ? {
    decimals: asset.token.decimals,
    destinationOwner: destination.kind === 'token-account' && recipientAccount
      ? normalizeSolanaAddress(parseTokenAccount(recipientAccount)?.owner ?? '', 'invalid_solana_recipient')
      : recipient,
    owner: source.solanaAddress,
    mint: asset.token.mint,
    program: asset.token.tokenProgramId,
    recipient,
    destination: destination.tokenAccount,
    debits: debits.map(({ address, amount }) => ({ address, amount: baseUnitsToDecimalString(amount, asset.token.decimals) })),
  } : undefined;

  return {
    accountCreationLamports,
    amountBaseUnits: amountForBuild,
    baseFeeLamports: SOLANA_BASE_FEE_LAMPORTS_PER_SIGNATURE,
    blockhash,
    computeUnitLimit,
    computeUnitPriceMicroLamports,
    decimals: asset.kind === 'native' ? SOLANA_DECIMALS : asset.token.decimals,
    destination,
    feeLamports,
    maxSendableBaseUnits,
    network,
    recipient,
    rpcUrl,
    source,
    token: asset.kind === 'spl-token' ? asset.token : undefined,
    tokenPlan,
    tokenSourceLimitReached: funds?.limited,
    transferKind: asset.kind,
    unavailableReason: failures[0],
    unsignedTransaction,
  };
}

/**
 * Rejects recipients that would lose funds: executable programs, accounts owned
 * by programs other than the System Program, off-curve addresses that are not
 * an existing System account, and token accounts or mints for a SOL transfer or
 * for another token.
 */
async function resolveSolanaDestination({
  asset,
  client,
  recipient,
  recipientAccount,
}: {
  asset: ReturnType<typeof resolveSolanaTransferAsset>;
  client: Pick<SolanaTransferClient, 'getAccountInfo'>;
  recipient: string;
  recipientAccount: SolanaParsedAccount | null;
}): Promise<SolanaTransferDestination> {
  if (recipientAccount?.executable) throw new SolanaTransferError('solana_recipient_program');

  if (recipientAccount && isTokenProgram(recipientAccount.owner)) {
    if (asset.kind !== 'spl-token') throw new SolanaTransferError('solana_recipient_token_account');

    const tokenAccount = parseTokenAccount(recipientAccount);

    if (
      !tokenAccount ||
      tokenAccount.mint !== asset.token.mint ||
      recipientAccount.owner !== asset.token.tokenProgramId ||
      !supportedTokenAccountLayout(recipientAccount, asset.token.decimals) ||
      tokenAccount.state !== 'initialized'
    ) {
      throw new SolanaTransferError('solana_recipient_token_account');
    }

    return { createTokenAccount: false, kind: 'token-account', tokenAccount: recipient };
  }

  if (recipientAccount && recipientAccount.owner !== SYSTEM_PROGRAM_ADDRESS) {
    throw new SolanaTransferError('solana_recipient_program');
  }

  // Off-curve addresses have no private key. Only an existing System account
  // (for example a funded multisig vault) is accepted as such a recipient.
  if (!recipientAccount && !isOnEd25519Curve(decodeSolanaPubkey(recipient, 'invalid_solana_recipient'))) {
    throw new SolanaTransferError('solana_recipient_off_curve');
  }

  if (asset.kind === 'native') return { createTokenAccount: false, kind: 'wallet', recipientExists: !!recipientAccount };

  const tokenAccountAddress = deriveAssociatedTokenAddress({
    mint: asset.token.mint,
    owner: recipient,
    tokenProgramId: asset.token.tokenProgramId,
  });
  const existing = await client.getAccountInfo(tokenAccountAddress);

  if (existing) {
    const tokenAccount = parseTokenAccount(existing);

    if (!tokenAccount || tokenAccount.mint !== asset.token.mint || tokenAccount.owner !== recipient ||
        existing.executable || existing.owner !== asset.token.tokenProgramId || !supportedTokenAccountLayout(existing, asset.token.decimals)) {
      throw new SolanaTransferError('solana_recipient_token_account');
    }
    if (tokenAccount.state !== 'initialized') throw new SolanaTransferError('solana_recipient_token_account_frozen');
  }

  return { createTokenAccount: !existing, kind: 'wallet-token-account', tokenAccount: tokenAccountAddress };
}

async function resolveComputeUnitPrice({
  client,
  quoted,
  writableAccounts,
}: {
  client: Pick<SolanaTransferClient, 'getRecentPrioritizationFees'>;
  quoted?: number;
  writableAccounts: string[];
}): Promise<number> {
  // The send never pays a higher priority fee than the user saw.
  if (quoted !== undefined) return clampComputeUnitPrice(quoted);

  try {
    const fees = (await client.getRecentPrioritizationFees([...new Set(writableAccounts)]))
      .map(({ prioritizationFee }) => prioritizationFee)
      .sort((left, right) => left - right);

    if (!fees.length) return SOLANA_DEFAULT_COMPUTE_UNIT_PRICE;

    return clampComputeUnitPrice(fees[Math.min(fees.length - 1, Math.floor(fees.length * SOLANA_PRIORITY_FEE_PERCENTILE))]);
  } catch {
    return SOLANA_DEFAULT_COMPUTE_UNIT_PRICE;
  }
}

function clampComputeUnitPrice(value: number): number {
  if (!Number.isFinite(value)) return SOLANA_DEFAULT_COMPUTE_UNIT_PRICE;

  return Math.min(SOLANA_MAX_COMPUTE_UNIT_PRICE, Math.max(SOLANA_MIN_COMPUTE_UNIT_PRICE, Math.ceil(value)));
}

function isTokenProgram(owner: string): boolean {
  return owner === SPL_TOKEN_PROGRAM_ADDRESS || owner === TOKEN_2022_PROGRAM_ADDRESS;
}

function tokenComputeLimit(createAccount: boolean, count: number): number {
  const first = createAccount ? SOLANA_COMPUTE_UNIT_LIMITS.splTokenWithAccountCreation : SOLANA_COMPUTE_UNIT_LIMITS.splToken;
  return first + (count - 1) * SOLANA_COMPUTE_UNIT_LIMITS.splToken;
}

function createSolanaSystemTransferTransaction({
  computeBudget,
  from,
  lamports,
  recentBlockhash,
  to,
}: SolanaSystemTransferPayload): Uint8Array {
  const instructionData = new Uint8Array(SOLANA_TRANSFER_DATA_LENGTH);

  writeU32Le(instructionData, 0, SOLANA_TRANSFER_INSTRUCTION);
  writeU64Le(instructionData, 4, lamports);

  return createLegacySolanaTransaction({
    feePayer: from,
    instructions: [
      ...createComputeBudgetInstructions(computeBudget),
      {
        accounts: [
          { address: from, isSigner: true, isWritable: true },
          { address: to, isSigner: false, isWritable: true },
        ],
        data: instructionData,
        programAddress: SYSTEM_PROGRAM_ADDRESS,
      },
    ],
    recentBlockhash,
  });
}

function createComputeBudgetInstructions(computeBudget?: SolanaComputeBudget): LegacyInstruction[] {
  if (!computeBudget) return [];

  const limitData = new Uint8Array(5);
  const priceData = new Uint8Array(9);

  writeU8(limitData, 0, SOLANA_SET_COMPUTE_UNIT_LIMIT_INSTRUCTION);
  writeU32Le(limitData, 1, computeBudget.unitLimit);
  writeU8(priceData, 0, SOLANA_SET_COMPUTE_UNIT_PRICE_INSTRUCTION);
  writeU64Le(priceData, 1, BigInt(computeBudget.unitPriceMicroLamports));

  return [
    { accounts: [], data: limitData, programAddress: COMPUTE_BUDGET_PROGRAM_ADDRESS },
    { accounts: [], data: priceData, programAddress: COMPUTE_BUDGET_PROGRAM_ADDRESS },
  ];
}

function createSolanaSplTokenTransferTransaction({
  computeBudget,
  createDestinationAccount = true,
  decimals,
  destinationTokenAccount,
  from,
  mint,
  recentBlockhash,
  toOwner,
  tokenProgramId,
  ...payload
}: SolanaSplTokenTransferPayload): Uint8Array {
  const destination = destinationTokenAccount ?? deriveAssociatedTokenAddress({ mint, owner: toOwner, tokenProgramId });
  const ataInstructionData = new Uint8Array([1]);
  const debits = 'debits' in payload ? payload.debits : [{ address: payload.sourceTokenAccount, amount: payload.amount }];

  assertSolanaTokenDecimals(decimals);
  const transfers = debits.map(({ address, amount }): LegacyInstruction => {
    const data = new Uint8Array(SOLANA_TOKEN_TRANSFER_CHECKED_DATA_LENGTH);
    writeU8(data, 0, SOLANA_TOKEN_TRANSFER_CHECKED_INSTRUCTION);
    writeU64Le(data, 1, amount);
    writeU8(data, 9, decimals);
    return {
      accounts: [
        { address, isSigner: false, isWritable: true },
        { address: mint, isSigner: false, isWritable: false },
        { address: destination, isSigner: false, isWritable: true },
        { address: from, isSigner: true, isWritable: false },
      ],
      data,
      programAddress: tokenProgramId,
    };
  });

  return createLegacySolanaTransaction({
    feePayer: from,
    instructions: [
      ...createComputeBudgetInstructions(computeBudget),
      ...(createDestinationAccount && !destinationTokenAccount
        ? [
            {
              accounts: [
                { address: from, isSigner: true, isWritable: true },
                { address: destination, isSigner: false, isWritable: true },
                { address: toOwner, isSigner: false, isWritable: false },
                { address: mint, isSigner: false, isWritable: false },
                { address: SYSTEM_PROGRAM_ADDRESS, isSigner: false, isWritable: false },
                { address: tokenProgramId, isSigner: false, isWritable: false },
              ],
              data: ataInstructionData,
              programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
            },
          ]
        : []),
      ...transfers,
    ],
    recentBlockhash,
  });
}

function resolveSolanaTransferSource(state: State, from: string): SolanaTransferSource {
  const account = state.keyringService.getAllAccounts().find(({ address, meta }) => {
    const { solanaAddress } = meta as FWKeyringMeta;

    return address === from || solanaAddress === from;
  });

  if (!account) throw new Error('solana_account_not_found');

  const meta = account.meta as FWKeyringMeta;
  const solanaAddress = normalizeSolanaAddress(meta.solanaAddress ?? account.address, 'invalid_solana_source_address');
  const { seed, passphrase } = exportUniversalWalletSecret(
    state.keyringService,
    { address: account.address, walletEcosystem: meta.walletEcosystem },
    'solana',
    meta
  );

  if (!seed) throw new Error('solana_mnemonic_unavailable');

  const derived = deriveSolanaAccount({ mnemonic: seed, passphrase });

  if (derived.address !== solanaAddress) throw new Error('invalid_solana_source_address');

  return {
    accountAddress: account.address,
    mnemonicOrSeed: seed,
    passphrase,
    solanaAddress,
    walletEcosystem: meta.walletEcosystem,
  };
}

function getSolanaRpcUrl(network: NetworkJson): string {
  return getSolanaRpcUrls(network)[0];
}

function solanaAmountToLamports(amount: string): bigint {
  if (amount.trim() !== amount) throw new Error('invalid_solana_amount');

  const match = /^(0|[1-9]\d*)(?:\.(\d{1,9}))?$/u.exec(amount);

  if (!match) throw new Error('invalid_solana_amount');

  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] ?? '').padEnd(SOLANA_DECIMALS, '0'));
  const lamports = whole * LAMPORTS_PER_SOL + fraction;

  if (lamports <= 0n || lamports > MAX_U64) throw new Error('invalid_solana_amount');

  return lamports;
}

function lamportsToSolString(lamports: bigint): string {
  if (lamports < 0n || lamports > MAX_U64) throw new Error('invalid_solana_amount');

  const whole = lamports / LAMPORTS_PER_SOL;
  const fraction = (lamports % LAMPORTS_PER_SOL).toString().padStart(SOLANA_DECIMALS, '0').replace(/0+$/u, '');

  return fraction ? `${whole.toString()}.${fraction}` : whole.toString();
}

function baseUnitsToDecimalString(value: bigint, decimals: number): string {
  if (value < 0n) throw new Error('invalid_solana_amount');
  if (decimals === 0) return value.toString();

  const multiplier = 10n ** BigInt(decimals);
  const fraction = (value % multiplier).toString().padStart(decimals, '0').replace(/0+$/u, '');

  return fraction ? `${(value / multiplier).toString()}.${fraction}` : (value / multiplier).toString();
}

function solanaTokenAmountToBaseUnits(amount: string, decimals: number): bigint {
  if (amount.trim() !== amount) throw new Error('invalid_solana_amount');

  assertSolanaTokenDecimals(decimals);

  const pattern =
    decimals === 0 ? /^(0|[1-9]\d*)$/u : new RegExp(`^(0|[1-9]\\d*)(?:\\.(\\d{1,${decimals}}))?$`, 'u');
  const match = pattern.exec(amount);

  if (!match) throw new Error('invalid_solana_amount');

  const whole = BigInt(match[1]);
  const multiplier = 10n ** BigInt(decimals);
  const fraction = BigInt((match[2] ?? '').padEnd(decimals, '0') || '0');
  const baseUnits = whole * multiplier + fraction;

  if (baseUnits <= 0n || baseUnits > MAX_U64) throw new Error('invalid_solana_amount');

  return baseUnits;
}

function normalizeSolanaAddress(address: string, errorCode = 'invalid_solana_address'): string {
  if (typeof address !== 'string' || address.trim() !== address) throw new Error(errorCode);

  decodeSolanaPubkey(address, errorCode);

  return address;
}

function resolveSolanaTransferAsset({
  amount,
  assetId,
  networkKey,
  quote = false,
  source,
  state,
}: {
  amount: string;
  assetId?: string;
  networkKey: NetworkName;
  quote?: boolean;
  source: SolanaTransferSource;
  state: State;
}):
  | { amountBaseUnits?: bigint; kind: 'native' }
  | { amountBaseUnits?: bigint; kind: 'spl-token'; token: SolanaTokenTransferMetadata } {
  // A quote may be asked for before the user has typed an amount.
  const hasAmount = !quote || !/^\s*0*(?:\.0*)?\s*$/u.test(amount ?? '');

  if (isNativeSolanaAsset(assetId)) {
    return { amountBaseUnits: hasAmount ? solanaAmountToLamports(amount) : undefined, kind: 'native' };
  }

  const token = resolveStandardSplTokenTransferMetadata(state, source.accountAddress, networkKey, assetId!);

  return {
    amountBaseUnits: hasAmount ? solanaTokenAmountToBaseUnits(amount, token.decimals) : undefined,
    kind: 'spl-token',
    token,
  };
}

function isNativeSolanaAsset(assetId: string | undefined): boolean {
  return !assetId || assetId.toUpperCase() === 'SOL';
}

function resolveStandardSplTokenTransferMetadata(
  state: State,
  accountAddress: string,
  networkKey: NetworkName,
  assetId: string
): SolanaTokenTransferMetadata {
  const balance = findSolanaTokenBalanceItem(state, accountAddress, networkKey, assetId);

  if (!balance) throw new Error('unsupported_solana_asset');
  const classic = balance.solanaTokenProgram === 'spl-token' && balance.solanaTokenProgramId === SPL_TOKEN_PROGRAM_ADDRESS;
  const token2022 = balance.solanaTokenProgram === 'token-2022' && balance.solanaTokenProgramId === TOKEN_2022_PROGRAM_ADDRESS;
  if (!classic && !token2022) throw new Error('unsupported_solana_asset');
  if ((balance.solanaTokenExtensions ?? []).length > 0) throw new Error('unsupported_solana_asset');
  if (balance.solanaTokenTransferFeeConfig != null || balance.solanaTokenTransferHook != null) {
    throw new Error('unsupported_solana_asset');
  }
  if (balance.solanaTokenState && !isSameString(balance.solanaTokenState, 'initialized') &&
      !(balance.solanaTokenState === 'frozen' && (balance.solanaTokenAccountAddresses?.length ?? 0) > 1)) {
    throw new Error('unsupported_solana_asset');
  }

  assertSolanaTokenDecimals(balance.precision);

  const mint = normalizeSolanaAddress(balance.solanaTokenMint ?? balance.id, 'unsupported_solana_asset');

  if (mint !== assetId) throw new Error('unsupported_solana_asset');

  const sourceTokenAccount = normalizeSolanaAddress(balance.solanaTokenAccountAddress ?? '', 'unsupported_solana_asset');
  const addresses = balance.solanaTokenAccountAddresses ?? [sourceTokenAccount];
  if (!Array.isArray(addresses) || !addresses.includes(sourceTokenAccount) || new Set(addresses).size !== addresses.length) {
    throw new Error('unsupported_solana_asset');
  }
  const sourceTokenAccounts = addresses.map(address => normalizeSolanaAddress(address, 'unsupported_solana_asset'));
  return {
    decimals: balance.precision,
    mint,
    sourceTokenAccount,
    sourceTokenAccounts,
    tokenProgramId: normalizeSolanaAddress(balance.solanaTokenProgramId ?? '', 'unsupported_solana_asset'),
  };
}

function findSolanaTokenBalanceItem(
  state: State,
  accountAddress: string,
  networkKey: NetworkName,
  assetId: string
): BalanceItem | undefined {
  try {
    const tokenGroup = state.balanceService.getTokenBalance(accountAddress, assetId, 'solana');

    // The requested mint's own row: the group can hold another token's row on this network.
    return tokenGroup?.balances?.find(({ id, name }) => id === assetId && isSameString(name, networkKey));
  } catch {
    return undefined;
  }
}

function assertSolanaTokenDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new Error('unsupported_solana_asset');
}

function createLegacySolanaTransaction({ feePayer, instructions, recentBlockhash }: LegacyTransactionPayload): Uint8Array {
  const accountMetas = compileLegacyAccountMetas(feePayer, instructions);
  const blockhash = decodeSolanaPubkey(recentBlockhash, 'invalid_solana_blockhash');
  const accountIndex = new Map(accountMetas.map(({ address }, index) => [address, index]));
  const requiredSignatures = accountMetas.filter(({ isSigner }) => isSigner).length;
  const readonlySignedAccounts = accountMetas.filter(({ isSigner, isWritable }) => isSigner && !isWritable).length;
  const readonlyUnsignedAccounts = accountMetas.filter(({ isSigner, isWritable }) => !isSigner && !isWritable).length;
  const compiledInstructions = instructions.map((instruction) => {
    const programIndex = accountIndex.get(instruction.programAddress);

    if (programIndex === undefined) throw new Error('invalid_solana_instruction_program');

    const accountIndexes = instruction.accounts.map(({ address }) => {
      const index = accountIndex.get(address);

      if (index === undefined) throw new Error('invalid_solana_instruction_account');

      return index;
    });

    return concatBytes(
      new Uint8Array([programIndex]),
      encodeCompactU16(accountIndexes.length),
      new Uint8Array(accountIndexes),
      encodeCompactU16(instruction.data.length),
      instruction.data
    );
  });

  const message = concatBytes(
    new Uint8Array([requiredSignatures, readonlySignedAccounts, readonlyUnsignedAccounts]),
    encodeCompactU16(accountMetas.length),
    ...accountMetas.map(({ bytes }) => bytes),
    blockhash,
    encodeCompactU16(compiledInstructions.length),
    ...compiledInstructions
  );

  return concatBytes(encodeCompactU16(requiredSignatures), new Uint8Array(SOLANA_SIGNATURE_BYTES * requiredSignatures), message);
}

function compileLegacyAccountMetas(feePayer: string, instructions: LegacyInstruction[]): LegacyAccountMeta[] {
  const accounts = new Map<string, LegacyAccountMeta>();
  let order = 0;

  const addAccount = ({ address, isSigner, isWritable }: LegacyInstructionAccountMeta): void => {
    const bytes = decodeSolanaPubkey(address, 'invalid_solana_address');
    const existing = accounts.get(address);

    if (existing) {
      existing.isSigner ||= isSigner;
      existing.isWritable ||= isWritable;

      return;
    }

    accounts.set(address, { address, bytes, isSigner, isWritable, order });
    order += 1;
  };

  addAccount({ address: feePayer, isSigner: true, isWritable: true });

  instructions.forEach((instruction) => {
    instruction.accounts.forEach(addAccount);
    addAccount({ address: instruction.programAddress, isSigner: false, isWritable: false });
  });

  return [...accounts.values()].sort((a, b) => accountMetaSortGroup(a) - accountMetaSortGroup(b) || a.order - b.order);
}

function accountMetaSortGroup({ isSigner, isWritable }: LegacyInstructionAccountMeta): number {
  if (isSigner && isWritable) return 0;
  if (isSigner) return 1;
  if (isWritable) return 2;

  return 3;
}

function createSolanaTransferClient(network: NetworkJson | undefined): SolanaRpcClient {
  if (!network) throw new Error('unsupported_solana_network');

  return createClusterBoundSolanaRpcClient({
    network: getSolanaNetworkKind(network),
    rpcUrls: getSolanaRpcUrls(network),
  });
}

function encodeCompactU16(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new Error('invalid_solana_compact_u16');

  const result: number[] = [];
  let remaining = value;

  do {
    let byte = remaining & 0x7f;

    remaining >>= 7;
    if (remaining > 0) byte |= 0x80;
    result.push(byte);
  } while (remaining > 0);

  return new Uint8Array(result);
}

function writeU32Le(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >> 8) & 0xff;
  target[offset + 2] = (value >> 16) & 0xff;
  target[offset + 3] = (value >> 24) & 0xff;
}

function writeU8(target: Uint8Array, offset: number, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) throw new Error('invalid_solana_u8');

  target[offset] = value;
}

function writeU64Le(target: Uint8Array, offset: number, value: bigint): void {
  if (value < 0n || value > MAX_U64) throw new Error('invalid_solana_amount');

  let remaining = value;

  for (let index = 0; index < 8; index += 1) {
    target[offset + index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
}

export {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  SOLANA_COMPUTE_UNIT_LIMITS,
  SPL_TOKEN_PROGRAM_ADDRESS,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  createSolanaSplTokenTransferTransaction,
  createSolanaSystemTransferTransaction,
  createSolanaTransferClient,
  deriveAssociatedTokenAddress,
  estimateSolanaTransferFee,
  getSolanaNetworkKind,
  getSolanaRpcUrl,
  getSolanaRpcUrls,
  isOnEd25519Curve,
  isSolanaTransferNetwork,
  lamportsToSolString,
  makeSolanaTransfer,
  normalizeSolanaAddress,
  prepareSolanaTransferForTest,
  quoteSolanaTransfer,
  resolveSolanaTransferSource,
  solanaAmountToLamports,
  solanaTokenAmountToBaseUnits,
  SolanaTransactionStatusUnknownError,
  type PreparedSolanaTransfer,
  type SolanaSendOptions,
  type SolanaTransferClient,
  type SolanaTransferParams,
  type SolanaTransferSource,
};
