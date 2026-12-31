import { captureWalletResetGuard, WalletResetContextChanged } from '@extension-base/api/walletResetGuard';
import { withLocalTransferLock } from '@extension-base/api/localTransferLock';
import { type ReportTransfer } from '@extension-base/api/previousSend';
import { forgetOnceShown, type Shown } from '@extension-base/utils/onceShown';
import {
  EVM_PREVIOUS_SEND_PENDING,
  EVM_PREVIOUS_SEND_UNVERIFIED,
  EvmPreviousSendError,
  type EvmInDoubtCall,
  type EvmInDoubtClient,
  type EvmInDoubtResolution,
  type EvmInDoubtSend,
  type EvmInDoubtSendStore,
  getDefaultEvmInDoubtSendStore,
  openEvmInDoubtSend,
  resolveEvmInDoubtSend,
} from '@extension-base/api/evm/inDoubtSends';
import { carriedNodeError } from '@extension-base/api/evm/nodeErrorAnswer';
import { type TransactionRequest, Interface, Transaction, VoidSigner, Wallet, WebSocketProvider, ZeroAddress, getAddress, getNumber, hexlify, isError, parseEther, parseUnits } from 'ethers';
import { type BasicTxError, type BasicTxResponse, type EvmProvider, TransferErrorCode } from '@extension-base/background/types/types';
import { state } from '@extension-base/background/handlers';
import { type BalanceItem } from '@extension-base/api/evm/types';
import type State from '@extension-base/background/handlers/State';
import { withTimeout } from '@/util/endpointFailover';
import { publicEvmTransferError } from '@/helpers/transferErrors';

export type HandleBasicTx = ReportTransfer;

interface TransferParams {
  balance: BalanceItem;
  networkKey: string;
  from: string;
  to: string;
  amount: string;
}

interface TransactionObject {
  tx: TransactionRequest;
  fee: bigint;
}

interface MakeTransferParams extends TransferParams {
  acquireKey: () => string;
  /**
   * The network fee the Send screen showed, in the native coin. It is a ceiling, as for Bitcoin, Solana and Iroha:
   * fee data the node returns at send time cannot raise what the transfer may cost.
   */
  approvedMaxFee: string;
  finalGuard?: () => void;
  callback?: ReportTransfer;
}

export interface HandleTransferProps extends MakeTransferParams {
  tx: TransactionRequest;
}

/** The most this transaction can pay in network fees: its gas limit at the highest gas price it allows. */
export function maximumEvmNetworkFee({ gasLimit, gasPrice, maxFeePerGas }: Pick<Transaction, 'gasLimit' | 'gasPrice' | 'maxFeePerGas'>): bigint {
  const price = maxFeePerGas ?? gasPrice;

  if (price === null || price === undefined || gasLimit <= 0n) throw new Error('transfer_fee_unavailable');

  return gasLimit * price;
}

// How long a send waits for the node's answer. Without one the transaction is looked for EVM_SEND_LOOKUPS times,
// EVM_SEND_LOOKUP_INTERVAL_MS apart: about ten seconds.
const EVM_SEND_TIMEOUT_MS = 30_000;
const EVM_SEND_LOOKUPS = 4;
const EVM_SEND_LOOKUP_INTERVAL_MS = 2_500;

// Race only the reads before signing. Timing out the entire send would let a late reply resume and broadcast it.
const prepareWithin = <T>(read: Promise<T>) =>
  withTimeout(read, EVM_SEND_TIMEOUT_MS, () => new Error('evm_prepare_timeout'));

// The node has the transaction already, or its nonce is used, maybe by this very transaction. Geth and Erigon say
// "already known" and "nonce too low", Besu "Known transaction", Nethermind "AlreadyKnown" and "OldNonce".
const KNOWN_TRANSACTION_ANSWER =
  /already ?known|(?<!un)known ?transaction|already ?imported|already ?exists|nonce ?(?:is ?)?too ?low|old ?nonce|nonce ?(?:has ?)?already ?(?:been ?)?used/iu;
// A gateway can wrap its own HTTP or connection failure in a JSON-RPC error after the node took the transaction.
const BUSY_ANSWER = /rate ?limit|rate exceeded|too many requests?|request limit|capacity|timeout|timed out|internal error/iu;
const TRANSPORT_ANSWER = /bad gateway|service unavailable|connection (?:reset|closed|lost)|disconnect|unexpected EOF|ECONNRESET/iu;
const BUSY_ANSWER_CODES: ReadonlySet<unknown> = new Set([408, 429, 500, 502, 503, 504, -32005, -32603]);
// ethers raises these for a node's JSON-RPC error answer, and keeps the answer's error object on them.
const NODE_ANSWER_ERROR_CODES: ReadonlySet<unknown> = new Set([
  'INSUFFICIENT_FUNDS',
  'NONCE_EXPIRED',
  'REPLACEMENT_UNDERPRICED',
  'UNSUPPORTED_OPERATION',
  'UNKNOWN_ERROR',
]);

/** The error object the node answered with. A request that got no answer (network, HTTP status, timeout) has none. */
function nodeErrorAnswer(error: unknown): { code?: unknown; message: string } | undefined {
  return NODE_ANSWER_ERROR_CODES.has((error as { code?: unknown } | null | undefined)?.code) ? carriedNodeError(error) : undefined;
}

