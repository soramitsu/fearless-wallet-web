import { ApiPromise, WsProvider } from '@polkadot/api';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { sendsInDoubtLedger } from '@extension-base/api/substrate/shared/sendsInDoubt';
import { forgetOnceShown, NOTHING_TO_TELL, type UntilShown } from '@extension-base/utils/onceShown';
import { FPNumber } from './number';
import { amount, codec, slippageFactor, text, unwrap, XOR, VAL, type Runtime } from './runtime';
export { amount, codec, observe, slippageFactor, text, unwrap, XOR, VAL, type Runtime } from './runtime';
import { Operation, type Asset, type AccountAsset, type NetworkFeesObject } from './types';
import { SoraPools } from './pools';
import { SoraStaking } from './staking';
import { SoraDispatchError, SoraSubmissionUnknownError, soraTransactionHash, type SoraSubmissionProgress } from './submission';
import schema from './schema/types.json';
import type { ApiInterfaceEvents } from '@polkadot/api/types';
import type { KeyringPair } from '@polkadot/keyring/types';
import type { HexString } from '@polkadot/util/types';
import { isDefiniteSubstratePoolRejection } from '@/util/substratePoolRejection';
import {
  assertNoUnresolvedSend,
  sendOriginKey,
  signedSendRecord,
  substrateSendRoute,
  type CrossChainSendLedger,
  type SendOrigin,
} from '@/cross-chain/sendLedger';
import { SORA_NETWORK_NAME } from '@/consts/sora';

import { withTimeout } from '@/util/endpointFailover';

type SwapCheckpoint = {
  remember(api: Runtime, tx: Runtime): Promise<void>;
  assertCurrent(): void;
};

function signedHash(extrinsic: Runtime): string | undefined {
  try {
    if (extrinsic.isSigned !== true) return undefined;
    const hash = extrinsic.hash;
    return soraTransactionHash(hash?.toHex?.() ?? hash?.toString?.());
  } catch {
    return undefined;
  }
}

