import { exportUniversalWalletSecret } from '@extension-base/services/keyring-service/UniversalWalletPassword';
import type State from '@extension-base/background/handlers/State';
import type { FWKeyringMeta } from '@extension-base/types';
import { deriveUniversalTonPair, TonKeyringError } from '@/util/tonKeyring';

// Send and TON Connect must both derive the key behind the reviewed V4R2 address.
// The caller uses it synchronously and clears the secret in a finally block.
export function verifiedUniversalTonPair(state: State, primary: string, meta: FWKeyringMeta, publicKey: Uint8Array) {
  const { seed, passphrase } = exportUniversalWalletSecret(
    state.keyringService, { address: primary, walletEcosystem: meta.walletEcosystem }, 'ton', meta
  );
  const pair = deriveUniversalTonPair({ mnemonic: seed, passphrase });
  if (publicKey.length !== 32 || !publicKey.every((byte, i) => pair.publicKey[i] === byte)) {
    pair.secretKey.fill(0);
    throw new TonKeyringError('ton_key_mismatch');
  }

  return pair;
}
