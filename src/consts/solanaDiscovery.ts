// Existing first-party Solana host only. Never take the discovery destination from chain metadata.
// No owner is posted unless this exact route proves its read-only protocol, mainnet genesis and current slot.
export const SOLANA_DISCOVERY_ENDPOINT = 'https://si.soramitsu.io/api/discovery';

// Read-only: a fallback for portfolio reads, and a second witness of an expiry that only one node proved
// (SolanaRpcClient.resolveSignatures). Never add to the simulation or broadcast pool.
export const SOLANA_PORTFOLIO_RPC = 'https://solana.api.pocket.network';

// Public nodes that list an owner's token accounts for both token programs, in the order they are asked. Each proves its
// genesis first and supplies account addresses only: every owner, mint and amount is read from the wallet's own nodes.
// MoltNode serves keyless requests per IP address (2,000 a day, 3 a second after a burst of 60). Read-only, like Pocket.
export const SOLANA_TOKEN_LIST_RPCS = ['https://moltnode.ag/solana', SOLANA_PORTFOLIO_RPC] as const;

// Last supplier of token account addresses, from another operator and without JSON-RPC. It names no slot and leaves
// out NFT-style tokens, so an empty answer is never taken as "no tokens". The amounts it reports are not used.
export const SOLANA_HOLDINGS_ENDPOINT = 'https://api.jup.ag/ultra/v1/holdings/';