// A finalized block can contain many transactions. The SDK normally returns only this
// transaction's events. Inconsistent evidence must leave the saved hash available for review.
function finalizedDispatch(result: Runtime): 'succeeded' | 'failed' | 'unknown' {
  try {
    const { dispatchError, events, txIndex } = result;
    if (!Array.isArray(events)) return dispatchError ? 'failed' : 'unknown';
    let terminal: 'succeeded' | 'failed' | undefined;
    let batchFailed = false;
    for (const record of events) {
      const { event, phase } = record;
      if (!Number.isSafeInteger(txIndex) || txIndex < 0 || phase?.isApplyExtrinsic !== true ||
          phase.asApplyExtrinsic.toNumber() !== txIndex) return 'unknown';
      if (event.section === 'system' && (event.method === 'ExtrinsicSuccess' || event.method === 'ExtrinsicFailed')) {
        if (terminal) return 'unknown';
        terminal = event.method === 'ExtrinsicSuccess' ? 'succeeded' : 'failed';
      }
      if (event.section === 'utility' && ['BatchInterrupted', 'ItemFailed'].includes(event.method)) batchFailed = true;
    }
    if (dispatchError && terminal === 'succeeded') return 'unknown';
    // A successful outer utility call may still contain a failed item.
    return dispatchError || batchFailed ? 'failed' : terminal ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export class SoraClient {
  api: Runtime = null;
  /** The registry chainId (genesis hash without 0x) of the SORA network this client connects to. */
  chainId?: string;
  provider: WsProvider | null = null;
  account: { json: unknown; pair: KeyringPair } | null = null;
  shouldPairBeLocked = false;
  private feeRequestRevision = 0;
  NetworkFee: NetworkFeesObject = Object.fromEntries(Object.values(Operation).map((key) => [key, '0']));
  dex = { baseAssetsIds: [] as string[], ids: new Map<string, number>() };
  poolXyk = new SoraPools(this);
  demeterFarming = this.poolXyk.farming;
  ceresLiquidityLocker = this.poolXyk.locker;
  staking = new SoraStaking(this);
  /** The operation that runs for a page with no other beside it (`answering`); `told` forgets the send its answer is about. */
  private answer?: { told?: () => void };
  /** How many operations run for a page now. */
  private answers = 0;
  /**
   * Sends of each account whose outcome is not known yet, shared with direct transfers and cross-chain sends: one gate
   * per account on SORA, whatever sent it (see sendLedger.ts).
   */
  constructor(private readonly sendsInDoubt: CrossChainSendLedger = sendsInDoubtLedger) {}
  get connected(): boolean { return Boolean(this.api?.isConnected); }
  formatAddress(address: string): string { return encodeAddress(decodeAddress(address), 69); }
  get address(): string {
    if (!this.account?.pair) throw new Error('Select a SORA account');
    return this.formatAddress(this.account.pair.address);
  }
  async initialize(_withAccount = false): Promise<void> {
    await this.api.isReadyOrError;
    const entries = await this.api.query.dexManager.dexInfos.entries();
    const ids = new Map<string, number>();
    for (const [key, value] of entries) {
      const info = unwrap(value);
      if (!info || info.isPublic === false || info.isPublic?.isFalse === true) continue;
      const base = text(info.baseAssetId);
      const id = Number(key.args[0]);
      if (!/^0x[\da-f]{64}$/i.test(base) || !Number.isSafeInteger(id) || id < 0) throw new Error('Invalid DEX registry');
      if (!ids.has(base) || id < ids.get(base)!) ids.set(base, id);
    }
    this.dex.ids = ids;
    this.dex.baseAssetsIds = [...ids.keys()];
  }
  private servesNetwork(): boolean {
    let genesisHash: string | undefined;
    try {
      genesisHash = this.api?.genesisHash?.toHex().toLowerCase();
    } catch { /* The node has not reported it yet. */ }
    return /^[0-9a-f]{64}$/i.test(this.chainId ?? '') && genesisHash === `0x${this.chainId!.toLowerCase()}`;
  }
  async fee(extrinsic: Runtime, options?: { nonce: number }): Promise<string> {
    const address = this.account?.pair?.address ?? encodeAddress(new Uint8Array(32), 69);
    return codec((await extrinsic.paymentInfo(address, options)).partialFee);
  }
  /**
   * Runs an operation for a page that answers with its outcome. The send that answer is about, the operation's own or
   * the earlier one that stopped it, is forgotten once `shown` settles. Until then its record stays, and the account's
   * next operation says what became of it. So does the record of an operation that overlapped another one, because
   * nothing says which of the two answers is about it.
   */
  async answering<T>(shown: UntilShown, operation: () => Promise<T>): Promise<T> {
    const answer: NonNullable<typeof this.answer> = {};
    // One that starts beside another is not alone, and from then on the other is not either.
    this.answer = this.answers === 0 ? answer : undefined;
    this.answers += 1;
    try {
      const result = await operation();
      if (answer.told && this.answer === answer) void shown.onScreen.then(answer.told);
      return result;
    } finally {
      this.answers -= 1;
      if (this.answer === answer) this.answer = undefined;
    }
  }

  /** Settles once a page has shown the answer of the operation that runs now, if it runs alone (`answering`). */
  private untilTold(): UntilShown {
    const { answer } = this;
    return { onScreen: new Promise((resolve) => { if (answer) answer.told = resolve; }) };
  }

  /**
   * Signs and sends one extrinsic from the selected account. A send whose outcome is unknown can still be included, and
   * a retry would take the next nonce, so both could land: a swap, a bond, a deposit or a farm stake made twice. The
   * send is therefore refused while an earlier send from this account on SORA, by any route, may still be included; and
   * it is recorded after signing and before it leaves the wallet, and kept until the chain settles it. One that went
   * through stays until a page has shown that; a swap has a journal of its own for that.
   */
  async submit(
    extrinsic: Runtime,
    expectedPair = this.account?.pair,
    onProgress?: (progress: SoraSubmissionProgress) => void,
    checkpoint?: SwapCheckpoint
  ): Promise<void> {
    if (!expectedPair || expectedPair !== this.account?.pair || expectedPair.isLocked) throw new Error('SORA signer changed or is locked');
    if (!this.connected) throw new Error('SORA is disconnected');
    // The extrinsic is signed for the genesis of the node it was built with. A node of another chain (a wrong custom or
    // registry node) would have it move that chain's funds.
    if (!this.servesNetwork()) throw new Error('substrate_network_genesis_mismatch');
    if (extrinsic.registry !== this.api.registry) throw new Error('SORA runtime changed; review the transaction again');
    const api = this.api;
    const version = api.runtimeVersion?.specVersion?.toString();
    const check = () => {
      checkpoint?.assertCurrent();
      if (this.api !== api || !this.connected || !this.servesNetwork() || extrinsic.registry !== api.registry ||
          api.runtimeVersion?.specVersion?.toString() !== version || expectedPair !== this.account?.pair || expectedPair.isLocked) {
        throw new Error('SORA signing context changed');
      }
    };
    const origin: SendOrigin = { address: expectedPair.address, genesis: this.chainId!, network: SORA_NETWORK_NAME };
    const release = this.sendsInDoubt.beginSend(sendOriginKey(origin), 'substrate_send_in_progress');
    try {
      // Under the claim, so that no other send from this account on SORA is recorded between this check and the record.
      await assertNoUnresolvedSend(this.sendsInDoubt, origin, api, 'substrate_previous_send_unresolved',
        () => this.untilTold());
      check();
      // Use the same local signer and pool-aware nonce. A late signature cannot start a send after timeout.
      const signed = await withTimeout<Runtime>(extrinsic.signAsync(expectedPair, { nonce: -1 }), 120_000,
        () => new Error('SORA signing timeout'));
      const hash = signedHash(signed);
      if (signed !== extrinsic || !hash) throw new Error('Missing signed SORA transaction');
      check();
      if (checkpoint) {
        await checkpoint.remember(api, signed);
        check();
      }
      if (signedHash(extrinsic) !== hash) throw new Error('SORA transaction changed');
      // Written before the extrinsic leaves the wallet; without it the send does not happen.
      const route = substrateSendRoute(expectedPair.address, this.chainId!);
      const record = await signedSendRecord(route, extrinsic, api, 'substrate_send_record_unavailable');
      await this.sendsInDoubt.record(record);
      const forget = () => this.sendsInDoubt.clear(route.address, route.routeId, record.hash).catch(() => undefined);
      try {
        check();
        if (signedHash(extrinsic) !== hash) throw new Error('SORA transaction changed');
      } catch (error) {
        // It never left the wallet, so its record would only hold back the next send until it expires.
        await forget();
        throw error;
      }
      let settled: 'succeeded' | 'failed' | undefined;
      try {
        await this.broadcast(extrinsic, onProgress, (succeeded) => { settled = succeeded ? 'succeeded' : 'failed'; });
      } finally {
        // Only an outcome that settles the extrinsic removes its record: in a finalized block, or refused outright when
        // it was submitted. An unknown outcome, or a pool that found it invalid, keeps it until the chain settles it.
        if (settled)
          await forgetOnceShown(settled === 'succeeded' && !checkpoint ? this.untilTold() : NOTHING_TO_TELL, forget);
      }
    } finally {
      release();
    }
  }
  /** Sends a signed extrinsic and follows it to finality. `settled` is called when the outcome settles it, for good or ill. */
  private broadcast(
    extrinsic: Runtime,
    onProgress: ((progress: SoraSubmissionProgress) => void) | undefined,
    settled: (succeeded: boolean) => void
  ): Promise<void> {
    // No mnemonic export, account enumeration, or HTTP request is involved in signing.
    return new Promise<void>((resolve, reject) => {
      let unsubscribe: (() => void) | undefined;
      let done = false;
      let receivedStatus = false;
      let wasInBlock = false;
      let progress: SoraSubmissionProgress | undefined;
      const reportProgress = (status: Runtime) => {
        if (!onProgress) return;
        // A retraction can be followed by another inclusion. Late pool updates
        // must not move the display back to an earlier stage.
        let next: SoraSubmissionProgress | undefined;
        if (status.isInBlock) next = 'inBlock';
        else if (status.isRetracted) next = 'retracted';
        else if (status.isBroadcast && !wasInBlock) next = 'broadcast';
        else if ((status.isReady || status.isFuture) && !progress) next = 'queued';
        if (!next || next === progress) return;
        progress = next;
        try { onProgress(next); } catch { /* A missing progress view cannot change the outcome. */ }
      };
      let transactionHash: string | undefined;
      // The signed bytes are local. Never replace their hash with a different status callback's hash.
      const unknown = () => new SoraSubmissionUnknownError(signedHash(extrinsic) ?? transactionHash);
      const stop = (handle?: () => void) => {
        try { handle?.(); } catch { /* Confirmation is already settled. */ }
      };
      // `final`: the outcome settles the extrinsic, which can no longer be included.
      const finish = (error?: Error, final = false) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop(unsubscribe);
        if (final) settled(!error);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(unknown()), 120_000);
      try {
        const receive = (result: Runtime) => {
          if (done) return;
          receivedStatus = true;
          let reported: string | undefined;
          try {
            reported = soraTransactionHash(result.txHash?.toHex?.() ?? result.txHash?.toString?.());
          } catch { /* An unavailable hash cannot establish an outcome. */ }
          const expected = signedHash(extrinsic) ?? transactionHash;
          if (expected && reported && expected !== reported) return finish(unknown());
          transactionHash = expected ?? reported;
          wasInBlock ||= Boolean(result.status.isInBlock);
          // This node's pool found it invalid. Another node may still include it, so its record stays.
          if (result.status.isInvalid && !wasInBlock) return finish(new Error('SORA transaction was rejected'));
          if (result.status.isInvalid || result.status.isDropped || result.status.isUsurped || result.status.isFinalityTimeout) {
            return finish(unknown());
          }
          // Inclusion and dispatch results can be retracted. Only finalization
          // establishes success or an on-chain failure.
          if (!result.status.isFinalized) return reportProgress(result.status);
          if (result.internalError) return finish(unknown());
          const outcome = finalizedDispatch(result);
          if (outcome === 'failed') {
            const message = result.dispatchError ? 'SORA transaction failed on chain' : 'SORA operation failed on chain';
            return finish(new SoraDispatchError(message, transactionHash), true);
          }
          // Success must name the transaction it settles. Without a readable signed or reported hash it cannot be tied
          // to these signed bytes, or looked up later, so it stays unresolved.
          if (outcome === 'succeeded' && transactionHash) finish(undefined, true);
          else finish(unknown());
        };
        const sent = extrinsic.send(receive);
        Promise.resolve(sent).then((handle) => { unsubscribe = handle; if (done) stop(handle); }, (error: unknown) => {
          // Local signing precedes the RPC, so a signed hash alone does not
          // imply acceptance. Once a status arrived, preserve uncertainty.
          if (!receivedStatus && isDefiniteSubstratePoolRejection(error)) finish(new Error('SORA transaction was rejected'), true);
          else finish(unknown());
        });
      } catch {
        // The extrinsic is signed: once send was called, it may have left.
        finish(unknown());
      }
    });
  }
  assets = {
    getAssetInfo: async (address: string): Promise<Asset> => {
      if (!/^0x[\da-f]{64}$/i.test(address)) throw new Error('Invalid SORA asset');
      const fields = (await this.api.query.assets.assetInfos(address)).toHuman();
      const [symbol, name, decimals, isMintable] = fields;
      const precision = Number(decimals);
      if (!symbol || !Number.isInteger(precision) || precision < 0 || precision > 255) throw new Error('Unknown SORA asset');
      return { address, symbol: String(symbol), name: String(name), decimals: precision, isMintable: isMintable === true };
    },
    getAccountAsset: async (address: string): Promise<AccountAsset> => {
      const account = this.address;
      const asset = await this.assets.getAssetInfo(address);
      const data = address === XOR ? (await this.api.query.system.account(account)).data : await this.api.query.tokens.accounts(account, address);
      const free = BigInt(codec(data.free));
      const reserved = BigInt(codec(data.reserved));
      const frozen = [data.frozen, data.miscFrozen, data.feeFrozen].reduce((max, item) => { const n = BigInt(codec(item)); return n > max ? n : max; }, 0n);
      const bonded = address === XOR && this.api.query.referrals?.referrerBalances ? BigInt(codec(unwrap(await this.api.query.referrals.referrerBalances(account)))) : 0n;
      const transferable = free > frozen ? free - frozen : 0n;
      return { ...asset, balance: { free: String(free), reserved: String(reserved), frozen: String(frozen), bonded: String(bonded), locked: String(reserved + frozen + bonded), total: String(free + reserved + bonded), transferable: String(transferable) } };
    },
  };
  swap = {
    getMinMaxValue: (a: Asset, b: Asset, amountA: string, amountB: string, output: boolean, tolerance: string | number) => {
      const scale = output ? a.decimals : b.decimals;
      const value = new FPNumber(output ? amountA : amountB, scale);
      const factor = slippageFactor(tolerance);
      return value.mul(output ? FPNumber.ONE.add(factor) : FPNumber.ONE.sub(factor)).toCodecString();
    },
    getResultFromDexRpc: async (a: string, b: string, value: string, output = false, source = '', allow = true, dexId = 0) => {
      const asset = await this.assets.getAssetInfo(output ? b : a);
      if (!this.provider) throw new Error('SORA provider is unavailable');
      const quote = await this.provider.send('liquidityProxy_quote', [dexId, a, b, amount(value, asset.decimals), output ? 'WithDesiredOutput' : 'WithDesiredInput', source ? [source] : [], source ? (allow ? 'AllowSelected' : 'ForbidSelected') : 'Disabled']);
      if (quote === null) return { amount: '0', route: [] as string[] };
      if (!quote || !Array.isArray(quote.route)) throw new Error('Invalid SORA quote');
      return { amount: codec(quote.amount), route: quote.route.map((id: Runtime) => text(id)) as string[] };
    },
    build: (
      a: Asset, b: Asset, amountA: string, amountB: string, tolerance: string | number,
      output = false, source = '', dexId = 0
    ) => {
      const limit = this.swap.getMinMaxValue(a, b, amountA, amountB, output, tolerance);
      const variant = output ? { WithDesiredOutput: { desiredAmountOut: amount(amountB, b.decimals), maxAmountIn: limit } } : { WithDesiredInput: { desiredAmountIn: amount(amountA, a.decimals), minAmountOut: limit } };
      if (BigInt(limit) <= 0n) throw new Error('Swap limit must be positive');
      return this.api.tx.liquidityProxy.swap(dexId, a.address, b.address, variant, source ? [source] : [], source ? 'AllowSelected' : 'Disabled');
    },
    submit: async (extrinsic: Runtime, onProgress?: (progress: SoraSubmissionProgress) => void, checkpoint?: SwapCheckpoint) => {
      await this.submit(extrinsic, this.account?.pair, onProgress, checkpoint);
      return signedHash(extrinsic);
    },
    execute: async (
      a: Asset, b: Asset, amountA: string, amountB: string, tolerance: string | number,
      output = false, source = '', dexId = 0, onProgress?: (progress: SoraSubmissionProgress) => void,
      checkpoint?: SwapCheckpoint
    ) => {
      const extrinsic = this.swap.build(a, b, amountA, amountB, tolerance, output, source, dexId);
      return this.swap.submit(extrinsic, onProgress, checkpoint);
    },
  };
  async calcStaticNetworkFees(): Promise<void> {
    const api = this.api;
    const registry = api.registry;
    const revision = ++this.feeRequestRevision;
    const tx = api.tx;
    const builders: Partial<Record<Operation, () => Runtime>> = {
      [Operation.StakingBondExtra]: () => tx.staking.bondExtra('0'),
      [Operation.StakingRebond]: () => tx.staking.rebond('0'),
      [Operation.StakingUnbond]: () => tx.staking.unbond('0'),
      [Operation.StakingSetController]: () => tx.staking.setController.meta.args.length === 0 ? tx.staking.setController() : tx.staking.setController(this.account?.pair?.address ?? encodeAddress(new Uint8Array(32), 69)),
      [Operation.StakingWithdrawUnbonded]: () => tx.staking.withdrawUnbonded(0),
      [Operation.StakingSetPayee]: () => tx.staking.setPayee('Stash'),
      [Operation.CeresLiquidityLockerLockLiquidity]: () => tx.ceresLiquidityLocker.lockLiquidity(XOR, VAL, 0, '1000000000000000000', false),
      [Operation.Swap]: () => tx.liquidityProxy.swap(0, XOR, VAL, { WithDesiredInput: { desiredAmountIn: '0', minAmountOut: '0' } }, [], 'Disabled'),
      [Operation.AddLiquidity]: () => tx.poolXYK.depositLiquidity(0, XOR, VAL, '0', '0', '0', '0'),
      [Operation.RemoveLiquidity]: () => tx.poolXYK.withdrawLiquidity(0, XOR, VAL, '0', '0', '0'),
      [Operation.DemeterFarmingDepositLiquidity]: () => tx.demeterFarmingPlatform.deposit(XOR, VAL, VAL, true, '0'),
      [Operation.DemeterFarmingWithdrawLiquidity]: () => tx.demeterFarmingPlatform.withdraw(XOR, VAL, VAL, '0', true),
      [Operation.DemeterFarmingStakeToken]: () => tx.demeterFarmingPlatform.deposit(VAL, VAL, VAL, false, '0'),
      [Operation.DemeterFarmingUnstakeToken]: () => tx.demeterFarmingPlatform.withdraw(VAL, VAL, VAL, '0', false),
      [Operation.DemeterFarmingGetRewards]: () => tx.demeterFarmingPlatform.getRewards(XOR, VAL, VAL, true),
    };
    const fees: NetworkFeesObject = {};
    await Promise.all(Object.entries(builders).map(async ([operation, build]) => {
      try { fees[operation] = await this.fee(build()); }
      catch { fees[operation] = '0'; } // Existing action guards reject unknown/zero fees.
    }));
    // Callers consume NetworkFee immediately after awaiting this refresh. A stale
    // request must reject, rather than exposing fees belonging to another request.
    if (this.api !== api || api.registry !== registry || this.feeRequestRevision !== revision) {
      throw new Error('SORA connection, runtime or fee request changed; refresh network fees');
    }
    this.NetworkFee = fees;
  }
}

export type SoraConnectionOptions = {
  autoConnectMs?: number;
  eventListeners?: [ApiInterfaceEvents, (...args: Runtime[]) => void][];
  /** Saved runtime metadata by `${genesisHash}-${specVersion}` (SubstrateMetadataCache), filled in as the socket opens. */
  metadata?: Record<string, HexString>;
};

/** Each endpoint owns its API/provider; delayed cleanup never mutates a replacement. */
export function createConnection(endpoint: string, options: SoraConnectionOptions = {}) {
  if (!/^wss?:\/\//.test(endpoint)) throw new Error('Invalid SORA WebSocket endpoint');
  const provider = new WsProvider(endpoint, options.autoConnectMs);
  const connectedApi = new ApiPromise({ provider, types: schema as Runtime, signedExtensions: { ChargeTransactionPayment2: { extrinsic: { charge_fee_info: 'ChargeFeeInfo' }, payload: {} } },
    ...(options.metadata ? { metadata: options.metadata } : {}) });
  for (const [event, callback] of options.eventListeners ?? []) connectedApi.on(event, callback);
  return { api: connectedApi, provider };
}

export const api = new SoraClient();
export const connection = {
  get api() { return api.api as ApiPromise; },
  open(endpoint: string, options: SoraConnectionOptions = {}) {
    const previous = api.api;
    const connected = createConnection(endpoint, options);
    api.provider = connected.provider;
    api.api = connected.api;
    if (previous) void previous.disconnect().catch(() => console.warn('Previous SORA connection could not close'));
  },
};
export type Api<_T = void> = SoraClient;
