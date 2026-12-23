import { createDiscovery } from '../lib/discovery.js';

// Read once at server initialization. An incoming request cannot choose the RPC.
export default { fetch: createDiscovery({ rpcUrl: process.env.SOLANA_DISCOVERY_RPC_URL }) };
