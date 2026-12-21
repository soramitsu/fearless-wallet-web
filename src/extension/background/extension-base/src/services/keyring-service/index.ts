import {
  isEthereumAddress,
  base64Decode,
  keyExtractSuri,
  mnemonicToMiniSecret,
  mnemonicGenerate,
  mnemonicValidate,
  sr25519PairFromSeed,
} from '@polkadot/util-crypto';
import { accounts as accountsObservable } from '@subwallet/ui-keyring/observable/accounts';
import { addresses as addressesObservable } from '@subwallet/ui-keyring/observable/addresses';
import { BehaviorSubject, Subject } from 'rxjs';
import WalletConnectRetiredSessions, { sessionIsApproved } from '@extension-base/stores/WalletConnectRetiredSessions';
import CurrentAccountStore, { CurrentAccountContextChanged, type CurrentAccountState } from '@extension-base/stores/CurrentAccountStore';
import { decodePair } from '@polkadot/keyring/pair/decode';
import { hexToU8a, u8aEq, u8aToHex } from '@polkadot/util';
import { keyring } from '@subwallet/ui-keyring';
import AccountsStore from '@extension-base/stores/Accounts';
import { ecdsaPairKeys } from '@extension-base/stores/EcdsaAccountRecords';
import BaseExtensionStore from '@extension-base/stores/BaseExtension';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import KeyringStore from '@extension-base/stores/KeyringStore';
import KeyringStoreWeb from '@extension-base/stores/KeyringStoreWeb';
import { WEB_PASSWORD_RECORD_KEY } from '@extension-base/stores/WebPasswordRecord';
import { TonKeyringService } from './TonKeyring';
import { isEthereumAddressRemembered as isAccountEthereumAddress } from './EthereumAddressCheck';
import { commitMasterEncryptedCopy, upgradeLegacyAccountPassword } from './LegacyPasswordUpgrade';
import { alreadyPersistedAccountStore, isCurrentAccountPair, updateAccountMetadata } from './AccountMetadata';
import { removePublicAddress, updatePublicAddress, type PublicAddressUpdateOptions } from './AddressMetadata';
import { importLocalAccount } from './LocalAccountImport';
import { decodeJsonAccount } from './JsonAccountImport';
import { walletResetMutation } from './WalletReset';
import { enrollLegacyAccountNetworks } from './LegacyNetworkEnrollment';
import {
  commitRestoredWalletPhrase,
  prefetchedFundsProbe,
  readRestoredWalletPhrase,
  waitsForDerivationPath,
} from './RestoredWalletPath';
import {
  AccountAccessService,
  decodesWithPassword,
  isMasterPasswordPair,
  needsLegacyPasswordMigration,
  summarizeLegacyPasswordAccounts,
} from './AccountAccess';
import { LEGACY_PASSWORD_REQUIRED, PREVIOUS_PASSWORD_REQUIRED } from './AccountAccessErrors';
import {
  accountStoreKey,
  deletedWalletId,
  deletedWalletKey,
  readDeletedWallet,
  summarizeDeletedWallets,
  walletAddressIdentity,
  walletRecordKeys,
  type DeletedWallet,
} from './DeletedWallets';
import { commitMasterPasswordChange } from './MasterPasswordChange';
import { upgradePasswordVerifier } from './PasswordVerifier';
import { WalletSecurityProvenance, withoutWalletSecurityClaims } from './WalletSecurityProvenance';
import {
  createSubstratePairFromUri,
  substratePasswordAccounts,
  substratePasswordRecoveryAttempts,
  type SubstratePasswordRule,
} from './SubstratePassword';
import {
  checkWatchedUniversalWalletNetworks,
  findUniversalWalletLegacyNetworks,
  probeUniversalWalletLegacyAccounts,
  withArrivedUniversalWalletNetworks,
  withLegacyUniversalWalletAccounts,
  universalWalletNetworkAddress,
  withProtectedUniversalWalletAccounts,
  type UniversalWalletFundsProbe,
  type UniversalWalletSwitchOutcome,
} from './UniversalWalletPassword';
import type { TonStoreAccount } from '@extension-base/stores/TonStore';
import type { EventService } from '@extension-base/services';
import type {
  AccountAccessStatus,
  DecryptForCosignerData,
  DeletedWalletSummary,
  EncryptByCosignerData,
  FinalEncryptedStructure,
  LegacyPasswordAccountSummary,
  RequestChangePassword,
  RequestExportSeed,
  RequestGenerateMnemonic,
  RequestMigratePassword,
  RequestRawSeedAvailable,
  RequestRecoverAccountWithPassword,
  RequestRecoverAccountWithPhrase,
  RequestUnlockExtension,
  RequestUniversalWalletPasswordPath,
  RequestValidateMnemonic,
  ResponseExportPrivateKey,
  ResponseExportSeed,
  ResponseRecoverAccountWithPassword,
  ResponseRecoverAccountWithPhrase,
  ResponseRestoreDeletedWallet,
  ResponseUniversalWalletPasswordPath,
  ResponseUniversalWalletWatchedCheck,
  SubstratePasswordAccountInfo,
  UniversalWalletPasswordStatus,
} from '../../background/types/types';
import type { FWKeyringMeta } from '@extension-base/types';
import type { KeypairType } from '@subwallet/keyring/types';
import type { KeyringAddressType, KeyringItemType } from '@subwallet/ui-keyring/types';
import type { KeyringPair, KeyringPair$Json } from '@subwallet/keyring/types';
import { decryptForCosigner, encryptForCosigners } from '@/sora/cosigner';
import { WalletEcosystem } from '@/interfaces';
import { isSameString } from '@/helpers';
import { IS_EXTENSION } from '@/consts/global';
import { ETHEREUM_DEFAULT_DERIVATION_PATH } from '@/consts/derivationPath';
import { decodeMnemonicFromJsonBackup } from '@/util/keyringJson';
import { isAcceptableNewMasterPassword } from '@/util/masterPasswordPolicy';
import { TonKeyringError, type TonImportChoice } from '@/util/tonKeyring';
import { buildWebUniversalWalletMigrationSnapshot } from '@/util/universalWalletKeyringMigration';
import { withUniversalWalletKeyringMeta } from '@/util/universalWalletKeyringMeta';
import { deriveUniversalWalletNetworkFields } from '@/util/universalWalletKeyringFields';
import {
  openUniversalWalletPassphrase,
  sealUniversalWalletPassphrase,
  suriPassword,
  universalWalletLegacyNetworks,
  type UniversalWalletPasswordNetwork,
} from '@/util/universalWalletPassphrase';

export type WordCount = 12 | 15 | 18 | 21 | 24;

const WORD_COUNTS: readonly number[] = [12, 15, 18, 21, 24];

/** Compare the exact JS strings without stopping at a mismatch. UTF-8 encoding
 * would replace different unpaired surrogates with the same character. */
function sameSessionPassword(typed: string, session: string): boolean {
  if (!session) return false;
  let difference = typed.length === session.length ? 0 : 1;

  for (let index = 0; index < Math.max(typed.length, session.length); index += 1) {
    const left = index < typed.length ? typed.charCodeAt(index) : 0;
    const right = index < session.length ? session.charCodeAt(index) : 0;
    difference |= left ^ right;
  }

  return difference === 0;
}

type LegacyMigrationResult = 'migrated' | 'wrong_password' | 'not_found' | 'storage_failed';

// Polkadot's decodePair returns views into the decrypted plaintext, which after the public key also holds the
// recovery-phrase entropy that it does not return. The plaintext runs from the secret key to the end of a buffer of
// its own (naclSecretboxOpen allocates it), so this zeroes all of it, the entropy included.
function zeroDecodedPair({ secretKey }: { secretKey: Uint8Array }) {
  new Uint8Array(secretKey.buffer, secretKey.byteOffset).fill(0);
}

// Resolves once every wallet write queued so far has landed, and rejects if one of them failed.
async function flushWalletWrites(): Promise<void> {
  if (IS_EXTENSION) return BaseExtensionStore.flush();

  const results = await Promise.allSettled([BaseWebStore.flush(), KeyringStoreWeb.flush()]);
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) throw failure.reason;
}

export class KeyringService {
  readonly lockSubject = new Subject<void>();
  readonly authenticatedSubject = new Subject<void>();
  clearProtocolSession?: () => Promise<void>;
  private sessionExpiryCheck?: () => void;

