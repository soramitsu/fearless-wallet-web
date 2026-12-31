import { getAccountAccessErrorLocaleKey, getTransferErrorLocaleKey } from '@/helpers/transferErrors';
import en from '@/locales/en/translation.json';
import { nexusKeyMessages } from '@/locales/nexusKeyMessages';

describe('transfer error locale mapping', () => {
  it('maps known fail-closed transfer errors to specific UI messages', () => {
    expect(getTransferErrorLocaleKey('bitcoin_transfer_disabled')).toBe('assets.bitcoinTransfersDisabled');
    expect(getTransferErrorLocaleKey('iroha_transfer_disabled')).toBe('assets.irohaTransfersDisabled');
    expect(getTransferErrorLocaleKey('unsupported_solana_asset')).toBe('assets.unsupportedSolanaTokenTransfer');
  });

  it('says why an Iroha address in another format of the network cannot be paid', () => {
    expect(getTransferErrorLocaleKey('iroha_recipient_address_retired')).toBe('nexusKey.recipientRetired');
    expect(getTransferErrorLocaleKey('iroha_recipient_address_newer')).toBe('nexusKey.recipientNewer');
    for (const { nexusKey } of Object.values(nexusKeyMessages)) {
      expect(nexusKey.recipientRetired).not.toBe(nexusKey.recipientUnavailable);
      expect(nexusKey.recipientNewer).not.toBe(nexusKey.recipientRetired);
    }
  });

  it('maps every Solana send outcome to a specific message', () => {
    expect(getTransferErrorLocaleKey('solana_recipient_program')).toBe('assets.solanaRecipientProgram');
    expect(getTransferErrorLocaleKey('solana_recipient_token_account')).toBe('assets.solanaRecipientTokenAccount');
    expect(getTransferErrorLocaleKey('solana_amount_below_rent')).toBe('assets.solanaAmountBelowRent');
    expect(getTransferErrorLocaleKey('solana_previous_send_pending')).toBe('assets.solanaPreviousSendPending');
    expect(getTransferErrorLocaleKey('solana_insufficient_sol_for_fee')).toBe('assets.solanaInsufficientSolForFee');
    expect(getTransferErrorLocaleKey('solana_transfer_disabled')).toBe('common.featureOff');
  });

  it('names a key that waits for a password instead of a generic fee error', () => {
    expect(getTransferErrorLocaleKey('legacy_password_required')).toBe('migration.legacyPasswordRequired');
    expect(getTransferErrorLocaleKey('previous_password_required')).toBe('accountAccess.previousPasswordRequired');
    expect(getTransferErrorLocaleKey('ton_seed_needs_previous_password')).toBe(
      'accountAccess.previousPasswordRequired'
    );
    expect(getAccountAccessErrorLocaleKey(new Error('legacy_password_required'))).toBe(
      'migration.legacyPasswordRequired'
    );
    expect(getAccountAccessErrorLocaleKey(new Error('ton_seed_needs_previous_password'))).toBe(
      'accountAccess.previousPasswordRequired'
    );
    expect(getAccountAccessErrorLocaleKey(new Error('wrong_password'))).toBeUndefined();
    expect(getAccountAccessErrorLocaleKey(undefined)).toBeUndefined();
  });

  it('sends an EVM transfer refused by its reviewed fee back to the fee review', () => {
    expect(getTransferErrorLocaleKey('transfer_fee_changed')).toBe('assets.transferFeeChanged');
    expect(getTransferErrorLocaleKey('transfer_fee_approval_required')).toBe('assets.transferFeeApprovalRequired');
    expect(getTransferErrorLocaleKey('transfer_fee_unavailable')).toBe('assets.transferFeeApprovalRequired');
  });

  it('keeps a route whose earlier send is unresolved or still running from being offered', () => {
    expect(getTransferErrorLocaleKey('cross_chain_previous_send_unresolved')).toBe('assets.transactionStatusUnknown');
    expect(getTransferErrorLocaleKey('cross_chain_send_in_progress')).toBe('assets.transactionPending');
  });

  it('says that an earlier Bitcoin or Solana send went through when that stopped the new one', () => {
    for (const code of ['bitcoin_previous_send_confirmed', 'solana_previous_send_confirmed'])
      expect(getTransferErrorLocaleKey(code)).toBe('assets.evmPreviousSendConfirmed');
    expect(en.assets.evmPreviousSendConfirmed).toMatch(/went through\. Nothing new was sent/u);
  });

  it('says why an EVM transfer stopped at an earlier send of the account', () => {
    expect(getTransferErrorLocaleKey('evm_previous_send_pending')).toBe('assets.evmPreviousSendPending');
    expect(getTransferErrorLocaleKey('evm_previous_send_confirmed')).toBe('assets.evmPreviousSendConfirmed');
    expect(getTransferErrorLocaleKey('evm_previous_send_cancelled')).toBe('assets.evmPreviousSendCancelled');
    expect(getTransferErrorLocaleKey('evm_previous_send_unverified')).toBe('assets.evmPreviousSendUnverified');
    expect(getTransferErrorLocaleKey('evm_no_previous_send')).toBe('assets.evmNoPreviousSend');
    for (const key of ['evmPreviousSendCancelled', 'evmPreviousSendUnverified', 'evmNoPreviousSend', 'evmCancelPreviousSend', 'evmCancelPreviousSendConfirm', 'evmCancelSent'])
      expect(en.assets).toHaveProperty(key);
    // The cancel's confirmation says what it costs and when it can work.
    expect(en.assets.evmCancelPreviousSendConfirm).toMatch(/network fee.*only succeeds if the earlier transfer has not gone through/u);
  });

  it('offers no direct Substrate send while an earlier one from the account on that network is unresolved or running', () => {
    expect(getTransferErrorLocaleKey('substrate_previous_send_unresolved')).toBe('assets.transactionStatusUnknown');
    expect(getTransferErrorLocaleKey('substrate_send_in_progress')).toBe('assets.transactionPending');
  });

  it('explains a route refused because its runtime is not a reviewed one', () => {
    expect(getTransferErrorLocaleKey('cross_chain_runtime_not_reviewed')).toBe('assets.crossChainRouteUnavailable');
    expect(getTransferErrorLocaleKey('cross_chain_runtime_call_index_mismatch')).toBe('assets.crossChainRouteUnavailable');
  });

  it('explains a route refused because the node encoded the call differently or the fee asset is not confirmed', () => {
    expect(getTransferErrorLocaleKey('cross_chain_call_layout_mismatch')).toBe('assets.crossChainRouteUnavailable');
    expect(getTransferErrorLocaleKey('cross_chain_call_layout_not_reviewed')).toBe('assets.crossChainRouteUnavailable');
    expect(getTransferErrorLocaleKey('cross_chain_fee_asset_unavailable')).toBe('assets.crossChainRouteUnavailable');
  });

  it('explains a route refused because the connected node is not a reviewed host', () => {
    expect(getTransferErrorLocaleKey('cross_chain_rpc_endpoint_not_reviewed')).toBe('assets.crossChainRouteUnavailable');
  });

  it('falls back to the generic fee error for unknown or missing transfer errors', () => {
    expect(getTransferErrorLocaleKey(undefined)).toBe('common.estimateFeeError');
    expect(getTransferErrorLocaleKey('invalid_iroha_amount')).toBe('common.estimateFeeError');
    // The EVM and Bitcoin quotes report this key themselves.
    expect(getTransferErrorLocaleKey('common.estimateFeeError')).toBe('common.estimateFeeError');
    // A key without a translation would be shown to the user as the key itself.
    expect(en.common.estimateFeeError).toBe("Couldn't estimate fee");
  });
});
