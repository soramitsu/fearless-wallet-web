import { u8aEq } from '@polkadot/util';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { Address } from '@ton/core';
import { walletEcosystemOf } from '@extension-base/background/helpers/walletEcosystem';
import type { AccountJson } from '@extension-base/background/types/types';
import type { NetworkJson } from '@extension-base/types';
import type { Wallet } from '@/stores/accounts/types';
import { WalletEcosystem } from '@/interfaces';
import { isTestnetNetwork } from '@/portfolio/zeroRule';
import BaseApi from '@/util/BaseApi';
import { encodeIrohaI105Address, isIrohaI105Address, resolveCanonicalIrohaAddressNetwork } from '@/util/iroha';

// Wallet descriptors use namespaced IDs even when the registry uses numeric IDs.
function memberChainId(family: string, chainId: string): string {
  if (family === WalletEcosystem.Evm) {
    const id = chainId.trim().replace(/^eip155:/, '');
    return /^(?:\d+|0x[0-9a-f]+)$/i.test(id) ? BigInt(id).toString() : id;
  }
  if (family === WalletEcosystem.Ton) {
    if (chainId === '-239') return 'ton:mainnet';
    if (chainId === '-3') return 'ton:testnet';
  }
  return chainId;
}

/** The wallet's receiving address on the selected chain, or an empty string when it has none. */
export function receiveAddressForNetwork(
  wallet: Wallet, account: Pick<AccountJson, 'universalWallet' | 'tonAddress'> | undefined, network: NetworkJson
): string {
  if (!wallet.address) return '';

  const ecosystem = String(network.ecosystem).toLowerCase();
  const family = ecosystem.startsWith('ethereum') ? WalletEcosystem.Evm : ecosystem;
  const primary = walletEcosystemOf(wallet.address, wallet.walletEcosystem) === family ? wallet.address : '';
  const inventory = account?.universalWallet?.publicAccounts ?? [];
  if (!Array.isArray(inventory) || inventory.some((member) => !member || typeof member.ecosystem !== 'string')) return '';
  const members = inventory.filter((member) => member.ecosystem === family);
  const target = memberChainId(family, String(network.chainId));
  const dedicated = members.filter(({ chainId }) => chainId && memberChainId(family, String(chainId)) === target);
  const matches = dedicated.length > 1 ? dedicated.filter(({ isDefault }) => isDefault) : dedicated;
  if (dedicated.length && matches.length !== 1) return '';
  const [specific] = matches;
  const member = specific ?? members.find(({ isDefault }) => isDefault) ?? members[0];
  const address = member?.address ?? primary;

  try {
    switch (family) {
      case WalletEcosystem.Substrate: {
        const key = decodeAddress(address);
        // Substrate Send uses the selected key on every chain. A different SS58 prefix is fine,
        // but a retained descriptor for another key would send deposits to a different account.
        if (primary && address !== primary && !u8aEq(key, decodeAddress(primary))) return '';
        return key.length === 32 || key.length === 33 ? encodeAddress(key, network.addressPrefix ?? network.ss58Format) : '';
      }
      case WalletEcosystem.Evm: {
        // A retained custom descriptor can be different from the account used for balances and Send.
        // In that case neither address is an unambiguous destination for this selection.
        const active = wallet.ethereumAddress || primary;
        if (specific && active && specific.address.toLowerCase() !== active.toLowerCase()) return '';
        const evm = active || address;
        return BaseApi.isEthereumAddress(evm) ? evm : '';
      }
      case WalletEcosystem.Solana: {
        const active = wallet.solanaAddress || primary;
        if (specific && active && specific.address !== active) return '';
        const solana = active || address;
        return BaseApi.isSolanaAddress(solana) ? solana : '';
      }
      case WalletEcosystem.Bitcoin: {
        const testnet = network.chainId === 'bitcoin:testnet' || isTestnetNetwork(network);
        const active = testnet ? wallet.bitcoinTestnetAddress : wallet.bitcoinAddress;
        if (specific && active && specific.address !== active) return '';
        const candidates = specific ? [specific.address] : [active, ...members.map((item) => item.address), primary];
        return candidates.find((candidate) => candidate && BaseApi.isBitcoinAddress(candidate, testnet ? 'testnet' : 'mainnet')) ?? '';
      }
      case WalletEcosystem.Ton: {
        const active = account?.tonAddress || primary;
        const ton = member?.address ?? active;
        if (active && ton !== active && !Address.parse(ton).equals(Address.parse(active))) return '';
        const testnet = target === 'ton:testnet' || isTestnetNetwork(network);
        if (Address.isFriendly(ton)) {
          const friendly = Address.parseFriendly(ton);
          if (friendly.isTestOnly && !testnet) return '';
          if (friendly.isTestOnly === testnet) return ton;
          // Only a mainnet address is converted here. Wallet addresses on testnet are shown non-bounceable.
          return friendly.address.toString({ bounceable: false, testOnly: true });
        }
        // The raw parser accepts trailing junk and friendly encoding stores only one byte for the workchain.
        const friendly = Address.parse(ton).toString({ bounceable: false, testOnly: testnet });
        return Address.parseFriendly(friendly).address.toRawString() === ton.toLowerCase() ? friendly : '';
      }
      case WalletEcosystem.Iroha: {
        const chain = resolveCanonicalIrohaAddressNetwork(network.chainId);
        if (dedicated.length) {
          const [item] = dedicated;
          if (dedicated.length !== 1 || !isIrohaI105Address(item.address, chain)) return '';
          if (item.publicKeyHex && encodeIrohaI105Address(item.publicKeyHex, chain) !== item.address) return '';
          return item.address;
        }
        const encoded = [member?.address, wallet.irohaAddress, primary].find((candidate) => candidate && isIrohaI105Address(candidate, chain));
        if (encoded) return encoded;
        const publicKey = member?.publicKeyHex || wallet.irohaPublicKeyHex;
        return publicKey ? encodeIrohaI105Address(publicKey, chain) : '';
      }
      default:
        return '';
    }
  } catch {
    // Unsupported chain IDs and malformed stored addresses cannot supply a deposit address.
    return '';
  }
}