  // Runs only after storage has committed a password change or a reset. A throw or rejection here must not stop
  // memory from following that commit or turn it into a reported failure, so this never throws or rejects. It
  // resolves false when the clear failed.
  private startProtocolSessionClear(): Promise<boolean> {
    try {
      return Promise.resolve(this.clearProtocolSession?.()).then(() => true, () => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  setSessionExpiryCheck(check: () => void): void {
    this.sessionExpiryCheck = check;
  }

  private readonly currentAccountStore = new CurrentAccountStore();
  readonly tonKeyring = new TonKeyringService(this);
  readonly currentAccountSubject = new BehaviorSubject<CurrentAccountState>(null);
  readonly currentAccountReady: Promise<void>;

  private accountsStore?: AccountsStore;
  private accountAccess?: AccountAccessService;
  private password = '';
  // Opened Universal Wallet passwords, by account and sealed record; cleared whenever the keyring locks.
  private universalPassphraseCache?: Map<string, string>;

  private get universalPassphrases(): Map<string, string> {
    return this.universalPassphraseCache ??= new Map();
  }
  private walletSecurityProvenance?: WalletSecurityProvenance;

  private get securityProvenance(): WalletSecurityProvenance {
    return this.walletSecurityProvenance ??= new WalletSecurityProvenance();
  }

  getAccountCreationMeta(suri: string, meta: FWKeyringMeta, requireFreshGeneration = false): FWKeyringMeta {
    return this.securityProvenance.accountMetadata(suri, meta, requireFreshGeneration);
  }
  private authenticationRevision = 0;
  // Counts locks only. An unlock or a password change keeps it.
  private lockRevision = 0;
  private selectionRevision = 0;
  private selectionRequestRevision = 0;
  private enrollmentEpoch = 0;
  private enrollmentWork: Promise<void> = Promise.resolve();
  private enrollmentGate: (address: string) => boolean = () => true;
  private universalWalletFundsProbe?: UniversalWalletFundsProbe;
  private resetting = false;
  private resetRevision = 0;
  private resetWork?: Promise<boolean>;

  private get access(): AccountAccessService {
    return (this.accountAccess ??= new AccountAccessService(this));
  }

  // Public completion seam, like waitForLegacyNetworkEnrollment: unlock never awaits the TON check.
  waitForAccessScan(): Promise<void> {
    return this.access.waitForScan();
  }

  // Public completion seam for lifecycle qualification; normal unlock never
  // awaits optional account generation or requires it to succeed.
  waitForLegacyNetworkEnrollment(): Promise<void> {
    return this.enrollmentWork ?? Promise.resolve();
  }

  // Accounts the gate refuses keep exactly the networks they have (LegacyExposureService holds back
  // accounts that may be exposed until the security notice is acknowledged).
  // Checks the no-password address of a network a password wallet is about to gain (rule: keep it when funded or
  // unchecked). Without a probe every such address counts as unchecked.
  setUniversalWalletFundsProbe(probe: UniversalWalletFundsProbe): void {
    this.universalWalletFundsProbe = probe;
  }

  setLegacyNetworkEnrollmentGate(gate: (address: string) => boolean): void {
    this.enrollmentGate = gate;
  }

  // For the gate's owner, once it allows more accounts. Does nothing while the wallet is locked.
  resumeLegacyNetworkEnrollment(): void {
    this.scheduleLegacyNetworkEnrollment();
  }

  private scheduleLegacyNetworkEnrollment(): void {
    if (!this.password || (!IS_EXTENSION && KeyringStoreWeb.readOnly)) return;
    const password = this.password;
    const epoch = (this.enrollmentEpoch ?? 0) + 1;
    this.enrollmentEpoch = epoch;
    const isCurrent = () => this.enrollmentEpoch === epoch && this.password === password &&
      (IS_EXTENSION || !KeyringStoreWeb.readOnly);
    this.enrollmentWork = (this.enrollmentWork ?? Promise.resolve()).catch(() => {}).then(async () => {
      // Start after the successful unlock response can be delivered.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!isCurrent()) return;
      for (const account of this.getAccounts()) {
        if (!isCurrent()) return;
        // Asked per account at the time of use: an acknowledgement may arrive while this runs.
        if (this.enrollmentGate && !this.enrollmentGate(account.address)) continue;
        const pair = this.getPair(account.address);
        if (!pair) continue;
        try {
          await this.verifyStandardPathRestore(pair, password, isCurrent);
          // A linked Ethereum account follows its wallet: it gains nothing while the wallet's key waits for its path.
          if (this.linkedWalletWaitsForPath(pair)) continue;
          await enrollLegacyAccountNetworks(pair, password, isCurrent, undefined, {
            passphrase: () => this.universalWalletPassphraseCandidates(pair.address)[0] ?? '',
            probe: this.universalWalletFundsProbe,
          });
        } catch { /* Retry on a later unlock. */ }
        // Old addresses a password wallet moved away from are looked at again on every unlock (an EVM child is
        // covered by its parent).
        const isLinkedChild = this.getAllAccounts().some(({ address: other, meta }) =>
          other !== pair.address && isSameString((meta as FWKeyringMeta).ethereumAddress ?? '', pair.address));
        if (!isCurrent() || isLinkedChild) continue;
        try { await this.checkWatchedUniversalWalletAccounts(pair.address); } catch { /* Retry on a later unlock. */ }
      }
    }).catch(() => {});
  }

  // Restores before this version left every Ethereum key unverified, also one at the standard path Fearless makes
  // each Ethereum key at. Its words need no path from the person.
  private async verifyStandardPathRestore(pair: KeyringPair, password: string, isCurrent: () => boolean): Promise<void> {
    if (pair.type !== 'ethereum' || !waitsForDerivationPath(pair)) return;

    const stored = await readRestoredWalletPhrase(pair, password);
    const copy = stored && isCurrent() ? this.pairFromPhrase(pair, stored.phrase) : undefined;

    if (!stored || !copy) return;
    copy.lock();
    await commitRestoredWalletPhrase(pair, stored.snapshot, isCurrent);
  }

  private linkedWalletWaitsForPath(pair: KeyringPair): boolean {
    return isEthereumAddress(pair.address) && this.getAccounts().some(({ address, meta }) =>
      !isEthereumAddress(address) && isSameString(meta.ethereumAddress ?? '', pair.address) &&
      waitsForDerivationPath(this.getPair(address)));
  }

  constructor(eventService: EventService) {
    this.currentAccountReady = eventService.waitCryptoReady.then(() => this.restoreCurrentAccount());
    void this.currentAccountReady.catch(() => console.error('Could not restore the selected account'));
  }

  // A failed read rejects instead of leaving start-up waiting; start-up calls this again.
  async restoreCurrentAccount(): Promise<void> {
    // Concurrent startup retries are reads, not competing user choices.
    const request = this.selectionRequestRevision ?? 0;
    const currentAccount = await this.currentAccountStore.readSelection();
    let retired = false;
    let unconfirmed = false;
    if (currentAccount?.isMobile && currentAccount.wcTopic) {
      try {
        // A cancelled mobile selection whose compensation failed cannot regain
        // authority after worker restart, even if the SDK retains its old session.
        retired = !sessionIsApproved(await new WalletConnectRetiredSessions().readPolicy(), currentAccount.wcTopic);
      } catch {
        // A retirement record that cannot be read or parsed leaves this mobile wallet unselected,
        // without writing, instead of keeping every start from opening the wallet.
        console.error('Could not read the WalletConnect retirement record');
        unconfirmed = true;
      }
    }
    if (this.selectionRequestRevision !== request) return;
    if (retired) {
      if (!IS_EXTENSION && KeyringStoreWeb.readOnly) {
        this.selectionRevision = this.currentAccountRevision + 1;
        this.currentAccountSubject.next(null);
        return;
      }
      await this.setCurrentAccount(null, undefined, () => {});
      return;
    }
    this.selectionRevision = this.currentAccountRevision + 1;
    this.currentAccountSubject.next(unconfirmed ? null : currentAccount);
  }

  get addressSubject() {
    return addressesObservable.subject;
  }

  get accountSubject() {
    return accountsObservable.subject;
  }

  get hasAccounts() {
    return this.getAllAccounts().length !== 0 || this.tonKeyring.getAccounts().length !== 0;
  }

  get hasMasterPassword() {
    return keyring.keyring.hasMasterPassword;
  }

  get keyringIsLocked() {
    this.sessionExpiryCheck?.();
    // A failed SDK lock can leave its own flag clear after local revocation.
    return this.hasMasterPassword && (!this.password || keyring.keyring.isLocked);
  }

  getPassword(): string {
    this.sessionExpiryCheck?.();
    return this.password;
  }

  // The master password for a recovery that starts now. It reads empty once the wallet has locked since, also after an
  // unlock with the same password, and it enforces an overdue auto-lock. A password change keeps the session open, so a
  // recovery waiting behind one reads the new password.
  private sessionPasswordReader(): () => string {
    const revision = this.lockRevision ?? 0;

    return () => {
      const password = this.getPassword();

      return (this.lockRevision ?? 0) === revision ? password : '';
    };
  }

  /**
   * An export that hands a wallet page a secret, or a copy encrypted under the password it sends, needs the password
   * typed for that export. An unlocked session alone is not enough: any script running in a wallet page could
   * otherwise read every phrase and key without a prompt. The web wallet's emergency export decrypts with the typed
   * password itself, which may be an earlier one, so it only needs one to be typed.
   */
  assertExportPassword(password: unknown): asserts password is string {
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly) {
      if (typeof password !== 'string' || password === '') throw new TonKeyringError('wrong_password');
      return;
    }
    const session = this.getPassword();

    // A locked wallet says so whatever was typed, as the TON vault always has.
    if (!session) throw new TonKeyringError('keyring_locked');
    if (typeof password !== 'string' || !sameSessionPassword(password, session)) throw new TonKeyringError('wrong_password');
  }

  get currentAccountRevision(): number {
    return this.selectionRevision ?? 0;
  }

  get isResetting(): boolean {
    return !!this.resetting;
  }

  get walletResetRevision(): number {
    return this.resetRevision ?? 0;
  }

  get walletAuthenticationRevision(): number {
    return this.authenticationRevision ?? 0;
  }

  private removingAccounts = new Set<string>();
  private removalRevisions = new Map<string, number>();

  private async withAccountRemoval(
    addresses: string[], beforeRemoval: (() => Promise<void>) | undefined, operation: () => Promise<void>
  ): Promise<void> {
    const identities = addresses.map(walletAddressIdentity);
    this.removingAccounts ??= new Set();
    this.removalRevisions ??= new Map();
    for (const address of identities) {
      this.removingAccounts.add(address);
      this.removalRevisions.set(address, (this.removalRevisions.get(address) ?? 0) + 1);
    }
    try {
      await beforeRemoval?.();
      // The handler supplies State's callback to clear Sora/context too. Direct
      // service callers still cannot leave a removed wallet selected.
      if (identities.includes(walletAddressIdentity(this.currentAccountSubject?.value?.address ?? ''))) await this.setCurrentAccount(null);
      await operation();
    } finally {
      identities.forEach((address) => this.removingAccounts.delete(address));
    }
  }

  async setCurrentAccount(
    currentAccountData: CurrentAccountState,
    onCommitted?: (account: CurrentAccountState) => void,
    assertCurrent?: () => void,
    onRecoveryState?: (account: CurrentAccountState) => void
  ): Promise<void> {
    const address = currentAccountData?.address ? walletAddressIdentity(currentAccountData.address) : undefined;
    const resetRevision = this.resetRevision ?? 0;
    const removalRevision = address ? this.removalRevisions?.get(address) ?? 0 : 0;
    const assertAvailable = () => {
      if (address && (this.resetting || (this.resetRevision ?? 0) !== resetRevision ||
        this.removingAccounts?.has(address) || (this.removalRevisions?.get(address) ?? 0) !== removalRevision))
        throw new CurrentAccountContextChanged();
    };
    assertAvailable();
    const previous = this.currentAccountSubject.value;
    const request = (this.selectionRequestRevision ?? 0) + 1;
    this.selectionRequestRevision = request;
    // A pending choice invalidates earlier selection-bound work immediately.
    this.selectionRevision = this.currentAccountRevision + 1;
    const publish = (value: CurrentAccountState) => {
      this.selectionRevision = this.currentAccountRevision + 1;
      this.currentAccountSubject.next(value);
    };
    await this.currentAccountStore.select(currentAccountData, (committed) => {
      publish(committed);
      onCommitted?.(committed);
    }, () => {
      assertAvailable();
      if (assertCurrent) {
        if (this.selectionRequestRevision !== request || this.currentAccountSubject.value !== previous)
          throw new CurrentAccountContextChanged();
        assertCurrent();
      }
    }, () => {
      publish(null);
      onRecoveryState?.(null);
    }, (value) => {
      if (this.currentAccountSubject.value !== previous) {
        publish(value);
        onRecoveryState?.(value);
      }
    });
  }

  settleCurrentAccount(): Promise<void> {
    return this.currentAccountStore.settleSelection();
  }

  // ui-keyring's loadAll() works once per service worker: it ends by initialising its
  // options, which throws on any later call (Keyring.js in @subwallet/ui-keyring 0.1.14).
  // After a failed read, the stored accounts are read again through the same store.
  loadAll() {
    if (this.accountsStore) return this.accountsStore.reloadAll();

    const store = new AccountsStore();
    keyring.loadAll({
      store,
      type: 'sr25519',
      password_store: IS_EXTENSION ? new KeyringStore() : new KeyringStoreWeb(),
    });
    this.accountsStore = store;
    return store.allLoaded;
  }

  getAccounts() {
    return keyring.getAccounts().map((item) => ({ ...item, meta: item.meta as FWKeyringMeta }));
  }

  getAddresses() {
    return keyring.getAddresses().map((item) => ({ ...item, meta: item.meta as FWKeyringMeta }));
  }

  getAllAccounts() {
    return [...this.getAccounts(), ...this.getAddresses()];
  }

  getAllSubstrateAccounts() {
    return this.getAllAccounts().filter(
      ({ address, meta }) =>
        !isAccountEthereumAddress(address) &&
        meta.walletEcosystem !== WalletEcosystem.Bitcoin &&
        meta.walletEcosystem !== WalletEcosystem.Solana &&
        meta.walletEcosystem !== WalletEcosystem.Iroha
    );
  }

  getAllEthereumAccounts() {
    return this.getAllAccounts().filter(({ address }) => isAccountEthereumAddress(address));
  }

  // A linked EVM child is displayed with its parent. An independently imported
  // EVM account must remain selectable even when no Substrate parent exists.
  getAllMainAccounts() {
    const accounts = this.getAllAccounts();
    const linkedEthereumAddresses = new Set(accounts
      .filter(({ address }) => !isAccountEthereumAddress(address))
      .map(({ meta }) => (meta.ethereumAddress as string | undefined)?.toLowerCase())
      .filter(Boolean));
    const mainAccounts = accounts
      .filter(({ address }) => !isAccountEthereumAddress(address) || !linkedEthereumAddresses.has(address.toLowerCase()))
      .map((account) => isAccountEthereumAddress(account.address) ? {
        ...account,
        meta: { ...account.meta, walletEcosystem: WalletEcosystem.Evm, ethereumAddress: account.address },
      } : account);
    return [...mainAccounts, ...this.tonKeyring.getAccounts()];
  }

  triggerWalletsSubscription(address: string, walletEcosystem: WalletEcosystem) {
    if (walletEcosystem === 'ton') {
      const accountsSubject = this.tonKeyring.accountSubject;

      accountsSubject.next(accountsSubject.getValue());

      return;
    }

    if (this.getAddress(address)) {
      addressesObservable.subject.next(addressesObservable.subject.getValue());

      return;
    }

    accountsObservable.subject.next(accountsObservable.subject.getValue());
  }

  async addAccount(
    suri: string,
    meta: FWKeyringMeta,
    walletEcosystem: WalletEcosystem,
    type?: KeypairType,
    tonImport?: TonImportChoice | boolean,
    requireFreshGeneration = false,
    substratePasswordRule: SubstratePasswordRule = 'nfkd'
  ) {
    if (typeof tonImport === 'boolean') requireFreshGeneration = tonImport;
    // A secret URI that starts with a path has no phrase or seed. The keyring would derive it from the
    // public development phrase, whose keys anyone can sign with.
    if (suri.trim().startsWith('/')) throw new Error('A recovery phrase or seed is required.');
    meta = this.getAccountCreationMeta(suri, meta, requireFreshGeneration);
    // Only an import can be an account an earlier web version made; new words always use the current rule.
    const passwordRule = requireFreshGeneration ? 'nfkd' : substratePasswordRule;
    if (walletEcosystem === 'ton') {
      const account = await this.tonKeyring.createAccount(suri, meta, typeof tonImport === 'object' ? tonImport : undefined);

      return account.address.toString();
    }

    return this.tonKeyring.vault.exclusive(async () => {
      const pair = createSubstratePairFromUri(suri, { ...meta, isMobile: false, walletEcosystem }, type, passwordRule);
      const effectiveEcosystem = isEthereumAddress(pair.address) ? WalletEcosystem.Evm : walletEcosystem;
      // The SURI's password protects this wallet's Universal Wallet accounts; keep it, sealed, so they can sign.
      const password = this.mnemonicSuriPassword(suri);
      if (password) pair.setMeta({ universalWalletPassphrase: this.sealUniversalWalletPassphrase(pair, password) });
      return importLocalAccount(pair, effectiveEcosystem, () => this.password);
    });
  }

  // Every Substrate account typed words and a path open under the rules earlier web versions read a path
  // password with (SubstratePassword.ts): one entry unless the password reads differently under them.
  substratePasswordAccounts(suri: string, type?: KeypairType): SubstratePasswordAccountInfo[] {
    return substratePasswordAccounts(suri, type).map((account) => ({
      ...account,
      ...(this.getAccount(account.address) ? { inWallet: true } : {}),
    }));
  }

  private mnemonicSuriPassword(suri: string): string {
    try {
      return mnemonicValidate(keyExtractSuri(suri.trim()).phrase) ? suriPassword(suri) : '';
    } catch {
      return '';
    }
  }

  // The seal key comes from this account's own secret, which its password derived.
  private sealUniversalWalletPassphrase(pair: KeyringPair, passphrase: string) {
    // toJson decrypts a locked key to encrypt it again.
    const json = this.withKeyOpenedOnce(pair, () => pair.toJson(this.password));
    const decoded = decodePair(this.password, base64Decode(json.encoded), json.encoding.type);

    try {
      return sealUniversalWalletPassphrase(passphrase, decoded.secretKey, decoded.publicKey);
    } finally {
      zeroDecodedPair(decoded);
    }
  }

  // The password sealed in this account's metadata, '' when there is none or it does not open.
  private universalWalletPassphraseOf(address: string): string {
    const pair = this.getPair(address);
    const record = (pair?.meta as FWKeyringMeta | undefined)?.universalWalletPassphrase;

    if (!pair || !record || !this.password) return '';

    const cacheKey = `${pair.address}\u0000${record.nonce}\u0000${record.sealed}`;
    const cached = this.universalPassphrases.get(cacheKey);

    if (cached !== undefined) return cached;

    const json = this.backupAccount(pair.address, this.password);

    if (!json) return '';

    const decoded = decodePair(this.password, base64Decode(json.encoded), json.encoding.type);

    try {
      const passphrase = openUniversalWalletPassphrase(record, decoded.secretKey, decoded.publicKey) ?? '';

      this.universalPassphrases.set(cacheKey, passphrase);

      return passphrase;
    } finally {
      zeroDecodedPair(decoded);
    }
  }

  // A wallet's Substrate account and its EVM child are created from the same words; either may hold the
  // password (rule: Substrate first). Signing still follows the stored address, so a wrong candidate only fails.
  universalWalletPassphraseCandidates(address: string): string[] {
    // Every read below may expire the session. Passwords opened before that must not outlive it.
    const revision = this.authenticationRevision ?? 0;
    const pair = this.getPair(address);

    if (!pair) return [];

    const ethereumAddress = (pair.meta as FWKeyringMeta).ethereumAddress;
    const linked = this.getAllAccounts()
      .filter(({ address: other, meta }) =>
        other !== pair.address && ((ethereumAddress && isSameString(other, ethereumAddress)) ||
          isSameString((meta as FWKeyringMeta).ethereumAddress ?? '', pair.address)))
      .map(({ address: other }) => other);
    const ordered = isEthereumAddress(pair.address) ? [...linked, pair.address] : [pair.address, ...linked];
    const candidates = [...new Set(ordered.map((candidate) => {
      try {
        return this.universalWalletPassphraseOf(candidate);
      } catch {
        return '';
      }
    }).filter(Boolean))];

    return this.getPassword() && (this.authenticationRevision ?? 0) === revision ? candidates : [];
  }

  /** Which Universal Wallet accounts of a wallet still open with its recovery words alone. */
  universalWalletPasswordStatus(address: string): UniversalWalletPasswordStatus {
    const pair = this.getPair(address);
    const meta = pair?.meta as FWKeyringMeta | undefined;

    if (!pair || !meta || !['sr25519', 'ed25519', 'ecdsa', 'ethereum'].includes(pair.type)) return { state: 'none' };
    if (meta.isMnemonicUnverified) return this.restoredWalletPasswordStatus(pair);

    const networks = universalWalletLegacyNetworks(meta.universalWalletLegacyNetworks)
      .filter((network) => !!universalWalletNetworkAddress(meta, network));
    const arrivedNetworks = universalWalletLegacyNetworks(meta.universalWalletArrivedNetworks);
    const [passphrase] = this.universalWalletPassphraseCandidates(pair.address);

    if (passphrase) {
      if (!networks.length && !arrivedNetworks.length) return { state: 'protected' };

      const { seed } = this.exportMnemonic({ address: pair.address, walletEcosystem: meta.walletEcosystem });
      const arrived = seed ? arrivedNetworks.map((network) => ({
        network,
        legacyAddress: universalWalletNetworkAddress(deriveUniversalWalletNetworkFields(network, seed, ''), network)!,
      })) : [];

      return {
        state: 'legacy',
        rows: networks.map((network) => ({
          network,
          legacyAddress: universalWalletNetworkAddress(meta, network)!,
          protectedAddress: seed
            ? universalWalletNetworkAddress(deriveUniversalWalletNetworkFields(network, seed, passphrase), network)
            : undefined,
        })),
        ...(arrived.length ? { arrived } : {}),
      };
    }

    // Wallets saved before this version kept no password. A key the bare phrase does not open was made with a
    // path, which may end in ///password: only the person can say, by entering it.
    if (meta.universalWalletPasswordKnown) return { state: 'none' };
    if (!meta.bitcoinAddress && !meta.solanaAddress && !meta.tonAddress && !meta.irohaAddress) return { state: 'none' };

    const { seed } = this.exportMnemonic({ address: pair.address, walletEcosystem: meta.walletEcosystem });
    const bare = seed ? this.pairFromPhrase(pair, seed) : undefined;

    bare?.lock();

    return seed && !bare ? { state: 'password-unknown' } : { state: 'none' };
  }

  // A restored key at the standard Ethereum path is verified by the next enrollment without asking.
  private restoredWalletPasswordStatus(pair: KeyringPair): UniversalWalletPasswordStatus {
    if (!waitsForDerivationPath(pair) || !this.password) return { state: 'none' };
    if (pair.type === 'ethereum') {
      let standard: KeyringPair | undefined;

      try {
        standard = this.pairFromPhrase(pair,
          this.withKeyOpenedOnce(pair, () => keyring.getPair(pair.address).exportMnemonic(this.password)));
      } catch {
        // Words this password cannot read are asked about like any others.
      }
      standard?.lock();
      if (standard) return { state: 'none' };
    }

    return { state: 'path-required' };
  }

  /**
   * Keeps the password of a wallet saved before this version: the typed path must reproduce its key. For a restored
   * wallet whose words did not open its key alone, the path first shows the words are its root.
   */
  async addUniversalWalletPasswordPath({
    address,
    derivationPath,
  }: RequestUniversalWalletPasswordPath): Promise<ResponseUniversalWalletPasswordPath> {
    if (!this.password || keyring.keyring.isLocked) return { ok: false, code: 'locked' };

    const pair = this.getPair(address);
    const meta = pair?.meta as FWKeyringMeta | undefined;

    if (!pair || !meta) return { ok: false, code: 'not_found' };
    if (meta.isMnemonicUnverified) {
      return waitsForDerivationPath(pair) ? this.addRestoredWalletPath(pair, derivationPath) : { ok: false, code: 'not_found' };
    }

    const { seed } = this.exportMnemonic({ address: pair.address, walletEcosystem: meta.walletEcosystem });

    if (!seed) return { ok: false, code: 'not_found' };

    const path = derivationPath.trim();
    const copy = this.pairFromPhrase(pair, seed, path);

    if (!copy) return { ok: false, code: 'path_mismatch' };
    copy.lock();

    const password = suriPassword(`${seed}${isEthereumAddress(pair.address) && !path.startsWith('/') ? `/${path}` : path}`);

    if (!password) return { ok: false, code: 'no_password' };

    const sealed = this.sealUniversalWalletPassphrase(pair, password);
    const committed = await updateAccountMetadata(pair, (current) => ({
      ...current,
      universalWalletPassphrase: sealed,
      universalWalletLegacyNetworks: findUniversalWalletLegacyNetworks(current, seed, password),
    }), () => !!this.password, false).catch(() => false);

    return committed ? { ok: true, status: this.universalWalletPasswordStatus(pair.address) } : { ok: false, code: 'storage_failed' };
  }

  /**
   * Gives a restored wallet back its Bitcoin, Solana, TON and Taira accounts once the stored words with the typed
   * path reproduce its key. They are added as for any password import: an address the words alone open stays while
   * it holds funds or cannot be checked; without a password every account is the one earlier versions showed.
   */
  private async addRestoredWalletPath(pair: KeyringPair, derivationPath: string): Promise<ResponseUniversalWalletPasswordPath> {
    const password = this.password;
    const isCurrent = () => !!password && this.password === password && !keyring.keyring.isLocked;
    const stored = await readRestoredWalletPhrase(pair, password);

    if (!isCurrent()) return { ok: false, code: 'locked' };
    if (!stored) return { ok: false, code: 'not_found' };

    const path = derivationPath.trim();
    const copy = this.pairFromPhrase(pair, stored.phrase, path);

    if (!copy) return { ok: false, code: 'path_mismatch' };
    copy.lock();

    const passphrase = suriPassword(`${stored.phrase}${isEthereumAddress(pair.address) && !path.startsWith('/') ? `/${path}` : path}`);
    // Every address is checked before anything is written, so a slow network leaves the wallet as it was.
    const probe = passphrase && this.universalWalletFundsProbe
      ? await prefetchedFundsProbe(this.universalWalletFundsProbe, stored.phrase)
      : this.universalWalletFundsProbe;

    if (!isCurrent()) return { ok: false, code: 'locked' };

    const verified = await commitRestoredWalletPhrase(pair, stored.snapshot, isCurrent, {
      universalWalletPasswordKnown: true,
      ...(passphrase ? { universalWalletPassphrase: this.sealUniversalWalletPassphrase(pair, passphrase) } : {}),
    });

    if (!verified) return { ok: false, code: isCurrent() ? 'storage_failed' : 'locked' };

    // The wallet's own key first, then its linked Ethereum key, which holds the same words.
    for (const account of this.universalWalletPairs(pair)) {
      if (!isCurrent()) break;
      if (this.enrollmentGate && !this.enrollmentGate(account.address)) continue;
      try {
        await this.verifyStandardPathRestore(account, password, isCurrent);
        await enrollLegacyAccountNetworks(account, password, isCurrent, undefined, {
          passphrase: () => this.universalWalletPassphraseCandidates(account.address)[0] ?? '',
          probe,
        });
      } catch {
        // The next unlock adds whatever is still missing.
      }
    }

    return { ok: true, status: this.universalWalletPasswordStatus(pair.address) };
  }

  /**
   * Moves each no-password account of a password wallet to its protected account once a probe confirms the old
   * address holds nothing. Funded and unchecked addresses stay exactly as they are.
   */
  async switchUniversalWalletAccounts(
    address: string,
    probe: UniversalWalletFundsProbe
  ): Promise<{ network: UniversalWalletPasswordNetwork; outcome: UniversalWalletSwitchOutcome }[]> {
    const pair = this.getPair(address);
    const meta = pair?.meta as FWKeyringMeta | undefined;

    if (!pair || !meta || !this.password) return [];

    const [passphrase] = this.universalWalletPassphraseCandidates(pair.address);
    const networks = universalWalletLegacyNetworks(meta.universalWalletLegacyNetworks);
    const { seed } = this.exportMnemonic({ address: pair.address, walletEcosystem: meta.walletEcosystem });

    if (!passphrase || !networks.length || !seed) return [];

    const probed = await probeUniversalWalletLegacyAccounts(probe, seed, networks);
    const results = probed.map(({ network, address: legacyAddress, funds }) => ({
      network,
      // Only the address the wallet shows may be judged; anything else is left for the person to check.
      outcome: (legacyAddress === universalWalletNetworkAddress(meta, network) && funds === 'empty'
        ? 'switched' : funds === 'empty' ? 'unknown' : funds) as UniversalWalletSwitchOutcome,
    }));
    const switched = results.filter(({ outcome }) => outcome === 'switched').map(({ network }) => network);

    if (!switched.length) return results;

    for (const account of this.universalWalletPairs(pair)) {
      const committed = await updateAccountMetadata(account, (current) => {
        // Only accounts still showing the probed addresses move; anything else changed meanwhile.
        const movable = switched.filter((network) =>
          universalWalletNetworkAddress(current, network) === universalWalletNetworkAddress(meta, network));
        return movable.length
          ? withProtectedUniversalWalletAccounts(account.address, current, seed, passphrase, movable)
          : undefined;
      }, () => !!this.password, false).catch(() => false);

      if (!committed && account === pair) {
        return results.map((result) => result.outcome === 'switched' ? { ...result, outcome: 'unknown' } : result);
      }
    }

    return results;
  }

  // The accounts that carry one wallet's Universal Wallet fields: it and its linked EVM child or parent.
  private universalWalletPairs(pair: KeyringPair): KeyringPair[] {
    const ethereumAddress = (pair.meta as FWKeyringMeta).ethereumAddress ?? '';

    return [pair, ...this.getAllAccounts()
      .filter(({ address: other, meta: otherMeta }) => other !== pair.address &&
        (isSameString(other, ethereumAddress) || isSameString((otherMeta as FWKeyringMeta).ethereumAddress ?? '', pair.address)))
      .map(({ address: other }) => this.getPair(other))
      .filter((other): other is KeyringPair => !!other)];
  }

  /**
   * Looks at the old addresses a password wallet moved away from. Funds that reach one go back into the wallet
   * when its protected account is confirmed empty; otherwise they are reported and the protected account stays.
   */
  async checkWatchedUniversalWalletAccounts(
    address: string,
    probe: UniversalWalletFundsProbe | undefined = this.universalWalletFundsProbe
  ): Promise<ResponseUniversalWalletWatchedCheck> {
    const pair = this.getPair(address);
    const meta = pair?.meta as FWKeyringMeta | undefined;
    const status = () => this.universalWalletPasswordStatus(address);

    if (!pair || !meta || !this.password || !probe) return { changed: false, status: status() };
    if (!universalWalletLegacyNetworks(meta.universalWalletWatchedNetworks).length) return { changed: false, status: status() };

    const [passphrase] = this.universalWalletPassphraseCandidates(pair.address);
    const { seed } = this.exportMnemonic({ address: pair.address, walletEcosystem: meta.walletEcosystem });

    if (!passphrase || !seed) return { changed: false, status: status() };

    const { revert, arrived, cleared } = await checkWatchedUniversalWalletNetworks(probe, meta, seed, passphrase);
    const reported = universalWalletLegacyNetworks(meta.universalWalletArrivedNetworks);
    const newlyArrived = arrived.filter((network) => !reported.includes(network));

    if (!revert.length && !newlyArrived.length && !cleared.length) return { changed: false, status: status() };

    for (const account of this.universalWalletPairs(pair)) {
      await updateAccountMetadata(account, (current) => {
        // Only a network still showing the protected account the probe judged moves back.
        const back = revert.filter((network) => universalWalletNetworkAddress(current, network) ===
          universalWalletNetworkAddress(deriveUniversalWalletNetworkFields(network, seed, passphrase), network));
        const next = withArrivedUniversalWalletNetworks(
          withLegacyUniversalWalletAccounts(account.address, current, seed, back),
          arrived,
          cleared
        );

        return JSON.stringify(next) === JSON.stringify(current) ? undefined : next;
      }, () => !!this.password, false).catch(() => false);
    }

    return { changed: revert.length > 0 || newlyArrived.length > 0, status: status() };
  }

  saveAddress(address: string, meta: FWKeyringMeta, type: KeyringAddressType, options: PublicAddressUpdateOptions = {}) {
    const snapshot = structuredClone(meta);
    const resetRevision = this.resetRevision ?? 0;
    const admittedDuringReset = this.resetting;
    return updatePublicAddress(address, type, (current) => ({
      ...current, ...snapshot, walletEcosystem: WalletEcosystem.Substrate,
    }), { ...options, assertCurrent: () => {
      if (admittedDuringReset || this.resetting || (this.resetRevision ?? 0) !== resetRevision) throw new CurrentAccountContextChanged();
      options.assertCurrent?.();
    } });
  }

  backupAccount(address: string, password: string) {
    // getPair can expire the session after its password was passed here.
    // Read-only recovery uses the supplied password independently of the session.
    const revision = this.authenticationRevision;
    const sessionBackup = (IS_EXTENSION || !KeyringStoreWeb.readOnly) && password === this.password;
    const pair = this.getPair(address);

    if (!pair) return;

    if (sessionBackup && (!password || this.authenticationRevision !== revision || this.password !== password)) {
      // Expiry may have failed to lock this pair. Retry only while the
      // session is still revoked, without decoding or exposing SDK errors.
      try {
        if (!pair.isLocked && this.password === '') pair.lock();
      } catch {
        // A failed cleanup still denies the backup.
      }
      return;
    }

    return this.withKeyOpenedOnce(pair, () => {
      try {
        return keyring.backupAccount(pair, password);
      } catch (error) {
        // backupAccount locks the pair before decoding it. A failure after it
        // opened (for example, encoding the backup) is a separate export error.
        if (pair.isLocked && this.flagIfPreviousMasterPassword(pair, password)) {
          throw new Error(PREVIOUS_PASSWORD_REQUIRED, { cause: error });
        }
        throw error;
      }
    });
  }

  // An export, a backup or a check may decrypt a key that is not open: in a locked wallet, with a typed password.
  // Unless the key was already open in an unlocked session, it is wiped again before this returns, as a lock wipes
  // it, whether the use succeeded or not. A locked wallet may not lock again for a long time.
  private withKeyOpenedOnce<T>(pair: KeyringPair | null | undefined, use: () => T): T {
    const wasOpen = !!pair && !pair.isLocked;

    try {
      return use();
    } finally {
      if (pair && (!wasOpen || !this.password || keyring.keyring.isLocked)) pair.lock();
    }
  }

  getPair(addressOrPair: string | KeyringPair) {
    this.sessionExpiryCheck?.();
    if (typeof addressOrPair !== 'string') return addressOrPair;

    try {
      return keyring.getPair(addressOrPair);
    } catch {
      return null;
    }
  }

  getAccountName(address: string) {
    try {
      const keyringAddress = isEthereumAddress(address) ? address : this.encodeAddress(address);

      return this.getAllSubstrateAccounts().find(({ address }) => isSameString(address, keyringAddress))?.meta.name;
    } catch {
      return undefined;
    }
  }

  getAccount(address: string, walletEcosystem = WalletEcosystem.Substrate) {
    try {
      if (walletEcosystem === 'ton') return this.tonKeyring.getAccount(address);

      return keyring.getAccount(address);
    } catch {
      return undefined;
    }
  }

  getAddress(address: string, type: KeyringItemType | null = null) {
    return keyring.getAddress(address, type);
  }

  forgetAccount(address: string, beforeRemoval?: () => Promise<void>, assertCurrent?: () => void): Promise<void> {
    return this.archiveWallet(address, true, beforeRemoval, assertCurrent);
  }

  // The same phrase imported again with another Substrate path links the same EVM account, and so
  // does a phrase whose EVM key was imported on its own first. That key stays while another wallet links it.
  isEthereumAccountLinkedElsewhere(ethereumAddress: string, walletAddress: string): boolean {
    const wallet = walletAddressIdentity(walletAddress);

    return this.getAllAccounts().some(({ address, meta }) => !isEthereumAddress(address) &&
      walletAddressIdentity(address) !== wallet && isSameString(meta.ethereumAddress as string | undefined, ethereumAddress));
  }

  forgetAddress(address: string, beforeRemoval?: () => Promise<void>, assertCurrent?: () => void): Promise<void> {
    return this.tonKeyring.vault.exclusive(() => this.withAccountRemoval(
      [address], beforeRemoval, () => removePublicAddress(address, assertCurrent)
    ));
  }

  /**
   * Keeps every stored record that holds this wallet's keys (its account, its linked Ethereum account, the records an
   * ECDSA account had before, its TON phrase) exactly as stored, in one entry Account access can restore
   * (DeletedWallets.ts). Settles once that entry is written and rejects if it is not, so a wallet is deleted only
   * when its keys are kept. A linked Ethereum account that another wallet also links stays live and out of the entry.
   */
  async archiveWallet(address: string, remove = false, beforeRemoval?: () => Promise<void>, assertCurrent?: () => void): Promise<void> {
    // Import, password rotation and TON repair share this queue; metadata shares
    // the underlying storage queue. No newer key can arrive between snapshot and removal.
    await this.tonKeyring.vault.exclusive(async () => {
      const store = this.accountsStore ?? new AccountsStore();
      const ton = this.tonKeyring.accountSubject.value[address];
      const pair = ton ? null : this.getPair(address);
      const ethereumAddress = pair?.meta.ethereumAddress as string | undefined;
      const linkedPair = ethereumAddress ? this.getPair(ethereumAddress) : null;
      const keepsEthereum = () => !!linkedPair && linkedPair !== pair &&
        this.isEthereumAccountLinkedElsewhere(linkedPair.address, address);
      const keptEthereum = keepsEthereum();
      const ethereumPair = keptEthereum ? null : linkedPair;
      const pairs = [...new Set([pair, ethereumPair].filter((candidate): candidate is KeyringPair => !!candidate))];
      const accountKeys = walletRecordKeys(pairs);
      const keys = [...accountKeys, ...(ton ? [`ton:${address}`] : [])];
      if (!keys.length) return;
      const persist = () => store.mutateRecordsAndWait(keys, (current) => {
        assertCurrent?.();
        if (pairs.some((candidate) => !isCurrentAccountPair(candidate)) ||
          (ton && !this.tonKeyring.accountSubject.value[address]) || keepsEthereum() !== keptEthereum)
          throw new Error('Wallet changed before removal.');
        // A live private key without its durable primary record is not safe to delete.
        if (pairs.some((candidate) => !current[accountStoreKey(candidate)]) || (ton && !current[`ton:${address}`]))
          throw new Error('Wallet recovery record is missing.');
        if (pair && (current[accountStoreKey(pair)] as KeyringPair$Json).meta.ethereumAddress !== ethereumAddress)
          throw new Error('Linked wallet changed before removal.');
        const accounts = Object.fromEntries(accountKeys.filter((key) => current[key] !== undefined)
          .map((key) => [key, current[key]]));
        const tonRecord = current[`ton:${address}`] as TonStoreAccount | undefined;
        const meta = (pair ? (current[accountStoreKey(pair)] as KeyringPair$Json).meta : {}) as FWKeyringMeta;
        const deletedAt = Date.now();
        const wallet: DeletedWallet = {
          address, name: tonRecord?.name ?? (typeof meta.name === 'string' ? meta.name : ''),
          walletEcosystem: ton ? WalletEcosystem.Ton : meta.walletEcosystem ?? WalletEcosystem.Substrate,
          deletedAt, accounts, ...(tonRecord ? { ton: tonRecord } : {}),
        };
        // Repeated attempts may leave an extra recovery copy after a failed Chrome
        // removal. Never replace an older copy, even in the same millisecond.
        const id = `${deletedWalletId(address, deletedAt)}:${crypto.randomUUID()}`;
        return { entries: { [deletedWalletKey(id)]: wallet }, remove: remove ? keys : [] };
      }, () => {
        if (!remove) return;
        for (const candidate of pairs) {
          if (!isCurrentAccountPair(candidate)) continue;
          candidate.lock();
          keyring.keyring.removePair(candidate.address);
          keyring.accounts.removeSubjectOnly(candidate.address);
        }
        if (ton) this.tonKeyring.removeAccountFromMemory(address);
      });
      if (remove) await this.withAccountRemoval([...pairs.map((candidate) => candidate.address), ...(ton ? [address] : [])], beforeRemoval, persist);
      else await persist();
    });
  }

  private isInWallet(address: string): boolean {
    return !!this.tonKeyring.accountSubject.value[address] || !!this.getPair(address);
  }

  async getDeletedWallets(): Promise<DeletedWalletSummary[]> {
    const store = this.accountsStore ?? new AccountsStore();
    let stored: Record<string, unknown> = {};

    await store.allMap((map) => (stored = map));

    return summarizeDeletedWallets(stored, (address) => this.isInWallet(address));
  }

  /**
   * Puts a deleted wallet's records back where they were and loads them, as a start would. A record that is stored
   * now (the same account imported again) is never written over; the kept copy is removed only once every record
   * of it is back.
   */
  async restoreDeletedWallet(id: string): Promise<ResponseRestoreDeletedWallet> {
    return this.tonKeyring.vault.exclusive(async () => {
      try {
        return await this.writeBackDeletedWallet(id);
      } catch {
        console.error('Could not restore the deleted wallet');
        return { ok: false, code: 'storage_failed' };
      }
    });
  }

  private async writeBackDeletedWallet(id: string): Promise<ResponseRestoreDeletedWallet> {
    const store = this.accountsStore ?? new AccountsStore();
    const key = deletedWalletKey(id);
    const wallet = readDeletedWallet(await store.getAndWait(key));

    if (!wallet) return { ok: false, code: 'not_found' };
    if (this.isInWallet(wallet.address)) return { ok: false, code: 'already_in_wallet' };

    // Prepare detached pairs before removing the recovery copy. Publication below never
    // calls ui-keyring.loadAccount: that would enqueue another unacknowledged store write.
    const prepared = Object.entries(wallet.accounts).flatMap(([storageKey, record]) => {
      // Earlier ECDSA copies remain inert, exactly as stored. Every account entry
      // that a keyring can load must validate, including legacy account-id keys.
      if (/^archivedAccount:0x[0-9a-f]{64}$/.test(storageKey)) return [];
      if (!/^account:0x[0-9a-f]+$/.test(storageKey) || !record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error('Recovery copy contains an invalid account record.');
      }
      const json = record as KeyringPair$Json;
      if (typeof json.encoded !== 'string' || !json.encoded || !json.meta || typeof json.meta !== 'object' || Array.isArray(json.meta)) {
        throw new Error('Recovery copy contains an invalid encrypted account.');
      }
      const pair = keyring.createFromJson(json);
      if (json.meta.isTesting || (accountStoreKey(pair) !== storageKey && ecdsaPairKeys(pair)?.legacy !== storageKey)) {
        throw new Error('Recovery account does not match its storage identity.');
      }
      return ecdsaPairKeys(pair)?.legacy === storageKey ? [] : [{ pair, json }];
    });
    if (!wallet.ton && !prepared.some(({ pair }) => walletAddressIdentity(pair.address) === walletAddressIdentity(wallet.address))) {
      throw new Error('Recovery copy has no primary wallet key.');
    }
    if (wallet.ton) {
      // The row goes back under `ton:<address>` exactly as archived, and startup loads it only when its own address
      // is that key. A row that names another address would be restored, lose its recovery copy, then be skipped.
      if (!/^[0-9a-f]{64}$/i.test(wallet.ton.publicKeyHex) || !wallet.ton.cipherSeed || wallet.ton.address !== wallet.address) {
        throw new Error('Recovery copy has an invalid TON key.');
      }
      const contract = this.tonKeyring.createContractV4(hexToU8a(`0x${wallet.ton.publicKeyHex}`));
      if (this.tonKeyring.getUserFriendlyAddress(contract.address) !== wallet.address) {
        throw new Error('Recovery TON key does not match its address.');
      }
    }
    const records = { ...wallet.accounts, ...(wallet.ton ? { [`ton:${wallet.address}`]: wallet.ton } : {}) };
    let conflict: 'not_found' | 'already_in_wallet' | undefined;
    await store.mutateRecordsAndWait([key, ...Object.keys(records)], (current) => {
      if (current[key] === undefined) {
        conflict = 'not_found';
        return { entries: {}, remove: [] };
      }
      if (JSON.stringify(current[key]) !== JSON.stringify(wallet)) {
        throw new Error('Recovery copy changed. Retry with the current copy.');
      }
      // A prior failed archive removal may have written identical records without
      // publishing them. Reuse only those exact copies; never overwrite another wallet.
      if (this.isInWallet(wallet.address) || prepared.some(({ pair }) => this.isInWallet(pair.address)) ||
        Object.entries(records).some(([recordKey, record]) => current[recordKey] !== undefined &&
          JSON.stringify(current[recordKey]) !== JSON.stringify(record))) {
        conflict = 'already_in_wallet';
        return { entries: {}, remove: [] };
      }
      return { entries: Object.fromEntries(Object.entries(records).filter(([recordKey]) => current[recordKey] === undefined)), remove: [key] };
    }, () => {
      if (conflict) return;
      for (const { pair, json } of prepared) {
        keyring.keyring.addPair(pair);
        keyring.accounts.add(alreadyPersistedAccountStore, pair.address, pair.publicKey, json, pair.type);
      }
      if (wallet.ton) this.tonKeyring.setAccounts({ ...wallet.ton, address: wallet.address });
    });
    if (conflict) return { ok: false, code: conflict };
    // An older encrypted key remains recoverable with its earlier password.
    if (this.password) this.access.scheduleScan(this.password);
    return { ok: true, address: wallet.address, name: wallet.name, walletEcosystem: wallet.walletEcosystem };
  }

  async restoreAccount(file: KeyringPair$Json, password: string, linkedEthereumAddress?: string): Promise<{ address: string }> {
    // Capture the caller's backup before waiting; never mutate its encrypted recovery copy.
    const json = structuredClone(file);
    json.meta = withoutWalletSecurityClaims(json.meta as FWKeyringMeta);
    return this.tonKeyring.vault.exclusive(async () => {
      if (!this.password || keyring.keyring.isLocked) throw new Error('Wallet locked. Unlock and retry.');
      const pair = decodeJsonAccount(json, password);
      try {
        if (linkedEthereumAddress) {
          // Only an explicit restore request may link a separately selected/imported EVM key.
          // Passive backup metadata cannot hide an unrelated existing wallet from the list.
          if (pair.type === 'ethereum' || !isEthereumAddress(linkedEthereumAddress)) throw new Error('Invalid linked Ethereum account.');
          const linked = this.getPair(linkedEthereumAddress);
          if (!linked || linked.type !== 'ethereum') throw new Error('Linked Ethereum account is unavailable.');
          const saved = await new AccountsStore().getAndWait(`account:${linkedEthereumAddress.toLowerCase()}`);
          if (!saved || ['isExternal', 'isHardware', 'isInjected', 'isMobile'].some((flag) => saved.meta[flag])) {
            throw new Error('Linked Ethereum account is not stored locally.');
          }
          const verified = decodeJsonAccount(saved, this.password);
          try {
            if (verified.address.toLowerCase() !== linkedEthereumAddress.toLowerCase()) throw new Error('Linked Ethereum account changed.');
            pair.setMeta({ ethereumAddress: verified.address });
          } finally { verified.lock(); }
        }
        const ecosystem = pair.type === 'ethereum' ? WalletEcosystem.Evm : WalletEcosystem.Substrate;
        return { address: await importLocalAccount(pair, ecosystem, () => this.password) };
      } finally { pair.lock(); }
    });
  }

  createFromJson(file: KeyringPair$Json) {
    file.meta = withoutWalletSecurityClaims(file.meta as FWKeyringMeta);
    delete file.meta.genesisHash;
    delete file.meta.isMasterAccount;
    delete file.meta.isMasterPassword;
    delete file.meta.isMobile;

    return keyring.createFromJson(file);
  }

  unlockPair(addressOrPair: string | KeyringPair) {
    const pair = this.getPair(addressOrPair);

    if (!pair) return false;

    const { address } = pair;
    const isEthereum = isEthereumAddress(address);

    const substrateAddress = this.getSubstrateAddress(address);
    const substratePair = isEthereum ? this.getPair(substrateAddress) : pair;

    const ethereumAddress = isEthereum ? address : (substratePair?.meta.ethereumAddress as string | undefined);
    const ethereumPair = isEthereum ? pair : ethereumAddress ? this.getPair(ethereumAddress) : undefined;

    if (!substratePair) return false;

    // A stable code instead of a decryption failure; nothing is unlocked.
    if (needsLegacyPasswordMigration(pair)) throw new Error(LEGACY_PASSWORD_REQUIRED);

    // Each key opens on its own: a linked account that still waits for its legacy password, or that
    // was left under an earlier master password, does not keep this account from signing.
    const linkedPairs = [...new Set([substratePair, ethereumPair])].filter(
      (linkedPair): linkedPair is KeyringPair => !!linkedPair && !needsLegacyPasswordMigration(linkedPair)
    );

    // Keys open only in an unlocked session. A lock clears the session password first; should the keyring's own lock
    // then fail, the SDK would still hold its master password and open any key it is asked to, and keys it did not
    // lock would stay open. Like a key that does not open, these are locked.
    if (!this.password) {
      linkedPairs.forEach((linkedPair) => linkedPair.lock());

      return false;
    }
    let unlocked = true;

    for (const linkedPair of linkedPairs) {
      try {
        keyring.unlockPair(linkedPair.address);
      } catch {
        linkedPair.lock();

        const needsPreviousPassword = this.flagIfPreviousMasterPassword(linkedPair);

        if (linkedPair !== pair) continue;
        if (needsPreviousPassword) throw new Error(PREVIOUS_PASSWORD_REQUIRED);

        unlocked = false;
      }
    }

    return unlocked;
  }

  // A local key that does not open with the current master password was left under an earlier one,
  // for example by an interrupted password change. It is listed in Account access until recovered.
  // Detected only when used: opening every key at unlock would cost about 100 ms of scrypt each.
  private flagIfPreviousMasterPassword(pair: KeyringPair, passphrase = this.password): boolean {
    if (!this.password || passphrase !== this.password || !isMasterPasswordPair(pair)) return false;

    this.access.flagPreviousMasterPair(pair.address);

    return true;
  }

  lockPair(addressOrPair: string | KeyringPair | undefined) {
    if (addressOrPair === undefined) return;

    const pair = this.getPair(addressOrPair);

    if (!pair) return;

    return pair.lock();
  }

  encodeAddress(address: string | Uint8Array, prefix = 42) {
    return keyring.encodeAddress(address, prefix);
  }

  decodeAddress(key: string | Uint8Array, ignoreChecksum?: boolean, ss58Format?: number) {
    return keyring.decodeAddress(key, ignoreChecksum, ss58Format);
  }

  async saveAccountMeta(address: string, meta: FWKeyringMeta) {
    meta = withoutWalletSecurityClaims(meta);
    const pair = this.getPair(address);

    if (pair) {
      const walletEcosystem =
        isEthereumAddress(address) && meta.walletEcosystem === undefined
          ? WalletEcosystem.Evm
          : meta.walletEcosystem ?? (pair.meta as FWKeyringMeta).walletEcosystem;

      return updateAccountMetadata(pair, (current) =>
        withUniversalWalletKeyringMeta(address, { ...current, ...meta }, walletEcosystem)
      );
    }

    const account = this.getAddress(address);

    if (account) {
      const snapshot = structuredClone(meta);
      return updatePublicAddress(address, 'address', (current) =>
        withUniversalWalletKeyringMeta(address, { ...current, ...snapshot },
          snapshot.walletEcosystem ?? current.walletEcosystem ?? WalletEcosystem.Substrate), { requireExisting: true });
    }
  }

  createFromUri(suri: string, keypairType: KeypairType, meta: FWKeyringMeta = {}) {
    return keyring.createFromUri(suri, withoutWalletSecurityClaims(meta), keypairType);
  }

  getSubstrateAddress(address: string) {
    if (!isAccountEthereumAddress(address)) return address;

    const accounts = this.getAllSubstrateAccounts();

    const account = accounts.find(({ meta: { ethereumAddress } }) => isSameString(ethereumAddress as string, address));

    return account?.address ?? address;
  }

  getEthereumAddress(address: string) {
    if (isAccountEthereumAddress(address)) return address;

    const accounts = this.getAllAccounts();
    const addresses = this.getAddresses();

    const account =
      accounts.find(({ address: _address }) => _address === address) ||
      addresses.find(({ address: _address }) => _address === address);

    return (account?.meta.ethereumAddress as string) ?? '';
  }

  isMobileAccount(address: string): boolean {
    const account =
      this.getAllAccounts().find((el) => el.address === address) ||
      this.getAddresses().find((el) => el.address === address || el.meta.ethereumAddress === address);

    if (!account) throw new Error('Couldnt find account');

    return !!account.meta.isMobile;
  }

  async changeMasterPassword({ newPassword, oldPassword }: RequestChangePassword): Promise<boolean> {
    if (this.resetWork || this.resetting) return false;
    const resetRevision = this.resetRevision ?? 0;
    const revision = this.authenticationRevision ?? 0;
    const assertCurrent = () => {
      if (this.resetting || (this.resetRevision ?? 0) !== resetRevision ||
        (this.authenticationRevision ?? 0) !== revision) throw new Error('Wallet authentication changed during password change.');
    };
    return this.tonKeyring.vault.exclusive(async () => {
      // The form enforces the same rule; this refuses a weak password however the request was sent.
      if (!newPassword || !isAcceptableNewMasterPassword(newPassword)) return false;
      let clearing: Promise<boolean> | undefined;
      try {
        await flushWalletWrites();
        assertCurrent();
        const pairs = this.getAccounts().map(({ address }) => this.getPair(address))
          .filter((pair): pair is KeyringPair => !!pair);
        const retained = await commitMasterPasswordChange(pairs, this.tonKeyring, this.hasMasterPassword,
          oldPassword, newPassword, assertCurrent, password => {
            clearing ??= this.startProtocolSessionClear();
            if ((this.authenticationRevision ?? 0) !== revision) {
              this.password = '';
              this.lockSubject?.next();
              return false;
            }
            this.password = password;
            if (!password) this.lockSubject?.next();
            return true;
          });
        // Stored, so the change is made. It left the wallet open only if no lock or memory failure followed the write.
        const open = (this.authenticationRevision ?? 0) === revision && this.password === newPassword;
        this.authenticationRevision = (this.authenticationRevision ?? 0) + 1;
        // The new password is stored and in force, so a failed clear must not report the change as failed. A
        // WalletConnect session key the clear left behind came from the old password and salt, and cannot open the
        // vault this change re-sealed.
        if (clearing && !(await clearing)) console.error('Could not clear the protocol session');
        retained.forEach(address => this.access.flagPreviousMasterPair(address));
        if (open) {
          this.authenticatedSubject?.next();
          this.scheduleLegacyNetworkEnrollment();
          this.access.scheduleScan(newPassword);
        }
        return true;
      } catch {
        if (clearing && !(await clearing)) console.error('Could not clear the protocol session');
        console.error('Could not change the wallet password');
        return false;
      }
    });
  }

  async mnemonicGenerate({ walletEcosystem, wordCount }: RequestGenerateMnemonic): Promise<string> {
    // Messages are not type-checked at run time, and TON's generator accepts any length, even one word.
    if (!WORD_COUNTS.includes(wordCount)) throw new Error('Unsupported recovery phrase length.');
    const mnemonic = walletEcosystem === 'ton'
      ? (await this.tonKeyring.generateMnemonic(undefined, wordCount)).join(' ')
      : mnemonicGenerate(wordCount);
    this.securityProvenance.rememberGeneratedMnemonic(mnemonic);
    return mnemonic;
  }

  async mnemonicValidate({ walletEcosystem, seed }: RequestValidateMnemonic): Promise<boolean> {
    if (walletEcosystem === 'ton') {
      const value = await this.tonKeyring.validateMnemonic(seed.split(' '));

      return value;
    }

    return mnemonicValidate(seed);
  }

  // `pri(keyring.export.mnemonic)`. A TON phrase is returned exactly as stored, only after it derived the
  // account's public key, and never empty: a phrase that does not open throws its recovery code.
  async exportAccountMnemonic(request: RequestExportSeed): Promise<ResponseExportSeed> {
    this.assertExportPassword(request.password);

    if (request.walletEcosystem !== WalletEcosystem.Ton) {
      const exported = this.exportMnemonic(request);

      // The export screen says so when the phrase alone opens another account.
      return exported.seed && !this.phraseOpensAccount(request.address, exported.seed)
        ? { ...exported, restoresOtherAccount: true }
        : exported;
    }
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly) {
      // Emergency export verifies the supplied account password against the stored
      // public key, including a previous password. The vault cannot repair storage here.
      const typed = request.password;

      return { seed: await this.tonKeyring.vault.decryptVerified(request.address, () => typed) };
    }

    // assertExportPassword checked the typed password is the session's, which opens the phrase. Opening and
    // verifying take a while: a lock, reset or password change meanwhile means the phrase is not released.
    const revision = this.authenticationRevision ?? 0;
    const resetRevision = this.resetRevision ?? 0;
    const seed = await this.tonKeyring.decodeMnemonicVerified(request.address);

    if (!sameSessionPassword(request.password, this.getPassword()) || keyring.keyring.isLocked || this.resetting ||
      (this.authenticationRevision ?? 0) !== revision || (this.resetRevision ?? 0) !== resetRevision) {
      throw new TonKeyringError('keyring_locked');
    }

    return { seed };
  }

  // Keyring accounts only; TON phrases are verified asynchronously by exportAccountMnemonic.
  exportMnemonic({ address, password, walletEcosystem }: RequestExportSeed): ResponseExportSeed {
    if (walletEcosystem === WalletEcosystem.Ton) throw new TonKeyringError('ton_export_requires_verification');

    const passphrase = password ?? this.getPassword();
    const accountPair = this.getPair(address);

    if (accountPair?.meta.isMnemonicUnverified) {
      throw new Error('This backup does not establish a recovery phrase for this account. Use its encrypted JSON backup.');
    }

    if (needsLegacyPasswordMigration(accountPair)) throw new Error(LEGACY_PASSWORD_REQUIRED);

    return this.withKeyOpenedOnce(accountPair, () => this.readMnemonic(address, passphrase, accountPair));
  }

  private readMnemonic(address: string, passphrase: string, accountPair: KeyringPair | null): ResponseExportSeed {
    try {
      const pair = keyring.getPair(address);
      const seed = pair.exportMnemonic(passphrase);

      return { seed };
    } catch {
      let json: KeyringPair$Json | undefined;

      try {
        json = this.backupAccount(address, passphrase);
      } catch {
        if (accountPair && this.flagIfPreviousMasterPassword(accountPair, passphrase)) {
          throw new Error(PREVIOUS_PASSWORD_REQUIRED);
        }

        return { seed: '' };
      }

      try {
        const seed = json ? decodeMnemonicFromJsonBackup(json, passphrase) : '';

        return { seed };
      } catch {
        return { seed: '' };
      }
    }
  }

  public accountExportPrivateKey({ address, password }: RequestExportSeed): ResponseExportPrivateKey {
    // Read-only recovery can use the account's previous password. Both the
    // backup and the decode must use this input even if a session is open.
    let recoveryPassword: string | undefined;
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly) {
      if (typeof password !== 'string' || !password) throw new TonKeyringError('wrong_password');
      recoveryPassword = password;
    }
    const pair = this.getPair(address);

    if (needsLegacyPasswordMigration(pair)) throw new Error(LEGACY_PASSWORD_REQUIRED);

    const restoreLock = recoveryPassword !== undefined && pair?.isLocked;

    try {
      let json: KeyringPair$Json | undefined;

      try {
        json = this.backupAccount(address, recoveryPassword ?? this.password);
      } catch (error) {
        if (pair && this.flagIfPreviousMasterPassword(pair, recoveryPassword)) {
          throw new Error(PREVIOUS_PASSWORD_REQUIRED, { cause: error });
        }
        throw error;
      }

      if (!json) throw new Error('Json was not exported');

      const decoded = decodePair(recoveryPassword ?? this.password, base64Decode(json.encoded), json.encoding.type);
      try {
        const privateKey = u8aToHex(decoded.secretKey);
        const publicKey = u8aToHex(decoded.publicKey);

        return { privateKey, publicKey };
      } finally {
        zeroDecodedPair(decoded);
      }
    } finally {
      if (restoreLock) pair.lock();
    }
  }

