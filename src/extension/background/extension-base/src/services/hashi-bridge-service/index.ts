import { u8aToHex } from '@polkadot/util';
import { decodeAddress } from '@polkadot/util-crypto';
import { Transaction, Wallet, getAddress } from 'ethers';
import type {
  HashiAssetOption,
  HashiAssetView,
  HashiDirection,
  HashiErrorCode,
  HashiRegisteredAsset,
  HashiTransferRecord,
  HashiTransferRecords,
  RequestHashiContinue,
  RequestHashiQuote,
  RequestHashiTransfer,
  ResponseHashiAssets,
  ResponseHashiContinueQuote,
  ResponseHashiQuote,
  ResponseHashiTransfer,
  RequestHashiTransfers,
  ResponseHashiTransfers,
} from '@/hashi/types';
import {
  HASHI_APPROVAL_WAIT_MS,
  HASHI_BRIDGE_CONTRACT,
  HASHI_ETHEREUM_CHAIN_ID,
  HASHI_NETWORK_ID,
  HASHI_SORA_INCLUSION_TIMEOUT_MS,
  HASHI_SORA_SEARCH_BLOCKS,
  HASHI_VAL_ASSET_ID,
  HASHI_VAL_MASTER_CONTRACT,
  HASHI_XOR_ASSET_ID,
} from '@/hashi/constants';
import {
  approvalsNeeded,
  buildApproveCall,
  buildClaimCall,
  buildDepositCall,
  claimContract,
  claimGasLimit,
  erc20Interface,
  gasLimitFor,
  hashiBridgeInterface,
  hashiMasterInterface,
  multicall3Interface,
  MULTICALL3,
  type HashiEthereumCall,
} from '@/hashi/ethereumCalls';
import {
  hashiAmounts,
  isNativeEth,
  isOpenTransfer,
  isUnresolvedSend,
  parseApprovedTransfer,
  parseRegisteredAssets,
  parseRequestStatus,
  parseTransferRecords,
  readSoraEventsOutcome,
  readSoraExtrinsicOutcome,
  unsupportedAssetReason,
} from '@/hashi/protocol';
import { withTimeout } from '@/util/endpointFailover';
import { sendAndTrackExtrinsic, type TrackableExtrinsic, type TrackableResult } from '@/cross-chain/trackedSend';

/* eslint-disable @typescript-eslint/no-explicit-any */
type SoraApi = any;
type SoraSigner = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

export type HashiWallet = {
  /** SORA address, SS58 prefix 69. */
  soraAddress: string;
  /** The SORA account's 32-byte public key, 0x-prefixed: the deposit's recipient. */
  soraAccountId: string;
  /** Checksummed Ethereum address of the same wallet. */
  ethereumAddress: string;
};

/** The JSON-RPC surface of the Ethereum provider (ethers v6 JsonRpcProvider or WebSocketProvider). */
export type HashiEthereumProvider = {
  send: (method: string, params: unknown[]) => Promise<unknown>;
  getFeeData: () => Promise<{ maxFeePerGas: bigint | null; maxPriorityFeePerGas: bigint | null; gasPrice: bigint | null }>;
};

export type HashiSoraConnection = {
  api: SoraApi;
  rpc: (method: string, params: unknown[]) => Promise<unknown>;
};

export interface HashiEnvironment {
  captureSigningGuard: (wallet: HashiWallet) => () => void;
  isResetting: () => boolean;
  /** Release policy and remote veto. */
  isEnabled: () => boolean;
  /** HASHI exists on SORA mainnet and Ethereum mainnet only. */
  isMainnet: () => boolean;
  /** A ready connection to SORA mainnet; throws `hashi_sora_unavailable` otherwise. */
  sora: () => Promise<HashiSoraConnection>;
  /** The wallet's Ethereum mainnet provider; throws `hashi_ethereum_unavailable` otherwise. */
  ethereum: () => HashiEthereumProvider;
  /** The wallet's SORA key pair, unlocked and signable here; throws `hashi_account_not_signable` otherwise. */
  soraSigner: (soraAddress: string) => SoraSigner;
  /** The private key of the wallet's Ethereum account. May throw an Account access error. */
  ethereumKey: (ethereumAddress: string) => string;
  /**
   * Sends a signed Ethereum transaction. Resolves `sent` when the node answered with its hash and `unknown` when it may
   * or may not have it; throws only when the node refused it.
   */
  broadcastEthereum: (serialized: string, hash: string) => Promise<'sent' | 'unknown'>;
  load: () => Promise<unknown>;
  save: (records: HashiTransferRecords) => Promise<void>;
  now: () => number;
  newId: () => string;
  wait: (ms: number) => Promise<void>;
}

export class HashiError extends Error {
  constructor(readonly code: HashiErrorCode) {
    super(code);
  }
}

const fail = (code: HashiErrorCode): never => {
  throw new HashiError(code);
};

const ACCOUNT_ACCESS_ERRORS = new Set(['legacy_password_required', 'previous_password_required']);

const errorCode = (error: unknown, fallback: HashiErrorCode): HashiErrorCode =>
  error instanceof HashiError ? error.code : fallback;

const REGISTRY_TTL_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const COMPLETE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const RECORDS_PER_WALLET = 50;
const RECEIPT_POLL_MS = 4_000;
const DEPOSIT_RECEIPT_TIMEOUT_MS = 10_000;
const REFRESH_TIMEOUT_MS = 35_000;
const SORA_SCAN_MS = 20_000;

const lower = (value: string): string => value.toLowerCase();
const hex = (value: unknown): string => {
  const text = (value as { toHex?: () => string })?.toHex?.() ?? String(value ?? '');

  return text.toLowerCase();
};
const big = (value: unknown): bigint => {
  const text = (value as { toString?: () => string })?.toString?.() ?? String(value);

  return BigInt(text);
};

/** Transferable part of SORA account data (`system.account().data` or `tokens.accounts()`). */
export function soraTransferable(data: SoraApi): bigint {
  const free = big(data?.free ?? 0);
  const frozen = [data?.frozen, data?.miscFrozen, data?.feeFrozen].reduce<bigint>((max, item) => {
    if (item === undefined || item === null) return max;
    const value = big(item);

    return value > max ? value : max;
  }, 0n);

  return free > frozen ? free - frozen : 0n;
}

const sameWallet = (record: HashiTransferRecord, wallet: HashiWallet): boolean =>
  record.soraAddress === wallet.soraAddress && lower(record.ethereumAddress) === lower(wallet.ethereumAddress);

export class HashiBridgeService {
  private registry: { at: number; assets: HashiAssetView[] } | null = null;
  private readonly tokens = new Map<string, { at: number; address: string }>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly submitting = new Set<string>();

  constructor(private readonly env: HashiEnvironment) {}

