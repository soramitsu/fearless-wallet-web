import { withLocalTransferLock } from '@extension-base/api/localTransferLock';
import {
  forgetIrohaSend,
  getDefaultIrohaPendingSendStore,
  IROHA_TRANSFER_TTL_MS,
  requireNoIrohaSendInDoubt,
  type IrohaPendingSendStore,
} from '@extension-base/api/iroha/pendingSends';
import { type ReportTransfer } from '@extension-base/api/previousSend';
import {
  assertIrohaNodeWire,
  IrohaToriiWalletClient,
  IrohaTransactionStatusUnknownError,
} from '@extension-base/services/iroha-torii-service';
import { forgetOnceShown } from '@extension-base/utils/onceShown';
import { exportUniversalWalletSecret } from '@extension-base/services/keyring-service/UniversalWalletPassword';
import type State from '@extension-base/background/handlers/State';
import type { FWKeyringMeta, NetworkJson } from '@extension-base/types';
import { isIrohaSendNetwork, isIrohaTransfersEnabled } from '@/util/releaseFeatures';
import { UNIVERSAL_WALLET_DERIVATION_PATHS, UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { WalletEcosystem, type NetworkName } from '@/interfaces';
import { allowsNexusKey } from '@/util/nexusKey';
import {
  encodeIrohaI105Address,
  irohaAddressFormat,
  irohaKeyAlgorithm,
  parseIrohaI105Address,
  resolveIrohaAddress,
  retiredIrohaAddress,
  storedIrohaPublicKey,
} from '@/util/iroha';
import {
  addIrohaQuantities,
  canonicalizeIrohaQuantity,
  compareIrohaQuantities,
  getIrohaQuantityScale,
  multiplyIrohaQuantity,
} from '@/util/irohaQuantity';

type IrohaNetworkKey = 'taira' | 'nexus';

// A transaction that has not applied by creation time + TTL can never apply, so waiting
// past the TTL gives a definitive answer instead of an ambiguous one.
const IROHA_TRANSFER_WAIT_MS = IROHA_TRANSFER_TTL_MS + 30_000;
// Fixed native gas for one asset transfer (iroha_core `gas::BASE_TRANSFER`).
const IROHA_TRANSFER_GAS_UNITS = 180;
const IROHA_TRANSFER_INSTRUCTIONS = 1;
// Gas for writing an account's key to the ledger, before one unit for each byte (`gas::BASE_ACCOUNT_CONTROLLER_RECORD`).
const IROHA_KEY_RECORD_GAS_UNITS = 64;
const MAX_FEE_REFINEMENTS = 4;
const MAX_BALANCE_PAGES = 10;

type IrohaTransferParams = {
  amount: string;
  approvedMaxFee?: string;
  assetId: string;
  callback?: ReportTransfer;
  from: string;
  networkKey: NetworkName;
  state: State;
  to: string;
};

type IrohaTransferSource = {
  accountAddress: string;
  derivationPath: string;
  irohaAddress: string;
  mnemonicOrSeed: string;
  /** The wallet password when it opens this account; '' for every account the words alone open. */
  passphrase: string;
  publicKeyHex: string;
  walletEcosystem?: WalletEcosystem;
};

type IrohaTransferCodecInput = {
  amount: string;
  authority: string;
  creationTimeMs: number;
  derivationPath: string;
  destinationAccountId: string;
  feeAssetDefinitionId: string;
  maxFee: string;
  mnemonicOrSeed: string;
  networkId: string;
  passphrase?: string;
  networkPrefix: number;
  signingPublicKeyHex: string;
  sourceAssetId: string;
  ttlMs: number;
};

type IrohaSignedTransaction = {
  signedTransaction: Uint8Array;
  signedTransactionHashHex: string;
};

type IrohaTransferCodec = {
  buildAndSignTransfer(input: IrohaTransferCodecInput): Promise<IrohaSignedTransaction>;
};

// Counts the bytes Torii charges per-byte fees on for an unsigned transfer.
type IrohaTransferFrameSizer = (input: Omit<IrohaTransferCodecInput, 'derivationPath' | 'mnemonicOrSeed'>) => number;

type PreparedIrohaTransfer = {
  amount: string;
  assetDefinitionId: string;
  destinationAccountId: string;
  network: IrohaNetworkKey;
  networkKey: NetworkName;
  source: IrohaTransferSource;
  sourceAssetId: string;
  toriiBaseUrl: string;
};

type IrohaFeeSchedule = {
  assetDefinitionId: string;
  baseFee: string;
  perByteFee: string;
  perGasUnitFee: string;
  perInstructionFee: string;
};

type IrohaTransferQuote = {
  fee: string;
  feeAssetDefinitionId: string;
  networkId: string;
  networkPrefix: number;
};

function isIrohaTransferNetwork(network: NetworkJson | undefined): boolean {
  return network?.ecosystem === WalletEcosystem.Iroha;
}

function isIrohaTransferEnabled(): boolean {
  return isIrohaTransfersEnabled();
}

async function estimateIrohaTransferFee(
  params: IrohaTransferParams,
  frameSizer: IrohaTransferFrameSizer,
  client?: IrohaToriiWalletClient
): Promise<string> {
  if (!isIrohaSendNetwork(params.state.networkService.networkMap[params.networkKey]?.chainId)) throw new Error('iroha_transfer_disabled');

  const prepared = prepareIrohaFeeEstimate(params);
  const torii = client ?? createTransferClient(prepared);
  const quote = await quoteIrohaTransfer(torii, prepared, frameSizer, Date.now());

  return quote.fee;
}

// The send form asks for the fee before the recipient and amount are complete. The fee does not
// depend on either, so an incomplete form is priced as a transfer of 1 unit to the sender.
function prepareIrohaFeeEstimate(params: IrohaTransferParams): PreparedIrohaTransfer {
  const network = getIrohaNetworkKey(params.state.networkService.networkMap[params.networkKey]);
  // The placeholder needs only the public address: the phrase is read once, by prepareIrohaTransfer.
  const amount = isValidIrohaAmount(params.amount) ? params.amount : '1';
  // A complete address that cannot be paid is not replaced: the form says why it is refused.
  const to = irohaAddressFormat(params.to ?? '', network)
    ? params.to
    : resolveIrohaTransferAccount(params.state, params.from, network).irohaAddress;

  return prepareIrohaTransfer({ ...params, amount, to });
}

function isValidIrohaAmount(amount: string | undefined): amount is string {
  try {
    normalizeIrohaTransferAmount(amount ?? '');

    return true;
  } catch {
    return false;
  }
}

async function makeIrohaTransfer(
  params: IrohaTransferParams,
  codec: IrohaTransferCodec | undefined,
  frameSizer: IrohaTransferFrameSizer,
  client?: IrohaToriiWalletClient,
  pendingStore: IrohaPendingSendStore = getDefaultIrohaPendingSendStore()
): Promise<void> {
  if (!isIrohaSendNetwork(params.state.networkService.networkMap[params.networkKey]?.chainId)) throw new Error('iroha_transfer_disabled');

  const prepared = prepareIrohaTransfer(params);

  if (!codec) throw new Error('iroha_transfer_codec_unavailable');

  const torii = client ?? createTransferClient(prepared);
  const { network, source } = prepared;

  await withLocalTransferLock(`iroha:${network}:${source.irohaAddress}`, 'iroha_previous_send_pending', async () => {
    const creationTimeMs = Date.now();
    // The quote also proves that the node serves the pinned network: only its answers settle an earlier send.
    const quote = await quoteIrohaTransfer(torii, prepared, frameSizer, creationTimeMs);

    await requireNoIrohaSendInDoubt({
      address: source.irohaAddress,
      client: torii,
      network,
      report: params.callback,
      // A send recorded before the network changed its address format is under the earlier address of the same key.
      retiredAddress: retiredIrohaAddress(source.publicKeyHex, network),
      store: pendingStore,
    });

    if (typeof params.approvedMaxFee !== 'string') throw new Error('transfer_fee_approval_required');
    const approvedMaxFee = canonicalizeIrohaQuantity(params.approvedMaxFee);

    if (compareIrohaQuantities(quote.fee, approvedMaxFee) > 0) throw new Error('transfer_fee_changed');

    await assertIrohaTransferFunded(torii, prepared, quote);

    const result = await codec.buildAndSignTransfer({
      ...transferPayloadInput(prepared, quote, creationTimeMs),
      derivationPath: source.derivationPath,
      mnemonicOrSeed: source.mnemonicOrSeed,
      passphrase: source.passphrase,
    });
    const hash = normalizeSignedTransactionHash(result.signedTransactionHashHex);

    if (!(result.signedTransaction instanceof Uint8Array) || result.signedTransaction.byteLength === 0) {
      throw new Error('invalid_iroha_signed_transaction');
    }

    const record = { address: source.irohaAddress, createdAt: creationTimeMs, hash, network };

    // Recorded before it leaves, so that a worker stopped while it waits still finds it on the next send.
    // A fixed code: storage errors can carry the address or the hash.
    await pendingStore.save(record).catch(() => { throw new Error('iroha_send_record_unavailable'); });

    try {
      await torii.submitTransactionAndWait(result.signedTransaction, hash, { timeoutMs: IROHA_TRANSFER_WAIT_MS });
    } catch (error) {
      // Refused by Torii, or rejected by the ledger: it was not applied and never will be.
      if (!(error instanceof IrohaTransactionStatusUnknownError)) await forgetIrohaSend(pendingStore, record);
      throw error;
    }

    // A page closed before the result leaves the record, so the next send says that this one went through.
    await forgetOnceShown(params.callback?.({ status: true }), () => forgetIrohaSend(pendingStore, record));
  });

  params.state.balanceService
    .fetchBalance({
      address: prepared.source.accountAddress,
      ethereumAddress: '',
      irohaAddress: prepared.source.irohaAddress,
      irohaNetworks: [prepared.networkKey],
      walletEcosystem: WalletEcosystem.Iroha,
    })
    // A fixed message: the transaction hash and node errors identify the account and are not logged.
    .catch(() => console.warn('Failed to refresh Iroha balance after transfer'));
}

function createTransferClient(prepared: PreparedIrohaTransfer): IrohaToriiWalletClient {
  return new IrohaToriiWalletClient({ baseUrl: prepared.toriiBaseUrl, network: prepared.network });
}

function transferPayloadInput(
  prepared: PreparedIrohaTransfer,
  quote: IrohaTransferQuote,
  creationTimeMs: number
): Omit<IrohaTransferCodecInput, 'derivationPath' | 'mnemonicOrSeed'> {
  return {
    amount: prepared.amount,
    authority: prepared.source.irohaAddress,
    creationTimeMs,
    destinationAccountId: prepared.destinationAccountId,
    feeAssetDefinitionId: quote.feeAssetDefinitionId,
    maxFee: quote.fee,
    networkId: quote.networkId,
    networkPrefix: quote.networkPrefix,
    signingPublicKeyHex: prepared.source.publicKeyHex,
    sourceAssetId: prepared.sourceAssetId,
    ttlMs: IROHA_TRANSFER_TTL_MS,
  };
}

// Confirms the node is the pinned network on the wire format the codec encodes, checks the
// amount against the asset's precision, and prices the exact transfer from the live fee schedule.
async function quoteIrohaTransfer(
  client: IrohaToriiWalletClient,
  prepared: PreparedIrohaTransfer,
  frameSizer: IrohaTransferFrameSizer,
  creationTimeMs: number
): Promise<IrohaTransferQuote> {
  const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[prepared.network];

  const [networkId, capabilities, parameters, definition] = await Promise.all([
    client.getNetworkId(),
    client.getNodeCapabilities<unknown>(),
    client.getParameters<unknown>(),
    client.getAssetDefinition<unknown>(prepared.assetDefinitionId),
  ]);

  if (networkId !== profile.networkId) throw new Error('iroha_network_reset');
  assertIrohaNodeWire(prepared.network, capabilities.body);
  const recipient = parseIrohaI105Address(prepared.destinationAccountId, prepared.network);
  if (!allowsNexusKey(capabilities.body, irohaKeyAlgorithm(prepared.source.publicKeyHex))) {
    throw new Error('iroha_signing_algorithm_unavailable');
  }
  if (!recipient.algorithm || !allowsNexusKey(capabilities.body, recipient.algorithm)) {
    throw new Error('iroha_recipient_algorithm_unavailable');
  }
  assertAmountPrecision(prepared, definition.body);

  const schedule = parseFeeSchedule(parameters.body);
  if (schedule.assetDefinitionId !== profile.nativeAsset.id) {
    throw new Error('iroha_fee_estimation_unavailable');
  }
  // On data model 5 an account's ID does not hold its key: the first transaction it signs writes the key, and pays for it.
  // The node refuses a fee cap without that gas. A key is never removed, so the fee cannot rise after this read.
  const { publicKeyHex, irohaAddress } = prepared.source;
  const writesKey = profile.transactionWire.dataModelVersion === 5 && !(await client.isAccountKeyRecorded(irohaAddress));
  const recordGas = writesKey ? irohaKeyRecordGas(publicKeyHex) : 0;
  let quote: IrohaTransferQuote = {
    fee: computeIrohaTransferFee(schedule, 0, recordGas),
    feeAssetDefinitionId: schedule.assetDefinitionId,
    networkId,
    networkPrefix: profile.chainDiscriminant,
  };

  // The fee cap is part of the signed bytes, so a per-byte fee needs a stable fixed point.
  for (let attempt = 0; attempt < MAX_FEE_REFINEMENTS; attempt += 1) {
    const frameBytes = frameSizer(transferPayloadInput(prepared, quote, creationTimeMs));
    const fee = computeIrohaTransferFee(schedule, frameBytes, recordGas);

    if (fee === quote.fee) return quote;
    quote = { ...quote, fee };
  }

  throw new Error('iroha_fee_estimation_unavailable');
}

// A controller of one key: a u32 variant, then a field with a u64 count and two bytes for each byte of the algorithm tag
// and the key. The prefix of that field is a compact length.
function irohaKeyRecordGas(publicKeyHex: string): number {
  const keyField = 8 + 2 * (1 + publicKeyHex.length / 2);

  return IROHA_KEY_RECORD_GAS_UNITS + 4 + (keyField < 0x80 ? 1 : 2) + keyField;
}

function computeIrohaTransferFee(schedule: IrohaFeeSchedule, frameBytes: number, recordGas = 0): string {
  return addIrohaQuantities(
    schedule.baseFee,
    multiplyIrohaQuantity(schedule.perByteFee, frameBytes),
    multiplyIrohaQuantity(schedule.perInstructionFee, IROHA_TRANSFER_INSTRUCTIONS),
    multiplyIrohaQuantity(schedule.perGasUnitFee, IROHA_TRANSFER_GAS_UNITS + recordGas)
  );
}

function parseFeeSchedule(parameters: unknown): IrohaFeeSchedule {
  const custom = isRecord(parameters) && isRecord(parameters.custom) ? parameters.custom : undefined;
  const entry = custom && isRecord(custom.root_fees_v1) ? custom.root_fees_v1 : undefined;
  const fees = entry && isRecord(entry.payload) ? entry.payload : undefined;

  if (!fees || typeof fees.fee_asset_id !== 'string' || !fees.fee_asset_id) {
    throw new Error('iroha_fee_estimation_unavailable');
  }

  try {
    return {
      assetDefinitionId: normalizeIrohaAssetDefinitionId(fees.fee_asset_id),
      baseFee: canonicalizeIrohaQuantity(String(fees.base_fee)),
      perByteFee: canonicalizeIrohaQuantity(String(fees.per_byte_fee)),
      perGasUnitFee: canonicalizeIrohaQuantity(String(fees.per_gas_unit_fee)),
      perInstructionFee: canonicalizeIrohaQuantity(String(fees.per_instruction_fee)),
    };
  } catch {
    throw new Error('iroha_fee_estimation_unavailable');
  }
}

function assertAmountPrecision(prepared: PreparedIrohaTransfer, definition: unknown): void {
  const spec = isRecord(definition) && isRecord(definition.spec) ? definition.spec : undefined;
  const scale = spec?.scale;

  if (
    !isRecord(definition) ||
    definition.id !== prepared.assetDefinitionId ||
    typeof scale !== 'number' ||
    !Number.isInteger(scale) ||
    scale < 0 ||
    scale > 28
  ) {
    throw new Error('iroha_asset_definition_unavailable');
  }
  if (getIrohaQuantityScale(prepared.amount) > scale) throw new Error('invalid_iroha_amount_precision');
}

async function assertIrohaTransferFunded(
  client: IrohaToriiWalletClient,
  prepared: PreparedIrohaTransfer,
  quote: IrohaTransferQuote
): Promise<void> {
  const balances = new Map<string, string>();
  const seenScopes = new Set<string>();
  let cursor: string | undefined;

  // The same walk as IrohaBalanceService.fetchAllAccountAssets: a walk that has not ended by the last page, or that
  // lists an asset's scope twice, is not a balance, so the send stops instead of trusting part of it or a sum of
  // repeated rows.
  for (let page = 0; ; page += 1) {
    if (page >= MAX_BALANCE_PAGES) throw new Error('iroha_incomplete_account_asset_snapshot');

    const { body } = await client.getAccountAssets<Record<string, unknown>>(prepared.source.irohaAddress, { cursor });

    for (const item of body.items) {
      if (item.account_id !== prepared.source.irohaAddress) continue;
      if (typeof item.asset !== 'string' || typeof item.quantity !== 'string') continue;

      const scopeKey = `${item.asset}\u0000${String(item.scope)}`;

      if (seenScopes.has(scopeKey)) throw new Error('iroha_duplicate_account_asset_scope');
      seenScopes.add(scopeKey);
      if (item.scope !== 'global') continue;

      balances.set(item.asset, addIrohaQuantities(balances.get(item.asset) ?? '0', item.quantity));
    }
    if (!body.next_cursor) break;
    cursor = body.next_cursor;
  }

  const required = new Map<string, string>([[prepared.assetDefinitionId, prepared.amount]]);

  required.set(quote.feeAssetDefinitionId, addIrohaQuantities(required.get(quote.feeAssetDefinitionId) ?? '0', quote.fee));

  for (const [assetId, amount] of required) {
    if (compareIrohaQuantities(balances.get(assetId) ?? '0', amount) < 0) {
      throw new Error(assetId === prepared.assetDefinitionId ? 'iroha_insufficient_balance' : 'iroha_insufficient_fee_balance');
    }
  }
}

function prepareIrohaTransfer({ amount, assetId, from, networkKey, state, to }: IrohaTransferParams): PreparedIrohaTransfer {
  const networkJson = state.networkService.networkMap[networkKey];

  if (!isIrohaTransferNetwork(networkJson)) throw new Error('unsupported_iroha_network');

  const network = getIrohaNetworkKey(networkJson);
  const configuredToriiBaseUrl = getConfiguredIrohaToriiBaseUrl(networkJson, network);

  if (!configuredToriiBaseUrl) throw new Error('iroha_network_unavailable');

  // Every public input is checked before the phrase is read, so a request that cannot be sent never exports it.
  const toriiBaseUrl = normalizeIrohaToriiBaseUrl(configuredToriiBaseUrl);
  const account = resolveIrohaTransferAccount(state, from, network);
  const assetDefinitionId = normalizeIrohaAssetDefinitionId(assetId);
  const normalizedAmount = normalizeIrohaTransferAmount(amount);
  const destinationAccountId = normalizeIrohaRecipient(to, network);
  const source = exportIrohaTransferSource(state, account);

  return {
    amount: normalizedAmount,
    assetDefinitionId,
    destinationAccountId,
    network,
    networkKey,
    source,
    sourceAssetId: `${assetDefinitionId}#${source.irohaAddress}`,
    toriiBaseUrl,
  };
}

type IrohaTransferAccount = Omit<IrohaTransferSource, 'mnemonicOrSeed' | 'passphrase'> & { meta: FWKeyringMeta };

// The sending account and its public Iroha identity, without reading its phrase.
function resolveIrohaTransferAccount(state: State, from: string, network: IrohaNetworkKey): IrohaTransferAccount {
  const account = state.keyringService.getAllAccounts().find(({ address, meta }) => {
    const { irohaAddress, irohaPublicKeyHex } = meta as FWKeyringMeta;

    return address === from || irohaAddress === from ||
      resolveIrohaAddress({ publicKeyHex: irohaPublicKeyHex, addresses: [irohaAddress, address] }, network) === from;
  });

  if (!account) throw new Error('iroha_account_not_found');

  const meta = account.meta as FWKeyringMeta;
  // The address is always computed from the key: a stored one can be older than the network's present format.
  const publicKeyHex = storedIrohaPublicKey(
    { publicKeyHex: meta.irohaPublicKeyHex, addresses: [meta.irohaAddress ?? account.address] },
    network
  );

  if (!publicKeyHex) throw new Error('iroha_account_key_unavailable');

  return {
    accountAddress: account.address,
    derivationPath: UNIVERSAL_WALLET_DERIVATION_PATHS.irohaDefault,
    irohaAddress: encodeIrohaI105Address(publicKeyHex, network),
    meta,
    publicKeyHex,
    walletEcosystem: meta.walletEcosystem,
  };
}

function exportIrohaTransferSource(state: State, { meta, ...account }: IrohaTransferAccount): IrohaTransferSource {
  const { seed, passphrase } = exportUniversalWalletSecret(
    state.keyringService,
    { address: account.accountAddress, walletEcosystem: meta.walletEcosystem },
    'iroha',
    meta
  );

  if (!seed) throw new Error('iroha_mnemonic_unavailable');

  return { ...account, mnemonicOrSeed: seed, passphrase };
}

function resolveIrohaTransferSource(state: State, from: string, network: IrohaNetworkKey): IrohaTransferSource {
  return exportIrohaTransferSource(state, resolveIrohaTransferAccount(state, from, network));
}

function getIrohaNetworkKey(network: NetworkJson): IrohaNetworkKey {
  if (typeof network.chainId !== 'string' || !network.chainId || network.chainId !== network.chainId.trim()) {
    throw new Error('invalid_iroha_chain_id');
  }
  const discriminant = (network as { chainDiscriminant?: unknown; i105Prefix?: unknown }).chainDiscriminant ??
    (network as { i105Prefix?: unknown }).i105Prefix;
  if (
    discriminant !== undefined &&
    discriminant !== null &&
    discriminant !== UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainDiscriminant &&
    discriminant !== UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainDiscriminant
  ) {
    throw new Error('unsupported_iroha_network');
  }
  const matches = (key: IrohaNetworkKey): boolean => {
    const profile = UNIVERSAL_WALLET_IROHA_NETWORKS[key];

    if (network.chainId !== profile.chainId) return false;
    if (discriminant === undefined || discriminant === null) return true;
    if (discriminant !== profile.chainDiscriminant) throw new Error('ambiguous_iroha_network');

    return true;
  };

  if (matches('taira')) return 'taira';
  if (matches('nexus')) return 'nexus';
  if (
    discriminant === UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainDiscriminant ||
    discriminant === UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.chainDiscriminant
  ) {
    throw new Error('noncanonical_iroha_chain_id');
  }

  throw new Error('unsupported_iroha_network');
}

function getIrohaToriiBaseUrl(network: NetworkJson, key: IrohaNetworkKey): string | null {
  const configuredUrl = getConfiguredIrohaToriiBaseUrl(network, key);

  return configuredUrl === null ? null : normalizeIrohaToriiBaseUrl(configuredUrl);
}

function getConfiguredIrohaToriiBaseUrl(network: NetworkJson, key: IrohaNetworkKey): string | null {
  const urls = [
    network.providers?.[network.currentProvider],
    network.customProviders?.[network.currentProvider],
    network.nodes?.[0]?.url,
    network.customNodes?.[0]?.url,
    network.externalApi?.history?.type === 'iroha' ? network.externalApi.history.url : '',
    UNIVERSAL_WALLET_IROHA_NETWORKS[key].toriiBaseUrl,
  ];

  return urls.find((url): url is string => typeof url === 'string' && url.length > 0) ?? null;
}

// Torii routes live at the origin root; older network records stored the MCP endpoint.
function normalizeIrohaToriiBaseUrl(value: string): string {
  if (!value || value !== value.trim()) throw new Error('invalid_iroha_torii_url');

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid_iroha_torii_url');
  }

  const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';

  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('invalid_iroha_torii_url');
  }

  url.pathname = url.pathname.replace(/\/+$/u, '').replace(/\/v1\/mcp$/u, '');

  return url.toString().replace(/\/+$/u, '');
}

