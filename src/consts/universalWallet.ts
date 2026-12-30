import { WalletEcosystem } from '@/interfaces';
import {
  UNIVERSAL_WALLET_REGISTRY_SCHEMA_VERSION,
  type UniversalWalletChainRegistry,
  type UniversalWalletChainRegistryEntry,
} from '@/util/universalWalletRegistryContract';

const UNIVERSAL_WALLET_INDEXERS = {
  bitcoin: {
    mainnet: 'https://blockstream.info/api',
    testnet: 'https://blockstream.info/testnet/api',
  },
  ton: 'https://ti.soramitsu.io',
  solana: 'https://si.soramitsu.io',
} as const;

// TON is read from, and sent through, the TONSWAP indexer (TI) only while it proves it serves the network asked
// for: its service-info names `ton:mainnet` and every balance, state and history answer says `mainnet`. Until it
// does, the registry's own TON node is used instead, and every switch to it is logged. Set `registryNodeFallback`
// to false once TI serves TON mainnet. Remote config never chooses a TON host.
const UNIVERSAL_WALLET_TON_PROVIDER = {
  indexerUrl: UNIVERSAL_WALLET_INDEXERS.ton,
  registryNodeFallback: true,
} as const;

// Esplora-compatible indexers used with failover for Bitcoin balances, UTXOs,
// fee estimates and broadcast. The first entry stays the canonical indexer.
const UNIVERSAL_WALLET_BITCOIN_ESPLORA_ENDPOINTS = {
  mainnet: [UNIVERSAL_WALLET_INDEXERS.bitcoin.mainnet, 'https://mempool.space/api'],
  testnet: [UNIVERSAL_WALLET_INDEXERS.bitcoin.testnet, 'https://mempool.space/testnet/api'],
} as const;

const UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS = {
  mainnet: 'https://solana-rpc.publicnode.com',
  devnet: 'https://api.devnet.solana.com',
} as const;

// Public JSON-RPC nodes tried in order after the user's selected or custom
// node. Balances, blockhashes, simulation and broadcast all come from these;
// nothing on the send path depends on the si.soramitsu.io indexer.
const UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS = {
  mainnet: [UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS.mainnet, 'https://public.rpc.solanavibestation.com'],
  devnet: [UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS.devnet],
} as const;

const UNIVERSAL_WALLET_DEFAULT_WORD_COUNT = 24;

const UNIVERSAL_WALLET_DERIVATION_PATHS = {
  substrateRoot: '',
  evmDefault: "m/44'/60'/0'/0/0",
  bitcoinMainnetAccount: "m/84'/0'/0'",
  bitcoinMainnetFirstReceive: "m/84'/0'/0'/0/0",
  bitcoinTestnetAccount: "m/84'/1'/0'",
  bitcoinTestnetFirstReceive: "m/84'/1'/0'/0/0",
  solanaDefault: "m/44'/501'/0'/0'",
  tonDefault: "m/44'/607'/0'/0'/0'",
  irohaDefault: "m/44'/617'/0'/0'",
} as const;

// How a ledger writes account IDs and signed transactions, by data model. In 4 an account ID holds the public key. In 5
// it is a commitment to the key, and a signed transaction carries the key beside the signature. Both report the same
// schema hash, so a node's format is known only from its data model together with the pinned genesis of its network.
type IrohaTransactionWire = Readonly<{ dataModelVersion: 4 | 5; signedTransactionSchemaHash: string }>;

const IROHA_TRANSACTION_WIRES: Readonly<Record<4 | 5, IrohaTransactionWire>> = {
  4: { dataModelVersion: 4, signedTransactionSchemaHash: '7ab5ff9c572efb316deac478f19209c5' },
  5: { dataModelVersion: 5, signedTransactionSchemaHash: '7ab5ff9c572efb316deac478f19209c5' },
};