/** Whether the node answered that it does not take the transaction. Any other failure may come after it did. */
function isNodeRefusal(error: unknown): boolean {
  try {
    const answer = nodeErrorAnswer(error);

    if (!answer || isError(error, 'NONCE_EXPIRED') || BUSY_ANSWER_CODES.has(answer.code)) return false;

    return !KNOWN_TRANSACTION_ANSWER.test(answer.message) && !BUSY_ANSWER.test(answer.message) && !TRANSPORT_ANSWER.test(answer.message);
  } catch {
    // An unreadable response is not evidence that the node refused the transaction.
    return false;
  }
}

/** Whether the network has the transaction. The provider is asked for anew each time: the one that sent may be destroyed. */
async function findSentTransaction(
  currentApi: () => EvmProvider | undefined,
  hash: string,
  lookups = EVM_SEND_LOOKUPS
): Promise<boolean> {
  for (let lookup = 1; ; lookup++) {
    // Lookups start EVM_SEND_LOOKUP_INTERVAL_MS apart, however long each one takes.
    const next = lookup < lookups && new Promise((resolve) => setTimeout(resolve, EVM_SEND_LOOKUP_INTERVAL_MS));

    try {
      const api = currentApi();
      const found: unknown = api
        ? await withTimeout(
            api.send('eth_getTransactionByHash', [hash]),
            EVM_SEND_LOOKUP_INTERVAL_MS,
            () => new Error('evm_lookup_timeout')
          )
        : null;

      if (found && typeof found === 'object' && String((found as { hash?: unknown }).hash).toLowerCase() === hash) {
        return true;
      }
    } catch {
      // Continue the bounded lookup without logging the provider response.
    }

    if (!next) return false;

    await next;
  }
}

/**
 * Sends a signed transaction with eth_sendRawTransaction alone and says whether the node answered with its hash; throws
 * only when the node refused it. ethers' broadcastTransaction also waited for the block number and chain ID, so a
 * failure of either, or a provider replaced meanwhile, reported a send the node had taken as failed, and sending again
 * paid twice.
 */
async function submitEvmTransaction(api: EvmProvider, serialized: string, hash: string): Promise<boolean> {
  try {
    const answer: unknown = await withTimeout(
      api.send('eth_sendRawTransaction', [serialized]),
      EVM_SEND_TIMEOUT_MS,
      () => new Error('evm_send_timeout')
    );

    if (typeof answer === 'string' && answer.toLowerCase() === hash) return true;
  } catch (error) {
    if (isNodeRefusal(error)) throw error;
  }

  return false;
}

/**
 * Throws the node's refusal unless the node has the transaction all the same. A refusal over HTTP can answer a second
 * copy that the browser sent (see isRequestRefusal). Nethermind checks the balance before the nonce, so it calls the
 * funds insufficient when the first copy was included and spent them. One lookup is only for the better answer: the
 * record of a refused transaction stays (see `inDoubtSends.ts`).
 */
async function requireRefused(api: EvmProvider, currentApi: () => EvmProvider | undefined, hash: string, refusal: unknown): Promise<void> {
  if (api instanceof WebSocketProvider || !(await findSentTransaction(currentApi, hash, 1))) throw refusal;
}

/** Sends a signed transaction and says whether the network has it; throws only when the node refused it. */
async function sendEvmTransaction(api: EvmProvider, networkKey: string, serialized: string, hash: string): Promise<boolean> {
  const currentApi = () => state.getEvmApi(networkKey)?.api;

  try {
    return (await submitEvmTransaction(api, serialized, hash)) || (await findSentTransaction(currentApi, hash));
  } catch (refusal) {
    await requireRefused(api, currentApi, hash, refusal);

    return true;
  }
}

/**
 * Sends a transaction signed and recorded elsewhere and returns its hash. Only the node's refusal throws: after any other
 * failure the network may have the transaction.
 */
export async function sendSignedEvmTransaction(api: EvmProvider, signed: string): Promise<string> {
  const hash = Transaction.from(signed).hash!;

  try {
    await submitEvmTransaction(api, signed, hash);
  } catch (refusal) {
    await requireRefused(api, () => api, hash, refusal);
  }

  return hash;
}

interface ReviewedCall {
  owner: string;
  chainId: bigint;
  to: string;
  value: bigint;
  data: string;
  gasLimit?: bigint;
  nonce?: number;
}

// These local sends never request blob fees, delegation or an access list.
// The NFT sender leaves the gas limit unset and supplies a reviewed fee cap.
function matchesEvmCall(expected: ReviewedCall, signer: string, transaction: Transaction): boolean {
  return expected.chainId > 0n && signer === expected.owner &&
    transaction.chainId === expected.chainId && transaction.to === expected.to &&
    transaction.value === expected.value && transaction.data === expected.data &&
    transaction.gasLimit > 0n && (expected.gasLimit === undefined || transaction.gasLimit === expected.gasLimit) &&
    (expected.nonce === undefined || transaction.nonce === expected.nonce) &&
    (transaction.type === 0 || transaction.type === 1 || transaction.type === 2) &&
    (transaction.accessList?.length ?? 0) === 0 && transaction.authorizationList == null && transaction.signature == null;
}