  // `pri(keyring.export.rowSeed)`.
  public accountExportRawSeed(request: RequestExportSeed): ResponseExportSeed {
    this.assertExportPassword(request.password);

    if (request.isEVM) {
      const { privateKey } = this.accountExportPrivateKey(request);

      return { seed: privateKey };
    }

    const { seed } = this.exportMnemonic(request);

    if (!seed) return { seed: '' };

    // Without the wallet's derivation path or password the phrase's seed opens another account.
    if (!this.phraseOpensAccount(request.address, seed)) {
      throw new Error('This wallet was made with a derivation path or password. Use its encrypted JSON backup.');
    }

    // Convert mnemonic to raw seed (32 bytes for sr25519)
    const seedU8 = mnemonicToMiniSecret(seed);

    // Convert the raw seed in hex format
    const rawSeed = u8aToHex(seedU8);

    return { seed: rawSeed };
  }

  // `pri(keyring.export.rawSeedAvailable)`: whether Raw seed export would open this wallet. The password
  // is checked as the export checks it; only the answer leaves the background, never the phrase or seed.
  accountRawSeedAvailable({ address, password }: RequestRawSeedAvailable): boolean {
    if (!password) return false;

    const { seed } = this.exportMnemonic({ address, password });

    return !!seed && this.phraseOpensAccount(address, seed);
  }

