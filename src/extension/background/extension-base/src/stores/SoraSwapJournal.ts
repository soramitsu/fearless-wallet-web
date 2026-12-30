import { storage } from '@extension-base/stores/Storage';
import type { Runtime } from '@/sora/client';
import { IS_PRODUCTION, IS_TEST_ONLY } from '@/consts/global';
import { HASHI_SORA_CHAIN_ID } from '@/hashi/constants';
import { withTimeout } from '@/util/endpointFailover';
import { soraTransactionHash } from '@/sora/submission';

export type SwapReview = 'review' | 'included' | 'succeeded' | 'failed';
export type SwapReceiptStatus = SwapReview | 'pending' | 'changed' | 'cleared' | 'unavailable';
export type SwapReceiptRequest = { walletAddress: string; genesis: string; hash: string; acknowledge?: SwapReview };
type Evidence = { status: SwapReview; block?: number };
export type SoraSwapRecord = { hash: string; nonce: number; expiresAt: number; status?: SwapReview; block?: number };

export class SwapStorageError extends Error {
  constructor() { super('sora_swap_storage_unavailable'); }
}

// Only local recovery may use the pinned mainnet identity if the registry cache is gone.
// Never substitute for a configured chain, and never use this fallback to sign or send.
export function swapReceiptGenesis(chainId: unknown): string | undefined {
  return chainId === undefined && IS_PRODUCTION && !IS_TEST_ONLY ? HASHI_SORA_CHAIN_ID : soraTransactionHash(chainId);
}

const validNumber = (value: number) => Number.isSafeInteger(value) && value >= 0;

async function read(): Promise<Record<string, SoraSwapRecord>> {
  const { pendingSoraSwaps: records = {} } = await storage.get(['pendingSoraSwaps']);
  if (!records || typeof records !== 'object' || Array.isArray(records)) throw new SwapStorageError();
  return records;
}

function checked(value?: SoraSwapRecord): SoraSwapRecord | undefined {
  if (value === undefined) return;
  if (!value || !value.hash || soraTransactionHash(value.hash) !== value.hash ||
      !validNumber(value.nonce) || !validNumber(value.expiresAt) || !value.expiresAt) throw new SwapStorageError();
  if (value.status !== undefined && !['review', 'included', 'succeeded', 'failed'].includes(value.status)) throw new SwapStorageError();
  // A direct finalized callback gives a terminal result but does not supply a block height.
  if (value.status === 'included' || (value.block !== undefined && (value.status === 'succeeded' || value.status === 'failed'))) {
    if (!value.block || !validNumber(value.block) || value.block >= value.expiresAt) throw new SwapStorageError();
  } else if (value.block !== undefined) throw new SwapStorageError();
  return value;
}

// A matching transaction hash alone does not identify the journal state.
function sameReceipt(expected: SoraSwapRecord, saved: SoraSwapRecord | undefined): boolean {
  return saved !== undefined && saved.hash === expected.hash && saved.nonce === expected.nonce &&
    saved.expiresAt === expected.expiresAt && saved.status === expected.status && saved.block === expected.block;
}

function swapRead<T>(operation: Promise<T>) {
  return withTimeout(operation, 15_000, () => new SwapStorageError());
}

function blockId(hash: Runtime): string {
  const result = soraTransactionHash(hash?.toHex());
  if (!result) throw new SwapStorageError();
  return result;
}

async function nonceAt(api: Runtime, hash: Runtime, address: string): Promise<number> {
  blockId(hash);
  const state = await api.at(hash);
  const nonce = (await state.query.system.account(address)).nonce.toNumber();
  if (!validNumber(nonce)) throw new SwapStorageError();
  return nonce;
}

// A consumed nonce may belong to a replacement. Use it only to locate a candidate block.
// Work backwards from the last possible height, then bisect the nonce transition. This
// also handles older receipts which retained only a conservative expiry, hash and nonce.
async function candidate(
  api: Runtime, address: string, record: SoraSwapRecord, head: number, assertCurrent: () => void
): Promise<number | undefined> {
  if (record.block) return record.block;
  const limit = Math.min(head, record.expiresAt - 1);
  const consumed = async (height: number) => {
    assertCurrent();
    const hash = await api.rpc.chain.getBlockHash(height);
    return await nonceAt(api, hash, address) > record.nonce;
  };
  if (limit < 1 || (limit !== head && !await consumed(limit))) return;
  let high = limit;
  let low = limit - 1;
  // A signed mortal transaction has a period of at most 65536 blocks.
  for (let step = 1; low > 0 && await consumed(low); step *= 2) {
    if (step >= 131072) return;
    high = low;
    low = Math.max(0, limit - 2 * step);
  }
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2);
    if (await consumed(mid)) high = mid;
    else low = mid;
  }
  return high;
}