// Native, token and NFT sends all check the transaction that will actually be signed.
// No await or provider access while a private signing object is in scope.
function signCheckedCall(owner: string, digest: string, acquireKey: () => string, finalGuard?: () => void) {
  const wallet = new Wallet(acquireKey());
  if (wallet.address !== owner) throw new Error('Transaction from address mismatch');
  finalGuard?.();
  return wallet.signingKey.sign(digest);
}

/** What the node says about an earlier send, for `resolveEvmInDoubtSend`. Each read is bounded. */
function inDoubtClient(api: EvmProvider, owner: string): EvmInDoubtClient {
  const nonceAt = async (block: 'latest' | 'pending') => {
    const answer: unknown = await prepareWithin(api.send('eth_getTransactionCount', [owner, block]));

    if (typeof answer !== 'string' || !/^0x[0-9a-f]{1,13}$/iu.test(answer)) throw new Error('evm_nonce_unavailable');
    return Number(answer);
  };

  return {
    latestNonce: () => nonceAt('latest'),
    pendingNonce: () => nonceAt('pending'),
    receiptStatus: async (hash) => {
      const receipt: unknown = await prepareWithin(api.send('eth_getTransactionReceipt', [hash]));

      if (receipt === null) return null;
      if (typeof receipt !== 'object' || String((receipt as { transactionHash?: unknown }).transactionHash).toLowerCase() !== hash)
        throw new Error('evm_receipt_unavailable');
      const { status } = receipt as { status?: unknown };
      if (status === '0x1') return 1;
      if (status === '0x0') return 0;
      throw new Error('evm_receipt_unavailable');
    },
  };
}

/** The outcome of an accepted transaction, as its caller reads it: included and succeeded, included and failed, or not known. */
export type EvmSendConfirmation = 'success' | 'failed' | 'unknown';

export interface EvmSendResult {
  /** The network has the transaction, or an earlier send of the same call is included. */
  accepted: boolean;
  transactionHash: string;
  /** An earlier send of the same call was included and succeeded: nothing was signed now. */
  landed?: true;
  /** The answer of `confirm`, when it was given and the transaction accepted. */
  confirmation?: EvmSendConfirmation;
}

/**
 * What the Send screen is told when an earlier send of the account on the chain stopped this one before signing. The
 * outcome is unknown, with the earlier hash, for the same transfer, as that send may be this one, and for an earlier
 * send that nothing on the network explains any more: the user looks that hash up before sending again.
 */
export function evmPreviousSendResponse(
  error: EvmPreviousSendError,
  code?: TransferErrorCode
): BasicTxResponse & { status: false; errors: BasicTxError[] } {
  const errors: BasicTxError[] = [code === undefined ? { message: error.code } : { code, message: error.code }];

  if ((error.code === EVM_PREVIOUS_SEND_PENDING && error.sameCall) || error.code === EVM_PREVIOUS_SEND_UNVERIFIED)
    return { status: false, outcome: 'unknown', transactionHash: error.transactionHash, errors };
  return error.code === EVM_PREVIOUS_SEND_PENDING
    ? { status: false, errors }
    : { status: false, transactionHash: error.transactionHash, errors };
}

type Resolved = Extract<EvmInDoubtResolution, { kind: 'none' | 'pinned' }>;

/**
 * Sends a signed transaction of `call`, after what `resolveEvmInDoubtSend` found. It is recorded before it leaves the
 * wallet, so that a worker stopped meanwhile still remembers it; with unchanged fees the retry of a pinned send is the
 * earlier transaction itself, whose record must stay. Throws only when `beforeSend` does or the node refused it and no
 * earlier transaction with its nonce is in doubt. `forget` drops the record of every transaction with its nonce.
 */
async function recordAndSend(
  { api, networkKey, call, inDoubt }: { api: EvmProvider; networkKey: string; call: EvmInDoubtCall; inDoubt: EvmInDoubtSendStore },
  previous: Resolved,
  transaction: Transaction,
  beforeSend: () => void
): Promise<{ accepted: boolean; transactionHash: string; forget: () => Promise<void> }> {
  const transactionHash = transaction.hash!;
  const earlier = previous.kind === 'pinned' ? previous.hashes : [];
  const isNew = !earlier.includes(transactionHash);
  const inDoubtBefore = previous.kind === 'pinned' && !previous.refused;
  const forget = (hashes: string[]) => inDoubt.remove(call.owner, call.chainId, hashes).catch(() => undefined);
  const refuse = () => inDoubt.refuse(call.owner, call.chainId, transactionHash).catch(() => undefined);
  const forgetAll = () => forget([transactionHash, ...earlier]);

  await inDoubt.add(call, transaction.nonce, transactionHash, Date.now());
  try {
    beforeSend();
  } catch (error) {
    if (isNew) await forget([transactionHash]);
    else if (!inDoubtBefore) await refuse();
    throw error;
  }

  try {
    return { accepted: await sendEvmTransaction(api, networkKey, transaction.serialized, transactionHash), transactionHash, forget: forgetAll };
  } catch (error) {
    // The node refused this transaction. An earlier one with its nonce may still be included, and so may this one.
    if (isNew || !inDoubtBefore) await refuse();
    if (previous.kind === 'pinned' && !previous.refused) return { accepted: false, transactionHash: previous.hash, forget: forgetAll };
    throw error;
  }
}