  /** Runs one operation on the records at a time, so two screens or a refresh never write over each other. */
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation);

    this.queue = run.catch(() => undefined);

    return run;
  }

  async prepareForWalletReset(): Promise<void> {
    await this.exclusive(() => this.loadRecords());
  }

  private async loadRecords(): Promise<HashiTransferRecords> {
    return parseTransferRecords(await this.env.load());
  }

  private async put(record: HashiTransferRecord, snapshot?: HashiTransferRecords): Promise<HashiTransferRecord> {
    const records = snapshot ? { ...snapshot } : await this.loadRecords();
    const stored = { ...record, updatedAt: this.env.now() };

    records[stored.id] = { ...stored, approveTxHashes: stored.approveTxHashes?.slice() };
    this.prune(records);
    await this.env.save({ ...records });

    return stored;
  }

  /** Called under exclusive(). Only a failed final guard proves that submission never started. */
  private async broadcastReserved<T>(
    pending: HashiTransferRecord,
    assertCurrent: () => void,
    submit: (stored: HashiTransferRecord) => Promise<T>
  ): Promise<T> {
    const previous = await this.loadRecords();
    let stored: HashiTransferRecord;
    try {
      stored = await this.put(pending, previous);
      const saved = (await this.loadRecords())[stored.id];
      // A resumable transfer needs the same amounts, nonces, fee and complete
      // approval history as the transaction that is about to be submitted.
      if (!saved || !sameReservation(stored, saved)) {
        return fail('hashi_storage_unavailable');
      }
    } catch {
      return fail('hashi_storage_unavailable');
    }

    try {
      assertCurrent();
      this.assertAvailable();
    } catch (error) {
      // Restore the prior claim/deposit (or remove a new reservation) without losing other transfers.
      await this.env.save(previous);
      throw error;
    }

    // No await between the final guard and submission. Never roll back an uncertain network outcome.
    return submit(stored);
  }

  /** Keeps every open transfer and the most recent finished ones, per wallet. */
  private prune(records: HashiTransferRecords): void {
    const now = this.env.now();
    const byWallet = new Map<string, HashiTransferRecord[]>();

    for (const record of Object.values(records)) {
      if (!isOpenTransfer(record) && now - record.updatedAt > COMPLETE_RETENTION_MS) {
        delete records[record.id];
        continue;
      }
      const key = `${record.soraAddress}/${lower(record.ethereumAddress)}`;
      byWallet.set(key, [...(byWallet.get(key) ?? []), record]);
    }

    for (const list of byWallet.values()) {
      list
        .filter((record) => !isOpenTransfer(record))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(Math.max(0, RECORDS_PER_WALLET - list.filter(isOpenTransfer).length))
        .forEach((record) => delete records[record.id]);
    }
  }

  private assertAvailable(): void {
    if (!this.env.isEnabled()) fail('hashi_disabled');
    if (!this.env.isMainnet()) fail('hashi_mainnet_only');
  }

  private async soraConnection(): Promise<HashiSoraConnection> {
    try {
      return await this.env.sora();
    } catch (error) {
      return fail(errorCode(error, 'hashi_sora_unavailable'));
    }
  }

  private async ethereumProvider(): Promise<HashiEthereumProvider> {
    let provider: HashiEthereumProvider;

    try {
      provider = this.env.ethereum();
    } catch (error) {
      return fail(errorCode(error, 'hashi_ethereum_unavailable'));
    }

    let chainId: bigint;

    try {
      chainId = BigInt(String(await provider.send('eth_chainId', [])));
    } catch {
      return fail('hashi_ethereum_unavailable');
    }
    if (chainId !== HASHI_ETHEREUM_CHAIN_ID) fail('hashi_ethereum_unavailable');

    return provider;
  }

  /** SORA must name the same contracts the wallet compiles in; any other answer stops the bridge. */
  private async assertContracts({ api }: HashiSoraConnection, assetId?: string): Promise<void> {
    const bridge = hex(await api.query.ethBridge.bridgeContractAddress(HASHI_NETWORK_ID));

    if (bridge !== lower(HASHI_BRIDGE_CONTRACT)) fail('hashi_contract_mismatch');
    if (assetId === HASHI_VAL_ASSET_ID) {
      const master = hex(await api.query.ethBridge.valMasterContractAddress());

      if (master !== lower(HASHI_VAL_MASTER_CONTRACT)) fail('hashi_contract_mismatch');
    }
  }

  private async registeredAssets(sora: HashiSoraConnection): Promise<HashiAssetView[]> {
    const now = this.env.now();

    if (this.registry && now - this.registry.at < REGISTRY_TTL_MS) return this.registry.assets;

    let assets: HashiRegisteredAsset[];

    try {
      assets = parseRegisteredAssets(await sora.rpc('ethBridge_getRegisteredAssets', [HASHI_NETWORK_ID])).filter(
        (asset) => unsupportedAssetReason(asset) === null
      );
    } catch {
      return fail('hashi_sora_unavailable');
    }

    const infos = await sora.api.query.assets.assetInfos.multi(assets.map(({ assetId }) => assetId));
    const views = assets.flatMap((asset, index): HashiAssetView[] => {
      const human = infos[index]?.toHuman?.() as unknown[] | undefined;
      const symbol = Array.isArray(human) ? String(human[0] ?? '') : '';
      const name = Array.isArray(human) ? String(human[1] ?? '') : '';
      const decimals = Array.isArray(human) ? Number(human[2]) : NaN;

      // The precision SORA reports for the asset has to be the one the bridge registered.
      if (!symbol || decimals !== asset.soraPrecision) return [];

      return [{ ...asset, symbol, name: name || symbol }];
    });

    this.registry = { at: now, assets: views };

    return views;
  }

  private async findAsset(sora: HashiSoraConnection, assetId: string): Promise<HashiAssetView> {
    const asset = (await this.registeredAssets(sora)).find((item) => item.assetId === lower(assetId));

    return asset ?? fail('hashi_asset_not_registered');
  }

  /** Reads several Ethereum calls at once through Multicall3, or one by one when the node cannot. */
  private async readMany(provider: HashiEthereumProvider, calls: { to: string; data: string }[]): Promise<(string | null)[]> {
    if (!calls.length) return [];

    try {
      const data = multicall3Interface.encodeFunctionData('aggregate3', [calls.map(({ to, data }) => [to, true, data])]);
      const answer = String(await provider.send('eth_call', [{ to: MULTICALL3, data }, 'latest']));
      const [results] = multicall3Interface.decodeFunctionResult('aggregate3', answer);

      return (results as { success: boolean; returnData: string }[]).map(({ success, returnData }) =>
        success && returnData !== '0x' ? returnData : null
      );
    } catch {
      const results: (string | null)[] = [];

      for (const call of calls) {
        try {
          results.push(String(await provider.send('eth_call', [call, 'latest'])));
        } catch {
          results.push(null);
        }
      }

      return results;
    }
  }

  private async readOne(provider: HashiEthereumProvider, to: string, data: string, block = 'latest'): Promise<string> {
    try {
      return String(await provider.send('eth_call', [{ to, data }, block]));
    } catch {
      return fail('hashi_ethereum_unavailable');
    }
  }

  /** The ERC-20 of each Thischain asset on Ethereum: the bridge contract's `_sidechainTokens(assetId)`. */
  private async tokenAddresses(provider: HashiEthereumProvider, assets: HashiAssetView[]): Promise<Map<string, string>> {
    const now = this.env.now();
    const result = new Map<string, string>();
    const missing: HashiAssetView[] = [];

    for (const asset of assets) {
      if (asset.tokenAddress) result.set(asset.assetId, asset.tokenAddress);
      else {
        const cached = this.tokens.get(asset.assetId);
        if (cached && now - cached.at < TOKEN_TTL_MS) result.set(asset.assetId, cached.address);
        else missing.push(asset);
      }
    }

    const answers = await this.readMany(
      provider,
      missing.map(({ assetId }) => ({ to: HASHI_BRIDGE_CONTRACT, data: hashiBridgeInterface.encodeFunctionData('_sidechainTokens', [assetId]) }))
    );

    missing.forEach((asset, index) => {
      const answer = answers[index];
      if (!answer) return;
      const [address] = hashiBridgeInterface.decodeFunctionResult('_sidechainTokens', answer);
      const token = lower(String(address));

      // A zero address means the contract does not know the asset: it cannot be deposited.
      if (isNativeEth(token)) return;
      this.tokens.set(asset.assetId, { at: now, address: token });
      result.set(asset.assetId, token);
    });

    return result;
  }

  private async tokenAddress(provider: HashiEthereumProvider, asset: HashiAssetView): Promise<string> {
    const address = (await this.tokenAddresses(provider, [asset])).get(asset.assetId);

    return address ?? fail('hashi_asset_not_supported');
  }

  private async ethBalance(provider: HashiEthereumProvider, address: string): Promise<bigint> {
    try {
      return BigInt(String(await provider.send('eth_getBalance', [address, 'latest'])));
    } catch {
      return fail('hashi_ethereum_unavailable');
    }
  }

  private async tokenBalance(provider: HashiEthereumProvider, token: string, owner: string): Promise<bigint> {
    if (isNativeEth(token)) return this.ethBalance(provider, owner);

    const answer = await this.readOne(provider, token, erc20Interface.encodeFunctionData('balanceOf', [owner]));

    return BigInt(erc20Interface.decodeFunctionResult('balanceOf', answer)[0]);
  }

  private async maxFeePerGas(provider: HashiEthereumProvider): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint | null }> {
    let fee: Awaited<ReturnType<HashiEthereumProvider['getFeeData']>>;

    try {
      fee = await provider.getFeeData();
    } catch {
      return fail('hashi_fee_unavailable');
    }

    const maxFeePerGas = fee.maxFeePerGas ?? fee.gasPrice;

    if (!maxFeePerGas || maxFeePerGas <= 0n) fail('hashi_fee_unavailable');

    return { maxFeePerGas: maxFeePerGas!, maxPriorityFeePerGas: fee.maxFeePerGas ? fee.maxPriorityFeePerGas : null };
  }

  private async estimate(provider: HashiEthereumProvider, from: string, call: HashiEthereumCall): Promise<bigint | null> {
    try {
      const answer = await provider.send('eth_estimateGas', [
        { from, to: call.to, data: call.data, ...(call.value ? { value: `0x${call.value.toString(16)}` } : {}) },
      ]);

      return BigInt(String(answer));
    } catch {
      return null;
    }
  }

  private async soraBalances(sora: HashiSoraConnection, address: string, assetIds: string[]): Promise<Map<string, bigint>> {
    const balances = new Map<string, bigint>();
    const tokens = assetIds.filter((id) => id !== HASHI_XOR_ASSET_ID);
    const [account, rows] = await Promise.all([
      sora.api.query.system.account(address),
      tokens.length ? sora.api.query.tokens.accounts.multi(tokens.map((id) => [address, id])) : Promise.resolve([]),
    ]);

    balances.set(HASHI_XOR_ASSET_ID, soraTransferable(account.data));
    tokens.forEach((id, index) => balances.set(id, soraTransferable(rows[index])));

    return balances;
  }

  private async lockedOnSora(sora: HashiSoraConnection, assetId: string): Promise<bigint> {
    return big(await sora.api.query.bridgeProxy.lockedAssets({ EVMLegacy: HASHI_NETWORK_ID }, assetId));
  }

  /* ----------------------------------------------------------------------------------------------------------------
   * Assets and quotes
   * -------------------------------------------------------------------------------------------------------------- */

  async listAssets(wallet: HashiWallet, direction: HashiDirection): Promise<ResponseHashiAssets> {
    const base = { assets: [], soraAddress: wallet.soraAddress, ethereumAddress: wallet.ethereumAddress };

    try {
      this.assertAvailable();
      const sora = await this.soraConnection();
      const assets = await this.registeredAssets(sora);

      if (direction === 'sora-to-ethereum') {
        const balances = await this.soraBalances(sora, wallet.soraAddress, assets.map(({ assetId }) => assetId));
        const options: HashiAssetOption[] = assets
          .map((asset) => ({ ...asset, balance: String(balances.get(asset.assetId) ?? 0n), balancePrecision: asset.soraPrecision }))
          .filter(({ balance }) => BigInt(balance) > 0n);

        return { ...base, assets: sortOptions(options) };
      }

      const provider = await this.ethereumProvider();
      const tokens = await this.tokenAddresses(provider, assets);
      const withToken = assets.filter(({ assetId }) => tokens.has(assetId));
      const answers = await this.readMany(
        provider,
        withToken.map(({ assetId }) => {
          const token = tokens.get(assetId)!;

          return isNativeEth(token)
            ? { to: MULTICALL3, data: multicall3Interface.encodeFunctionData('getEthBalance', [wallet.ethereumAddress]) }
            : { to: token, data: erc20Interface.encodeFunctionData('balanceOf', [wallet.ethereumAddress]) };
        })
      );
      const options: HashiAssetOption[] = withToken.flatMap((asset, index) => {
        const answer = answers[index];
        if (!answer) return [];
        const balance = BigInt(erc20Interface.decodeFunctionResult('balanceOf', answer)[0]);

        return balance > 0n
          ? [{ ...asset, tokenAddress: tokens.get(asset.assetId)!, balance: String(balance), balancePrecision: asset.ethereumPrecision }]
          : [];
      });

      return { ...base, assets: sortOptions(options) };
    } catch (error) {
      return { ...base, errors: [errorCode(error, 'hashi_sora_unavailable')] };
    }
  }

  async quote(wallet: HashiWallet, request: RequestHashiQuote): Promise<ResponseHashiQuote> {
    const base: ResponseHashiQuote = {
      ok: false,
      errors: [],
      direction: request.direction,
      soraAddress: wallet.soraAddress,
      ethereumAddress: wallet.ethereumAddress,
    };

    try {
      this.assertAvailable();
      const sora = await this.soraConnection();
      const asset = await this.findAsset(sora, request.assetId);
      const quote =
        request.direction === 'sora-to-ethereum'
          ? await this.quoteOutgoing(sora, wallet, asset, request.amount)
          : await this.quoteIncoming(sora, wallet, asset, request.amount);

      return { ...base, ...quote, asset, ok: quote.errors.length === 0 };
    } catch (error) {
      return { ...base, errors: [errorCode(error, 'hashi_sora_unavailable')] };
    }
  }

  private async quoteOutgoing(sora: HashiSoraConnection, wallet: HashiWallet, asset: HashiAssetView, value: string) {
    const amounts = hashiAmounts(asset, 'sora-to-ethereum', value);

    if (amounts === 'invalid') return { errors: ['hashi_amount_invalid' as HashiErrorCode] };
    if (amounts === 'dust') return { errors: ['hashi_amount_dust' as HashiErrorCode] };

    await this.assertContracts(sora, asset.assetId);

    const { soraAmount, ethereumAmount } = amounts;
    const errors: HashiErrorCode[] = [];
    const extrinsic = sora.api.tx.ethBridge.transferToSidechain(asset.assetId, wallet.ethereumAddress, soraAmount, HASHI_NETWORK_ID);
    const [balances, info, provider] = await Promise.all([
      this.soraBalances(sora, wallet.soraAddress, [asset.assetId]),
      extrinsic.paymentInfo(wallet.soraAddress).catch(() => null),
      this.ethereumProvider(),
    ]);

    if (!info) return { errors: ['hashi_fee_unavailable' as HashiErrorCode] };

    const soraFee = big(info.partialFee);
    const balance = balances.get(asset.assetId) ?? 0n;
    const xor = balances.get(HASHI_XOR_ASSET_ID) ?? 0n;

    if (balance < soraAmount) errors.push('hashi_insufficient_balance');
    if (xor < soraFee + (asset.assetId === HASHI_XOR_ASSET_ID ? soraAmount : 0n)) errors.push('hashi_insufficient_xor_fee');

    // Ethereum pays a Sidechain asset out of what the bridge holds: SORA's record of it and the contract's balance.
    if (asset.kind === 'Sidechain') {
      const [locked, held] = await Promise.all([
        this.lockedOnSora(sora, asset.assetId),
        this.tokenBalance(provider, asset.tokenAddress!, HASHI_BRIDGE_CONTRACT),
      ]);

      if (locked < soraAmount || held < ethereumAmount) errors.push('hashi_insufficient_bridge_liquidity');
    }

    const { maxFeePerGas } = await this.maxFeePerGas(provider);
    const ethereumFee = claimGasLimit(asset) * maxFeePerGas;
    const ethBalance = await this.ethBalance(provider, wallet.ethereumAddress);

    // The claim on Ethereum is paid in ETH. Without it the transfer would wait on SORA until the wallet has some.
    if (ethBalance < ethereumFee) errors.push('hashi_insufficient_eth_fee');

    return {
      errors,
      soraAmount: String(soraAmount),
      ethereumAmount: String(ethereumAmount),
      soraFee: String(soraFee),
      ethereumFee: String(ethereumFee),
      originBalance: String(balance),
      xorBalance: String(xor),
      ethBalance: String(ethBalance),
    };
  }

  private async approvalAmounts(provider: HashiEthereumProvider, wallet: HashiWallet, token: string, ethereumAmount: bigint) {
    const allowance = isNativeEth(token)
      ? 0n
      : BigInt(
          erc20Interface.decodeFunctionResult(
            'allowance',
            await this.readOne(provider, token, erc20Interface.encodeFunctionData('allowance', [wallet.ethereumAddress, HASHI_BRIDGE_CONTRACT]))
          )[0]
        );

    return approvalsNeeded(token, allowance, ethereumAmount);
  }

  private async depositPlan(provider: HashiEthereumProvider, wallet: HashiWallet, token: string, ethereumAmount: bigint) {
    const amounts = await this.approvalAmounts(provider, wallet, token, ethereumAmount);
    const approvals = amounts.map((amount) => buildApproveCall(token, amount));
    const deposit = buildDepositCall(token, wallet.soraAccountId, ethereumAmount);
    const { maxFeePerGas, maxPriorityFeePerGas } = await this.maxFeePerGas(provider);
    const approvalLimits = await Promise.all(
      approvals.map(async (call) => gasLimitFor(await this.estimate(provider, wallet.ethereumAddress, call), call.fallbackGasLimit))
    );
    // A deposit cannot be estimated before its approval is mined; it is estimated again before it is signed.
    const depositLimit = gasLimitFor(
      approvals.length ? null : await this.estimate(provider, wallet.ethereumAddress, deposit),
      deposit.fallbackGasLimit
    );
    const fee = [...approvalLimits, depositLimit].reduce((sum, limit) => sum + limit * maxFeePerGas, 0n);

    return { approvals, approvalLimits, deposit, depositLimit, fee, maxFeePerGas, maxPriorityFeePerGas };
  }

  private async quoteIncoming(sora: HashiSoraConnection, wallet: HashiWallet, asset: HashiAssetView, value: string) {
    const amounts = hashiAmounts(asset, 'ethereum-to-sora', value);

    if (amounts === 'invalid' || amounts === 'dust') return { errors: ['hashi_amount_invalid' as HashiErrorCode] };

    await this.assertContracts(sora);

    const { soraAmount, ethereumAmount } = amounts;
    const errors: HashiErrorCode[] = [];
    const provider = await this.ethereumProvider();
    const token = await this.tokenAddress(provider, asset);
    const [balance, ethBalance, plan] = await Promise.all([
      this.tokenBalance(provider, token, wallet.ethereumAddress),
      this.ethBalance(provider, wallet.ethereumAddress),
      this.depositPlan(provider, wallet, token, ethereumAmount),
    ]);

    if (balance < ethereumAmount) errors.push('hashi_insufficient_balance');
    if (ethBalance < plan.fee + (isNativeEth(token) ? ethereumAmount : 0n)) errors.push('hashi_insufficient_eth_fee');
    // SORA pays an asset made on SORA out of what it locked for the bridge.
    if (asset.kind === 'Thischain' && (await this.lockedOnSora(sora, asset.assetId)) < soraAmount) {
      errors.push('hashi_insufficient_bridge_liquidity');
    }

    return {
      errors,
      soraAmount: String(soraAmount),
      ethereumAmount: String(ethereumAmount),
      ethereumFee: String(plan.fee),
      approvals: plan.approvals.length,
      originBalance: String(balance),
      ethBalance: String(ethBalance),
    };
  }

  /* ----------------------------------------------------------------------------------------------------------------
   * Sending
   * -------------------------------------------------------------------------------------------------------------- */

  async send(wallet: HashiWallet, request: RequestHashiTransfer): Promise<ResponseHashiTransfer> {
    if (request.soraAddress !== wallet.soraAddress || !request.ethereumAddress ||
        lower(request.ethereumAddress) !== lower(wallet.ethereumAddress)) {
      return { ok: false, errors: ['hashi_wallet_changed'] };
    }
    // Reject concurrent reviews before they reach the queue. The first transfer may
    // already have advanced past its pending state when a queued duplicate runs.
    const key = wallet.soraAccountId;
    if (this.submitting.has(key)) return { ok: false, errors: ['hashi_previous_transfer_unresolved'] };
    const assertCurrent = this.env.captureSigningGuard(wallet);
    this.submitting.add(key);

    return this.exclusive<ResponseHashiTransfer>(async () => {
      try {
        this.assertAvailable();
        assertCurrent();
        const records = await this.loadRecords();

        // A send whose outcome is unknown could still move funds; nothing else is signed for this wallet until then.
        if (Object.values(records).some((record) => sameWallet(record, wallet) && isUnresolvedSend(record))) {
          fail('hashi_previous_transfer_unresolved');
        }

        return request.direction === 'sora-to-ethereum'
          ? await this.sendOutgoing(wallet, request, assertCurrent)
          : await this.sendIncoming(wallet, request, assertCurrent);
      } catch (error) {
        return this.failure(error);
      }
    }).finally(() => this.submitting.delete(key));
  }

  private failure(error: unknown, record?: HashiTransferRecord): ResponseHashiTransfer {
    const message = error instanceof Error ? error.message : String(error);

    if (ACCOUNT_ACCESS_ERRORS.has(message)) {
      return { ok: false, errors: ['hashi_account_not_signable'], accountAccess: message, ...(record ? { record } : {}) };
    }

    return { ok: false, errors: [errorCode(error, 'hashi_broadcast_dropped')], ...(record ? { record } : {}) };
  }

  private async sendOutgoing(wallet: HashiWallet, request: RequestHashiTransfer, assertCurrent: () => void): Promise<ResponseHashiTransfer> {
    const sora = await this.soraConnection();
    const asset = await this.findAsset(sora, request.assetId);
    const quote = await this.quoteOutgoing(sora, wallet, asset, request.amount);

    if (quote.errors.length) return { ok: false, errors: quote.errors };
    if (!request.approvedSoraFee || big(quote.soraFee) > big(request.approvedSoraFee)) fail('hashi_fee_changed');

    const { api } = sora;
    const soraAmount = BigInt(quote.soraAmount!);
    const extrinsic = api.tx.ethBridge.transferToSidechain(asset.assetId, wallet.ethereumAddress, soraAmount, HASHI_NETWORK_ID);
    const [nonce, header] = await Promise.all([api.rpc.system.accountNextIndex(wallet.soraAddress), api.rpc.chain.getFinalizedHead().then((hash: unknown) => api.rpc.chain.getHeader(hash))]);

    assertCurrent();
    this.assertAvailable();
    await extrinsic.signAsync(this.env.soraSigner(wallet.soraAddress), { nonce });
    const era = extrinsic.era;
    const expiresBy = era?.isMortalEra
      ? era.asMortalEra.death((await api.rpc.chain.getHeader()).number.toNumber())
      : undefined;

    const now = this.env.now();
    let record: HashiTransferRecord = {
      id: this.env.newId(),
      direction: 'sora-to-ethereum',
      status: 'sora-pending',
      assetId: asset.assetId,
      symbol: asset.symbol,
      soraAmount: quote.soraAmount!,
      ethereumAmount: quote.ethereumAmount!,
      soraPrecision: asset.soraPrecision,
      ethereumPrecision: asset.ethereumPrecision,
      soraAddress: wallet.soraAddress,
      ethereumAddress: wallet.ethereumAddress,
      createdAt: now,
      updatedAt: now,
      soraTxHash: hex(extrinsic.hash),
      soraNonce: Number(nonce.toString()),
      soraSignedAtBlock: Number(header.number.toString()),
      soraExpiresByBlock: expiresBy,
    };

    let included: TrackableResult | undefined;
    const outcome = await this.broadcastReserved(record, assertCurrent, (stored) => {
      record = stored;

      return sendAndTrackExtrinsic(extrinsic as TrackableExtrinsic, {
        timeoutMs: HASHI_SORA_INCLUSION_TIMEOUT_MS,
        finalizedOnly: true,
        onIncluded: (result) => {
          included = result;
        },
      });
    });

    if (outcome.kind === 'failed' && !outcome.included) {
      // The pool refused it. Whether it can never be included is settled by the chain (nonce or era) on refresh.
      return { ok: false, errors: ['hashi_sora_rejected'], record };
    }
    if (outcome.kind === 'unknown' || !included) return { ok: true, errors: [], record };

    const blockHash = hex(included.status.asFinalized);
    const result = readSoraEventsOutcome((included.events ?? []).map(({ event }) => event));

    if (included.dispatchError || result.dispatchFailed) {
      record = await this.put({ ...record, status: 'failed', soraBlockHash: blockHash || undefined, error: 'hashi_sora_rejected' });

      return { ok: false, errors: ['hashi_sora_rejected'], record };
    }

    if (!result.requestHash) return { ok: true, errors: [], record };
    record = await this.put({ ...record, status: 'awaiting-approvals', soraBlockHash: blockHash || undefined, requestHash: result.requestHash });

    return { ok: true, errors: [], record };
  }

  private async sendIncoming(wallet: HashiWallet, request: RequestHashiTransfer, assertCurrent: () => void): Promise<ResponseHashiTransfer> {
    const sora = await this.soraConnection();
    const asset = await this.findAsset(sora, request.assetId);
    const quote = await this.quoteIncoming(sora, wallet, asset, request.amount);

    if (quote.errors.length) return { ok: false, errors: quote.errors };
    if (!/^\d+$/.test(request.approvedEthereumFee) || big(quote.ethereumFee) > BigInt(request.approvedEthereumFee)) {
      fail('hashi_fee_changed');
    }

    const provider = await this.ethereumProvider();
    const token = await this.tokenAddress(provider, asset);
    const ethereumAmount = BigInt(quote.ethereumAmount!);
    const plan = await this.depositPlan(provider, wallet, token, ethereumAmount);
    let remainingFee = BigInt(request.approvedEthereumFee);

    // The allowance and gas price may have changed since the quote above.
    if (plan.fee > remainingFee) fail('hashi_fee_changed');

    const now = this.env.now();
    let record: HashiTransferRecord = {
      id: this.env.newId(),
      direction: 'ethereum-to-sora',
      status: plan.approvals.length ? 'approve-pending' : 'ready-to-deposit',
      assetId: asset.assetId,
      symbol: asset.symbol,
      soraAmount: quote.soraAmount!,
      ethereumAmount: quote.ethereumAmount!,
      soraPrecision: asset.soraPrecision,
      ethereumPrecision: asset.ethereumPrecision,
      soraAddress: wallet.soraAddress,
      ethereumAddress: wallet.ethereumAddress,
      tokenAddress: token,
      approvedEthereumFee: String(remainingFee),
      createdAt: now,
      updatedAt: now,
    };

    if (plan.approvals.length) {
      const hashes: string[] = [];

      for (const [index, call] of plan.approvals.entries()) {
        // All approvals use the exact limits and price checked above, including any reset to zero.
        const limit = plan.approvalLimits[index];
        remainingFee -= limit * plan.maxFeePerGas;
        const result = await this.signAndSend(provider, wallet, call, limit, plan, assertCurrent, (hash, ethNonce) => {
          hashes.push(hash);

          return { ...record, status: 'approve-pending', approveTxHashes: [...hashes], ethNonce };
        });
        record = result.record;

        if (!result.sent) {
          // The node refused it: its nonce stays free, so it can never be mined, and no deposit follows.
          record = await this.put({ ...record, status: 'failed', error: 'hashi_broadcast_refused' });

          return { ok: false, errors: ['hashi_broadcast_refused'], record };
        }

        const mined = await this.waitForReceipt(provider, hashes[hashes.length - 1]);

        if (mined === 'reverted') {
          record = await this.put({ ...record, status: 'failed', error: 'hashi_approval_reverted' });

          return { ok: false, errors: ['hashi_approval_reverted'], record };
        }
        // Still not mined: the user continues once it is (the deposit is signed only after its approval).
        if (mined === 'pending') return { ok: true, errors: [], record };
      }

      record = await this.put({ ...record, status: 'ready-to-deposit' });
    }

    return this.deposit(provider, wallet, record, remainingFee, assertCurrent);
  }

  /** Signs a transaction with the wallet's Ethereum key and sends it, recording it before broadcast. */
  private async signAndSend(
    provider: HashiEthereumProvider,
    wallet: HashiWallet,
    call: HashiEthereumCall,
    gasLimit: bigint,
    fee: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint | null },
    assertCurrent: () => void,
    pending: (hash: string, nonce: number) => HashiTransferRecord
  ): Promise<{ sent: boolean; record: HashiTransferRecord }> {
    let nonce: number;

    try {
      nonce = Number(BigInt(String(await provider.send('eth_getTransactionCount', [wallet.ethereumAddress, 'pending']))));
    } catch {
      return fail('hashi_ethereum_unavailable');
    }

    const transaction = Transaction.from({
      chainId: HASHI_ETHEREUM_CHAIN_ID,
      nonce,
      to: call.to,
      data: call.data,
      value: call.value,
      gasLimit,
      ...(fee.maxPriorityFeePerGas !== null
        ? { type: 2, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas }
        : { type: 0, gasPrice: fee.maxFeePerGas }),
    });

    assertCurrent();
    this.assertAvailable();
    const signer = new Wallet(this.env.ethereumKey(wallet.ethereumAddress));
    if (getAddress(signer.address) !== getAddress(wallet.ethereumAddress)) fail('hashi_account_not_signable');
    transaction.signature = signer.signingKey.sign(transaction.unsignedHash);

    const hash = lower(transaction.hash!);

    return this.broadcastReserved(pending(hash, nonce), assertCurrent, async (record) => {
      try {
        await this.env.broadcastEthereum(transaction.serialized, hash);
      } catch {
        return { sent: false, record };
      }

      return { sent: true, record };
    });
  }

  private async receipt(provider: HashiEthereumProvider, hash: string): Promise<'success' | 'reverted' | null> {
    const receipt = await provider.send('eth_getTransactionReceipt', [hash]) as {
      transactionHash?: string; blockHash?: string; blockNumber?: string; status?: string;
    } | null;
    if (!receipt || receipt.transactionHash?.toLowerCase() !== hash.toLowerCase() ||
      !receipt.blockHash || !/^0x[0-9a-f]{64}$/i.test(receipt.blockHash) ||
      !receipt.blockNumber || !/^0x[0-9a-f]+$/i.test(receipt.blockNumber) ||
      (receipt.status !== '0x0' && receipt.status !== '0x1')) return null;
    const finalized = await provider.send('eth_getBlockByNumber', ['finalized', false]) as { number?: string } | null;
    if (!finalized?.number || BigInt(finalized.number) < BigInt(receipt.blockNumber)) return null;
    const block = await provider.send('eth_getBlockByNumber', [receipt.blockNumber, false]) as {
      hash?: string; number?: string; transactions?: unknown[];
    } | null;
    if (block?.hash?.toLowerCase() !== receipt.blockHash.toLowerCase() || block.number !== receipt.blockNumber ||
      !Array.isArray(block.transactions) ||
      !block.transactions.some(tx => typeof tx === 'string' && lower(tx) === lower(hash))) return null;

    return receipt.status === '0x1' ? 'success' : 'reverted';
  }

  private async waitForReceipt(provider: HashiEthereumProvider, hash: string): Promise<'success' | 'reverted' | 'pending'> {
    const deadline = this.env.now() + HASHI_APPROVAL_WAIT_MS;

    for (;;) {
      try {
        const result = await withTimeout(this.receipt(provider, hash), Math.max(1, deadline - this.env.now()),
          () => new HashiError('hashi_ethereum_unavailable'));
        if (result) return result;
      } catch {
        // A failed read is not an outcome; try again until the deadline.
      }
      if (this.env.now() >= deadline) return 'pending';
      await this.env.wait(RECEIPT_POLL_MS);
    }
  }

  private async deposit(
    provider: HashiEthereumProvider,
    wallet: HashiWallet,
    record: HashiTransferRecord,
    approvedFee: bigint,
    assertCurrent: () => void
  ): Promise<ResponseHashiTransfer> {
    const call = buildDepositCall(record.tokenAddress!, wallet.soraAccountId, BigInt(record.ethereumAmount));
    const estimate = await this.estimate(provider, wallet.ethereumAddress, call);

    // A deposit the node cannot estimate would revert on chain and only cost the fee.
    if (estimate === null) return { ok: false, errors: ['hashi_deposit_would_fail'], record };

    const gasLimit = gasLimitFor(estimate, call.fallbackGasLimit);
    const fee = await this.maxFeePerGas(provider);

    if (gasLimit * fee.maxFeePerGas > approvedFee) return { ok: false, errors: ['hashi_fee_changed'], record };

    const balance = await this.ethBalance(provider, wallet.ethereumAddress);

    if (balance < gasLimit * fee.maxFeePerGas + call.value) return { ok: false, errors: ['hashi_insufficient_eth_fee'], record };

    const result = await this.signAndSend(provider, wallet, call, gasLimit, fee, assertCurrent, (hash, ethNonce) => ({
      ...record,
      status: 'deposit-pending',
      ethTxHash: hash,
      requestHash: hash,
      ethNonce,
      approvedEthereumFee: String(approvedFee),
      error: undefined,
    }));
    let current = result.record;

    if (!result.sent) {
      current = await this.put({ ...current, status: 'ready-to-deposit', ethTxHash: undefined, requestHash: undefined, error: 'hashi_broadcast_refused' });

      return { ok: false, errors: ['hashi_broadcast_refused'], record: current };
    }

    return { ok: true, errors: [], record: current };
  }

  /* ----------------------------------------------------------------------------------------------------------------
   * Claim / continue
   * -------------------------------------------------------------------------------------------------------------- */

  private async ownedRecord(wallet: HashiWallet, id: string): Promise<HashiTransferRecord> {
    const records = await this.loadRecords();
    const record = records[id];
    if (!record || !sameWallet(record, wallet)) return fail('hashi_transfer_not_found');
    if (Object.values(records).some(other => other.id !== id && sameWallet(other, wallet) && isUnresolvedSend(other))) {
      return fail('hashi_previous_transfer_unresolved');
    }
    return record;
  }

  /** After a restart the only mined approval may have reset the allowance to zero.
   * Re-read it before both review and submission. Never convert a deposit confirmation into an approval.
   */
  private async resumedApproval(provider: HashiEthereumProvider, wallet: HashiWallet, record: HashiTransferRecord) {
    const token = record.tokenAddress;
    if (!token) return fail('hashi_asset_not_supported');
    const amount = BigInt(record.ethereumAmount);
    const amounts = await this.approvalAmounts(provider, wallet, token, amount);
    if (!amounts.length) return undefined;

    // Resume just the missing second step. Do not loop through another reset or repeat a completed pair.
    if (amounts.length !== 1 || record.approveTxHashes?.length !== 1) return fail('hashi_deposit_would_fail');

    const sora = await this.soraConnection();
    await this.assertContracts(sora);
    const asset = await this.findAsset(sora, record.assetId);
    const registered = await this.tokenAddress(provider, asset);

    if (lower(registered) !== lower(token) || asset.ethereumPrecision !== record.ethereumPrecision ||
      asset.symbol !== record.symbol) return fail('hashi_contract_mismatch');
    if (await this.tokenBalance(provider, token, wallet.ethereumAddress) < amount) return fail('hashi_insufficient_balance');

    return buildApproveCall(token, amount);
  }

  private async resumeIncoming(
    provider: HashiEthereumProvider, wallet: HashiWallet, record: HashiTransferRecord,
    request: RequestHashiContinue, assertCurrent: () => void
  ): Promise<ResponseHashiTransfer> {
    const approval = await this.resumedApproval(provider, wallet, record);
    const cap = BigInt(request.approvedEthereumFee);

    if (request.approvalAmount !== (approval ? record.ethereumAmount : undefined)) fail('hashi_approval_changed');
    if (!approval) return this.deposit(provider, wallet, record, cap, assertCurrent);

    const estimate = await this.estimate(provider, wallet.ethereumAddress, approval);
    if (estimate === null) return fail('hashi_deposit_would_fail');
    const limit = gasLimitFor(estimate, approval.fallbackGasLimit);
    const fee = await this.maxFeePerGas(provider);
    const cost = limit * fee.maxFeePerGas;
    if (cost > cap) fail('hashi_fee_changed');
    if (await this.ethBalance(provider, wallet.ethereumAddress) < cost) fail('hashi_insufficient_eth_fee');

    const result = await this.signAndSend(provider, wallet, approval, limit, fee, assertCurrent, (hash, ethNonce) => ({
      ...record,
      status: 'approve-pending',
      approveTxHashes: [...record.approveTxHashes!, hash],
      ethNonce,
      approvedEthereumFee: String(cap),
      error: undefined,
    }));
    if (!result.sent) {
      const restored = await this.put({ ...record, error: 'hashi_broadcast_refused' });
      return { ok: false, errors: ['hashi_broadcast_refused'], record: restored };
    }

    // The deposit always needs its own review once the approval is final.
    return { ok: true, errors: [], record: result.record };
  }

  /** What the next Ethereum transaction of a transfer costs at most. */
  async continueQuote(wallet: HashiWallet, id: string): Promise<ResponseHashiContinueQuote> {
    try {
      this.assertAvailable();
      const record = await this.ownedRecord(wallet, id);
      const provider = await this.ethereumProvider();
      const { maxFeePerGas } = await this.maxFeePerGas(provider);
      const ethBalance = await this.ethBalance(provider, wallet.ethereumAddress);
      let gasLimit: bigint;
      let approvalAmount: string | undefined;

      if (record.status === 'ready-to-claim') {
        const sora = await this.soraConnection();
        const asset = await this.findAsset(sora, record.assetId);
        const call = await this.claimCall(sora, record, asset);

        gasLimit = gasLimitFor(await this.estimate(provider, wallet.ethereumAddress, call), call.fallbackGasLimit);
      } else if (record.status === 'ready-to-deposit') {
        const approval = await this.resumedApproval(provider, wallet, record);
        const call = approval ?? buildDepositCall(record.tokenAddress!, wallet.soraAccountId, BigInt(record.ethereumAmount));
        const estimate = await this.estimate(provider, wallet.ethereumAddress, call);

        if (estimate === null) return fail('hashi_deposit_would_fail');
        if (approval) approvalAmount = record.ethereumAmount;
        gasLimit = gasLimitFor(estimate, call.fallbackGasLimit);
      } else {
        return fail('hashi_transfer_not_actionable');
      }

      const ethereumFee = gasLimit * maxFeePerGas;
      const errors: HashiErrorCode[] = ethBalance < ethereumFee ? ['hashi_insufficient_eth_fee'] : [];

      return { ok: !errors.length, errors, approvalAmount, ethereumFee: String(ethereumFee), ethBalance: String(ethBalance) };
    } catch (error) {
      return { ok: false, errors: [errorCode(error, 'hashi_ethereum_unavailable')] };
    }
  }

  continue(wallet: HashiWallet, request: RequestHashiContinue): Promise<ResponseHashiTransfer> {
    const assertCurrent = this.env.captureSigningGuard(wallet);

    return this.exclusive(async () => {
      let record: HashiTransferRecord | undefined;

      try {
        this.assertAvailable();
        assertCurrent();
        record = await this.ownedRecord(wallet, request.id);
        if (!/^\d+$/.test(request.approvedEthereumFee)) fail('hashi_fee_changed');

        const provider = await this.ethereumProvider();

        if (record.status === 'ready-to-deposit') {
          return await this.resumeIncoming(provider, wallet, record, request, assertCurrent);
        }
        if (request.approvalAmount !== undefined) fail('hashi_approval_changed');
        if (record.status !== 'ready-to-claim') fail('hashi_transfer_not_actionable');

        return await this.claim(provider, wallet, record, BigInt(request.approvedEthereumFee), assertCurrent);
      } catch (error) {
        return this.failure(error, record);
      }
    });
  }

  /** Builds the claim from the peers' signatures, after checking they sign this wallet's transfer. */
  private async claimCall(sora: HashiSoraConnection, record: HashiTransferRecord, asset: HashiAssetView): Promise<HashiEthereumCall> {
    await this.assertContracts(sora, asset.assetId);

    let approved;

    try {
      approved = parseApprovedTransfer(await sora.rpc('ethBridge_getApprovedRequests', [[record.requestHash], HASHI_NETWORK_ID]), record.requestHash!);
    } catch (error) {
      return fail(error instanceof Error && error.message === 'hashi_request_mismatch' ? 'hashi_request_mismatch' : 'hashi_sora_unavailable');
    }

    if (!approved) return fail('hashi_transfer_not_actionable');
    if (approved.to !== lower(record.ethereumAddress) || approved.amount !== BigInt(record.ethereumAmount)) {
      fail('hashi_request_mismatch');
    }

    return buildClaimCall(asset, approved);
  }

  private async claimed(provider: HashiEthereumProvider, record: HashiTransferRecord): Promise<boolean> {
    const contract = claimContract(record.assetId);
    const iface = contract === HASHI_BRIDGE_CONTRACT ? hashiBridgeInterface : hashiMasterInterface;
    const answer = await this.readOne(provider, contract, iface.encodeFunctionData('used', [record.requestHash]), 'finalized');

    return Boolean(iface.decodeFunctionResult('used', answer)[0]);
  }

  private async claim(
    provider: HashiEthereumProvider,
    wallet: HashiWallet,
    record: HashiTransferRecord,
    approvedFee: bigint,
    assertCurrent: () => void
  ): Promise<ResponseHashiTransfer> {
    if (await this.claimed(provider, record)) {
      const done = await this.put({ ...record, status: 'complete', error: undefined });

      return { ok: true, errors: [], record: done };
    }

    const sora = await this.soraConnection();
    const asset = await this.findAsset(sora, record.assetId);
    const call = await this.claimCall(sora, record, asset);
    const estimate = await this.estimate(provider, wallet.ethereumAddress, call);

    // The node runs the claim before it is signed. A claim that would revert is never sent: it would only cost gas.
    if (estimate === null) return { ok: false, errors: ['hashi_claim_would_fail'], record };

    const gasLimit = gasLimitFor(estimate, call.fallbackGasLimit);
    const fee = await this.maxFeePerGas(provider);

    if (gasLimit * fee.maxFeePerGas > approvedFee) return { ok: false, errors: ['hashi_fee_changed'], record };
    if ((await this.ethBalance(provider, wallet.ethereumAddress)) < gasLimit * fee.maxFeePerGas) {
      return { ok: false, errors: ['hashi_insufficient_eth_fee'], record };
    }

    const result = await this.signAndSend(provider, wallet, call, gasLimit, fee, assertCurrent, (hash, ethNonce) => ({
      ...record,
      status: 'claim-pending',
      ethTxHash: hash,
      ethNonce,
      approvedEthereumFee: String(approvedFee),
      error: undefined,
    }));
    let current = result.record;

    if (!result.sent) {
      current = await this.put({ ...current, status: 'ready-to-claim', ethTxHash: undefined, error: 'hashi_broadcast_refused' });

      return { ok: false, errors: ['hashi_broadcast_refused'], record: current };
    }

    return { ok: true, errors: [], record: current };
  }

  /* ----------------------------------------------------------------------------------------------------------------
   * Following open transfers
   * -------------------------------------------------------------------------------------------------------------- */

  /** The wallet's transfers, newest first, after asking the chains about the open ones. */
  list(wallet: HashiWallet, refresh: RequestHashiTransfers['refresh'] = true): Promise<ResponseHashiTransfers> {
    return this.exclusive(async () => {
      if (this.env.isResetting()) return { records: [] };
      const records = await this.loadRecords();
      const own = Object.values(records).filter((record) => sameWallet(record, wallet));

      let refreshIncomplete = false;
      // A paused bridge stays offline until the owner requests a status check.
      // This path only reads chain data. Signing and delivery still require assertAvailable.
      if (refresh && this.env.isMainnet() && (refresh === 'manual' || this.env.isEnabled())) {
        // Only reads race the deadline. A slow node cannot hold the signing queue
        // indefinitely, and a late answer cannot overwrite a later receipt.
        const open = own.filter(isOpenTransfer)
          .sort((a, b) => Number(isUnresolvedSend(b)) - Number(isUnresolvedSend(a)));
        const deadline = this.env.now() + REFRESH_TIMEOUT_MS;
        const updates: HashiTransferRecord[] = [];
        const worker = async () => {
          while (open.length) {
            const remaining = deadline - this.env.now();
            if (remaining <= 0) {
              refreshIncomplete = true;
              return;
            }
            const record = open.shift()!;
            try {
              const next = await withTimeout(this.refresh(record), remaining, () => new Error('HASHI refresh timed out'));
              if (next !== record) updates.push(next);
            } catch {
              refreshIncomplete = true;
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, open.length) }, worker));
        for (const next of updates) await this.put(next);
      }

      const current = Object.values(await this.loadRecords()).filter((record) => sameWallet(record, wallet));

      return { records: current.sort((a, b) => b.createdAt - a.createdAt), ...(refreshIncomplete ? { refreshIncomplete } : {}) };
    });
  }

  private async refresh(record: HashiTransferRecord): Promise<HashiTransferRecord> {
    switch (record.status) {
      case 'sora-pending':
        return this.refreshSoraPending(record);
      case 'awaiting-approvals':
      case 'ready-to-claim':
        return this.refreshApprovals(record);
      case 'claim-pending':
        return this.refreshEthereum(record, {
          success: { status: 'complete' },
          reverted: { status: 'ready-to-claim', error: 'hashi_claim_reverted', ethTxHash: undefined },
        });
      case 'approve-pending':
        return this.refreshEthereum(
          record,
          {
            success: { status: 'ready-to-deposit' },
            reverted: { status: 'failed', error: 'hashi_approval_reverted' },
          },
          record.approveTxHashes![record.approveTxHashes!.length - 1]
        );
      case 'deposit-pending':
        // Some historical records lost their hash. Keep the reservation until it can be independently reconciled.
        if (!record.ethTxHash) return record;
        return this.refreshDeposit(record);
      case 'awaiting-sora':
        return this.refreshIncoming(record);
      default:
        return record;
    }
  }

  private async refreshApprovals(record: HashiTransferRecord): Promise<HashiTransferRecord> {
    const bridge = await this.finalizedBridge();
    const status = parseRequestStatus((await bridge.requestStatuses(HASHI_NETWORK_ID, record.requestHash)).toJSON());

    if (status === 'failed') return { ...record, status: 'failed', error: 'hashi_sora_rejected' };
    if (status !== 'ready') return record;

    const provider = await this.ethereumProvider();

    // Claimed already (from this wallet earlier, or from Polkaswap with the same key).
    if (await this.claimed(provider, record)) return { ...record, status: 'complete', error: undefined };

    return record.status === 'ready-to-claim' ? record : { ...record, status: 'ready-to-claim' };
  }

  private async refreshEthereum(
    record: HashiTransferRecord,
    next: Record<'success' | 'reverted', Partial<HashiTransferRecord>>,
    hash = record.ethTxHash!
  ): Promise<HashiTransferRecord> {
    const provider = await this.ethereumProvider();

    if (record.status === 'claim-pending' && (await this.claimed(provider, record))) {
      return { ...record, status: 'complete', error: undefined };
    }

    const result = await this.receipt(provider, hash);

    if (result === 'success') return { ...record, ...next.success, error: undefined };
    if (result === 'reverted') return { ...record, ...next.reverted };

    // A lagging or pruned provider can lose the receipt even after a deposit succeeded.
    // Preserve its hash and reservation until the chain reports its outcome.
    return record;
  }

  private async finalizedBridge(): Promise<SoraApi> {
    const { api } = await this.soraConnection();
    const head = await api.rpc.chain.getFinalizedHead();
    return (await api.at(head)).query.ethBridge;
  }

  private async refreshDeposit(record: HashiTransferRecord): Promise<HashiTransferRecord> {
    let unavailable = false;
    try {
      const next = await withTimeout(this.refreshEthereum(record, {
        success: { status: 'awaiting-sora' },
        reverted: { status: 'failed', error: 'hashi_deposit_reverted' },
      }), DEPOSIT_RECEIPT_TIMEOUT_MS, () => new HashiError('hashi_ethereum_unavailable'));
      if (next !== record) return next;
    } catch {
      unavailable = true;
    }

    // A pruned Ethereum receipt cannot prove a failed or dropped payment. Only an
    // independently verified, finalized credit on SORA resolves this reservation.
    const imported = await this.refreshIncoming(record);
    if (imported.status === 'complete') return imported;
    if (unavailable) fail('hashi_ethereum_unavailable');
    return record;
  }

  private async refreshIncoming(record: HashiTransferRecord): Promise<HashiTransferRecord> {
    const tx = record.ethTxHash;
    if (!tx || (record.requestHash && lower(record.requestHash) !== lower(tx))) return record;
    const bridge = await this.finalizedBridge();
    const id = HASHI_NETWORK_ID;
    const link = (await bridge.loadToIncomingRequestHash(id, tx)).toJSON();
    if (!link || /^0x0{64}$/i.test(link)) return record;
    if (typeof link !== 'string' || !/^0x[0-9a-f]{64}$/i.test(link)) return fail('hashi_request_mismatch');
    const [load, status, request] = await Promise.all([
      bridge.requestStatuses(id, tx), bridge.requestStatuses(id, link), bridge.requests(id, link),
    ]);
    if (parseRequestStatus(load.toJSON()) !== 'done') return record;
    const outcome = parseRequestStatus(status.toJSON());
    if (outcome !== 'done' && outcome !== 'failed') return record;

    // Check the typed request at the very same finalized head. An RPC status, an
    // unrelated transfer or a different hash must never settle this wallet's deposit.
    const incoming = request.isSome && request.unwrap();
    if (!incoming?.isIncoming) return fail('hashi_request_mismatch');
    const [kind, hash] = incoming.asIncoming;
    if (!kind.isTransfer || hex(hash) !== lower(link)) return fail('hashi_request_mismatch');
    const transfer = kind.asTransfer;
    if (hex(transfer.txHash) !== lower(tx) || big(transfer.networkId) !== BigInt(id) ||
        hex(transfer.from) !== lower(record.ethereumAddress) ||
        hex(transfer.to) !== u8aToHex(decodeAddress(record.soraAddress)) ||
        hex(transfer.assetId) !== record.assetId || big(transfer.amount) !== BigInt(record.soraAmount)) {
      return fail('hashi_request_mismatch');
    }
    if (outcome === 'failed') return { ...record, status: 'failed', error: 'hashi_sora_rejected' };
    return { ...record, status: 'complete', error: undefined };
  }

  /** Finds a SORA extrinsic whose confirmation was lost, from the block it was signed at through its era. */
  private async refreshSoraPending(record: HashiTransferRecord): Promise<HashiTransferRecord> {
    const deadline = this.env.now() + SORA_SCAN_MS;
    const { api } = await this.soraConnection();
    const finalizedHash = await api.rpc.chain.getFinalizedHead();
    const finalized = Number((await api.rpc.chain.getHeader(finalizedHash)).number.toString());
    if (record.soraSignedAtBlock === undefined) return record;
    const from = record.soraScannedThrough === undefined ? record.soraSignedAtBlock : record.soraScannedThrough + 1;
    const last = Math.min(finalized, record.soraExpiresByBlock ?? finalized, from + HASHI_SORA_SEARCH_BLOCKS - 1);

    for (let number = from; number <= last; number++) {
      // Save progress on slow nodes instead of restarting at the same height after every timeout.
      if (number > from && this.env.now() >= deadline) return { ...record, soraScannedThrough: number - 1 };
      const blockHash = await api.rpc.chain.getBlockHash(number);
      const block = await api.rpc.chain.getBlock(blockHash);
      if (hex(block.block.header.hash) !== hex(blockHash) || block.block.header.number.toNumber() !== number) {
        return fail('hashi_sora_unavailable');
      }
      const index = block.block.extrinsics.findIndex((extrinsic: SoraApi) => hex(extrinsic.hash) === record.soraTxHash);

      if (index < 0) continue;

      const events = await (await api.at(blockHash)).query.system.events();
      const result = readSoraExtrinsicOutcome(events, index);

      if (result.requestHash) return { ...record, status: 'awaiting-approvals', soraBlockHash: hex(blockHash), requestHash: result.requestHash };
      if (result.dispatchFailed) return { ...record, status: 'failed', soraBlockHash: hex(blockHash), error: 'hashi_sora_rejected' };
      // Missing events cannot establish whether the transfer moved funds. Read this block again on refresh.
      return record;
    }

    if (record.soraExpiresByBlock !== undefined && last >= record.soraExpiresByBlock && record.soraNonce !== undefined) {
      const state = await api.at(finalizedHash);
      const account = await state.query.system.account(record.soraAddress);
      if (big(account.nonce) <= BigInt(record.soraNonce)) {
        return { ...record, status: 'failed', error: 'hashi_sora_not_included' };
      }
    }
    return last >= from ? { ...record, soraScannedThrough: last } : record;
  }
}

