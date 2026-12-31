import type { SolanaParsedAccount } from '@extension-base/services/solana-rpc-service';
import { SPL_TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS } from '@/util/solanaAddress';

const SPL_MINT_BYTES = 82;
export const SOLANA_TOKEN_ACCOUNT_BYTES = 165;
// One account type byte follows the base account, then a type and a length of two bytes each before every extension.
const EXTENDED_ACCOUNT_BYTES = SOLANA_TOKEN_ACCOUNT_BYTES + 1;
const EXTENSION_HEADER_BYTES = 4;

// Extensions that change neither the amount that arrives nor the accounts a checked transfer needs.
const PLAIN_MINT_EXTENSIONS = new Set([
  'metadataPointer', 'tokenMetadata', 'groupPointer', 'tokenGroup', 'groupMemberPointer', 'tokenGroupMember',
  'mintCloseAuthority', 'permanentDelegate', 'confidentialTransferMint',
]);
// Data bytes of the token account extensions that a plain checked transfer can carry.
const ACCOUNT_EXTENSION_BYTES: Readonly<Record<string, number>> = Object.freeze({
  immutableOwner: 0,
  transferFeeAmount: 8,
  transferHookAccount: 1,
  pausableAccount: 0,
  cpiGuard: 1,
  memoTransfer: 1,
  confidentialTransferAccount: 295,
});

type State = Record<string, unknown>;
type Extension = { name: string; state: State };

export type SolanaTokenRules = {
  /** The size of a new associated account for the mint, which sets its rent. */
  accountBytes: number;
  /** The issuer must thaw every new account before it can receive the token. */
  newAccountsFrozen: boolean;
};

const record = (value: unknown): State => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as State : {});

function parsedExtensions(account: SolanaParsedAccount): Extension[] | null {
  const extensions = record(record(record(account.data).parsed).info).extensions ?? [];
  if (!Array.isArray(extensions)) return null;
  const parsed = extensions.map((entry) => ({ name: record(entry).extension, state: record(record(entry).state) }));
  if (parsed.some(({ name }) => typeof name !== 'string') || new Set(parsed.map(({ name }) => name)).size !== parsed.length) return null;

  return parsed as Extension[];
}

const isFreeTransfer = (fee: unknown): boolean => {
  const { maximumFee, transferFeeBasisPoints } = record(fee);

  return Number.isInteger(transferFeeBasisPoints) && (transferFeeBasisPoints === 0 || maximumFee === 0);
};

/**
 * Whether a plain checked transfer moves this mint's exact amount, from the mint as the node reports it now. Throws the
 * reason when it does not. The node reports an extension it cannot read as a mint larger than its listed extensions,
 * or under a name that is not known here: both are refused.
 */
export function readTokenRules(mint: SolanaParsedAccount): SolanaTokenRules {
  const extensions = parsedExtensions(mint);
  if (!extensions) throw new Error('unsupported_solana_asset');
  if (!extensions.length) {
    if (mint.space !== SPL_MINT_BYTES) throw new Error('unsupported_solana_asset');

    return {
      accountBytes: mint.owner === TOKEN_2022_PROGRAM_ADDRESS ? EXTENDED_ACCOUNT_BYTES + EXTENSION_HEADER_BYTES : SOLANA_TOKEN_ACCOUNT_BYTES,
      newAccountsFrozen: false,
    };
  }
  if (mint.owner !== TOKEN_2022_PROGRAM_ADDRESS || typeof mint.space !== 'number' || mint.space <= EXTENDED_ACCOUNT_BYTES) {
    throw new Error('unsupported_solana_asset');
  }

  // Every associated account records that its owner cannot change.
  let accountBytes = EXTENDED_ACCOUNT_BYTES + EXTENSION_HEADER_BYTES;
  let newAccountsFrozen = false;
  const addAccountExtension = (name: string) => { accountBytes += EXTENSION_HEADER_BYTES + ACCOUNT_EXTENSION_BYTES[name]; };
  for (const { name, state } of extensions) {
    switch (name) {
      case 'nonTransferable':
        throw new Error('solana_token_non_transferable');
      case 'transferFeeConfig':
        // Either fee may apply, depending on the epoch in which the transfer lands.
        if (!isFreeTransfer(state.olderTransferFee) || !isFreeTransfer(state.newerTransferFee)) throw new Error('solana_token_transfer_fee');
        addAccountExtension('transferFeeAmount');
        break;
      case 'confidentialTransferFeeConfig':
        // It only repeats the public fee for confidential transfers, which this wallet does not make.
        if (!extensions.some((extension) => extension.name === 'transferFeeConfig')) throw new Error('solana_token_rule_unknown');
        break;
      case 'transferHook':
        if (state.programId !== null) throw new Error('solana_token_transfer_hook');
        addAccountExtension('transferHookAccount');
        break;
      case 'pausableConfig':
        if (state.paused !== false) throw new Error('solana_token_paused');
        addAccountExtension('pausableAccount');
        break;
      case 'defaultAccountState':
        if (state.accountState !== 'initialized' && state.accountState !== 'frozen') throw new Error('solana_token_rule_unknown');
        newAccountsFrozen = state.accountState === 'frozen';
        break;
      case 'interestBearingConfig':
      case 'scaledUiAmountConfig':
        // The amounts wallets show are not the amounts a transfer moves.
        throw new Error('solana_token_scaled_amount');
      default:
        if (!PLAIN_MINT_EXTENSIONS.has(name)) throw new Error('solana_token_rule_unknown');
    }
  }

  return { accountBytes, newAccountsFrozen };
}

/** Unknown extensions, and sizes that do not match the listed ones, cannot be treated as plain checked transfers. */
export function supportedTokenAccountExtensions(account: SolanaParsedAccount): boolean {
  const extensions = parsedExtensions(account);
  if (!extensions) return false;
  if (!extensions.length) return account.space === SOLANA_TOKEN_ACCOUNT_BYTES;
  if (account.owner === SPL_TOKEN_PROGRAM_ADDRESS || extensions.some(({ name }) => !Object.hasOwn(ACCOUNT_EXTENSION_BYTES, name))) return false;

  return account.space === extensions.reduce(
    (bytes, { name }) => bytes + EXTENSION_HEADER_BYTES + ACCOUNT_EXTENSION_BYTES[name], EXTENDED_ACCOUNT_BYTES);
}

/** Why an existing account refuses a plain incoming transfer, or undefined when it takes one. */
export function incomingTransferRefusal(account: SolanaParsedAccount): string | undefined {
  for (const { name, state } of parsedExtensions(account) ?? []) {
    if (name === 'memoTransfer' && state.requireIncomingTransferMemos !== false) return 'solana_recipient_requires_memo';
    if (name === 'confidentialTransferAccount' && state.allowNonConfidentialCredits !== true) return 'solana_recipient_token_account';
  }
}