/** One send of the account on the chain at a time in this worker; the record orders sends across restarts. */
const withEvmAccount = <T>({ owner, chainId }: Pick<EvmInDoubtCall, 'owner' | 'chainId'>, send: () => Promise<T>): Promise<T> =>
  withLocalTransferLock(JSON.stringify(['evm', owner, chainId]), EVM_PREVIOUS_SEND_PENDING, send);

/**
 * Signs and sends the reviewed call. A send whose outcome stays unknown is remembered (`inDoubtSends.ts`). Until it is
 * resolved, the account sends nothing else on the chain, and the same call is signed again only with its nonce, so the
 * network includes at most one of them. `confirm` waits for an accepted transaction's receipt; without it, an accepted
 * transaction counts as settled. `report` tells the page of an accepted transaction, or of an earlier send that is settled:
 * until the page has shown it the record stays, and the account's next send says it.
 */
export async function signAndSendEvmTransaction({
  api: web3Api,
  networkKey,
  acquireKey,
  tx,
  finalGuard,
  approvedMaxFee,
  confirm,
  report,
  inDoubt = getDefaultEvmInDoubtSendStore(),
}: Pick<HandleTransferProps, 'networkKey' | 'acquireKey' | 'tx' | 'finalGuard' | 'approvedMaxFee'> & {
  api?: EvmProvider;
  confirm?: (hash: string) => Promise<EvmSendConfirmation>;
  report?: ReportTransfer;
  inDoubt?: EvmInDoubtSendStore;
}): Promise<EvmSendResult> {
  finalGuard?.();
  if (!web3Api) throw new Error(`Unknown network ${networkKey}`);
  if (typeof approvedMaxFee !== 'string') throw new Error('transfer_fee_approval_required');
  const cap = parseEther(approvedMaxFee);
  if (cap < 0n) throw new Error('transfer_fee_approval_required');
  if (typeof tx.from !== 'string' || typeof tx.to !== 'string' || typeof tx.chainId !== 'bigint')
    throw new Error('transfer_failed');
  // Take only primitive values before handing the draft to asynchronous SDK code.
  const expected: ReviewedCall = {
    owner: getAddress(tx.from),
    chainId: tx.chainId,
    to: getAddress(tx.to),
    value: BigInt(tx.value ?? 0n),
    data: (tx.data ?? '0x').toLowerCase(),
    gasLimit: tx.gasLimit == null ? undefined : BigInt(tx.gasLimit),
  };
  const call: EvmInDoubtCall = {
    owner: expected.owner,
    chainId: expected.chainId.toString(),
    call: { to: expected.to, value: expected.value.toString(), data: expected.data },
  };

  return withEvmAccount(call, async (): Promise<EvmSendResult> => {
    const previous = await resolveEvmInDoubtSend(inDoubt, call, inDoubtClient(web3Api, expected.owner), (answer) =>
      report?.(typeof answer === 'string' ? { status: true, transactionHash: answer }
        : evmPreviousSendResponse(answer, TransferErrorCode.TRANSFER_ERROR)));
    if (previous.kind === 'landed') return { accepted: true, transactionHash: previous.hash, landed: true };
    if (previous.kind === 'pinned') expected.nonce = previous.nonce;
    // Population only requires the public address. Even a late provider
    // response after a timeout has no handle to unlock or export a key.
    const signer = new VoidSigner(expected.owner, web3Api);
    const populated = await prepareWithin(signer.populateTransaction(
      expected.nonce === undefined ? tx : { ...tx, nonce: expected.nonce }
    ));
    const { from, ...unsigned } = populated;
    if (from != null && getAddress(from) !== signer.address) throw new Error('Transaction from address mismatch');
    const transaction = Transaction.from(unsigned);
    if (maximumEvmNetworkFee(transaction) > cap) throw new Error('transfer_fee_changed');
    if (!matchesEvmCall(expected, signer.address, transaction)) throw new Error('transfer_failed');
    const digest = transaction.unsignedHash;
    finalGuard?.();
    transaction.signature = signCheckedCall(expected.owner, digest, acquireKey, finalGuard);
    finalGuard?.();

    const { accepted, transactionHash, forget } =
      await recordAndSend({ api: web3Api, networkKey, call, inDoubt }, previous, transaction, () => finalGuard?.());
    if (!accepted) return { accepted, transactionHash };

    // Either transaction of a pinned nonce has the same effect, and only one can be included.
    const confirmation = confirm ? await confirm(transactionHash).catch((): EvmSendConfirmation => 'unknown') : undefined;
    const shown = report?.({ status: true });
    if (confirmation !== 'unknown') await forgetOnceShown(shown, forget);
    return confirmation ? { accepted, transactionHash, confirmation } : { accepted, transactionHash };
  });
}

