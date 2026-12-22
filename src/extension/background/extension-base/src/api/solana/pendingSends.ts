import { ed25519 } from '@noble/curves/ed25519';
import { base58Decode, base58Encode } from '@polkadot/util-crypto';
import { storage } from '@extension-base/stores/Storage';
import { withJournalLock } from '@extension-base/stores/JournalLock';
import { isConfirmedSolanaStatus } from '@extension-base/services/solana-rpc-service';
import type { SolanaRpcClient, SolanaRpcNetwork } from '@extension-base/services/solana-rpc-service';
import { parseSolanaSerializedTransaction } from '@/util/solanaTransaction';

/**
 * A signed Solana transaction recorded before it is broadcast and kept until
 * the network proves its outcome: the signature landed (successfully or not),
 * or its blockhash expired so it can never land.
 *
 * A Solana transaction cannot be made to conflict with an earlier one, so while
 * a record is unresolved the wallet refuses to sign a new send from the same
 * account; it only rebroadcasts the identical signed bytes. The record holds
 * only public data, never key material.
 */
export type SolanaPendingSend = {
  accountAddress: string;
  // On-chain sender identity is shared by aliases of the same imported key.
  senderAddress?: string;
  createdAt: number;
  lastValidBlockHeight: number;
  network: SolanaRpcNetwork;
  /** A node refused it, and the user was told that nothing was sent. It is not sent again. */
  refused?: true;
  signature: string;
  transactionBase64: string;
};

export type SolanaPendingSendStore = {
  list: () => Promise<SolanaPendingSend[]>;
  refuse: (signature: string, network: SolanaRpcNetwork) => Promise<void>;
  remove: (signatures: string[], network?: SolanaRpcNetwork) => Promise<void>;
  save: (record: SolanaPendingSend) => Promise<void>;
};

export type SolanaPendingSendClient = Pick<SolanaRpcClient, 'resolveSignatures' | 'sendRawTransaction'>;

export { isConfirmedSolanaStatus };

// An expiry means "nothing was sent" only when two distinct hosts each proved it, and only while the record is young
// enough for the public nodes to still hold its history (about 9 h on api.mainnet-beta, 22 h on Solana Vibe Station,
// 50 h on PublicNode, measured 2026-10-24; 6 h on the shortest-lived supplier behind Pocket, measured 2026-12-21).
// One host's "no trace" can come from a backend that lacks the history.
export const SOLANA_EXPIRY_PROOF_HOSTS = 2;
export const SOLANA_EXPIRY_TRUST_MS = 6 * 60 * 60_000;

/** Whether the public nodes should still hold the record's history, so a second host can still prove its expiry. */
export function isCheckableSolanaExpiry(createdAt: unknown, now: number): boolean {
  return (
    typeof createdAt === 'number' &&
    Number.isSafeInteger(createdAt) &&
    createdAt <= now &&
    now - createdAt < SOLANA_EXPIRY_TRUST_MS
  );
}

export function isCorroboratedSolanaExpiry(provingHosts: number, createdAt: unknown, now: number): boolean {
  return provingHosts >= SOLANA_EXPIRY_PROOF_HOSTS && isCheckableSolanaExpiry(createdAt, now);
}

const isPendingSend = (value: unknown): value is SolanaPendingSend => {
  if (typeof value !== 'object' || value === null) return false;

  const record = value as Record<string, unknown>;

  return (
    typeof record.accountAddress === 'string' &&
    typeof record.signature === 'string' &&
    typeof record.transactionBase64 === 'string' &&
    Number.isSafeInteger(record.lastValidBlockHeight) && Number(record.lastValidBlockHeight) >= 0 &&
    (record.network === 'mainnet' || record.network === 'devnet')
  );
};

export function createStorageSolanaPendingSendStore(
  backend: Pick<typeof storage, 'get' | 'set'> = storage
): SolanaPendingSendStore {
  const read = async (): Promise<SolanaPendingSend[]> => {
    const { solanaPendingSends } = await backend.get(['solanaPendingSends']);

    if (solanaPendingSends === undefined) return [];
    if (!Array.isArray(solanaPendingSends) || !solanaPendingSends.every(isPendingSend))
      throw new Error('Invalid saved pending transaction records.');
    return solanaPendingSends;
  };
  // Serialise read-modify-write across every store over this storage, so two sends never drop each other's record.
  const update = (change: (records: SolanaPendingSend[]) => SolanaPendingSend[]): Promise<void> =>
    withJournalLock(backend, 'solanaPendingSends', async () => backend.set({ solanaPendingSends: change(await read()) }));

  return {
    list: read,
    refuse: (signature, network) => update((records) => records.map((record) =>
      record.signature === signature && record.network === network ? { ...record, refused: true } : record)),
    remove: (signatures, network) => update((records) => records.filter((record) =>
      !signatures.includes(record.signature) || (network !== undefined && record.network !== network)
    )),
    // Keep the original evidence for an identical retry. Never evict unresolved
    // transactions merely because other accounts added more pending sends.
    save: (record) => update((records) =>
      records.some((existing) => existing.signature === record.signature && existing.network === record.network)
        ? records : [...records, record]
    ),
  };
}

