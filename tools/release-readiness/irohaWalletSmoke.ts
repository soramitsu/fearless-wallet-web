// Operator tooling only. No extension handler, keystore, network client or default signer.
// An acknowledged submission is not proof of settlement. The receipt verifier checks that separately.
import { NetworkId } from '@iroha/iroha-js/browser';
import {
  browserTransactionPayloadHashHex,
  buildBrowserTransferPayload,
  finalizeBrowserSignedTransaction,
  validateBrowserTransferSignable,
} from '@iroha/iroha-js/transaction-codec';

import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { parseIrohaI105Address } from '@/util/iroha';
import { canonicalizeIrohaQuantity, getIrohaQuantityScale } from '@/util/irohaQuantity';

type SmokeMetadata = Readonly<{
  evidence_role: 'wallet-smoke';
  route_governance_action_hash: string;
  wallet_platform: 'web';
  wallet_commit: string;
}>;

type SmokeRequest = Readonly<{
  chainId: string;
  networkId: string;
  networkPrefix: number;
  toriiBaseUrl: string;
  authority: string;
  destinationAccountId: string;
  assetDefinitionId: string;
  amount: string;
  maxFee: string;
  creationTimeMs: number;
  metadata: SmokeMetadata;
}>;

type Operator = {
  approveAndSign: (request: SmokeRequest, digest: Uint8Array) => Promise<Uint8Array>;
  submit: (origin: string, transaction: Uint8Array) => Promise<string>;
};

function invalidMetadata(): never {
  throw new Error('invalid_iroha_wallet_smoke_metadata');
}

export function normalizeIrohaWalletSmokeMetadata(value: unknown): SmokeMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalidMetadata();
  const proto = Object.getPrototypeOf(value);

  if (proto !== Object.prototype && proto !== null) return invalidMetadata();

  // Read descriptors once. Never invoke getters or silently discard symbols or hidden keys.
  const fields = Object.getOwnPropertyDescriptors(value);
  const read = (name: string): string => {
    const field = Object.getOwnPropertyDescriptor(fields, name)?.value;

    if (!field?.enumerable || typeof field.value !== 'string') return invalidMetadata();

    return field.value;
  };

  if (Reflect.ownKeys(fields).length !== 4 || read('evidence_role') !== 'wallet-smoke' || read('wallet_platform') !== 'web') {
    return invalidMetadata();
  }

  const hash = read('route_governance_action_hash');
  const commit = read('wallet_commit');

  if (!/^sha256:[0-9a-f]{64}$/u.test(hash) || /^sha256:0{64}$/u.test(hash) ||
      !/^[0-9a-f]{40}$/u.test(commit) || /^0{40}$/u.test(commit)) return invalidMetadata();

  return Object.freeze({
    evidence_role: 'wallet-smoke',
    route_governance_action_hash: hash,
    wallet_platform: 'web',
    wallet_commit: commit,
  });
}

function hexBytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/iu.test(hex)) throw new Error('invalid_iroha_digest');

  return Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
}

export async function makeIrohaWalletSmokeTransfer(input: SmokeRequest, operator: Operator): Promise<string> {
  const network = UNIVERSAL_WALLET_IROHA_NETWORKS.nexus;
  const { chainId, networkId, networkPrefix, toriiBaseUrl, authority, destinationAccountId,
    assetDefinitionId, amount, maxFee, creationTimeMs } = input;

  if (chainId !== network.chainId || networkId !== network.networkId || networkPrefix !== network.chainDiscriminant ||
      toriiBaseUrl !== 'https://minamoto.sora.org' || toriiBaseUrl !== network.toriiBaseUrl ||
      assetDefinitionId !== network.nativeAsset.id) throw new Error('iroha_wallet_smoke_requires_nexus');

  const metadata = normalizeIrohaWalletSmokeMetadata(input.metadata);
  const sender = parseIrohaI105Address(authority, 'nexus');
  const recipient = parseIrohaI105Address(destinationAccountId, 'nexus');

  if (sender.publicKeyHex === recipient.publicKeyHex || !Number.isSafeInteger(creationTimeMs) || creationTimeMs <= 0) {
    throw new Error('invalid_iroha_wallet_smoke_transfer');
  }
  for (const quantity of [amount, maxFee]) {
    if (typeof quantity !== 'string' || canonicalizeIrohaQuantity(quantity) !== quantity ||
        quantity === '0' || getIrohaQuantityScale(quantity) > network.nativeAsset.decimals) {
      throw new Error('invalid_iroha_wallet_smoke_quantity');
    }
  }

  const review = Object.freeze({ chainId, networkId, networkPrefix, toriiBaseUrl, authority, destinationAccountId,
    assetDefinitionId, amount, maxFee, creationTimeMs, metadata });
  const genesis = NetworkId.parse(networkId);
  const publicKey = hexBytes(sender.publicKeyHex);
  const payloadBytes = buildBrowserTransferPayload({
    networkId: genesis,
    networkPrefix,
    authority,
    sourceAssetHoldingId: assetDefinitionId + '#' + authority,
    destinationAccountId,
    quantity: amount,
    creationTimeMs,
    ttlMs: 60_000,
    metadata,
    feePayment: {
      payer: 'authority',
      chargeLimits: [{ kind: 'nexus', assetDefinitionId, maxAmount: maxFee }],
      gasLimit: null,
    },
  });
  const payloadHashHex = browserTransactionPayloadHashHex(payloadBytes, networkPrefix);
  const signable = validateBrowserTransferSignable({
    networkId: genesis, networkPrefix, payloadBytes, payloadHashHex, authority,
    signatureAlgorithm: 'ed25519', signingPublicKey: publicKey,
  });
  const signature = await operator.approveAndSign(review, hexBytes(payloadHashHex));
  const result = finalizeBrowserSignedTransaction(signable, signature, publicKey);

  if (!(result.signedTransaction instanceof Uint8Array) || !result.signedTransaction.length ||
      !/^[0-9a-f]{63}[13579bdf]$/u.test(result.hashHex)) throw new Error('invalid_iroha_signed_transaction');

  const submitted = await operator.submit(toriiBaseUrl, new Uint8Array(result.signedTransaction));

  if (submitted !== result.hashHex) throw new Error('iroha_wallet_smoke_hash_mismatch');

  return submitted;
}