/**
 * Signs and sends a transaction that a website asked for, and returns the hash the website follows. The account keeps
 * one record on the chain for these and for the wallet's own sends: an earlier one that may still be included, or that
 * went through without the user knowing, stops this one before it is signed, with an `EvmPreviousSendError`. `report`
 * names who tells the user: of an earlier send, the approval window; of this one, the website, once it has the answer.
 * `beforeSend` runs right before the transaction leaves: what is thrown after it is the node's refusal.
 */
export async function signAndSendSiteEvmTransaction({
  api,
  networkKey,
  owner,
  tx,
  acquireKey,
  assertCurrent,
  beforeSend,
  report,
  inDoubt = getDefaultEvmInDoubtSendStore(),
}: {
  api: EvmProvider;
  networkKey: string;
  owner: string;
  /** The website's transaction (`evmTransaction`), with the chain ID of the reviewed network. */
  tx: TransactionRequest & { chainId: bigint };
  acquireKey: () => string;
  assertCurrent: () => void;
  beforeSend: () => void;
  report: (previous?: EvmPreviousSendError) => Shown;
  inDoubt?: EvmInDoubtSendStore;
}): Promise<string> {
  const call: EvmInDoubtCall = {
    owner: getAddress(owner),
    chainId: tx.chainId.toString(),
    call: {
      // A contract creation has no recipient; no call goes to the zero address by accident.
      to: tx.to == null ? ZeroAddress : getAddress(tx.to as string),
      value: BigInt(tx.value ?? 0n).toString(),
      data: hexlify(tx.data ?? '0x'),
    },
  };
  const requested = tx.nonce == null ? undefined : getNumber(tx.nonce);

  return withEvmAccount(call, async () => {
    const client = inDoubtClient(api, call.owner);
    const previous = await resolveEvmInDoubtSend(inDoubt, call, client, (answer) => report(answer as EvmPreviousSendError), false);
    assertCurrent();
    if (previous.kind === 'landed') throw new Error('transfer_failed');
    // With the website's own nonce, both could be included.
    if (previous.kind === 'pinned' && requested !== undefined && requested !== previous.nonce)
      throw new EvmPreviousSendError(EVM_PREVIOUS_SEND_PENDING, previous.hash, false);
    // The network would never include it, and its record would later say that it may have gone through.
    if (requested !== undefined && requested < await client.latestNonce()) throw new Error('nonce too low');

    // Complete every nonce, gas and fee read without a private key: a revoked grant or a replaced provider cannot be
    // carried through population.
    const populated = await prepareWithin(new VoidSigner(call.owner, api).populateTransaction(
      previous.kind === 'pinned' ? { ...tx, nonce: previous.nonce } : tx));
    assertCurrent();
    const signer = new Wallet(acquireKey());
    if (signer.address !== call.owner) throw new Error('Exported key does not match the reviewed account');
    const transaction = Transaction.from(await signer.signTransaction(populated));
    if (previous.kind === 'pinned' && transaction.nonce !== previous.nonce) throw new Error('transfer_failed');
    assertCurrent();

    const { accepted, transactionHash, forget } = await recordAndSend({ api, networkKey, call, inDoubt }, previous, transaction, beforeSend);
    // The website follows one hash. When another transaction has the same nonce, that one may be included instead, so
    // the record stays: the next send says which.
    if (accepted && (previous.kind === 'none' || previous.hashes.every((hash) => hash === transactionHash)))
      await forgetOnceShown(report(), forget);

    return transactionHash;
  });
}

/** The least gas a cancel gets: a plain transfer of nothing to the sender on a chain that prices only execution. */
export const EVM_CANCEL_GAS_LIMIT = 21_000n;

/**
 * A cancel's gas. A rollup such as Arbitrum counts its L1 data in gas, so a transfer there needs more than 21000 and a
 * node refuses one with 21000. The node's estimate for the self-send is taken, 20% above it, rounded up, when it is
 * more than 21000; unused gas is not paid for, and the approved fee still bounds the most the cancel can pay.
 */
async function evmCancelGasLimit(api: EvmProvider, owner: string): Promise<bigint> {
  const estimate = await prepareWithin(api.estimateGas({ from: owner, to: owner, value: 0n, data: '0x' }));

  return estimate > EVM_CANCEL_GAS_LIMIT ? (estimate * 12n + 9n) / 10n : EVM_CANCEL_GAS_LIMIT;
}

/** At least 10% above a price, rounded up: what nodes take as a replacement at the same nonce. */
export const bumpedEvmFee = (price: bigint): bigint => (price * 110n + 99n) / 100n;

const RPC_QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/iu;

/**
 * The highest fee cap and priority fee of the record's transactions that the node still knows, or undefined when it
 * knows none of them. A legacy transaction's gas price counts as both. A failed lookup, or a transaction the node
 * describes without its fees, throws: a cancel priced below one of them would be refused.
 */