  // decodeJsonAccount's check: the stored phrase reproduces this key without a derivation path or
  // password (phrase//staking, phrase///password). EVM keys use the path Fearless creates them with.
  private phraseOpensAccount(address: string, phrase: string): boolean {
    const pair = this.getPair(address);

    if (!pair) return false;

    const isEthereum = isEthereumAddress(pair.address);
    let root: KeyringPair | undefined;

    try {
      root = keyring.createFromUri(isEthereum ? `${phrase}${ETHEREUM_DEFAULT_DERIVATION_PATH}` : phrase, {}, pair.type);

      return isEthereum ? isSameString(root.address, pair.address) : u8aEq(root.publicKey, pair.publicKey);
    } catch {
      return false;
    } finally {
      root?.lock();
    }
  }

  // The SORA cosigner key: an sr25519 account's own secret key, as other cosigners address its public key. Derived
  // from the phrase alone it was the root account's, which a wallet made with a derivation path or ///password is
  // not, so such a wallet could neither open envelopes sent to it nor send ones others could open.
  public accountExportSecretKey(request: RequestExportSeed): Uint8Array | null {
    if (this.getPair(request.address)?.type === 'sr25519') return hexToU8a(this.accountExportPrivateKey(request).privateKey);

    const { seed } = this.exportMnemonic(request);

    if (!seed) return null;

    return sr25519PairFromSeed(mnemonicToMiniSecret(seed)).secretKey;
  }