const UNIVERSAL_WALLET_IROHA_NETWORKS = {
  taira: {
    id: 'taira-testnet',
    chainId: 'fc56984b-2be7-431d-840e-21514d1883f0',
    chainDiscriminant: 369,
    toriiBaseUrl: 'https://taira.sora.org',
    // Genesis hash of the ledger that taira.sora.org answers for (founded 2026-10-22, checked 2026-12-25). Transfers
    // are signed for this exact network and refused when the node reports another genesis; update it after a reset.
    networkId: 'hash:4978D0BD15FC32B834672B27BBD8A03653B1DF060A1EEE7E9374D29AF3886D91#6774',
    transactionWire: IROHA_TRANSACTION_WIRES[4],
    enabledByDefault: true,
    nativeAsset: {
      id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw',
      symbol: 'XOR',
      decimals: 9,
      name: 'XOR',
    },
  },
  nexus: {
    id: 'sora-nexus-mainnet',
    chainId: 'sora:nexus:global',
    chainDiscriminant: 753,
    toriiBaseUrl: 'https://minamoto.sora.org',
    networkId: 'hash:92BA5E1F9D6327C0CF8591C9F879D9F2F2A87C2B43EFEC86B3717138B6719BD3#FE85',
    transactionWire: IROHA_TRANSACTION_WIRES[4],
    // Minamoto is enrolled for reads. The transfer profile remains off.
    enabledByDefault: false,
    nativeAsset: {
      id: '6QkzMtaz7jvBUWnMcuqmR59X4JU2',
      symbol: 'XOR',
      decimals: 9,
      name: 'XOR',
    },
  },
} as const;

const UNIVERSAL_WALLET_BITCOIN_NETWORKS = {
  mainnet: {
    id: 'bitcoin-mainnet',
    chainId: 'bitcoin:mainnet',
    name: 'Bitcoin',
    slip44CoinType: 0,
    addressHrp: 'bc',
    accountPath: UNIVERSAL_WALLET_DERIVATION_PATHS.bitcoinMainnetAccount,
    firstReceivePath: UNIVERSAL_WALLET_DERIVATION_PATHS.bitcoinMainnetFirstReceive,
    defaultGapLimit: 20,
    enabledByDefault: true,
    nativeAsset: {
      id: 'BTC',
      symbol: 'BTC',
      decimals: 8,
    },
  },
  testnet: {
    id: 'bitcoin-testnet',
    chainId: 'bitcoin:testnet',
    name: 'Bitcoin Testnet',
    slip44CoinType: 1,
    addressHrp: 'tb',
    accountPath: UNIVERSAL_WALLET_DERIVATION_PATHS.bitcoinTestnetAccount,
    firstReceivePath: UNIVERSAL_WALLET_DERIVATION_PATHS.bitcoinTestnetFirstReceive,
    defaultGapLimit: 20,
    enabledByDefault: false,
    nativeAsset: {
      id: 'BTC',
      symbol: 'BTC',
      decimals: 8,
    },
  },
} as const;

const UNIVERSAL_WALLET_SOLANA_NETWORKS = {
  mainnet: {
    id: 'solana-mainnet',
    chainId: 'solana:mainnet',
    name: 'Solana',
    indexerUrl: UNIVERSAL_WALLET_INDEXERS.solana,
    rpcUrl: UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS.mainnet,
    historyApi: {
      type: 'solana',
      url: UNIVERSAL_WALLET_INDEXERS.solana,
    },
    enabledByDefault: true,
    nativeAsset: {
      id: 'SOL',
      symbol: 'SOL',
      decimals: 9,
    },
  },
  devnet: {
    id: 'solana-devnet',
    chainId: 'solana:devnet',
    name: 'Solana Devnet',
    rpcUrl: UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS.devnet,
    historyApi: {
      type: 'solana',
      url: UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS.devnet,
    },
    enabledByDefault: false,
    nativeAsset: {
      id: 'SOL',
      symbol: 'SOL',
      decimals: 9,
    },
  },
} as const;