async function knownEvmFees(api: EvmProvider, hashes: string[]): Promise<{ maxFee: bigint; tip: bigint } | undefined> {
  let known: { maxFee: bigint; tip: bigint } | undefined;

  for (const hash of hashes) {
    const answer: unknown = await prepareWithin(api.send('eth_getTransactionByHash', [hash]));

    if (answer === null) continue;
    if (typeof answer !== 'object' || String((answer as { hash?: unknown }).hash).toLowerCase() !== hash)
      throw new Error('evm_lookup_unavailable');
    const quantity = (value: unknown) => typeof value === 'string' && RPC_QUANTITY.test(value) ? BigInt(value) : undefined;
    const { gasPrice, maxFeePerGas, maxPriorityFeePerGas } = answer as Record<string, unknown>;
    const maxFee = quantity(maxFeePerGas) ?? quantity(gasPrice);
    const tip = quantity(maxPriorityFeePerGas) ?? quantity(gasPrice);

    if (maxFee === undefined || tip === undefined) throw new Error('evm_lookup_unavailable');
    known = { maxFee: known && known.maxFee > maxFee ? known.maxFee : maxFee, tip: known && known.tip > tip ? known.tip : tip };
  }

  return known;
}

const atLeast = (value: bigint, floor: bigint | undefined) => floor !== undefined && floor > value ? floor : value;

interface EvmCancelParams {
  api?: EvmProvider;
  networkKey: string;
  /** The account, checksummed or not. */
  owner: string;
  chainId: bigint;
  finalGuard?: () => void;
  inDoubt?: EvmInDoubtSendStore;
  /** Whether the page that asked has shown the outcome: until then the record of a settled send stays for the next one. */
  report?: () => Shown;
}

/**
 * The cancel of the account's earlier send on the chain, unsigned: 0 to the account itself, empty data, the gas of
 * `evmCancelGasLimit`,
 * with the record's nonce, so that the network includes at most one of the call and the cancel. Each fee is at least
 * the current estimate and, for each earlier transaction the node still has, at least 10% above it, so that the node
 * takes the cancel as their replacement. Read under the account's lock (`withLocalTransferLock`).
 */
async function prepareEvmCancel(
  api: EvmProvider,
  owner: string,
  chainId: bigint,
  inDoubt: EvmInDoubtSendStore,
  report?: () => Shown
): Promise<{ record: EvmInDoubtSend; transaction: Transaction }> {
  // Only a node of this chain may settle or price its record.
  if ((await prepareWithin(api.getNetwork())).chainId !== chainId) throw new Error('transfer_failed');
  const record = await openEvmInDoubtSend(inDoubt, owner, chainId.toString(), inDoubtClient(api, owner), report);

  let known: { maxFee: bigint; tip: bigint } | undefined;
  try {
    known = await knownEvmFees(api, record.hashes);
  } catch {
    // The node could not say what the earlier transactions pay: nothing is signed, and the record stays.
    throw new EvmPreviousSendError(EVM_PREVIOUS_SEND_PENDING, record.hashes[0], false);
  }
  const estimate = await prepareWithin(api.getFeeData());
  const gasLimit = await evmCancelGasLimit(api, owner);
  const fields = { type: 2, chainId, nonce: record.nonce, to: owner, value: 0n, data: '0x', gasLimit };

  if (estimate.maxFeePerGas != null && estimate.maxPriorityFeePerGas != null) {
    const tip = atLeast(estimate.maxPriorityFeePerGas, known && bumpedEvmFee(known.tip));
    const maxFee = atLeast(atLeast(estimate.maxFeePerGas, known && bumpedEvmFee(known.maxFee)), tip);

    return { record, transaction: Transaction.from({ ...fields, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip }) };
  }
  if (estimate.gasPrice == null) throw new Error('transfer_fee_unavailable');

  const gasPrice = atLeast(estimate.gasPrice, known && bumpedEvmFee(known.maxFee));
  return { record, transaction: Transaction.from({ ...fields, type: 0, gasPrice }) };
}

/** Whether the unsigned transaction is a cancel of this record: nothing to the account itself, at its nonce. */
function isEvmCancel(owner: string, chainId: bigint, nonce: number, transaction: Transaction): boolean {
  return chainId > 0n && transaction.chainId === chainId && transaction.nonce === nonce && transaction.to === owner &&
    transaction.value === 0n && transaction.data === '0x' && transaction.gasLimit >= EVM_CANCEL_GAS_LIMIT &&
    (transaction.type === 0 || transaction.type === 2) && (transaction.accessList?.length ?? 0) === 0 &&
    transaction.authorizationList == null && transaction.signature == null;
}

/**
 * The most the cancel of the account's earlier send on the chain would pay in network fees now, for the user to
 * approve. Nothing is signed. Throws as `cancelEvmInDoubtSend` does before it signs.
 */
export async function quoteEvmCancel({
  api,
  networkKey,
  owner: address,
  chainId,
  inDoubt = getDefaultEvmInDoubtSendStore(),
  report,
}: EvmCancelParams): Promise<bigint> {
  if (!api) throw new Error(`Unknown network ${networkKey}`);
  const owner = getAddress(address);

  return withLocalTransferLock(JSON.stringify(['evm', owner, chainId.toString()]), EVM_PREVIOUS_SEND_PENDING, async () =>
    maximumEvmNetworkFee((await prepareEvmCancel(api, owner, chainId, inDoubt, report)).transaction));
}