  decryptForCosigner({ address, data, encryptorPublicKey }: DecryptForCosignerData): string {
    const pair = this.getPair(address);

    if (!pair) throw new Error('Key pair does not exist');

    const secretKey = this.accountExportSecretKey({ address, password: this.password });

    if (secretKey === null) throw new Error('Secret key is undefined');

    try { return decryptForCosigner(address, encryptorPublicKey, data, secretKey); }
    finally { secretKey.fill(0); }
  }

  encryptByCosigner({ address, data, cosigners }: EncryptByCosignerData): FinalEncryptedStructure {
    if (this.password === '') throw new Error('First unlock the extension');

    const pair = this.getPair(address);

    if (!pair) throw new Error('Key pair does not exist');

    const secretKey = this.accountExportSecretKey({ address, password: this.password });

    if (secretKey === null) throw new Error('Secret key is undefined');

    try {
      const cosignerBytes = Object.fromEntries(Object.entries(cosigners).map(([key, value]) => [key, hexToU8a(value)]));
      return encryptForCosigners(data, cosignerBytes, secretKey);
    } finally { secretKey.fill(0); }
  }

  unlockKeyring({ password }: RequestUnlockExtension): boolean {
    if (this.resetWork || this.resetting) return false;
    try {
      keyring.unlockKeyring(password);
      this.authenticationRevision = (this.authenticationRevision ?? 0) + 1;
      this.password = password;
      this.authenticatedSubject?.next();
      this.scheduleLegacyNetworkEnrollment();
      this.access.scheduleScan(password);

      return true;
    } catch {
      console.info('Could not unlock the wallet');

      return false;
    }
  }