// The price id (the CoinGecko coin id the price service asks for) of each app-owned native asset, by chain id.
// A network without an entry has no price: its balance says "Price unavailable" and is never counted. Test
// networks have none on purpose. Keep in step with config/portfolio/app-owned-chains.v1.json in the workspace root.
const UNIVERSAL_WALLET_NATIVE_PRICE_IDS: Readonly<Record<string, string>> = {
  [UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.chainId]: 'bitcoin',
  [UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.chainId]: 'solana',
  // Only used while the remote registry, which lists Toncoin itself, is not loaded.
  'ton:mainnet': 'the-open-network',
};

const UNIVERSAL_WALLET_BITCOIN_MAINNET_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.id,
  ecosystem: WalletEcosystem.Bitcoin,
  chainId: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.chainId,
  displayName: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.name,
  enabledByDefault: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.enabledByDefault,
  nativeAsset: {
    ...UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.nativeAsset,
    name: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.name,
  },
  derivationPath: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.accountPath,
  slip44CoinType: UNIVERSAL_WALLET_BITCOIN_NETWORKS.mainnet.slip44CoinType,
  endpoints: [
    {
      id: 'bitcoin-mainnet-indexer',
      kind: 'indexer',
      url: UNIVERSAL_WALLET_INDEXERS.bitcoin.mainnet,
      readOnly: true,
    },
  ],
};

const UNIVERSAL_WALLET_BITCOIN_TESTNET_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.id,
  ecosystem: WalletEcosystem.Bitcoin,
  chainId: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.chainId,
  displayName: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.name,
  enabledByDefault: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.enabledByDefault,
  nativeAsset: {
    ...UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.nativeAsset,
    name: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.name,
  },
  derivationPath: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.accountPath,
  slip44CoinType: UNIVERSAL_WALLET_BITCOIN_NETWORKS.testnet.slip44CoinType,
  endpoints: [
    {
      id: 'bitcoin-testnet-indexer',
      kind: 'indexer',
      url: UNIVERSAL_WALLET_INDEXERS.bitcoin.testnet,
      readOnly: true,
    },
  ],
};

const UNIVERSAL_WALLET_TON_MAINNET_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: 'ton-mainnet',
  ecosystem: WalletEcosystem.Ton,
  chainId: 'ton:mainnet',
  displayName: 'TON',
  enabledByDefault: true,
  nativeAsset: {
    id: 'TON',
    symbol: 'TON',
    decimals: 9,
    name: 'Toncoin',
  },
  derivationPath: UNIVERSAL_WALLET_DERIVATION_PATHS.tonDefault,
  slip44CoinType: 607,
  endpoints: [
    {
      id: 'ton-mainnet-rpc',
      kind: 'rpc',
      url: 'https://tonapi.io',
      readOnly: false,
    },
    {
      id: 'ton-mainnet-indexer',
      kind: 'indexer',
      url: UNIVERSAL_WALLET_INDEXERS.ton,
      readOnly: true,
    },
  ],
};

const UNIVERSAL_WALLET_SOLANA_MAINNET_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.id,
  ecosystem: WalletEcosystem.Solana,
  chainId: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.chainId,
  displayName: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.name,
  enabledByDefault: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.enabledByDefault,
  nativeAsset: {
    ...UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.nativeAsset,
    name: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.name,
  },
  derivationPath: UNIVERSAL_WALLET_DERIVATION_PATHS.solanaDefault,
  slip44CoinType: 501,
  endpoints: [
    {
      id: 'solana-mainnet-indexer',
      kind: 'indexer',
      url: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.indexerUrl,
      readOnly: true,
    },
    {
      id: 'solana-mainnet-rpc',
      kind: 'rpc',
      url: UNIVERSAL_WALLET_SOLANA_NETWORKS.mainnet.rpcUrl,
      readOnly: false,
      priority: 1,
    },
  ],
};

