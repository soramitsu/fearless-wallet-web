import type { NetworkJson } from '@extension-base/types';
import type { SoraHistoryElement, TonEventTokens, TonHistorySnapshot } from '@/interfaces';
import { TON_ID } from '@/consts/currencies';
import { SORA_REWARD_ASSET, SORA_VAL_ASSET_ID, SORA_XOR_ASSET_ID } from '@/consts/sora';
import { SEC1 } from '@/consts/time';

// Account pages are replaced as a unit. Check all rows before publishing any of them.
function isHistoryTimestamp(value: unknown): boolean {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return false;
  return Number.isFinite(new Date(Number(value) * SEC1).getTime());
}

export function isSoraPage(nodes: unknown, address: string): nodes is SoraHistoryElement[] {
  return Array.isArray(nodes) && nodes.every((row: SoraHistoryElement) =>
    row?.address === address && typeof row.id === 'string' && isHistoryTimestamp(row.timestamp) &&
    typeof row.execution?.success === 'boolean'
  );
}

export function isTonPage(page: unknown): page is TonEventTokens {
  // The background always supplies the native bucket on success, even for an empty account.
  if (!page || typeof page !== 'object' || !(TON_ID in page) || !Array.isArray(page[TON_ID])) return false;
  return Object.values(page).every((events) =>
    Array.isArray(events) && events.every((event) => isHistoryTimestamp(event?.timestamp))
  );
}

// A popup can still be talking to the previous worker during an update.
export function tonHistorySnapshot(reply: TonHistorySnapshot | TonEventTokens | undefined): TonHistorySnapshot | undefined {
  if (!reply || typeof reply !== 'object') return;
  if ('stale' in reply && typeof reply.stale === 'boolean') {
    const { events, fetchedAt, stale } = reply;
    if (!isTonPage(events) || typeof fetchedAt !== 'number' || !Number.isSafeInteger(fetchedAt) ||
        fetchedAt < 0 || fetchedAt > Date.now()) return;
    return { events, fetchedAt, stale };
  }
  if (isTonPage(reply)) return { events: reply, fetchedAt: Date.now(), stale: false };
}

// Routes can contain the registry ID or the on-chain currency ID. Unlisted tokens
// keep their own ID so their transfers never appear under the native asset.
export function soraHistoryAssetId(assets: NetworkJson['assets'], id: string): string {
  if (assets.some((asset) => asset.id === id)) return id;
  return assets.find((asset) => asset.currencyId === id)?.id ?? id;
}

// The writer and staking views must agree even when registry IDs differ from portfolio group IDs.
export function soraHistoryAssets(assets: NetworkJson['assets'] = []) {
  const reward = assets.find((asset) => asset.symbol?.toLowerCase() === SORA_REWARD_ASSET);
  return {
    nativeAsset: assets.find((asset) => asset.isUtility)?.id ?? SORA_XOR_ASSET_ID,
    rewardAsset: reward?.id ?? SORA_VAL_ASSET_ID,
    reward,
  };
}
