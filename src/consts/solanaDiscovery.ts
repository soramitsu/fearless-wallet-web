// Existing first-party Solana host only. Never take the discovery destination from chain metadata.
// No owner is posted unless this exact route proves its read-only protocol, mainnet genesis and current slot.
export const SOLANA_DISCOVERY_ENDPOINT = 'https://si.soramitsu.io/api/discovery';

// Read-only fallback for portfolios. Never add to the simulation or broadcast pool.
export const SOLANA_PORTFOLIO_RPC = 'https://solana.api.pocket.network';