/**
 * Cancels the account's earlier send on the chain whose outcome is unknown: signs a 0-value self-send with empty data
 * at the record's nonce and broadcasts it. Only while that send can still be included; otherwise nothing is signed
 * (see `openEvmInDoubtSend`). The fee cap and the key handling are those of a send: a cancel that would pay more than
 * `approvedMaxFee` is refused before a key is opened (`transfer_fee_changed`). The cancel joins the record before it
 * is broadcast, and the record stays whatever the node answers, because the call may still be included instead: the
 * next send of the account on the chain learns which one was.
 */
export async function cancelEvmInDoubtSend({
  api,
  networkKey,
  owner: address,
  chainId,
  acquireKey,
  approvedMaxFee,
  finalGuard,
  inDoubt = getDefaultEvmInDoubtSendStore(),
  report,
}: EvmCancelParams & Pick<MakeTransferParams, 'acquireKey' | 'approvedMaxFee'>): Promise<EvmSendResult> {
  finalGuard?.();
  if (!api) throw new Error(`Unknown network ${networkKey}`);
  // A decimal amount of the native coin, as the quote gives it.
  if (typeof approvedMaxFee !== 'string' || !/^\d+(?:\.\d{1,18})?$/u.test(approvedMaxFee))
    throw new Error('transfer_fee_approval_required');
  const cap = parseEther(approvedMaxFee);
  const owner = getAddress(address);
  const account = chainId.toString();

  // The same lock as a send of the account on the chain: a cancel never runs beside one.
  return withLocalTransferLock(JSON.stringify(['evm', owner, account]), EVM_PREVIOUS_SEND_PENDING, async () => {
    const { record, transaction } = await prepareEvmCancel(api, owner, chainId, inDoubt, report);

    if (maximumEvmNetworkFee(transaction) > cap) throw new Error('transfer_fee_changed');
    if (!isEvmCancel(owner, chainId, record.nonce, transaction)) throw new Error('transfer_failed');
    const digest = transaction.unsignedHash;
    finalGuard?.();
    transaction.signature = signCheckedCall(owner, digest, acquireKey, finalGuard);
    finalGuard?.();
    const transactionHash = transaction.hash!;

    // Recorded before it leaves the wallet, like a send. An unchanged cancel signed again is the earlier one itself.
    const isNew = !record.hashes.includes(transactionHash);
    await inDoubt.addCancel(owner, account, record.nonce, transactionHash);
    try {
      finalGuard?.();
    } catch (error) {
      if (isNew) await inDoubt.remove(owner, account, [transactionHash]).catch(() => undefined);
      throw error;
    }

    try {
      return { accepted: await sendEvmTransaction(api, networkKey, transaction.serialized, transactionHash), transactionHash };
    } catch (error) {
      // The node refused the cancel. The earlier send stays as it was.
      if (isNew) await inDoubt.refuse(owner, account, transactionHash).catch(() => undefined);
      throw error;
    }
  });
}

export async function handleTransfer({
  callback,
  networkKey,
  acquireKey,
  tx,
  finalGuard,
  approvedMaxFee,
}: HandleTransferProps): Promise<void> {
  const web3Api = state.getEvmApi(networkKey)?.api;
  let told = false;
  // What signAndSendEvmTransaction has told the page is not said twice.
  const report: ReportTransfer = (response) => {
    told = true;

    return callback?.(response);
  };

  try {
    const { accepted, transactionHash } = await signAndSendEvmTransaction({
      api: web3Api, networkKey, acquireKey, tx, finalGuard, approvedMaxFee, report,
    });
    if (!accepted) {
      // The network may still take it: the Send screen shows the hash to check before sending again.
      callback?.({
        status: false,
        outcome: 'unknown',
        transactionHash,
        errors: [{ code: TransferErrorCode.TRANSFER_ERROR, message: 'evm_broadcast_ambiguous' }],
      });
    }
  } catch (error: unknown) {
    if (WalletResetContextChanged.is(error)) throw new WalletResetContextChanged();
    if (EvmPreviousSendError.is(error)) {
      // Nothing was signed, because of the account's earlier send on this chain.
      if (!told) callback?.(evmPreviousSendResponse(error, TransferErrorCode.TRANSFER_ERROR));

      return;
    }

    callback?.({
      status: false,
      errors: [
        {
          code: TransferErrorCode.TRANSFER_ERROR,
          message: publicEvmTransferError(error),
        },
      ],
    });
  }
}

export function calcEvmFees(maxFee: bigint | null, baseFee: bigint | null | undefined, gasLimit: bigint): bigint {
  if (maxFee == null || gasLimit <= 0n) throw new Error('transfer_fee_unavailable');

  return (maxFee + (baseFee ?? 0n)) * gasLimit;
}

