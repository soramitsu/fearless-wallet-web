import { previousSendResponse, type ReportTransfer } from '@extension-base/api/previousSend';
import { storage } from '@extension-base/stores/Storage';
import {
  CrossChainSendLedger,
  assertNoUnresolvedSend,
  assertSendAvailable,
  type CrossChainSendResolutionApi,
  type SendOrigin,
} from '@/cross-chain/sendLedger';

export { substrateSendRoute } from '@/cross-chain/sendLedger';

/**
 * Substrate sends whose outcome is not known yet, kept in wallet storage across background restarts: cross-chain sends
 * under their reviewed route, direct sends and SORA operations under `substrate:<genesis>` (see `substrateSendRoute`).
 * One gate covers them all per account and chain (see `SendOrigin`).
 */
export const sendsInDoubtLedger = new CrossChainSendLedger({
  load: async () => (await storage.get(['crossChainSendsInDoubt'])).crossChainSendsInDoubt,
  save: (records) => storage.set({ crossChainSendsInDoubt: records }),
});

/** The account on a network, as the gate sees it: `network` is the network's name, `chainId` its genesis. */
export function substrateSendOrigin(address: string, chainId: string, network?: string): SendOrigin {
  return { address, genesis: String(chainId), ...(network ? { network } : {}) };
}

/**
 * What the Send screen checks before it offers a direct send: no send of this account on this network is running and
 * no earlier send from it there, by any route, may still be included. One that is already final is reported by the
 * send itself.
 */
export async function assertSubstrateSendAvailable(
  address: string,
  chainId: string,
  api: unknown,
  network?: string,
  ledger: CrossChainSendLedger = sendsInDoubtLedger
): Promise<void> {
  await assertSendAvailable(
    ledger,
    substrateSendOrigin(address, chainId, network),
    api as CrossChainSendResolutionApi,
    'substrate_send_in_progress',
    'substrate_previous_send_unresolved'
  );
}

/**
 * Refuses a direct send while an earlier send from this account on this network, by any route, may still be included,
 * with that send's hash. One that is final is reported the same way once, and forgotten when a page has the report.
 */
export async function assertNoUnresolvedSubstrateSend(
  address: string,
  chainId: string,
  api: unknown,
  network?: string,
  report?: ReportTransfer,
  ledger: CrossChainSendLedger = sendsInDoubtLedger
): Promise<void> {
  await assertNoUnresolvedSend(
    ledger,
    substrateSendOrigin(address, chainId, network),
    api as CrossChainSendResolutionApi,
    'substrate_previous_send_unresolved',
    (error) => report?.(previousSendResponse(error))
  );
}
