import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAssetKey } from '../../src/portfolio/assetKey';
import { labelLegacyEthereumXor } from '../../src/portfolio/legacyEthereumXor';
import type { NetworkJson } from '@extension-base/types';

// The Ethereum Hashi bridge's _sidechainTokens mapping for the SORA v2 XOR asset ID (0x02 followed by 31 zeroes).
const current = '0x1D03EbBd6bE00B805702dDe42313dcF44aC1a6Eb';
const legacy = '0x40FD72257597aA14C7231A7B1aaa29Fce868F677';

function ethereumRegistry(path: string): NetworkJson {
  const networks: NetworkJson[] = JSON.parse(readFileSync(path, 'utf8'));
  return networks.find((network) => network.chainId === '1' && network.ecosystem === 'ethereum')!;
}

describe('Ethereum mainnet XOR', () => {
  it.each([
    'remote-config/production/chains/v13/chains.json',
    'remote-config/development/chains/v13/chains_dev.json',
  ])('lists only the registered Hashi representation as XOR in %s', (path) => {
    const { assets } = ethereumRegistry(path);
    expect(assets.filter(({ symbol }) => symbol.toLowerCase() === 'xor')).toMatchObject([{ id: current, precision: 18 }]);
    expect(assets.some(({ id }) => id.toLowerCase() === legacy.toLowerCase())).toBe(false);
  });

  it('keeps the cached 3.0.5 holding separate across offline and online starts', () => {
    const cachedNetwork = ethereumRegistry('tests/fixtures/legacy-305/chains-v13.snapshot.json');
    const oldAsset = cachedNetwork.assets.find(({ id }) => id === legacy)!;
    const key = (id: string) => createAssetKey({ ecosystem: 'ethereum', chainId: '1', assetId: id });
    const cachedHolding = { ...oldAsset, total: '12', priceAssetKey: key(legacy), priceProvider: { type: 'chainlink' } };
    const offlineAsset = labelLegacyEthereumXor(cachedNetwork, oldAsset);
    expect(offlineAsset).toMatchObject({ id: legacy, symbol: 'xor (legacy)', priceId: '' });

    const updatedNetwork = ethereumRegistry('remote-config/production/chains/v13/chains.json');
    for (const network of [cachedNetwork, updatedNetwork]) {
      const holding = labelLegacyEthereumXor(network, cachedHolding);
      expect(holding).toMatchObject({ id: legacy, symbol: 'xor (legacy)', total: '12', priceId: '' });
      expect(holding.priceAssetKey).toBeUndefined();
      expect(holding.priceProvider).toBeUndefined();
      expect(key(holding.id)).not.toBe(key(current));
    }
    const currentAsset = updatedNetwork.assets.find(({ id }) => id === current)!;
    expect(labelLegacyEthereumXor(updatedNetwork, currentAsset)).toBe(currentAsset);
    expect(labelLegacyEthereumXor({ ...cachedNetwork, chainId: '10' }, oldAsset)).toBe(oldAsset);
  });
});