// After a ledger changes its address format, the same account has another address. A payment is never converted from
// the earlier one: only the recipient can say which address is theirs now.
function normalizeIrohaRecipient(address: string, network: IrohaNetworkKey): string {
  const format = irohaAddressFormat(address, network);

  if (format === 'retired') throw new Error('iroha_recipient_address_retired');
  if (format === 'newer') throw new Error('iroha_recipient_address_newer');
  const recipient = parseIrohaI105Address(address, network);

  // The wallet pays accounts of one key. A shared or protocol account has rules it cannot show.
  if (recipient.accountClass !== 'single') throw new Error('iroha_recipient_algorithm_unavailable');

  return recipient.i105;
}

function normalizeIrohaTransferAmount(amount: string): string {
  if (typeof amount !== 'string' || amount !== amount.trim()) throw new Error('invalid_iroha_amount');
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,28})?$/u.test(amount)) throw new Error('invalid_iroha_amount');

  const canonical = canonicalizeIrohaQuantity(amount);

  if (canonical === '0') throw new Error('invalid_iroha_amount');

  return canonical;
}

function normalizeIrohaAssetDefinitionId(assetId: string): string {
  const valid = /^[1-9A-HJ-NP-Za-km-z]{20,64}$/u.test(assetId);

  if (assetId !== assetId.trim() || !valid) {
    throw new Error('invalid_iroha_asset_id');
  }

  return assetId;
}

function normalizeSignedTransactionHash(value: string | undefined): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{63}[13579bdf]$/u.test(value)) {
    throw new Error('invalid_iroha_transaction_hash');
  }

  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export {
  IROHA_TRANSFER_GAS_UNITS,
  IROHA_TRANSFER_TTL_MS,
  computeIrohaTransferFee,
  estimateIrohaTransferFee,
  getIrohaNetworkKey,
  getIrohaToriiBaseUrl,
  irohaKeyRecordGas,
  isIrohaTransferEnabled,
  isIrohaTransferNetwork,
  makeIrohaTransfer,
  normalizeIrohaAssetDefinitionId,
  normalizeIrohaToriiBaseUrl,
  normalizeIrohaTransferAmount,
  prepareIrohaTransfer,
  quoteIrohaTransfer,
  resolveIrohaTransferSource,
  type IrohaFeeSchedule,
  type IrohaNetworkKey,
  type IrohaSignedTransaction,
  type IrohaTransferCodec,
  type IrohaTransferCodecInput,
  type IrohaTransferFrameSizer,
  type IrohaTransferParams,
  type IrohaTransferQuote,
  type IrohaTransferSource,
  type PreparedIrohaTransfer,
};
