import type { Wallet } from '@/stores';
import { FPNumber } from '@/sora/number';
import { type NetworkName, WalletEcosystem } from '@/interfaces';
import { isTonNetwork } from '@/helpers';
import { TON_TESTNET } from '@/consts/networks';
import { tonRecipient } from '@/helpers/tonAddress';
import BaseApi from '@/util/BaseApi';

export function getCostOfAssets(
  count: number | string,
  price: number,
  returnType: 'string' | 'number' = 'number'
): number | string {
  // An amount or fee not filled in yet is worth nothing, not NaN.
  const fp = new FPNumber(count === '' || count === null || count === undefined ? 0 : count).mul(new FPNumber(price ?? 0));

  if (returnType === 'string') return fp.toString();

  return fp.toNumber();
}

export function getTransactionAddress(wallet: Wallet, network: NetworkName): string {
  const { address, ethereumAddress } = wallet;

  return BaseApi.isEthereumNetwork(network) ? ethereumAddress : address;
}

export function getTransferWalletRecipient(wallet: Wallet, network: NetworkName): string {
  if (isTonNetwork(network)) {
    const source = wallet.walletEcosystem === WalletEcosystem.Ton ? wallet.address : wallet.tonAddress;
    const recipient = source && tonRecipient(source, network);
    if (!recipient) return '';
    return network.toLowerCase() === TON_TESTNET
      ? recipient.toString({ bounceable: false, testOnly: true })
      : source;
  }
  return BaseApi.formatAddress(wallet, network);
}

/**
 * The address on `network` of one of the user's own wallets, or '' when that wallet has none there.
 * Only wallets in `wallets` can be named, so a route can preselect a recipient but never supply one.
 */
export function getOwnWalletRecipient(
  wallets: (Wallet & { walletEcosystem?: WalletEcosystem })[],
  address: string,
  network: NetworkName
): string {
  const wallet = wallets.find((candidate) => candidate.address === address);

  if (!wallet) return '';

  const isTonWallet = wallet.walletEcosystem === WalletEcosystem.Ton;

  if (isTonNetwork(network)) return getTransferWalletRecipient(wallet, network);
  if (isTonWallet) return '';

  const recipient = getTransferWalletRecipient(wallet, network);

  return recipient && BaseApi.validateAddress(recipient, network) ? recipient : '';
}

export function isTransferWalletRecipient(wallet: Wallet, recipient: string, network: NetworkName): boolean {
  if (isTonNetwork(network)) {
    const address = tonRecipient(getTransferWalletRecipient(wallet, network), network);
    return Boolean(address && address.toRawString() === tonRecipient(recipient, network)?.toRawString());
  }
  return (
    getTransferWalletRecipient(wallet, network) ===
    BaseApi.formatAddress({ address: recipient, ethereumAddress: recipient }, network)
  );
}
