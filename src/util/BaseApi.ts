import { base58Decode, decodeAddress, encodeAddress, hdValidatePath, isEthereumAddress } from '@polkadot/util-crypto';
import { isHex, bnToBn, formatNumber } from '@polkadot/util';
import type { KeyringPairs$Json } from '@subwallet/ui-keyring/types';
import type { KeyringPair$Json } from '@subwallet/keyring/types';
import type { NetworkJson } from '@extension-base/types';
import type { Wallet } from '@/stores';
import type { ExtrinsicEra } from '@polkadot/types/interfaces';
import { WalletEcosystem, type NetworkName } from '@/interfaces';
import { ETHEREUM_NETWORKS, NATIVE_ETHEREUM_NETWORKS, SUBSTRATE_ETHEREUM_NETWORKS } from '@/consts/networks';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { isSameString } from '@/helpers';
import { usesEthereumAddress } from '@/helpers/addressNetwork';
import { isBitcoinRecipientAddress, type BitcoinNetworkKind } from '@/util/bitcoin';
import {
  irohaAddressFormat,
  isIrohaI105Address,
  resolveCanonicalIrohaAddressNetwork,
  resolveIrohaAddress,
  type IrohaNetworkInput,
} from '@/util/iroha';

type WalletTypes = 'mobile' | 'native';

