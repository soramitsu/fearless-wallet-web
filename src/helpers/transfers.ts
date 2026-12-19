import type { Wallet } from '@/stores';
import type { AccountJson } from '@extension-base/background/types/types';
import type { NetworkName } from '@/interfaces';
import { useNetworksStore } from '@/stores/networks';
import { usesEthereumAddress } from '@/helpers/addressNetwork';
import { receiveAddressForNetwork } from '@/helpers/receiveAddress';
import { addressKey } from '@/helpers/recipientAddress';
import { FPNumber } from '@/sora/number';
import { mobileChainMatches } from '@/helpers/mobileChain';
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

  return usesEthereumAddress(network) ? ethereumAddress : address;
}

type RecipientWallet = Wallet & Pick<AccountJson, 'universalWallet' | 'tonAddress' | 'chains'>;

export function getTransferWalletRecipient(wallet: RecipientWallet, network: NetworkName): string {
  if (!network) return '';
  const target = useNetworksStore().getNetwork(network);
  if (!target || target.disabled) return '';
  if (wallet.isMobile && wallet.chains && !mobileChainMatches(target, wallet.chains)) return '';
  return receiveAddressForNetwork(wallet, wallet, target);
}

export type WalletChoice = Pick<AccountJson, 'name' | 'address' | 'isMobile'> & { recipient: string };

// WalletInfo looks up balances by the primary address. The recipient can be a different key.
export function walletChoices(wallets: AccountJson[], network: NetworkName): WalletChoice[] {
  if (!network) return [];
  return wallets.flatMap((wallet) => {
    const recipient = getTransferWalletRecipient(wallet, network);
    if (!recipient) return [];
    const { name, address, isMobile } = wallet;
    return [{ name, address, isMobile, recipient }];
  });
}

/**
 * The address on `network` of one of the user's own wallets, or '' when that wallet has none there.
 * Only wallets in `wallets` can be named, so a route can preselect a recipient but never supply one.
 */
export function getOwnWalletRecipient(
  wallets: RecipientWallet[],
  address: string,
  network: NetworkName
): string {
  const wallet = wallets.find((candidate) => candidate.address === address);

  return wallet ? getTransferWalletRecipient(wallet, network) : '';
}

export function isTransferWalletRecipient(wallet: RecipientWallet, recipient: string, network: NetworkName): boolean {
  if (!recipient) return false;
  const own = getTransferWalletRecipient(wallet, network);
  if (!own) return false;
  if (addressKey(own) === addressKey(recipient)) return true;
  const target = useNetworksStore().getNetwork(network);
  return target?.ecosystem === 'substrate' && own === BaseApi.encodeAddress(recipient, target.addressPrefix);
}