  // The privileged unlock handler waits for this before reporting success. A failed
  // write leaves the old verifier intact and closes only this authentication session.
  async waitForPasswordVerifierUpgrade(): Promise<void> {
    const password = this.getPassword();
    const revision = this.authenticationRevision;
    const resetRevision = this.resetRevision;
    const assertCurrent = () => {
      if (!password || this.getPassword() !== password || this.authenticationRevision !== revision ||
        this.resetRevision !== resetRevision || this.resetWork || this.resetting)
        throw new Error('Wallet authentication changed during verifier upgrade.');
    };
    // Emergency web recovery cannot write and must remain available for export.
    if (!IS_EXTENSION && KeyringStoreWeb.readOnly) return;
    try {
      await this.tonKeyring.vault.exclusive(() => upgradePasswordVerifier(password, assertCurrent));
    } catch (error) {
      if (this.authenticationRevision === revision && this.password === password) this.lockKeyring();
      throw error;
    }
  }

  lockKeyring(): boolean {
    // Revoke local authority before calling anything that could fail or notify a subscriber.
    const wasUnlocked = !!this.password;
    this.authenticationRevision = (this.authenticationRevision ?? 0) + 1;
    this.lockRevision = (this.lockRevision ?? 0) + 1;
    this.enrollmentEpoch = (this.enrollmentEpoch ?? 0) + 1;
    this.password = '';
    this.universalPassphraseCache?.clear();

    let success = true;
    try {
      keyring.lockAll();
    } catch {
      success = false;
    }
    try {
      this.access.cancelScan();
    } catch {
      success = false;
    }
    try {
      if (wasUnlocked) this.lockSubject?.next();
    } catch {
      success = false;
    }
    return success;
  }

