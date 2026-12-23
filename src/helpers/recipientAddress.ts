import { Address } from '@ton/core';
import { isTonMainnet } from '@/helpers';
import { usesEthereumAddress } from '@/helpers/addressNetwork';
import BaseApi from '@/util/BaseApi';
import { isBitcoinRecipientAddress } from '@/util/bitcoin';

// Compare equivalent spellings without changing the address that will be sent.
export function addressKey(address: string): string {
  if (/^0x[0-9a-f]{40}$/iu.test(address)) return address.toLowerCase();
  if (/^(bc|tb)1/iu.test(address) && isBitcoinRecipientAddress(address)) return address.toLowerCase();
  if (Address.isFriendly(address) || /^-?\d+:[0-9a-f]{64}$/iu.test(address)) {
    try {
      return Address.parse(address).toRawString();
    } catch {
      // SS58 strings can also pass the initial friendly-format check.
    }
  }
  return address;
}

export function isValidTonRecipient(address: string, network: string): boolean {
  try {
    let parsed: Address;
    if (Address.isFriendly(address)) {
      const friendly = Address.parseFriendly(address);
      if (friendly.isTestOnly && isTonMainnet(network)) return false;
      parsed = friendly.address;
    } else {
      parsed = Address.parseRaw(address);
      // parseRaw alone also accepts a valid address followed by extra characters.
      if (parsed.toRawString() !== address.toLowerCase()) return false;
    }
    // The TON transfer builder serializes the workchain as a signed byte.
    return parsed.workChain >= -128 && parsed.workChain <= 127;
  } catch {
    return false;
  }
}

/**
 * A contact's address as the picker lists it. An address in another format of the network is still that contact: it
 * stays listed, unchanged, and the send form says why it cannot be paid. A new contact cannot be saved with one.
 */
export function listedContactAddress(address: string, network: string, isTon: boolean, prefix = 42): string {
  const usable = contactAddress(address, network, isTon, prefix);
  if (usable || typeof address !== 'string' || !network || isTon) return usable;
  const value = address.trim();
  return BaseApi.irohaAddressFormat(value, network) ? value : '';
}

// Only Substrate contacts use the shared SS58 prefix in storage and a network prefix in the picker.
export function contactAddress(address: string, network: string, isTon: boolean, prefix = 42): string {
  if (typeof address !== 'string') return '';
  const value = address.trim();
  if (!network || !value) return '';
  if (isTon) return isValidTonRecipient(value, network) ? value : '';
  if (usesEthereumAddress(network)) return BaseApi.isEthereumAddress(value) ? value : '';
  if (!BaseApi.validateAddress(value, network)) return '';

  if (
    BaseApi.isBitcoinNetwork(network) ||
    BaseApi.isSolanaNetwork(network) || BaseApi.isIrohaNetwork(network)
  ) return value;

  return BaseApi.encodeAddress(value, prefix);
}
