import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';

import { storage } from '@extension-base/stores/Storage';
import { bitcoinAddressKey, isBitcoinAddress } from '@/util/bitcoin';

// Bind each choice to the public first BIP84 receive address (including its network).
// A locked wallet can check this without deriving any keys.
function recoveryKey(primary: string) {
  if (!isBitcoinAddress(primary)) throw new Error('invalid_bitcoin_primary');
  const digest = sha256(new TextEncoder().encode(bitcoinAddressKey(primary)));
  return `bitcoinBip49:${bytesToHex(digest)}` as const;
}

export async function readBitcoinRecovery(primary: string): Promise<boolean> {
  const key = recoveryKey(primary);
  return (await storage.get([key]))[key] === true;
}

export async function includesWrappedBitcoin(primary: string): Promise<boolean> {
  // Missing preferences and unavailable storage never authorize additional queries.
  return readBitcoinRecovery(primary).catch(() => false);
}

export async function setBitcoinRecovery(primary: string, enabled: boolean): Promise<void> {
  await storage.set({ [recoveryKey(primary)]: enabled });
}
