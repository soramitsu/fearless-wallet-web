import { captureWalletResetGuard } from '@extension-base/api/walletResetGuard';
import { getAddress } from 'ethers';
import { u8aToHex } from '@polkadot/util';
import { decodeAddress, encodeAddress, isEthereumAddress } from '@polkadot/util-crypto';
import { storage } from '@extension-base/stores/Storage';
import BaseExtensionStore from '@extension-base/stores/BaseExtension';
import BaseWebStore from '@extension-base/stores/BaseWeb';
import { EXTENSION_PREFIX } from '@extension-base/defaults';
import { sendSignedEvmTransaction } from '@extension-base/api/evm/transfer';
import { HashiError, type HashiEnvironment, type HashiEthereumProvider, type HashiWallet } from './index';
import type { HashiTransferRecords } from '@/hashi/types';
import type State from '@extension-base/background/handlers/State';
import { parseTransferRecords } from '@/hashi/protocol';
import { IS_EXTENSION } from '@/consts/global';
import { SORA_MAINNET, SORA_NETWORK_NAME } from '@/consts/sora';
import { api as apiSora } from '@/sora';
import { HASHI_ETHEREUM_REGISTRY_CHAIN_ID, HASHI_SORA_CHAIN_ID, SORA_SS58_PREFIX } from '@/hashi/constants';
import { withTimeout } from '@/util/endpointFailover';

class ExtensionLedger extends BaseExtensionStore<HashiTransferRecords> {}
class WebLedger extends BaseWebStore<HashiTransferRecords> {}

const SORA_READY_TIMEOUT_MS = 20_000;

const signable = (meta: Record<string, unknown> | undefined): boolean =>
  !meta?.isExternal && !meta?.isInjected && !meta?.isHardware && !meta?.isMobile;

/** The selected wallet's SORA account and the Ethereum account of the same wallet. */
export function resolveHashiWallet(state: State): HashiWallet {
  const selected = state.getAccountAddress();
  const substrateAddress = selected ? state.keyringService.getSubstrateAddress(selected) : '';
  const pair = substrateAddress && !isEthereumAddress(substrateAddress) ? state.keyringService.getPair(substrateAddress) : null;

  if (!pair) throw new HashiError('hashi_no_sora_account');

  const ethereumAddress = (pair.meta as { ethereumAddress?: unknown }).ethereumAddress;

  if (typeof ethereumAddress !== 'string' || !isEthereumAddress(ethereumAddress)) throw new HashiError('hashi_no_ethereum_account');

  const accountId = decodeAddress(pair.address);

  return {
    soraAddress: encodeAddress(accountId, SORA_SS58_PREFIX),
    soraAccountId: u8aToHex(accountId),
    ethereumAddress: getAddress(ethereumAddress),
  };
}

