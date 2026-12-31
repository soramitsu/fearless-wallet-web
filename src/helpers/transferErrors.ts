import type { BasicTxResponse } from '@extension-base/background/types/types';

// A missing result cannot tell us whether a transaction reached the network.
export const TRANSFER_CONFIRMATION_LOST = 'transfer_confirmation_lost';

export function lostTransferConfirmation(): BasicTxResponse {
  return { status: false, outcome: 'unknown', errors: [{ message: TRANSFER_CONFIRMATION_LOST }] };
}

// Send outcomes the background reports by code, shared by
// the Send screen (quote errors) and the result screen (send failures).
export const SEND_ERROR_LOCALE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  iroha_signing_algorithm_unavailable: 'nexusKey.signingUnavailable',
  iroha_recipient_algorithm_unavailable: 'nexusKey.recipientUnavailable',
  // The network changed its address format. Nothing was signed.
  iroha_recipient_address_retired: 'nexusKey.recipientRetired',
  iroha_recipient_address_newer: 'nexusKey.recipientNewer',
  bitcoin_amount_below_dust: 'assets.bitcoinAmountBelowDust',
  bitcoin_broadcast_ambiguous: 'assets.bitcoinBroadcastUnconfirmed',
  bitcoin_broadcast_rejected: 'assets.bitcoinBroadcastRejected',
  bitcoin_insufficient_spendable: 'assets.bitcoinInsufficientSpendable',
  bitcoin_previous_send_pending: 'assets.bitcoinPreviousSendPending',
  bitcoin_previous_send_unconfirmed: 'assets.bitcoinPreviousSendUnconfirmed',
  // The earlier send went through although its result was never shown. Nothing was signed; the next send goes.
  bitcoin_previous_send_confirmed: 'assets.evmPreviousSendConfirmed',
  bitcoin_too_many_inputs: 'assets.bitcoinTooManyInputs',
  // An earlier EVM send of the account on the network may still be included, or the network could not be asked.
  // Nothing was signed. For the same transfer the response carries the earlier hash and an unknown outcome.
  evm_previous_send_pending: 'assets.evmPreviousSendPending',
  // The earlier EVM send went through, and this was another transfer: nothing was signed. The next one is sent.
  evm_previous_send_confirmed: 'assets.evmPreviousSendConfirmed',
  // The earlier EVM send was cancelled: its cancel was included. Nothing was signed; the next send goes.
  evm_previous_send_cancelled: 'assets.evmPreviousSendCancelled',
  // The earlier EVM send's nonce is used and no receipt shows by what, so it may have gone through. Nothing was signed;
  // the next send goes.
  evm_previous_send_unverified: 'assets.evmPreviousSendUnverified',
  // A cancel was asked with no earlier EVM send left to cancel on the network. Nothing was signed.
  evm_no_previous_send: 'assets.evmNoPreviousSend',
  iroha_previous_send_pending: 'assets.irohaPreviousSendPending',
  // As for Bitcoin.
  iroha_previous_send_confirmed: 'assets.evmPreviousSendConfirmed',
  // As for an expired TON message.
  iroha_previous_send_unverified: 'assets.evmPreviousSendUnverified',
  invalid_bitcoin_recipient: 'assets.incorrectAddress',
  invalid_solana_recipient: 'assets.incorrectAddress',
  solana_amount_below_rent: 'assets.solanaAmountBelowRent',
  solana_broadcast_ambiguous: 'assets.solanaBroadcastUnconfirmed',
  solana_broadcast_signature_mismatch: 'assets.solanaBroadcastUnconfirmed',
  solana_insufficient_funds: 'assets.insufficientBalanceGeneric',
  solana_insufficient_sol_for_fee: 'assets.solanaInsufficientSolForFee',
  solana_insufficient_token_balance: 'assets.insufficientBalanceGeneric',
  solana_token_transfer_fee: 'assets.solanaTokenTransferFee',
  solana_token_transfer_hook: 'assets.solanaTokenTransferHook',
  solana_token_paused: 'assets.solanaTokenPaused',
  solana_token_non_transferable: 'assets.solanaTokenNonTransferable',
  solana_token_scaled_amount: 'assets.solanaTokenScaledAmount',
  solana_token_rule_unknown: 'assets.solanaTokenRuleUnknown',
  solana_token_recipient_not_approved: 'assets.solanaTokenRecipientNotApproved',
  solana_recipient_requires_memo: 'assets.solanaRecipientRequiresMemo',
  solana_token_plan_changed: 'assets.solanaPlanChanged',
  solana_token_source_limit: 'assets.solanaSourceLimit',
  solana_previous_send_pending: 'assets.solanaPreviousSendPending',
  solana_previous_send_unverified: 'assets.solanaPreviousSendUnverified',
  // As for Bitcoin.
  solana_previous_send_confirmed: 'assets.evmPreviousSendConfirmed',
  solana_recipient_off_curve: 'assets.solanaRecipientOffCurve',
  solana_recipient_program: 'assets.solanaRecipientProgram',
  solana_recipient_token_account: 'assets.solanaRecipientTokenAccount',
  solana_recipient_token_account_frozen: 'assets.solanaRecipientTokenAccountFrozen',
  solana_sender_below_rent: 'assets.solanaSenderBelowRent',
  solana_simulation_failed: 'assets.solanaSimulationFailed',
  solana_transaction_expired: 'assets.solanaTransactionExpired',
  solana_transaction_failed: 'assets.solanaTransactionFailed',
  solana_transfer_disabled: 'common.featureOff',
  ton_recipient_requires_memo: 'assets.tonRecipientRequiresMemo',
  ton_transfer_review_required: 'assets.solanaPlanChanged',
  ton_broadcast_ambiguous: 'assets.tonBroadcastUnconfirmed',
  ton_previous_send_pending: 'assets.tonPreviousSendPending',
  ton_previous_send_processed: 'assets.tonPreviousSendProcessed',
  // The earlier TON message has expired, as far as the network tells. Nothing was signed; the next send goes.
  ton_previous_send_unverified: 'assets.evmPreviousSendUnverified',
  ton_send_record_unavailable: 'assets.tonSendRecordUnavailable',
});

