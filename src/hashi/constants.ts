/**
 * HASHI is SORA's bridge to Ethereum: the `ethBridge` pallet on SORA and the bridge contracts on Ethereum mainnet.
 *
 * Every address here is compiled into the wallet on purpose. A node only reports what SORA has registered; the wallet
 * compares the node's answer with these values and refuses to bridge when they differ, so a wrong or hostile node can
 * never point a deposit or a claim at another contract.
 */

/** `network_id` of Ethereum mainnet in the SORA `ethBridge` pallet. */
export const HASHI_NETWORK_ID = 0;

/** Genesis of SORA mainnet, without 0x: the registry chainId of "SORA Mainnet". */
export const HASHI_SORA_CHAIN_ID = '7e4e32d0feafd4f9c9414b0be86373f9a1efa904809b683453a9af6856d38ad5';

/** EIP-155 chain id of Ethereum mainnet. */
export const HASHI_ETHEREUM_CHAIN_ID = 1n;

/** Registry chainId of "Ethereum". */
export const HASHI_ETHEREUM_REGISTRY_CHAIN_ID = '1';

/** `ethBridge.bridgeContractAddress(0)`: deposits of every asset and claims of every asset but VAL. */
export const HASHI_BRIDGE_CONTRACT = '0x313416870A4da6F12505a550B67bB73c8E21D5d3';

/** `ethBridge.valMasterContractAddress()`: VAL is claimed through its legacy master contract. */
export const HASHI_VAL_MASTER_CONTRACT = '0xd1eEB2f30016FFfd746233Ee12c486E7Ca8eFeF1';

export const HASHI_XOR_ASSET_ID = '0x0200000000000000000000000000000000000000000000000000000000000000';
export const HASHI_VAL_ASSET_ID = '0x0200040000000000000000000000000000000000000000000000000000000000';
/**
 * TBCD is redenominated on SORA (`denomination.denominator`), so the bridge multiplies and divides its amounts by a
 * factor the wallet would have to read and trust. It is left out instead.
 */
export const HASHI_TBCD_ASSET_ID = '0x02000a0000000000000000000000000000000000000000000000000000000000';

/** The bridge stands for native ETH with the zero address. */
export const HASHI_NATIVE_ETH_TOKEN = '0x0000000000000000000000000000000000000000';

/** SS58 prefix of SORA addresses. */
export const SORA_SS58_PREFIX = 69;

/**
 * Gas limits Polkaswap pays for each HASHI call (polkaswap-exchange-web src/utils/bridge/eth/utils.ts). The wallet
 * estimates each call with the node and uses the larger of the estimate (plus a margin) and these.
 */
export const HASHI_GAS_LIMITS = Object.freeze({
  approve: 60_000n,
  sendERC20ToSidechain: 53_000n,
  sendEthToSidechain: 26_093n,
  mintTokensByPeers: 211_000n,
  receiveByEthereumAssetAddressEth: 155_000n,
  receiveByEthereumAssetAddressToken: 181_000n,
  receiveBySidechainAssetId: 184_000n,
});

/** Estimates are raised by this share (in percent) before they are signed, as a margin for state changes. */
export const HASHI_GAS_MARGIN_PERCENT = 20n;

export const HASHI_SORA_EXPLORER_EXTRINSIC = 'https://sora.subscan.io/extrinsic/';
export const HASHI_ETHEREUM_EXPLORER_TX = 'https://etherscan.io/tx/';

/** A record waits this long for the SORA extrinsic it was written for before the chain is searched for it. */
export const HASHI_SORA_INCLUSION_TIMEOUT_MS = 180_000;

/** How long a send waits for an Ethereum approval to be mined before it asks the user to continue later. */
export const HASHI_APPROVAL_WAIT_MS = 120_000;

/** polkadot-js signs with a 64-block era; the chain is searched a little past it for an unconfirmed SORA extrinsic. */
export const HASHI_SORA_SEARCH_BLOCKS = 80;