let defaultStore: SolanaPendingSendStore | undefined;

export const getDefaultSolanaPendingSendStore = (): SolanaPendingSendStore =>
  (defaultStore ??= createStorageSolanaPendingSendStore());

/**
 * Splits pending sends into paid, resolved, unverified and still in flight. A
 * record is paid once its signature is confirmed without an error: the user
 * hears of it before anything new is sent. It is resolved once nothing was and
 * can be paid: it is confirmed as failed, or two distinct hosts have each finalized past its
 * last valid block height and still have no trace of it, after which the bytes
 * can never be included again (`SolanaRpcClient.resolveSignatures` holds the
 * per-node rule), and the record is young enough to trust that (see
 * `isCorroboratedSolanaExpiry`). An expiry proved by fewer hosts stays in
 * flight while a second host can still check it: one host's "no trace" can
 * come from a backend that lacks the history, and releasing the record then
 * would let the next send pay again. Only a record too old (or undated) for
 * that check is unverified: it can be released so sends are never blocked for
 * good, but the transaction may have landed. A signature seen only at `processed` may still
 * be dropped with its fork and land later, so it stays in flight. Lookup
 * failures keep a record in flight. In-flight transactions are rebroadcast
 * unchanged, which is idempotent and helps them land before they expire; one
 * that a host already proved expired is not, since it can no longer land, and
 * neither is one that a node refused, since the user was told so.
 */
export async function resolveSolanaPendingSends(
  records: SolanaPendingSend[],
  client: SolanaPendingSendClient,
  assertCurrent?: () => void,
  rebroadcast = true,
  now: () => number = Date.now
): Promise<Record<'paid' | 'resolved' | 'unresolved' | 'unverified', SolanaPendingSend[]>> {
  assertCurrent?.();
  if (!records.length) return { paid: [], resolved: [], unresolved: [], unverified: [] };

  try {
    const resolutions = await client.resolveSignatures(
      records.map(({ lastValidBlockHeight, signature }) => ({ lastValidBlockHeight, signature }))
    );
    assertCurrent?.();
    const paid: SolanaPendingSend[] = [];
    const resolved: SolanaPendingSend[] = [];
    const unresolved: SolanaPendingSend[] = [];
    const unverified: SolanaPendingSend[] = [];
    const judgedAt = now();
    const inFlight: SolanaPendingSend[] = [];

    records.forEach((record, index) => {
      const resolution = resolutions[index];

      if (resolution?.state === 'landed') (resolution.status?.err ? resolved : paid).push(record);
      else if (resolution?.state !== 'expired') {
        unresolved.push(record);
        if (!record.refused) inFlight.push(record);
      } else if (!isCheckableSolanaExpiry(record.createdAt, judgedAt)) unverified.push(record);
      else (isCorroboratedSolanaExpiry(resolution.provingHosts, record.createdAt, judgedAt) ? resolved : unresolved).push(record);
    });

    await Promise.all(
      (rebroadcast ? inFlight : []).map(async ({ transactionBase64 }) => {
        assertCurrent?.();
        try {
          await client.sendRawTransaction(transactionBase64, { maxRetries: 0, skipPreflight: true }, assertCurrent);
        } catch {
          assertCurrent?.();
        }
      })
    );

    return { paid, resolved, unresolved, unverified };
  } catch {
    // A lookup/broadcast failure preserves evidence, but must not hide reset.
    assertCurrent?.();
    return { paid: [], resolved: [], unresolved: records, unverified: [] };
  }
}

// Legacy records did not store a canonical sender. The signed message carries
// its fee payer; verify the envelope instead of trusting its old UI account ID.
export function legacySolanaPendingSender(record: SolanaPendingSend): string | undefined {
  try {
    const bytes = Uint8Array.from(atob(record.transactionBase64), char => char.charCodeAt(0));
    const parsed = parseSolanaSerializedTransaction(bytes);
    const signature = bytes.slice(parsed.signaturesOffset, parsed.signaturesOffset + 64);
    const sender = parsed.accountKeys[0];
    if (base58Encode(signature) !== record.signature || !ed25519.verify(signature, parsed.messageBytes, base58Decode(sender)))
      return undefined;
    return sender;
  } catch { return undefined; }
}