const UNIVERSAL_WALLET_SOLANA_DEVNET_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.id,
  ecosystem: WalletEcosystem.Solana,
  chainId: UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.chainId,
  displayName: UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.name,
  enabledByDefault: UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.enabledByDefault,
  nativeAsset: {
    ...UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.nativeAsset,
    name: UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.name,
  },
  derivationPath: UNIVERSAL_WALLET_DERIVATION_PATHS.solanaDefault,
  slip44CoinType: 501,
  endpoints: [
    {
      id: 'solana-devnet-rpc',
      kind: 'rpc',
      url: UNIVERSAL_WALLET_SOLANA_NETWORKS.devnet.rpcUrl,
      readOnly: false,
      priority: 1,
    },
  ],
};

const UNIVERSAL_WALLET_TAIRA_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.id,
  ecosystem: WalletEcosystem.Iroha,
  chainId: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId,
  displayName: 'Taira Testnet',
  enabledByDefault: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.enabledByDefault,
  nativeAsset: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.nativeAsset,
  derivationPath: UNIVERSAL_WALLET_DERIVATION_PATHS.irohaDefault,
  slip44CoinType: 617,
  features: ['transfer'],
  endpoints: [
    {
      id: 'taira-testnet-torii',
      kind: 'torii',
      url: UNIVERSAL_WALLET_IROHA_NETWORKS.taira.toriiBaseUrl,
      readOnly: false,
    },
  ],
};

const UNIVERSAL_WALLET_NEXUS_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  id: UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.id,
  ecosystem: WalletEcosystem.Iroha,
  chainId: UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainId,
  displayName: 'SORA Minamoto Mainnet',
  nativeAsset: UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.nativeAsset,
  enabledByDefault: true,
  derivationPath: UNIVERSAL_WALLET_DERIVATION_PATHS.irohaDefault,
  slip44CoinType: 617,
  features: ['receive'],
  endpoints: [
    {
      id: 'sora-nexus-mainnet-torii',
      kind: 'torii',
      url: UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.toriiBaseUrl,
      readOnly: true,
    },
  ],
};

const UNIVERSAL_WALLET_TON_TESTNET_REGISTRY_ENTRY: UniversalWalletChainRegistryEntry = {
  ...UNIVERSAL_WALLET_TON_MAINNET_REGISTRY_ENTRY,
  id: 'ton-testnet',
  chainId: 'ton:testnet',
  displayName: 'TON Testnet',
  enabledByDefault: false,
  endpoints: [{ id: 'ton-testnet-rpc', kind: 'rpc', url: 'https://testnet.tonapi.io', readOnly: false }],
};

const UNIVERSAL_WALLET_CHAIN_REGISTRY: UniversalWalletChainRegistry = {
  schemaVersion: UNIVERSAL_WALLET_REGISTRY_SCHEMA_VERSION,
  chains: [
    UNIVERSAL_WALLET_BITCOIN_MAINNET_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_BITCOIN_TESTNET_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_TON_MAINNET_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_TON_TESTNET_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_SOLANA_MAINNET_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_SOLANA_DEVNET_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_TAIRA_REGISTRY_ENTRY,
    UNIVERSAL_WALLET_NEXUS_REGISTRY_ENTRY,
  ],
};

export {
  IROHA_TRANSACTION_WIRES,
  UNIVERSAL_WALLET_BITCOIN_ESPLORA_ENDPOINTS,
  UNIVERSAL_WALLET_CHAIN_REGISTRY,
  UNIVERSAL_WALLET_INDEXERS,
  UNIVERSAL_WALLET_SOLANA_RPC_ENDPOINTS,
  UNIVERSAL_WALLET_SOLANA_RPC_FAILOVER_ENDPOINTS,
  UNIVERSAL_WALLET_TON_PROVIDER,
  UNIVERSAL_WALLET_DEFAULT_WORD_COUNT,
  UNIVERSAL_WALLET_DERIVATION_PATHS,
  UNIVERSAL_WALLET_BITCOIN_NETWORKS,
  UNIVERSAL_WALLET_IROHA_NETWORKS,
  UNIVERSAL_WALLET_NATIVE_PRICE_IDS,
  UNIVERSAL_WALLET_SOLANA_NETWORKS,
};