const BASE58_PUBLIC_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export default class BaseApi {
  public static getWalletType(address: string): WalletTypes | null {
    const accountsStore = useAccountsStore();
    const substrateAddress = BaseApi.encodeAddress(address);
    const accounts = accountsStore.accounts;
    const account = accounts.find(({ address }) => address === substrateAddress);

    if (account === undefined) return null;

    return account.isMobile ? 'mobile' : 'native';
  }

  public static mortalityDecode(era: ExtrinsicEra, hexBlockNumber: string) {
    const blockNumber = bnToBn(hexBlockNumber);
    const mortal = era.asMortalEra;
    const birth = formatNumber(mortal.birth(blockNumber));
    const death = formatNumber(mortal.death(blockNumber));

    return { birth, death };
  }

  public static isHex(value: string): boolean {
    return isHex(value);
  }

  public static isValidEthereumDerivationPath(value: string): boolean {
    return hdValidatePath(value);
  }

  public static isKeyringPairs$Json(json: KeyringPair$Json | KeyringPairs$Json): json is KeyringPairs$Json {
    return json.encoding.content.includes('batch-pkcs8');
  }

  public static isMobileWallet(address: string) {
    const accountsStore = useAccountsStore();
    const accounts = accountsStore.accounts;

    return accounts.some((account) => account.address === address && account.isMobile);
  }

  public static isSubstrateEthereumNetwork(network: string): boolean {
    if (!network) return false;

    return SUBSTRATE_ETHEREUM_NETWORKS.includes(network.toLowerCase());
  }

  public static isEthereumNetwork(network: string): boolean {
    if (!network) return false;

    return ETHEREUM_NETWORKS.includes(network.toLowerCase());
  }

  public static isEthereumNativeNetwork(network: string): boolean {
    return NATIVE_ETHEREUM_NETWORKS.includes(network.toLowerCase());
  }

  public static isSolanaNetwork(network: string): boolean {
    if (!network) return false;

    try {
      return useNetworksStore().getNetwork(network)?.ecosystem === WalletEcosystem.Solana;
    } catch {
      return network.toLowerCase().includes('solana');
    }
  }

  public static isBitcoinNetwork(network: string): boolean {
    if (!network) return false;

    try {
      return useNetworksStore().getNetwork(network)?.ecosystem === WalletEcosystem.Bitcoin;
    } catch {
      return network.toLowerCase().includes('bitcoin');
    }
  }

  public static isIrohaNetwork(network: string): boolean {
    if (!network) return false;

    try {
      return BaseApi.getIrohaExpectedNetwork(network) !== null;
    } catch {
      return false;
    }
  }

  private static getBitcoinExpectedNetwork(network: string): BitcoinNetworkKind {
    try {
      const networkJson = useNetworksStore().getNetwork(network);
      const contract = `${networkJson?.chainId ?? ''} ${networkJson?.name ?? ''} ${network}`.toLowerCase();

      return contract.includes('testnet') ? 'testnet' : 'mainnet';
    } catch {
      return network.toLowerCase().includes('testnet') ? 'testnet' : 'mainnet';
    }
  }

  private static formatBitcoinAddress(
    { address, bitcoinAddress, bitcoinTestnetAddress }: Wallet,
    networkName: string
  ): string {
    if (BaseApi.getBitcoinExpectedNetwork(networkName) === 'testnet') return bitcoinTestnetAddress ?? address;

    return bitcoinAddress ?? address;
  }

  private static getIrohaExpectedNetwork(network: string): IrohaNetworkInput | null {
    let networkJson: NetworkJson | undefined;

    try {
      networkJson = useNetworksStore().allNetworks.find(
        ({ chainId, name }) => chainId === network || isSameString(name, network)
      );
    } catch {
      return null;
    }

    if (!networkJson) return null;

    try {
      return resolveCanonicalIrohaAddressNetwork(networkJson.chainId);
    } catch (error) {
      if (networkJson.ecosystem === WalletEcosystem.Iroha) throw error;

      return null;
    }
  }

  public static parseJson(jsonString: string): KeyringPair$Json {
    try {
      return JSON.parse(jsonString) as KeyringPair$Json;
    } catch {
      return {} as KeyringPair$Json;
    }
  }

  public static isEthereumAddress(address: string): boolean {
    return isEthereumAddress(address);
  }

  public static isSolanaAddress(address: string): boolean {
    if (!BASE58_PUBLIC_KEY.test(address)) return false;

    try {
      return base58Decode(address).length === 32;
    } catch {
      return false;
    }
  }

  /** Any Bitcoin address the wallet can pay: P2PKH, P2SH, P2WPKH, P2WSH or Taproot. */
  public static isBitcoinAddress(address: string, network?: BitcoinNetworkKind): boolean {
    return isBitcoinRecipientAddress(address, network);
  }

  public static isSameAddress(wallet: Wallet, address: string, network: string): boolean {
    if (!address) return false;
    const own = BaseApi.formatAddress(wallet, network);
    if (!own) return false;
    if (own === address) return true;
    if (usesEthereumAddress(network)) return isSameString(own, address);
    if (BaseApi.isBitcoinNetwork(network)) {
      // Only Bech32 permits a second case representation. Base58 is case-sensitive.
      return /^(bc|tb)1/i.test(own) && isSameString(own, address) && BaseApi.validateAddress(address, network);
    }

    // Compare SS58 addresses under the same prefix. Other chain formats retain their exact spelling.
    return own === BaseApi.formatAddress({ address, ethereumAddress: address }, network);
  }

  public static validateAddress(address: string, network: string): boolean {
    let irohaNetwork: IrohaNetworkInput | null;

    try {
      irohaNetwork = BaseApi.getIrohaExpectedNetwork(network);
    } catch {
      return false;
    }

    if (irohaNetwork) return isIrohaI105Address(address, irohaNetwork);

    const isEthereumNetwork = usesEthereumAddress(network);
    const isSolanaNetwork = BaseApi.isSolanaNetwork(network);
    const isBitcoinNetwork = BaseApi.isBitcoinNetwork(network);

    if (isSolanaNetwork) return BaseApi.isSolanaAddress(address);
    if (isBitcoinNetwork) return BaseApi.isBitcoinAddress(address, BaseApi.getBitcoinExpectedNetwork(network));

    if (isEthereumNetwork && !BaseApi.isEthereumAddress(address)) return false;

    if (!isEthereumNetwork && BaseApi.isEthereumAddress(address)) return false;

    try {
      const publicKey = decodeAddress(address, false);

      if (!isEthereumNetwork) BaseApi.encodeAddress(publicKey);

      return true;
    } catch {
      return false;
    }
  }

  /** How an Iroha address relates to the network's present format; undefined on every other network. */
  public static irohaAddressFormat(address: string, network: string): ReturnType<typeof irohaAddressFormat> {
    try {
      const irohaNetwork = BaseApi.getIrohaExpectedNetwork(network);

      return irohaNetwork === null ? undefined : irohaAddressFormat(address, irohaNetwork);
    } catch {
      return undefined;
    }
  }

  public static validateAddressByNetwork(address: string, network: string): boolean {
    let irohaNetwork: IrohaNetworkInput | null;

    try {
      irohaNetwork = BaseApi.getIrohaExpectedNetwork(network);
    } catch {
      return false;
    }

    if (irohaNetwork) return isIrohaI105Address(address, irohaNetwork);
    if (BaseApi.isSolanaNetwork(network)) return BaseApi.isSolanaAddress(address);
    if (BaseApi.isBitcoinNetwork(network))
      return BaseApi.isBitcoinAddress(address, BaseApi.getBitcoinExpectedNetwork(network));

    if (usesEthereumAddress(network)) return BaseApi.isEthereumAddress(address);

    return address === BaseApi.formatAddress({ address, ethereumAddress: address }, network);
  }

  public static formatAddress(
    {
      address,
      ethereumAddress,
      bitcoinAddress,
      bitcoinTestnetAddress,
      solanaAddress,
      irohaAddress,
      irohaPublicKeyHex,
    }: Wallet,
    networkName: NetworkName = 'westend'
  ): string {
    const irohaNetwork = BaseApi.getIrohaExpectedNetwork(networkName);

    if (irohaNetwork) {
      return resolveIrohaAddress({ publicKeyHex: irohaPublicKeyHex, addresses: [irohaAddress ?? address] }, irohaNetwork) ?? '';
    }

    if (BaseApi.isSolanaNetwork(networkName)) return solanaAddress ?? address;
    if (BaseApi.isBitcoinNetwork(networkName))
      return BaseApi.formatBitcoinAddress({ address, ethereumAddress, bitcoinAddress, bitcoinTestnetAddress }, networkName);

    const isEthereumNetwork = usesEthereumAddress(networkName);

    if (isEthereumNetwork) return ethereumAddress;

    const networksStore = useNetworksStore();
    const network = networksStore.getNetwork(networkName);
    const prefix = network?.addressPrefix;

    // the only case for try/catch
    // if the user used ethereum account instead of a substratum account(via json or private key)
    try {
      return BaseApi.encodeAddress(address, prefix);
    } catch {
      return ethereumAddress;
    }
  }

  public static encodeAddress(publicKey: string | Uint8Array, prefix = 42) {
    try {
      return encodeAddress(publicKey, prefix);
    } catch {
      // for ETH addresses
      return publicKey as string;
    }
  }
}
