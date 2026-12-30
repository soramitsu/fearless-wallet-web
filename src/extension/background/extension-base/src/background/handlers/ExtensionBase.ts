import { CurrentAccountContextChanged } from '@extension-base/stores/CurrentAccountStore';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import { EXTENSION_PREFIX } from '@extension-base/defaults';
import { u8aToHex } from '@polkadot/util';
import { decodeAddress, isEthereumAddress } from '@polkadot/util-crypto';
import { ethers } from 'ethers';
import { ecdsaRecordKeys } from '@extension-base/stores/EcdsaAccountRecords';
import { isSameAddress } from '@extension-base/utils';
import type { KeyringPair, KeyringPair$Json } from '@subwallet/keyring/types';
import type {
  RequestAccountExport,
  RequestAccountName,
  RequestJsonValidate,
  ResponseAccountExport,
  ValidateJsonResult,
  RequestUpdateMeta,
} from '@extension-base/background/types/types';
import type State from '@extension-base/background/handlers/State';
import type { KeyringService } from '@extension-base/services/keyring-service';
import { isNativeEVMNetwork } from '@/extension/background/extension-base/src/background/handlers/utils';
import { VALID_MNEMONIC } from '@/consts/derivationPath';
import { WalletEcosystem, type DerivationPath } from '@/interfaces';
import { isSameString } from '@/helpers';
import { IS_EXTENSION } from '@/consts/global';

const getErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
type StoredAccount = { address?: string } & Record<string, unknown>;
class WebAccountBackups extends BaseWebStore<StoredAccount> {}

// The storage key 2.x and 3.0.x used for the account at a Substrate address.
function legacyAccountKey(address: string): string | undefined {
  if (isEthereumAddress(address)) return undefined;

  try {
    return `account:${u8aToHex(decodeAddress(address))}`;
  } catch {
    return undefined;
  }
}

export default class FWExtensionBase {
  constructor(protected state: State) {}

  // The account's record exactly as stored, still encrypted with whatever password it has. Read-only.
  async migrateExportJSON(address: string): Promise<ResponseAccountExport> {
    const values = IS_EXTENSION
      ? await chrome.storage.local.get(null) as Record<string, StoredAccount>
      : await new WebAccountBackups(EXTENSION_PREFIX).getAllAndWait();
    const prefix = IS_EXTENSION ? `${EXTENSION_PREFIX}:account:` : 'account:';
    const accounts = Object.entries(values).filter(([key]) => key.startsWith(prefix));
    const legacyKey = legacyAccountKey(address);

    const stored = accounts.find(([key, value]) => {
      // An ECDSA record holds the public key; the address is its hash.
      if (!isEthereumAddress(address))
        return isSameString(value.address, address) || (!!legacyKey && ecdsaRecordKeys(value)?.legacy === legacyKey);

      const keySplit = key.split(':');
      const addressKey = keySplit[keySplit.length - 1];

      return isSameString(addressKey, address);
    });

    // Answer the popup instead of leaving it waiting: it then offers a retry and never counts the
    // account as backed up.
    if (!stored) throw new Error('account_record_not_found');

    return { json: stored[1] as unknown as KeyringPair$Json };
  }

  // `pri(accounts.export.json)`. The file is encrypted with the password typed for this export, which must be the
  // wallet's: a page that never typed it could otherwise have every key re-encrypted under a password it picked.
  exportJSON({ address, password, network }: RequestAccountExport): ResponseAccountExport {
    const keyringService: KeyringService = this.state.keyringService;

    keyringService.assertExportPassword(password);

    if (network && isNativeEVMNetwork(network)) {
      const { privateKey } = this.state.keyringService.accountExportPrivateKey({ address, password });
      const json = ethers.encryptKeystoreJsonSync({ address, privateKey }, password);

      return { json: JSON.parse(json) };
    }

    return { json: this.state.keyringService.backupAccount(address, password)! };
  }

  // `pri(accounts.export.backup)`: the Google Drive copy of a wallet the user is creating, as `exportJSON` writes it
  // under the master password. Only that ciphertext leaves the background (`migrateExportJSON` already hands out the
  // stored one); the password itself never does.
  exportBackupJSON(address: string): ResponseAccountExport {
    const password = this.state.keyringService.getPassword();

    if (!password) throw new Error('Wallet locked. Unlock and retry.');

    return { json: this.state.keyringService.backupAccount(address, password)! };
  }

  validateDerivationPath({ value, keypairType }: DerivationPath): boolean {
    try {
      this.state.keyringService.createFromUri(`${VALID_MNEMONIC}${value}`, keypairType).lock();

      return true;
    } catch {
      return false;
    }
  }

  public encodeAddress = (key: string | Uint8Array, ss58Format = 42): string => {
    return this.state.keyringService.encodeAddress(key, ss58Format);
  };

  public decodeAddress = (key: string | Uint8Array, ignoreChecksum?: boolean, ss58Format?: number): Uint8Array => {
    return this.state.keyringService.decodeAddress(key, ignoreChecksum, ss58Format);
  };

  async updatePairMeta({ address, meta }: RequestUpdateMeta) {
    await this.state.keyringService.saveAccountMeta(address, meta);

    // если передали ethereumAddress, нужно сохранить ethereumAddress для аккаунта
    if (meta.ethereumAddress) {
      const cb = () =>
        Object.keys(this.state.networkService.networkMap).forEach((network) => {
          if (isNativeEVMNetwork(network)) this.state.networkService.evmApiHandler.refreshEvmApi(network);
        });

      if (this.state.currentAccount && isSameAddress(this.state.currentAccount.address, address)) {
        await this.state.setCurrentAccount(
          {
            ...this.state.currentAccount,
            ethereumAddress: (meta.ethereumAddress as string) ?? '',
          },
          cb,
          () => {}
        ).catch((error: unknown) => {
          // Metadata is durable; a newer wallet choice owns selection now.
          if (!(error instanceof CurrentAccountContextChanged)) throw error;
        });
      }

      this.state.updateServiceInfo();
    }

    return true;
  }

  async accountUpdateName({ address, name, walletEcosystem }: RequestAccountName): Promise<boolean> {
    if (walletEcosystem === WalletEcosystem.Ton) await this.state.keyringService.tonKeyring.updateAccountName(address, name);
    else await this.state.keyringService.saveAccountMeta(address, { name });

    return true;
  }

  jsonValid({ file, password, isSubstrate }: RequestJsonValidate): ValidateJsonResult {
    let pair: KeyringPair | undefined;

    try {
      pair = this.state.keyringService.createFromJson(file);

      pair.decodePkcs8(password);

      if (isSubstrate) this.state.keyringService.encodeAddress(pair.address);

      return { value: true };
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      const errorType =
        message === 'Unable to decode using the supplied passphrase' ? 'jsonPassword' : 'jsonInvalid';

      if (errorType === 'jsonPassword') return { value: false, errorType };
    } finally {
      // Only the answer is needed: the decrypted key is wiped, not left for the garbage collector.
      pair?.lock();
    }

    try {
      const stringFile = JSON.stringify(file);

      ethers.decryptKeystoreJsonSync(stringFile, password);

      return { value: true };
    } catch (error: unknown) {
      const errorType = getErrorMessage(error).includes('incorrect password') ? 'jsonPassword' : 'jsonInvalid';

      return { value: false, errorType };
    }
  }
}
