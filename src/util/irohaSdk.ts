import { NetworkId as NetworkIdV4 } from '@iroha/iroha-js/browser';
import {
  browserTransactionPayloadHashHex as payloadHashHexV4,
  buildBrowserExecutableBatchPayload as buildBatchV4,
  buildBrowserTransferPayload as buildTransferV4,
  finalizeBrowserSignedTransaction as finalizeV4,
  validateBrowserExecutableBatchSignable as validateBatchV4,
  validateBrowserTransferSignable as validateTransferV4,
} from '@iroha/iroha-js/transaction-codec';
import { NetworkId as NetworkIdV5 } from '@iroha/iroha-js-dm5/browser';
import {
  browserTransactionPayloadHashHex as payloadHashHexV5,
  buildBrowserExecutableBatchPayload as buildBatchV5,
  buildBrowserTransferPayload as buildTransferV5,
  finalizeBrowserSignedTransaction as finalizeV5,
  validateBrowserExecutableBatchSignable as validateBatchV5,
  validateBrowserTransferSignable as validateTransferV5,
} from '@iroha/iroha-js-dm5/transaction-codec';

import { irohaDataModel } from '@/util/iroha';

// One SDK release writes one data model. The network's pinned profile picks the release, never the text of an address
// or an answer of a node, and each release refuses the accounts of the other: a transaction cannot be written in the
// format of the wrong network.
const sdkV4 = {
  NetworkId: NetworkIdV4,
  browserTransactionPayloadHashHex: payloadHashHexV4,
  buildBrowserExecutableBatchPayload: buildBatchV4,
  buildBrowserTransferPayload: buildTransferV4,
  finalizeBrowserSignedTransaction: finalizeV4,
  validateBrowserExecutableBatchSignable: validateBatchV4,
  validateBrowserTransferSignable: validateTransferV4,
};

const sdkV5: typeof sdkV4 = {
  NetworkId: NetworkIdV5,
  browserTransactionPayloadHashHex: payloadHashHexV5,
  buildBrowserExecutableBatchPayload: buildBatchV5,
  buildBrowserTransferPayload: buildTransferV5,
  finalizeBrowserSignedTransaction: finalizeV5,
  validateBrowserExecutableBatchSignable: validateBatchV5,
  validateBrowserTransferSignable: validateTransferV5,
};

/** The SDK that writes the transactions of the pinned network with this I105 prefix. */
export const irohaSdk = (networkPrefix: number): typeof sdkV4 => {
  const dataModel = irohaDataModel(networkPrefix);

  if (dataModel === undefined) throw new Error('unsupported_iroha_network');

  return dataModel === 5 ? sdkV5 : sdkV4;
};