/** Connects the HASHI service to the wallet's own SORA and Ethereum connections, keyring, policy and storage. */
export function createHashiEnvironment(state: State): HashiEnvironment {
  const ledger = IS_EXTENSION ? new ExtensionLedger(EXTENSION_PREFIX) : new WebLedger(EXTENSION_PREFIX);
  const legacy = IS_EXTENSION ? new ExtensionLedger(null) : null;

  async function loadRecords() {
    // Earlier experimental builds kept this ledger in unprefixed application storage.
    // A reset archives and removes keys and their prefixed ledger in the same mutation.
    const current = await ledger.getAndWait('hashiTransfers');
    const previous = legacy ? await legacy.getAndWait('hashiTransfers') : (await storage.get(['hashiTransfers'])).hashiTransfers;
    if (!previous || !Object.keys(previous).length) return current;
    // A current entry wins over the legacy row with its ID only when it can be read. An unreadable one would be
    // dropped by the reader after the legacy store is cleared, losing a transfer that may still be open.
    const valid = parseTransferRecords(current);
    const records: HashiTransferRecords = { ...current };
    for (const [id, row] of Object.entries(parseTransferRecords(previous))) {
      if (!(id in valid)) records[id] = row;
    }
    await ledger.setAndWait('hashiTransfers', records);
    if (legacy) await legacy.replaceAndWait({}, ['hashiTransfers']);
    else await storage.set({ hashiTransfers: {} });
    return records;
  }

  return {
    isResetting: () => state.keyringService.isResetting,
    captureSigningGuard: (wallet) => {
      const guard = captureWalletResetGuard(state);
      return () => {
        guard();
        const selected = resolveHashiWallet(state);
        if (selected.soraAccountId !== wallet.soraAccountId || selected.ethereumAddress !== wallet.ethereumAddress) {
          throw new HashiError('hashi_account_not_signable');
        }
      };
    },
    isEnabled: () => state.actionCapabilityService.isActionEnabled('hashiBridge'),
    isMainnet: () => SORA_NETWORK_NAME === SORA_MAINNET,

    sora: async () => {
      const network = state.networkService.networkValues.find(({ name }) => name.toLowerCase() === SORA_NETWORK_NAME);

      if (!network?.active || network.disabled || String(network.chainId) !== HASHI_SORA_CHAIN_ID) {
        throw new HashiError('hashi_sora_unavailable');
      }

      const api = apiSora.api;

      if (!api) throw new HashiError('hashi_sora_unavailable');
      await withTimeout(api.isReady, SORA_READY_TIMEOUT_MS, () => new HashiError('hashi_sora_unavailable'));

      // Requests are signed for the genesis of the node they are built with: only SORA mainnet's.
      if (!apiSora.connected || apiSora.api !== api || api.genesisHash.toHex() !== `0x${HASHI_SORA_CHAIN_ID}`) {
        throw new HashiError('hashi_sora_unavailable');
      }

      const provider = apiSora.provider;

      if (!provider) throw new HashiError('hashi_sora_unavailable');

      return { api, rpc: (method: string, params: unknown[]) => provider.send(method, params) };
    },

    ethereum: () => {
      const network = state.networkService.networkValues.find(
        ({ chainId, ecosystem }) => String(chainId) === HASHI_ETHEREUM_REGISTRY_CHAIN_ID && ecosystem === 'ethereum'
      );
      const api = network && network.active && !network.disabled ? state.getEvmApi(network.name)?.api : undefined;

      if (!api) throw new HashiError('hashi_ethereum_unavailable');

      return api as unknown as HashiEthereumProvider;
    },

    soraSigner: (soraAddress) => {
      const address = state.keyringService.getSubstrateAddress(soraAddress);
      const pair = state.keyringService.getPair(address) ?? state.keyringService.getPair(soraAddress);

      if (!pair || !signable(pair.meta)) throw new HashiError('hashi_account_not_signable');
      if (pair.isLocked) state.keyringService.unlockPair(pair.address);
      if (pair.isLocked) throw new HashiError('hashi_account_not_signable');

      return pair;
    },

    ethereumKey: (ethereumAddress) => {
      const pair = state.keyringService.getPair(ethereumAddress);

      if (!pair || !signable(pair.meta)) throw new HashiError('hashi_account_not_signable');

      // Throws an Account access error when the key waits for a password; the screen offers to unlock it.
      return state.keyringService.accountExportPrivateKey({ address: ethereumAddress }).privateKey;
    },

    broadcastEthereum: async (serialized) => {
      const network = state.networkService.networkValues.find(
        ({ chainId, ecosystem }) => String(chainId) === HASHI_ETHEREUM_REGISTRY_CHAIN_ID && ecosystem === 'ethereum'
      );
      const api = network ? state.getEvmApi(network.name)?.api : undefined;

      if (!api) throw new HashiError('hashi_ethereum_unavailable');
      // Throws only when the node refused the transaction; any other failure may come after it took it.
      await sendSignedEvmTransaction(api, serialized);

      return 'unknown';
    },

    load: loadRecords,
    save: (records) => ledger.setAndWait('hashiTransfers', records),
    now: () => Date.now(),
    newId: () => `hashi-${globalThis.crypto.randomUUID()}`,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