async function dispatchAt(api: Runtime, hash: Runtime, index: number): Promise<SwapReview> {
  // api.at pins the registry to the parent runtime, including a block that installs an upgrade.
  const events = await (await api.at(hash)).query.system.events();
  let result: SwapReview | undefined;
  for (const { phase, event } of events) {
    if (phase.isApplyExtrinsic !== true || phase.asApplyExtrinsic.toNumber() !== index || event.section !== 'system') continue;
    if (event.method !== 'ExtrinsicSuccess' && event.method !== 'ExtrinsicFailed') continue;
    if (result) return 'included';
    result = event.method === 'ExtrinsicSuccess' ? 'succeeded' : 'failed';
  }
  return result ?? 'included';
}

async function historicalEvidence(
  api: Runtime, address: string, record: SoraSwapRecord, height: number, assertCurrent: () => void
): Promise<Evidence | undefined> {
  const chain = api.rpc.chain;
  const number = await candidate(api, address, record, height, assertCurrent);
  if (!number) return;
  assertCurrent();
  const hash = await chain.getBlockHash(number);
  const expected = blockId(hash);
  assertCurrent();
  const { block } = await chain.getBlock(hash);
  assertCurrent();
  if (blockId(block.header.hash) !== expected || block.header.number.toNumber() !== number ||
      !block.extrinsics.length || block.extrinsics.length > 100_000) throw new SwapStorageError();
  const matches: number[] = [];
  for (const [index, tx] of block.extrinsics.entries()) {
    if (blockId(tx.hash) === record.hash) matches.push(index);
  }
  if (matches.length > 1 || (!matches.length && record.block)) throw new SwapStorageError();
  if (!matches.length) return;
  const status = await dispatchAt(api, hash, matches[0]).catch(() => 'included' as const);
  assertCurrent();
  if (blockId(await chain.getBlockHash(number)) !== expected) throw new SwapStorageError();
  return { status, block: number };
}

async function inspect(
  api: Runtime, address: string, record: SoraSwapRecord, assertCurrent: () => void
): Promise<Evidence | undefined> {
  const chain = api.rpc.chain;
  const historyDeadline = performance.now() + 10_000;
  const head = await chain.getFinalizedHead();
  const id = blockId(head);
  const header = await chain.getHeader(head);
  const height = header.number.toNumber();
  if (!validNumber(height) || blockId(header.hash) !== id || (record.block && record.block > height)) throw new SwapStorageError();
  const consumed = record.block !== undefined || await nonceAt(api, head, address) > record.nonce;
  if (!consumed && height < record.expiresAt) return;
  let evidence: Evidence = record.block ? { status: 'included', block: record.block } : { status: 'review' };
  if (consumed) {
    // Expiry or a consumed nonce already justifies manual review. Leave time to verify the
    // finalized head even if the node pruned the historical data or a request stalls.
    let stopped = false;
    const historical = historicalEvidence(api, address, record, height, () => {
      if (stopped) throw new SwapStorageError();
      assertCurrent();
    });
    try {
      evidence = await withTimeout(historical, Math.max(0, historyDeadline - performance.now()),
        () => new Error('Swap history timed out')) ?? evidence;
    } catch (error) {
      if (error instanceof SwapStorageError || error instanceof TypeError) throw error;
    } finally {
      stopped = true;
    }
  }
  assertCurrent();
  if (blockId(await chain.getBlockHash(height)) !== id) throw new SwapStorageError();
  return evidence;
}

/** One unresolved swap per SORA account. No signed bytes, credentials, or trade amounts are retained. */
export class SoraSwapJournal {
  private readonly key: string;
  private pending?: Readonly<Pick<SoraSwapRecord, 'hash' | 'nonce' | 'expiresAt'>>;

  constructor(private readonly address: string, private readonly genesis: string) {
    if (!address || !genesis || soraTransactionHash(genesis) !== genesis) throw new SwapStorageError();
    this.key = JSON.stringify([genesis, address]);
  }

  // Display and submission only read local storage. Neither can consume the recovery notice.
  async stored() {
    return checked((await read())[this.key]);
  }

  async storedHash() {
    return (await this.stored())?.hash;
  }

  async previous() {
    const record = await this.stored();
    if (!record) return;
    return { hash: record.hash, previousSwap: record.status ? 'review' as const : 'pending' as const };
  }

