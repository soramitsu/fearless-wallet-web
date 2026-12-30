import { ETHEREUM_NETWORKS } from '@/consts/networks';
import { isSameString } from '@/helpers';
import { useNetworksStore } from '@/stores/networks';

// Address formats also apply to registry chains outside the built-in transaction routes.
export function usesEthereumAddress(network: string): boolean {
  if (!network) return false;
  if (isSameString(network, ETHEREUM_NETWORKS)) return true;
  try {
    const ecosystem = useNetworksStore().getNetwork(network)?.ecosystem;
    return ecosystem === 'ethereum' || ecosystem === 'ethereumBased';
  } catch {
    // Address helpers can run before the network store is available.
    return false;
  }
}
