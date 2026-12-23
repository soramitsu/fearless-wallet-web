import { captureWalletResetGuard, WalletResetContextChanged } from '@extension-base/api/walletResetGuard';
import type State from '@extension-base/background/handlers/State';
import { includesWrappedBitcoin } from '@/util/bitcoinRecovery';

export function captureBitcoinSession(state: State) {
  const revision = state.keyringService.currentAccountRevision;
  const assertCurrent = captureWalletResetGuard(state);
  return () => {
    assertCurrent();
    if (revision !== state.keyringService.currentAccountRevision) throw new WalletResetContextChanged();
  };
}

export function guardBitcoinScope(primary: string, includeWrapped: boolean, assertCurrent: () => void) {
  return async () => {
    if (includeWrapped !== (await includesWrappedBitcoin(primary))) throw new Error('transfer_fee_approval_required');
    assertCurrent();
  };
}
