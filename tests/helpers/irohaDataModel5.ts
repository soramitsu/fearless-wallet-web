import type * as Constants from '@/consts/universalWallet';

type IrohaNetwork = keyof typeof Constants.UNIVERSAL_WALLET_IROHA_NETWORKS;

/**
 * The wallet's constants once `networks` have moved to data model 5. Both pinned ledgers speak data model 4 today; the
 * wallet already speaks both, so its tests keep one network on each. Use it as the factory of
 * `vi.mock('@/consts/universalWallet')`.
 */
export const onDataModel5 = (constants: typeof Constants, ...networks: IrohaNetwork[]): typeof Constants => ({
  ...constants,
  UNIVERSAL_WALLET_IROHA_NETWORKS: Object.fromEntries(
    Object.entries(constants.UNIVERSAL_WALLET_IROHA_NETWORKS).map(([name, network]) => [
      name,
      networks.includes(name as IrohaNetwork)
        ? { ...network, transactionWire: constants.IROHA_TRANSACTION_WIRES[5] }
        : network,
    ])
  ) as unknown as typeof Constants.UNIVERSAL_WALLET_IROHA_NETWORKS,
});