async function getUtilityTransactionObject(params: TransferParams, forQuote = false): Promise<TransactionObject> {
  const { networkKey, from, to, amount } = params;
  const web3Api = state.getEvmApi(networkKey)?.api;

  if (!web3Api) throw new Error(`Unknown network ${networkKey}`);

  const { maxFeePerGas, maxPriorityFeePerGas, gasPrice } = await web3Api.getFeeData();
  const value = parseEther(amount);

  const transactionObject: TransactionRequest = {
    to,
    maxFeePerGas,
    maxPriorityFeePerGas,
    value,
  } as TransactionRequest;

  // A contract recipient's gas depends on the sender and the value it receives. Without fee fields a node does not cap
  // the estimate at what the balance pays after the value, which would leave nothing for Max.
  const gasLimit = await web3Api.provider.estimateGas({ from, to, value }).catch((error: unknown) => {
    // The Send screen also prices 1 coin before an amount is entered, and amounts above the balance: such a quote
    // prices a zero-value transfer. A send only signs a gas limit estimated for its own value.
    if (!forQuote) throw error;

    return web3Api.provider.estimateGas({ from, to });
  });
  const block = await web3Api.provider.getBlock('latest');

  const estimateFee = calcEvmFees(maxFeePerGas ?? gasPrice, block?.baseFeePerGas, gasLimit);

  transactionObject.gasLimit = gasLimit;

  return { tx: transactionObject, fee: estimateFee };
}

async function getERC20TransactionObject(params: TransferParams, state: State): Promise<TransactionObject> {
  const { balance, networkKey, to, from, amount } = params;
  const contractAddress = balance.id;
  const web3Api = state.getEvmApi(networkKey)?.api;

  const erc20Contract = await state.evmContractService.getContract(contractAddress, web3Api);

  const parsedValue = parseUnits(amount, balance.precision);
  const data = erc20Contract.interface.encodeFunctionData('transfer', [to, parsedValue]);

  if (!web3Api) throw new Error(`${networkKey} API not found`);

  const { maxFeePerGas, gasPrice } = await web3Api.getFeeData();
  const block = await web3Api.provider.getBlock('latest');

  const transactionObject: TransactionRequest = {
    to: contractAddress,
    from,
    data,
  };

  // A transfer the node cannot estimate is not quoted or sent: a gas limit estimated without its call data runs out of
  // gas on chain and costs the fee.
  const gasLimit = await web3Api.estimateGas(transactionObject);

  const estimateFee = calcEvmFees(maxFeePerGas ?? gasPrice, block?.baseFeePerGas, gasLimit);

  transactionObject.gasLimit = gasLimit;
  transactionObject.maxFeePerGas = maxFeePerGas;

  return { tx: transactionObject, fee: estimateFee };
}

export function getEVMTransactionObject(params: TransferParams, state: State): Promise<TransactionObject> {
  if (params.balance.isUtility) return getUtilityTransactionObject(params, true);

  return getERC20TransactionObject(params, state);
}

// How long a fee quote waits for the node before its provider is rebuilt and the quote asked once more.
export const EVM_QUOTE_TIMEOUT_MS = 10_000;

export class EvmQuoteTimeoutError extends Error {
  constructor() {
    super('evm_quote_timeout');
  }
}

const quoteWithin = (params: TransferParams, state: State) =>
  withTimeout(getEVMTransactionObject(params, state), EVM_QUOTE_TIMEOUT_MS, () => new EvmQuoteTimeoutError());

/**
 * Prices a transfer within a bounded time. A node that does not answer is asked once more through a rebuilt provider:
 * a request written to a socket the node has closed is never answered, and the Send screen would wait on it forever.
 */
export async function quoteEVMTransfer(params: TransferParams, state: State): Promise<TransactionObject> {
  try {
    return await quoteWithin(params, state);
  } catch (error) {
    if (!(error instanceof EvmQuoteTimeoutError)) throw error;

    state.networkService.evmApiHandler.rebuildApi(params.networkKey);

    return quoteWithin(params, state);
  }
}

export async function makeEVMTransfer(params: MakeTransferParams & { approvedChainId: bigint }, state: State): Promise<void> {
  const resetGuard = captureWalletResetGuard(state);
  const { balance, networkKey, from, to, amount, approvedChainId } = params;
  const native = !!balance.isUtility;
  const target = getAddress(native ? to : balance.id);
  const units = native ? parseEther(amount) : parseUnits(amount, balance.precision);
  if (units <= 0n || units >= 1n << 256n || getAddress(from) === ZeroAddress ||
    getAddress(to) === ZeroAddress || target === ZeroAddress) throw new Error('transfer_failed');
  const value = native ? units : 0n;
  const data = native ? '0x' : new Interface(['function transfer(address,uint256)'])
    .encodeFunctionData('transfer', [to, units]);
  const request = { balance, networkKey, from, to, amount };
  const { tx } = await prepareWithin(
    balance.isUtility ? getUtilityTransactionObject(request) : getERC20TransactionObject(request, state)
  );

  // The simulated call must match the reviewed amount and recipient, even if
  // the token interface or an estimator supplied a different call.
  if (approvedChainId <= 0n || typeof tx.to !== 'string' || getAddress(tx.to) !== target ||
    (tx.data ?? '0x').toLowerCase() !== data || (tx.value ?? 0n) !== value || tx.gasLimit == null)
    throw new Error('transfer_failed');

  await handleTransfer({
    ...params,
    tx: { ...tx, from, chainId: approvedChainId },
    finalGuard: () => { resetGuard(); params.finalGuard?.(); },
  });

  setTimeout(async () => {
    try {
      resetGuard();
      await state.balanceService.evmBalanceService.fetchBalance({
        ethereumAddress: from,
        assetId: balance.id,
        force: true,
        networks: [networkKey],
      });
    } catch {
      // A failed background refresh cannot change the submitted result.
    }
  }, 8000);
}