  resetWallet(beforeReset?: () => Promise<void>): Promise<boolean> {
    if (this.resetWork) return this.resetWork;
    const work = this.tonKeyring.vault.exclusive(async () => {
      this.resetting = true;
      this.resetRevision = (this.resetRevision ?? 0) + 1;
      this.enrollmentEpoch = (this.enrollmentEpoch ?? 0) + 1;
      let committed = false;
      let clearing: Promise<boolean> | undefined;
      try {
        await beforeReset?.();
        // The handler clears State/Sora too. Direct callers still acknowledge
        // durable empty selection, including a stale stored selection at startup.
        if (!beforeReset || this.currentAccountSubject.value) await this.setCurrentAccount(null);
        const pairs = Object.keys(this.accountSubject.value).map((address) => this.getPair(address))
          .filter((pair): pair is KeyringPair => !!pair);
        const store = this.accountsStore ?? new AccountsStore();
        if (!IS_EXTENSION) {
          await KeyringStoreWeb.flush();
          await KeyringStoreWeb.removeForReset();
        }
        await store.mutateRecordsAndWait(null, (current) => {
          const mutation = walletResetMutation(current, pairs);
          if (!IS_EXTENSION) mutation.entries[WEB_PASSWORD_RECORD_KEY] = { version: 1, serialized: null };
          return mutation;
        }, () => {
          committed = true;
          clearing = this.startProtocolSessionClear();
          // Memory changes only after storage acknowledges every archive/removal.
          try {
            for (const pair of pairs) { pair.lock(); keyring.keyring.removePair(pair.address); }
            for (const subject of [keyring.accounts, keyring.addresses, keyring.contracts]) {
              Object.keys(subject.subject.value).forEach((address) => subject.removeSubjectOnly(address));
            }
            keyring.keyring.resetPassword();
            if (!IS_EXTENSION) KeyringStoreWeb.commitReset();
          } finally {
            this.password = '';
            this.lockSubject?.next();
            this.universalPassphraseCache?.clear();
            this.access.reset();
          }
        });
        return true;
      } catch {
        console.error('Could not finish the wallet reset');
        // Once storage has archived and removed the wallet the reset is done, whatever failed in memory after it.
        // Reported with the wallet locked, as in 3.0.6: a retry would find no stored record for the keys still in
        // memory, and a restart reads the stored state.
        return committed;
      } finally {
        this.resetting = false;
        // The wallet is erased whatever happens to the protocol sessions, so a failed clear is only logged.
        if (clearing && !(await clearing)) console.error('Could not clear the protocol session');
      }
    });
    this.resetWork = work;
    void work.finally(() => { if (this.resetWork === work) this.resetWork = undefined; }).catch(() => {});
    return work;
  }

