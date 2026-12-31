import { Address } from '@ton/core';
import type State from '@extension-base/background/handlers/State';
import type { FWKeyringMeta } from '@extension-base/types';

// A universal wallet is indexed by its primary account, while TON providers need the V4R2 contract.
export function tonAccount(state: State, address: string) {
  const { keyringService } = state;
  const stored = keyringService.tonKeyring.accountSubject.value[address];
  if (stored?.walletContract) {
    return { walletContract: stored.walletContract, publicKey: stored.publicKey, universal: undefined };
  }

  const account = keyringService.getAllMainAccounts?.().find((entry) => entry.address === address);
  const meta = account?.meta as FWKeyringMeta | undefined;
  const hex = meta?.tonPublicKeyHex;
  if (!meta?.tonAddress || !hex || !/^[0-9a-f]{64}$/iu.test(hex)) return undefined;
  const publicKey = Uint8Array.from(Buffer.from(hex, 'hex'));
  const walletContract = keyringService.tonKeyring.createContractV4(publicKey);
  if (!Address.isFriendly(meta.tonAddress)) return undefined;
  const parsed = Address.parseFriendly(meta.tonAddress);
  // Canonical addresses include the workchain and work across browser and native Buffer implementations.
  if (parsed.isTestOnly || parsed.address.toRawString() !== walletContract.address.toRawString()) return undefined;

  return { walletContract, publicKey, universal: meta };
}
