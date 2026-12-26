import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';

export const PUBLIC_ROUTE = {
  'x-iroha-route-dataspace-id': '0',
  'x-iroha-route-lane-id': '0',
  'x-iroha-routed-by': 'local',
};

/** What a node of the pinned ledger says of itself at /v1/node/capabilities. */
export const irohaNodeCapabilities = (network: 'taira' | 'nexus' = 'taira') => {
  const wire = UNIVERSAL_WALLET_IROHA_NETWORKS[network].transactionWire;

  return {
    abi_version: 1,
    crypto: { sm: { allowed_signing: ['ed25519', 'secp256k1'] }, curves: { allowed_curve_ids: [1, 4] } },
    data_model_version: wire.dataModelVersion,
    signed_transaction_schema_hash_hex: wire.signedTransactionSchemaHash,
  };
};