const sortOptions = (options: HashiAssetOption[]): HashiAssetOption[] =>
  options.sort((a, b) => a.symbol.localeCompare(b.symbol, 'en', { sensitivity: 'base' }));

/** Compare the full typed reservation after storage has parsed the saved row. */
function sameReservation(stored: HashiTransferRecord, saved: HashiTransferRecord): boolean {
  const approvals = stored.approveTxHashes;
  const hashes = saved.approveTxHashes;

  return stored.id === saved.id &&
    stored.direction === saved.direction &&
    stored.status === saved.status &&
    stored.assetId === saved.assetId &&
    stored.symbol === saved.symbol &&
    stored.soraAmount === saved.soraAmount &&
    stored.ethereumAmount === saved.ethereumAmount &&
    stored.soraPrecision === saved.soraPrecision &&
    stored.ethereumPrecision === saved.ethereumPrecision &&
    stored.soraAddress === saved.soraAddress &&
    stored.ethereumAddress === saved.ethereumAddress &&
    stored.tokenAddress === saved.tokenAddress &&
    stored.createdAt === saved.createdAt &&
    stored.updatedAt === saved.updatedAt &&
    stored.soraTxHash === saved.soraTxHash &&
    stored.soraBlockHash === saved.soraBlockHash &&
    stored.soraSignedAtBlock === saved.soraSignedAtBlock &&
    stored.soraScannedThrough === saved.soraScannedThrough &&
    stored.soraExpiresByBlock === saved.soraExpiresByBlock &&
    stored.soraNonce === saved.soraNonce &&
    stored.requestHash === saved.requestHash &&
    stored.ethTxHash === saved.ethTxHash &&
    stored.ethNonce === saved.ethNonce &&
    stored.approvedEthereumFee === saved.approvedEthereumFee &&
    stored.error === saved.error &&
    (approvals === undefined
      ? hashes === undefined
      : hashes !== undefined && approvals.length === hashes.length && approvals.every((hash, i) => hash === hashes[i]));
}
