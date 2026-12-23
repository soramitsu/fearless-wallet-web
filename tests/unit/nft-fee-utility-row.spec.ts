import { Interface, parseUnits } from 'ethers';
import { describe, expect, it, vi } from 'vitest';
import { NftService } from '@extension-base/services/nft-service';
import ERC721 from '@extension-base/services/evm-contract-service/evm-contracts/ERC721.json';
import type State from '@extension-base/background/handlers/State';
import type { NftTx } from '@extension-base/services/nft-service/types';

vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) } }));
vi.mock('@extension-base/api/evm/transfer', () => ({ calcEvmFees: (price: bigint, base: bigint, gas: bigint) => (price + base) * gas }));

describe('NFT fee balance', () => {
  it("prices the fee against the utility asset's own row when another asset's row on the network comes first", async () => {
    const tx: NftTx = { type: 'ERC721', from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20), contract: '0x' + '33'.repeat(20), network: 'Polygon', tokenId: '7' };
    const api = {
      getFeeData: vi.fn(async () => ({ maxFeePerGas: parseUnits('10', 'gwei'), gasPrice: null })),
      estimateGas: vi.fn(async () => 50_000n),
      provider: { getBlock: vi.fn(async () => ({ baseFeePerGas: parseUnits('4', 'gwei') })) },
    };
    const state = {
      getEvmApi: () => ({ api }),
      evmContractService: { getContract: vi.fn(async () => ({ interface: new Interface(ERC721) })) },
      keyringService: { getSubstrateAddress: () => 'wallet' },
      networkService: { getNetworkJson: () => ({ assets: [{ id: 'native', symbol: 'matic', isUtility: true }] }) },
      balanceService: {
        getAccountBalance: () => [{
          symbol: 'matic',
          balances: [
            // Another asset on the same network, listed first and holding nothing spendable.
            { name: 'Polygon', id: '0x-token', total: '0', transferable: '0' },
            { name: 'Polygon', id: 'native', total: '1', transferable: '1' },
          ],
        }],
      },
    };

    const result = await new NftService(state as unknown as State).checkSend(tx);

    expect(result.error).toBeUndefined();
    expect(result.fee).toBe('0.0005');
  });
});
