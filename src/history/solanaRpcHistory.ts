import { createClusterBoundSolanaRpcClient, type SolanaRpcNetwork } from '@extension-base/services/solana-rpc-service';
import type { HistoryElement } from '@/interfaces';

// The public devnet node serves ten transaction details per short rate-limit window.
const RECENT_SIGNATURES = 10;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lamports(value: unknown): bigint {
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid_solana_history_lamports');
  return BigInt(value);
}

function tokenTotal(rows: unknown, owner: string, mint: string): bigint {
  if (!Array.isArray(rows)) throw new Error('invalid_solana_history_token_balances');
  let sum = 0n;
  for (const row of rows) {
    if (!record(row) || typeof row.mint !== 'string') throw new Error('invalid_solana_history_token_balance');
    if (row.mint !== mint) continue;
    // Historical RPC records can omit owner. It is unsafe to infer the owner from the other side: authorities can change.
    if (typeof row.owner !== 'string') throw new Error('solana_history_owner_unavailable');
    if (row.owner !== owner) continue;
    const amount = record(row.uiTokenAmount) ? row.uiTokenAmount.amount : undefined;
    if (typeof amount !== 'string' || !/^\d+$/.test(amount)) throw new Error('invalid_solana_history_token_amount');
    sum += BigInt(amount);
  }
  return sum;
}

function movement(tx: unknown, signature: string, owner: string, mint?: string): HistoryElement | null {
  if (!record(tx) || !record(tx.meta) || !record(tx.transaction) || !record(tx.transaction.message) ||
    !Array.isArray(tx.transaction.signatures) || tx.transaction.signatures[0] !== signature ||
    !Array.isArray(tx.transaction.message.accountKeys) || !('err' in tx.meta) || typeof tx.blockTime !== 'number' || !Number.isSafeInteger(tx.blockTime)) {
    throw new Error('invalid_solana_history_transaction');
  }
  const { meta } = tx;
  let change: bigint;
  if (mint) {
    change = tokenTotal(meta.postTokenBalances, owner, mint) - tokenTotal(meta.preTokenBalances, owner, mint);
  } else {
    const index = tx.transaction.message.accountKeys.findIndex((key) => key?.pubkey === owner);
    if (index < 0 || !Array.isArray(meta.postBalances) || !Array.isArray(meta.preBalances)) {
      throw new Error('invalid_solana_history_balance');
    }
    change = lamports(meta.postBalances[index]) - lamports(meta.preBalances[index]);
  }
  if (change === 0n) return null;
  return {
    id: signature, address: owner, blockHash: signature, extrinsicHash: signature,
    timestamp: tx.blockTime.toString(), success: meta.err === null,
    transfer: {
      amount: (change < 0n ? -change : change).toString(), fee: lamports(meta.fee).toString(),
      from: change < 0n ? owner : '', to: change > 0n ? owner : '',
    },
  };
}

/** Recent confirmed activity from the same genesis-bound nodes as balance and send. For incoming SPL transfers
 * the recipient token account can be in the transaction without its owner, so its signatures are needed as well. */
export async function fetchSolanaRpcHistory(
  network: SolanaRpcNetwork, owner: string, mint?: string, rpcUrls?: string[]
): Promise<HistoryElement[]> {
  const rpc = createClusterBoundSolanaRpcClient({ network, rpcUrls, failover: { maxDelayMs: 12_000 } });
  const accounts = mint ? await rpc.getTokenAccountsByOwner(owner, { mint }) : [];
  const signatures = new Map<string, number>();
  for (const address of [owner, ...accounts.map(({ pubkey }) => pubkey)]) {
    for (const { signature, slot } of await rpc.getRecentSignatures(address, RECENT_SIGNATURES)) signatures.set(signature, slot);
  }
  const latest = [...signatures].sort((a, b) => b[1] - a[1]).slice(0, RECENT_SIGNATURES);
  const history: HistoryElement[] = [];
  // Public nodes throttle bursts of getTransaction; only two requests run at once.
  for (let i = 0; i < latest.length; i += 2) {
    const entries = await Promise.all(latest.slice(i, i + 2).map(async ([signature]) =>
      movement(await rpc.getHistoryTransaction(signature), signature, owner, mint)
    ));
    for (const entry of entries) if (entry) history.push(entry);
  }
  return history;
}
