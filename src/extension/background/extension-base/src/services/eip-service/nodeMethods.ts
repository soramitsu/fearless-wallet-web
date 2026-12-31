/**
 * The methods of its network's node that a website may call: reads of the chain, and the broadcast of a transaction that
 * is already signed. The node can be the user's own, which also answers methods that manage it, use the accounts it
 * holds, or cost it a lot of work (admin_*, personal_*, miner_*, debug_*, eth_sign, eth_coinbase), so a method is
 * refused unless it is here. The wallet answers its own methods itself (`EipService.handleEvmRequest`).
 *
 * eth_subscribe is not here: ethers keeps a node's subscription messages to itself, so a website would get a
 * subscription ID and never a message. Refused, it asks the node at intervals instead.
 */
export const SITE_NODE_METHODS: ReadonlySet<unknown> = new Set([
  'eth_blobBaseFee',
  'eth_blockNumber',
  'eth_call',
  'eth_createAccessList',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getBlockReceipts',
  'eth_getBlockTransactionCountByHash',
  'eth_getBlockTransactionCountByNumber',
  'eth_getCode',
  'eth_getFilterChanges',
  'eth_getFilterLogs',
  'eth_getLogs',
  'eth_getProof',
  'eth_getStorageAt',
  'eth_getTransactionByBlockHashAndIndex',
  'eth_getTransactionByBlockNumberAndIndex',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_getUncleByBlockHashAndIndex',
  'eth_getUncleByBlockNumberAndIndex',
  'eth_getUncleCountByBlockHash',
  'eth_getUncleCountByBlockNumber',
  'eth_maxPriorityFeePerGas',
  'eth_newBlockFilter',
  'eth_newFilter',
  'eth_newPendingTransactionFilter',
  'eth_protocolVersion',
  'eth_sendRawTransaction',
  'eth_simulateV1',
  'eth_syncing',
  'eth_uninstallFilter',
  'net_listening',
  'web3_sha3',
]);
