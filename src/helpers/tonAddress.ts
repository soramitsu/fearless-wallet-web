import { Address } from '@ton/core';
import { TON_TESTNET } from '@/consts/networks';

/** Apply the same address and network checks to the form and the background transfer. */
export function tonRecipient(value: string, network: string): Address | undefined {
  if (!value || value.length > 128) return undefined;
  try {
    if (Address.isFriendly(value)) {
      const { address, isTestOnly } = Address.parseFriendly(value);
      return isTestOnly && network.toLowerCase() !== TON_TESTNET ? undefined : address;
    }
    const address = Address.parse(value);
    if (address.workChain < -128 || address.workChain > 127 || address.toRawString() !== value.toLowerCase()) return undefined;
    return address;
  } catch {
    return undefined;
  }
}