// What the Send screen says for a recipient address in another format of the network, before any quote.
export const IROHA_RECIPIENT_FORMAT_KEYS: Readonly<Record<string, string>> = Object.freeze({
  retired: SEND_ERROR_LOCALE_KEYS.iroha_recipient_address_retired,
  newer: SEND_ERROR_LOCALE_KEYS.iroha_recipient_address_newer,
});

// The account is in the wallet but its key waits for a password or phrase (Account access). Every screen
// that shows one of these offers "Unlock this account".
export const ACCOUNT_ACCESS_ERROR_LOCALE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  legacy_password_required: 'migration.legacyPasswordRequired',
  previous_password_required: 'accountAccess.previousPasswordRequired',
  ton_seed_needs_previous_password: 'accountAccess.previousPasswordRequired',
});

// Only these literal codes may cross the local EVM signing boundary. A
// provider or key library can include sensitive inputs in a thrown value.
// Read a data property once, without invoking accessors or coercion hooks.
export function publicEvmTransferError(error: unknown): string {
  let message: unknown = error;
  if (error !== null && typeof error === 'object') {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(error, 'message');
      message = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    } catch {
      return 'transfer_failed';
    }
  }

  switch (message) {
    case 'legacy_password_required':
    case 'previous_password_required':
    case 'ton_seed_needs_previous_password':
    case 'transfer_fee_approval_required':
    case 'transfer_fee_changed':
    case 'transfer_fee_unavailable':
    case 'evm_previous_send_pending':
    case 'evm_no_previous_send':
    case 'Wallet changed during transfer. Start again after unlocking.':
      return message;
    default:
      return 'transfer_failed';
  }
}