  private matches(api: Runtime) {
    return api?.isConnected && soraTransactionHash(api.genesisHash.toHex()) === this.genesis;
  }

  async status(
    api: Runtime, hash: string, assertCurrent: () => void, acknowledge?: SwapReview
  ): Promise<SwapReceiptStatus> {
    const deadline = performance.now() + 30_000;
    const record = await swapRead(this.stored());
    if (!record || record.hash !== hash) return 'changed';
    const final = record.status === 'succeeded' || record.status === 'failed';
    const check = () => {
      assertCurrent();
      if (performance.now() >= deadline || (acknowledge === undefined && !final && !this.matches(api))) throw new SwapStorageError();
    };
    check();
    let evidence: Evidence | undefined;
    if (acknowledge !== undefined) {
      if (!record.status || record.status !== acknowledge) return 'changed';
    } else {
      if (final && record.status) return record.status;
      // Only the read-only part races the timeout. A late RPC cannot write or clear the receipt.
      let expired = false;
      try {
        evidence = await swapRead(inspect(api, this.address, record, () => {
          if (expired) throw new SwapStorageError();
          check();
        }));
      } finally {
        expired = true;
      }
    }
    return navigator.locks.request('fearless-pending-sora-swaps', async (): Promise<SwapReceiptStatus> => {
      const records = await read();
      const current = checked(records[this.key]);
      check();
      if (!current || current.hash !== hash || current.nonce !== record.nonce || current.expiresAt !== record.expiresAt ||
          current.status !== record.status || current.block !== record.block) return 'changed';
      if (acknowledge !== undefined) {
        const { [this.key]: _removed, ...rest } = records;
        await storage.set({ pendingSoraSwaps: rest });
        if (await this.stored()) throw new SwapStorageError();
        return 'cleared';
      }
      if (!evidence) return current.status ?? 'pending';
      const updated = { ...record, ...evidence };
      await storage.set({ pendingSoraSwaps: { ...records, [this.key]: updated } });
      const saved = await this.stored();
      if (!sameReceipt(updated, saved)) throw new SwapStorageError();
      return updated.status;
    });
  }

  async remember(api: Runtime, tx: Runtime) {
    try {
      const hash = soraTransactionHash(tx.hash.toHex());
      const nonce = tx.nonce.toNumber();
      if (!tx.isSigned || !hash || !validNumber(nonce) || !tx.era.isMortalEra || !this.matches(api)) throw new SwapStorageError();
      const period = tx.era.asMortalEra.period.toNumber();
      // A head read after signing gives a conservative upper bound on the mortal era.
      const height = (await swapRead<Runtime>(api.rpc.chain.getHeader())).number.toNumber();
      if (!validNumber(height) || !validNumber(period) || period < 4 || period > 65536 ||
          !validNumber(height + period) || !this.matches(api)) throw new SwapStorageError();
      const record = { hash, nonce, expiresAt: height + period };
      // Serialize the read/modify/write across tabs and background workers. Never overwrite an earlier attempt.
      await navigator.locks.request('fearless-pending-sora-swaps', async () => {
        const records = await read();
        if (records[this.key] !== undefined) throw new SwapStorageError();
        await storage.set({ pendingSoraSwaps: { ...records, [this.key]: record } });
        const written = checked((await read())[this.key]);
        if (!sameReceipt(record, written)) throw new SwapStorageError();
        this.pending = record;
      });
    } catch { throw new SwapStorageError(); }
  }

  // The popup may disappear before the background can deliver its response. Retain the
  // verified result until a visible popup or the recovery panel explicitly acknowledges it.
  async finalize(hash: string | undefined, status: 'succeeded' | 'failed'): Promise<boolean> {
    const pending = this.pending;
    if (!pending || !hash || hash !== pending.hash) return false;
    return navigator.locks.request('fearless-pending-sora-swaps', async () => {
      const records = await read();
      const record = checked(records[this.key]);
      if (!sameReceipt(pending, record)) return false;
      const updated = { ...pending, status };
      await storage.set({ pendingSoraSwaps: { ...records, [this.key]: updated } });
      const saved = await this.stored();
      return sameReceipt(updated, saved);
    });
  }

  async discardRejected() {
    const pending = this.pending;
    if (!pending) return;
    await navigator.locks.request('fearless-pending-sora-swaps', async () => {
      const records = await read();
      const record = checked(records[this.key]);
      if (!sameReceipt(pending, record)) return;
      const { [this.key]: _removed, ...rest } = records;
      await storage.set({ pendingSoraSwaps: rest });
      if (await this.stored()) throw new SwapStorageError();
    });
  }
}
