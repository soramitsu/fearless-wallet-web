import { isEthereumAddress } from '@polkadot/util-crypto';

// The answer for a text never changes. isEthereumAddress hashes a mixed-case address (keccak-256) to check its
// checksum, ~3 µs, and the account lists ask it about every account each time a balance is set: for five wallets with
// Ethereum keys, getAllMainAccounts took ~51 µs a call, ~84 ms for the 1,640 balances a worker start sets.
const MAX_REMEMBERED = 1024;
const remembered = new Map<string, boolean>();

/** `isEthereumAddress` of @polkadot/util-crypto, remembering its answer for each address it was asked about. */
export function isEthereumAddressRemembered(address?: string): boolean {
  if (typeof address !== 'string') return isEthereumAddress(address);

  let answer = remembered.get(address);

  if (answer === undefined) {
    answer = isEthereumAddress(address);
    if (remembered.size >= MAX_REMEMBERED) remembered.clear();
    remembered.set(address, answer);
  }

  return answer;
}
