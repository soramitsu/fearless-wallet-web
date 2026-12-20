import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { storage } from '@extension-base/stores/Storage';
import {
  CrossChainSendLedger,
  assertNoUnresolvedSend,
  assertSendAvailable,
  type CrossChainSendResolutionApi,
  type SendRoute,
} from '@/cross-chain/sendLedger';

/**
 * Substrate sends whose outcome is not known yet, kept in wallet storage across background restarts: cross-chain sends
 * under their reviewed route, direct sends under `substrate:<genesis>` (see `substrateSendRoute`).
 */
export const sendsInDoubtLedger = new CrossChainSendLedger({
  load: async () => (await storage.get(['crossChainSendsInDoubt'])).crossChainSendsInDoubt,
  save: (records) => storage.set({ crossChainSendsInDoubt: records }),
});

/**
 * Where a direct send from an account on a network is recorded. An account's nonces count per chain, so the network is
 * its genesis, and the account is its public key in one encoding, whatever prefix the caller wrote it with.
 */
export function substrateSendRoute(address: string, chainId: string): SendRoute {
  let account = address;

  try {
    account = encodeAddress(decodeAddress(address), 42);
  } catch {
    // Not an SS58 or hex account: signing refuses it, and its record stays under the text it came with.
  }

  const genesis = String(chainId).toLowerCase();

  return { address: account, routeId: `substrate:${genesis}`, originNet: genesis };
}

/**
 * What the Send screen checks before it offers a direct send: no send of this account is running and no earlier send
 * from it on this network may still be included. One that is already final is reported by the send itself.
 */
export async function assertSubstrateSendAvailable(
  address: string,
  chainId: string,
  api: unknown,
  ledger: CrossChainSendLedger = sendsInDoubtLedger
): Promise<void> {
  const route = substrateSendRoute(address, chainId);

  await assertSendAvailable(
    ledger,
    route,
    api as CrossChainSendResolutionApi,
    'substrate_send_in_progress',
    'substrate_previous_send_unresolved'
  );
}

/**
 * Refuses a direct send while an earlier one from this account on this network may still be included, with that
 * send's hash. One whose nonce was used is reported the same way once, and then forgotten.
 */
export async function assertNoUnresolvedSubstrateSend(
  address: string,
  chainId: string,
  api: unknown,
  ledger: CrossChainSendLedger = sendsInDoubtLedger
): Promise<void> {
  await assertNoUnresolvedSend(
    ledger,
    substrateSendRoute(address, chainId),
    api as CrossChainSendResolutionApi,
    'substrate_previous_send_unresolved'
  );
}