  private getLegacyPasswordPairs(): KeyringPair[] {
    return this.getAccounts()
      .map(({ address }) => this.getPair(address))
      .filter((pair): pair is KeyringPair => needsLegacyPasswordMigration(pair));
  }

  getMigrationAccounts(): LegacyPasswordAccountSummary[] {
    return summarizeLegacyPasswordAccounts(this.getLegacyPasswordPairs(), this.getAccounts());
  }

  async getAccessStatus(): Promise<AccountAccessStatus> {
    const status = await this.access.getStatus(this.getLegacyPasswordPairs());
    if (IS_EXTENSION || !KeyringStoreWeb.readOnly) return status;
    return { ...status, storageRecoveryOnly: true, storageRecoveryAccounts: [
      ...this.getAccounts().filter(({ meta }) =>
        !['isMobile', 'isExternal', 'isHardware', 'isInjected'].some(flag => meta[flag])
      ).map(({ address, meta }) => ({ address, name: meta.name ?? '',
        walletEcosystem: isEthereumAddress(address) ? WalletEcosystem.Evm : WalletEcosystem.Substrate })),
      ...Object.entries(this.tonKeyring.accountSubject.value).map(([address, account]) => ({
        address, name: account.name ?? '', walletEcosystem: WalletEcosystem.Ton,
      })),
    ] };
  }

  // Whether to show the per-account password prompt now. Accounts that are still pending after the
  // user chose "Skip for now" stay listed in getAccessStatus().issues.
  async isNeedMigration(): Promise<boolean> {
    return (await this.getAccessStatus()).promptPending;
  }

  deferLegacyPasswordMigration(): Promise<boolean> {
    return this.access.defer();
  }

  getUniversalWalletMigrationSnapshot() {
    return buildWebUniversalWalletMigrationSnapshot({
      accounts: [
        ...this.getAccounts().map(({ address, meta }) => ({
          address,
          meta,
          type: isEthereumAddress(address) ? 'ethereum' : undefined,
        })),
        ...Object.values(this.tonKeyring.accountSubject.value).map(({ json: { address, meta } }) => ({
          address,
          meta: meta as FWKeyringMeta,
        })),
      ],
    });
  }

  // True once the requested account is encrypted with the master password.
  async keyringMigrateMasterPassword({ address, password }: RequestMigratePassword): Promise<boolean> {
    if (this.resetWork || this.resetting) return false;
    const resetRevision = this.resetRevision ?? 0;
    return this.tonKeyring.vault.exclusive(async () => {
      if (!this.password || this.resetting || (this.resetRevision ?? 0) !== resetRevision) return false;
      return (await this.migrateLegacyAccount(address, password)) === 'migrated';
    });
  }

  // Each pending key of the account that this password opens is migrated on its own. A linked EVM
  // account with a different legacy password stays pending and is listed as its own row.
  private async migrateLegacyAccount(address: string, password: string): Promise<LegacyMigrationResult> {
    const pair = this.getPair(address);

    if (!pair) return 'not_found';

    const ethereumAddress = pair.meta.ethereumAddress as string | undefined;
    const child = ethereumAddress ? this.getPair(ethereumAddress) : null;
    const opened = [...new Set([pair, child])]
      .filter((candidate): candidate is KeyringPair => needsLegacyPasswordMigration(candidate))
      .filter((candidate) => decodesWithPassword(candidate, password));

    if (needsLegacyPasswordMigration(pair) && !opened.includes(pair)) return 'wrong_password';

    try {
      for (const candidate of opened) await upgradeLegacyAccountPassword(candidate, password);
    } catch {
      // Each pair commits on its own. One that failed stays pending and can be retried.
      console.error('Could not move an account to the master password');
    }

    if (needsLegacyPasswordMigration(this.getPair(address))) return 'storage_failed';

    this.scheduleLegacyNetworkEnrollment();

    return 'migrated';
  }

  // For an account in getAccessStatus().issues: a legacy account is migrated with its own old password;
  // a key or TON phrase left under an earlier master password is re-encrypted with the current one.
  // A wrong password writes nothing.
  async recoverAccountWithPassword({
    address,
    walletEcosystem,
    password,
  }: RequestRecoverAccountWithPassword): Promise<ResponseRecoverAccountWithPassword> {
    const sessionPassword = this.sessionPasswordReader();

    if (!sessionPassword()) return { ok: false, code: 'locked' };
    if (this.resetWork || this.resetting) return { ok: false, code: 'storage_failed' };
    const resetRevision = this.resetRevision ?? 0;

    if (walletEcosystem === WalletEcosystem.Ton) {
      if (!this.tonKeyring.accountSubject.value[address]) return { ok: false, code: 'not_found' };

      try {
        const result = await this.tonKeyring.vault.recoverWithPassword(address, password, sessionPassword);

        // The wallet may lock after the vault's last check. What it stored stays, but is not reported as recovered.
        if (!sessionPassword()) return { ok: false, code: 'locked' };

        return result === 'recovered' ? { ok: true } : { ok: false, code: result };
      } catch (error) {
        // The wallet locked while recovery ran: the person unlocks and retries.
        if (error instanceof TonKeyringError && error.code === 'keyring_locked') return { ok: false, code: 'locked' };
        console.error('Could not recover the TON account');

        return { ok: false, code: 'storage_failed' };
      }
    }

    // Native recovery shares password/reset ordering with TON and imports. The
    // current master password is read only after earlier changes have committed.
    return this.tonKeyring.vault.exclusive(async () => {
      if (!sessionPassword() || keyring.keyring.isLocked) return { ok: false, code: 'locked' };
      if (this.resetting || (this.resetRevision ?? 0) !== resetRevision) return { ok: false, code: 'storage_failed' };
      const pair = this.getPair(address);

      if (!pair) return { ok: false, code: 'not_found' };

      if (needsLegacyPasswordMigration(pair)) {
        const result = await this.migrateLegacyAccount(address, password);

        if (!sessionPassword() || keyring.keyring.isLocked) return { ok: false, code: 'locked' };

        return result === 'migrated' ? { ok: true } : { ok: false, code: result };
      }

      if (!isMasterPasswordPair(pair)) return { ok: false, code: 'not_found' };
      if (!decodesWithPassword(pair, password)) return { ok: false, code: 'wrong_password' };

      try {
        // The same verified copy-and-commit as the legacy upgrade; the record stays a master-password one.
        await upgradeLegacyAccountPassword(pair, password);
      } catch {
        console.error('Could not move the account to the master password');

        return { ok: false, code: 'storage_failed' };
      }

      if (!sessionPassword() || keyring.keyring.isLocked) return { ok: false, code: 'locked' };
      this.access.clearPreviousMasterPair(address);
      this.scheduleLegacyNetworkEnrollment();

      return { ok: true };
    });
  }

  // For an account in getAccessStatus().issues: the recovery phrase is accepted only if it reproduces
  // the stored address (TON: the stored public key). A mismatch writes nothing.
  async recoverAccountWithPhrase({
    address,
    walletEcosystem,
    phrase,
    derivationPath,
  }: RequestRecoverAccountWithPhrase): Promise<ResponseRecoverAccountWithPhrase> {
    const sessionPassword = this.sessionPasswordReader();

    if (!sessionPassword()) return { ok: false, code: 'locked' };
    if (this.resetWork || this.resetting) return { ok: false, code: 'storage_failed' };
    const resetRevision = this.resetRevision ?? 0;

    if (walletEcosystem === WalletEcosystem.Ton) {
      if (!this.tonKeyring.accountSubject.value[address]) return { ok: false, code: 'not_found' };

      try {
        const recovered = await this.tonKeyring.vault.recoverWithPhrase(address, phrase, sessionPassword);

        if (!sessionPassword()) return { ok: false, code: 'locked' };

        return recovered ? { ok: true } : { ok: false, code: 'phrase_mismatch' };
      } catch (error) {
        if (error instanceof TonKeyringError && error.code === 'keyring_locked') return { ok: false, code: 'locked' };
        console.error('Could not recover the TON account');

        return { ok: false, code: 'storage_failed' };
      }
    }

    // Native recovery shares password/reset ordering with TON and imports. The
    // current master password is read only after earlier changes have committed.
    return this.tonKeyring.vault.exclusive(async () => {
      if (!sessionPassword() || keyring.keyring.isLocked) return { ok: false, code: 'locked' };
      if (this.resetting || (this.resetRevision ?? 0) !== resetRevision) return { ok: false, code: 'storage_failed' };
      const pair = this.getPair(address);

      if (!needsLegacyPasswordMigration(pair) && !isMasterPasswordPair(pair)) return { ok: false, code: 'not_found' };

      const copy = this.pairFromPhrase(pair, phrase, derivationPath);

      if (!copy) return { ok: false, code: 'phrase_mismatch' };

      try {
        await commitMasterEncryptedCopy(pair, copy);
      } catch {
        console.error('Could not save the account copy from its phrase');

        return { ok: false, code: 'storage_failed' };
      }

      if (!sessionPassword() || keyring.keyring.isLocked) return { ok: false, code: 'locked' };
      this.access.clearPreviousMasterPair(address);
      this.scheduleLegacyNetworkEnrollment();

      return { ok: true };
    });
  }

  // EVM accounts default to the path Fearless creates them with (AddWallet.vue suriEthereum).
  private pairFromPhrase(pair: KeyringPair, phrase: string, derivationPath?: string): KeyringPair | undefined {
    const isEthereum = isEthereumAddress(pair.address);
    let suriPath = derivationPath?.trim() || (isEthereum ? ETHEREUM_DEFAULT_DERIVATION_PATH : '');
    if (isEthereum && !suriPath.startsWith('/')) suriPath = `/${suriPath}`;
    const words = phrase.trim().replace(/\s+/g, ' ');

    for (const candidate of new Set([words, words.toLowerCase()])) {
      if (!candidate) continue;
      const typed = `${candidate}${suriPath}`;

      try {
        // Earlier web versions read a path password differently (SubstratePassword.ts): accept the one that
        // reproduces the stored key.
        for (const { suri, rule } of substratePasswordRecoveryAttempts(typed, pair.type)) {
          const copy = createSubstratePairFromUri(suri, { ...pair.meta }, pair.type, rule);
          let sameAddress = false;
          try {
            sameAddress = isEthereum ? isSameString(copy.address, pair.address) : copy.address === pair.address;
            if (sameAddress) return copy;
          } finally {
            // Only a matching candidate passes to the caller, which locks it after use.
            if (!sameAddress) copy.lock();
          }
        }
      } catch {
        // Not a phrase or path for this key type.
      }
    }

    return undefined;
  }
}