/** The message key for an Account access error, or undefined for any other error. */
export function getAccountAccessErrorLocaleKey(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;

  return typeof message === 'string' && Object.hasOwn(ACCOUNT_ACCESS_ERROR_LOCALE_KEYS, message)
    ? ACCOUNT_ACCESS_ERROR_LOCALE_KEYS[message] : undefined;
}

const TRANSFER_ERROR_LOCALE_KEYS: Record<string, string> = {
  ...SEND_ERROR_LOCALE_KEYS,
  transfer_fee_changed: 'assets.transferFeeChanged',
  transfer_fee_approval_required: 'assets.transferFeeApprovalRequired',
  // An EVM send whose populated transaction carries no fee to compare with the reviewed one. Nothing was sent.
  transfer_fee_unavailable: 'assets.transferFeeApprovalRequired',
  ...ACCOUNT_ACCESS_ERROR_LOCALE_KEYS,
  bitcoin_transfer_disabled: 'assets.bitcoinTransfersDisabled',
  iroha_transfer_disabled: 'assets.irohaTransfersDisabled',
  // A reset or upgraded Iroha network needs a wallet release pinned to it.
  iroha_network_reset: 'assets.irohaTransfersDisabled',
  iroha_network_identity_unavailable: 'assets.irohaTransfersDisabled',
  iroha_node_protocol_unsupported: 'assets.irohaTransfersDisabled',
  unsupported_solana_asset: 'assets.unsupportedSolanaTokenTransfer',
  cross_chain_network_unavailable: 'assets.crossChainRuntimeUnavailable',
  cross_chain_runtime_unavailable: 'assets.crossChainRuntimeUnavailable',
  cross_chain_provider_temporarily_disabled: 'assets.crossChainProviderDisabled',
  cross_chain_signable_account_required: 'assets.crossChainSignableAccountRequired',
  cross_chain_mobile_signer_mismatch: 'assets.crossChainSignableAccountRequired',
  cross_chain_amount_below_reviewed_minimum: 'assets.crossChainAmountBelowMinimum',
  cross_chain_amount_below_runtime_minimum: 'assets.crossChainAmountBelowMinimum',
  cross_chain_runtime_capability_missing: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_execution_drift: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_genesis_mismatch: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_minimum_unavailable: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_registration_drift: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_registration_missing: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_not_reviewed: 'assets.crossChainRouteUnavailable',
  cross_chain_runtime_call_index_mismatch: 'assets.crossChainRouteUnavailable',
  // The node encoded the reviewed call differently from its independently written layout.
  cross_chain_call_layout_mismatch: 'assets.crossChainRouteUnavailable',
  cross_chain_call_layout_not_reviewed: 'assets.crossChainRouteUnavailable',
  // The registry does not confirm the pinned fee asset of the origin runtime.
  cross_chain_fee_asset_unavailable: 'assets.crossChainRouteUnavailable',
  // The wallet is connected to a node that is not a reviewed host of that chain.
  cross_chain_rpc_endpoint_not_reviewed: 'assets.crossChainRouteUnavailable',
  // An earlier send of this route may still be included; sending again could move the funds twice.
  cross_chain_previous_send_unresolved: 'assets.transactionStatusUnknown',
  cross_chain_send_in_progress: 'assets.transactionPending',
  // The same for an earlier direct send from this account on this network.
  substrate_previous_send_unresolved: 'assets.transactionStatusUnknown',
  substrate_send_in_progress: 'assets.transactionPending',
};

// The generic message; a fee quote that fails with it can simply be asked again.
const ESTIMATE_FEE_ERROR = 'common.estimateFeeError';

function getTransferErrorLocaleKey(message: string | undefined): string {
  if (!message || !Object.hasOwn(TRANSFER_ERROR_LOCALE_KEYS, message)) return ESTIMATE_FEE_ERROR;

  return TRANSFER_ERROR_LOCALE_KEYS[message] ?? ESTIMATE_FEE_ERROR;
}

export { ESTIMATE_FEE_ERROR };

export { getTransferErrorLocaleKey };
