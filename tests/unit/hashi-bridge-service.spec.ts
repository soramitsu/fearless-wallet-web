import { describe, expect, it, vi } from 'vitest';
import { AbiCoder, Transaction, Wallet, getAddress } from 'ethers';
import { HashiBridgeService, HashiError, soraTransferable, type HashiEnvironment, type HashiWallet } from '@extension-base/services/hashi-bridge-service';
import type { HashiTransferRecord, HashiTransferRecords } from '@/hashi/types';
import {
  HASHI_BRIDGE_CONTRACT,
  HASHI_VAL_ASSET_ID,
  HASHI_VAL_MASTER_CONTRACT,
  HASHI_XOR_ASSET_ID,
} from '@/hashi/constants';
import { erc20Interface, hashiBridgeInterface, hashiMasterInterface, multicall3Interface, MULTICALL3 } from '@/hashi/ethereumCalls';

const KEY = '0x' + '11'.repeat(32);
const SIGNER = new Wallet(KEY);
const WALLET: HashiWallet = {
  soraAddress: 'cnWeiModLdWS4hC75QeZxEANGNUmekog7YaaJ9PevFH1UTnhh',
  soraAccountId: '0xe45e2455e619ebe573e1df577e9bfbe7a01cfe3d46799ae8e47a7b070e63b409',
  ethereumAddress: SIGNER.address,
};
const DAI = '0x0200060000000000000000000000000000000000000000000000000000000000';
const PSWAP = '0x0200050000000000000000000000000000000000000000000000000000000000';
const DAI_TOKEN = '0x6b175474e89094c44da98b954eedeac495271d0f';
const PSWAP_TOKEN = '0x' + '5a'.repeat(20);
const VAL_TOKEN = '0xe88f8313e61a97cec1871ee37fbbe2a8bf3ed1e4';
const REQUEST = '0x' + 'ab'.repeat(32);
const E18 = 10n ** 18n;
const GWEI = 10n ** 9n;
const coder = AbiCoder.defaultAbiCoder();

const REGISTERED = {
  Ok: [
    ['Thischain', [HASHI_XOR_ASSET_ID, 18], null],
    ['SidechainOwned', [HASHI_VAL_ASSET_ID, 18], [VAL_TOKEN, 18]],
    ['Thischain', [PSWAP, 18], null],
    ['Sidechain', [DAI, 18], [DAI_TOKEN, 18]],
    // Denominated: never offered.
    ['Sidechain', ['0x02000a0000000000000000000000000000000000000000000000000000000000', 18], ['0x' + '0a'.repeat(20), 18]],
  ],
};
const SYMBOLS: Record<string, string> = { [HASHI_XOR_ASSET_ID]: 'XOR', [HASHI_VAL_ASSET_ID]: 'VAL', [PSWAP]: 'PSWAP', [DAI]: 'DAI' };

const approval = (amount: bigint, overrides: Record<string, unknown> = {}) => ({
  Ok: [
    [
      {
        Transfer: {
          currency_id: { AssetId: HASHI_XOR_ASSET_ID },
          amount: `0x${amount.toString(16)}`,
          to: SIGNER.address.toLowerCase(),
          from: '0xe45e2455e619ebe573e1df577e9bfbe7a01cfe3d',
          tx_hash: REQUEST,
          ...overrides,
        },
      },
      [
        { r: '0x' + '01'.repeat(32), s: '0x' + '02'.repeat(32), v: 0 },
        { r: '0x' + '03'.repeat(32), s: '0x' + '04'.repeat(32), v: 1 },
      ],
    ],
  ],
});

const reviewed = { soraAddress: WALLET.soraAddress, ethereumAddress: WALLET.ethereumAddress };
const finalizedDeposit = (txHash: string) => ({
  from: SIGNER.address, to: WALLET.soraAccountId, assetId: DAI, amount: 2n * E18, txHash, networkId: 0,
});

type Chain = ReturnType<typeof createChain>;

/** A SORA node and an Ethereum node, answering the calls the service makes. */
function createChain() {
  const chain = {
    soraBalances: { [HASHI_XOR_ASSET_ID]: 100n * E18, [PSWAP]: 50n * E18, [DAI]: 10n * E18 } as Record<string, bigint>,
    soraFee: 7n * 10n ** 17n,
    requestStatus: null as unknown,
    approved: approval(5n * E18) as unknown,
    imported: undefined as ReturnType<typeof finalizedDeposit> | undefined,
    mapped: REQUEST,
    loadStatus: 'Done',
    importStatus: 'Pending',
    bridgeContract: HASHI_BRIDGE_CONTRACT.toLowerCase(),
    locked: 1_000n * E18,
    nonce: 7,
    best: 100,
    finalized: 100,
    finalizedNonce: 7,
    blocks: new Map<number, { hash: string; extrinsics: string[]; events: unknown[] }>(),
    sendResult: 'included' as 'included' | 'failed' | 'unknown' | 'dispatch-failed',
    signed: [] as unknown[][],
    // Ethereum
    ethBalance: 1n * E18,
    tokenBalances: { [DAI_TOKEN]: 20n * E18, [PSWAP_TOKEN]: 3n * E18, [VAL_TOKEN]: 0n } as Record<string, bigint>,
    bridgeHeld: { [DAI_TOKEN]: 500n * E18 } as Record<string, bigint>,
    allowance: 0n,
    used: new Set<string>(),
    estimateFails: false,
    receipts: new Map<string, '0x1' | '0x0'>(),
    knownTransactions: new Set<string>(),
    latestNonce: 5,
    maxFeePerGas: 20n * GWEI,
    multicall: true,
    broadcasts: [] as Transaction[],
    refuseBroadcast: false,
  };

  const extrinsic = (args: unknown[]) => ({
    hash: { toHex: () => '0x' + 'cd'.repeat(32) },
    era: { isMortalEra: true, asMortalEra: { death: (block: number) => block + 64 } },
    registry: { findMetaError: () => ({ section: 'ethBridge', name: 'Error' }) },
    paymentInfo: vi.fn(async () => ({ partialFee: { toString: () => String(chain.soraFee) } })),
    signAsync: vi.fn(async (...signArgs: unknown[]) => {
      chain.signed.push([...args, ...signArgs]);
    }),
    send: vi.fn(async (callback: (result: unknown) => void) => {
      const events = [
        { event: { section: 'ethBridge', method: 'RequestRegistered', data: [{ toHex: () => REQUEST }] } },
        { event: { section: 'system', method: chain.sendResult === 'dispatch-failed' ? 'ExtrinsicFailed' : 'ExtrinsicSuccess', data: [] } },
      ];
      const status = (type: string) => ({
        type,
        isInBlock: type === 'InBlock',
        isFinalized: type === 'Finalized',
        asFinalized: { toHex: () => '0x' + 'bb'.repeat(32) },
        isDropped: type === 'Dropped',
        isInvalid: type === 'Invalid',
        isUsurped: false,
        asInBlock: { toHex: () => '0x' + 'bb'.repeat(32) },
      });

      queueMicrotask(() => {
        if (chain.sendResult === 'failed') callback({ status: status('Invalid') });
        else if (chain.sendResult === 'unknown') callback({ status: status('Dropped') });
        else {
          callback({ status: status('InBlock'), events });
          callback({ status: status('Finalized'), events });
        }
      });

      return () => undefined;
    }),
  });

  const api = {
    query: {
      ethBridge: {
        bridgeContractAddress: vi.fn(async () => ({ toHex: () => chain.bridgeContract })),
        valMasterContractAddress: vi.fn(async () => ({ toHex: () => HASHI_VAL_MASTER_CONTRACT.toLowerCase() })),
        requestStatuses: vi.fn(async () => ({ toJSON: () => chain.requestStatus })),
      },
      assets: {
        assetInfos: {
          multi: vi.fn(async (ids: string[]) => ids.map((id) => ({ toHuman: () => [SYMBOLS[id] ?? 'TBCD', `${SYMBOLS[id]} token`, '18', true] }))),
        },
      },
      system: { account: vi.fn(async () => ({ data: { free: String(chain.soraBalances[HASHI_XOR_ASSET_ID]), frozen: '0' } })) },
      tokens: {
        accounts: {
          multi: vi.fn(async (keys: [string, string][]) => keys.map(([, id]) => ({ free: String(chain.soraBalances[id] ?? 0n), frozen: '0' }))),
        },
      },
      bridgeProxy: { lockedAssets: vi.fn(async () => ({ toString: () => String(chain.locked) })) },
    },
    tx: { ethBridge: { transferToSidechain: vi.fn((...args: unknown[]) => extrinsic(args)) } },
    rpc: {
      system: { accountNextIndex: vi.fn(async () => ({ toString: () => String(chain.nonce) })) },
      chain: {
        getFinalizedHead: vi.fn(async () => ({ number: chain.finalized })),
        getHeader: vi.fn(async (hash?: { number: number }) => ({ number: { toString: () => String(hash?.number ?? chain.best), toNumber: () => hash?.number ?? chain.best } })),
        getBlockHash: vi.fn(async (number: number) => ({ toHex: () => chain.blocks.get(number)?.hash ?? '0x' + '00'.repeat(32), number })),
        getBlock: vi.fn(async (hash: { number: number }) => ({
          block: { header: { hash, number: { toNumber: () => hash.number } }, extrinsics: (chain.blocks.get(hash.number)?.extrinsics ?? []).map((value) => ({ hash: { toHex: () => value } })) },
        })),
      },
    },
    at: vi.fn(async (hash: { number: number }) => ({
      query: {
        system: { events: vi.fn(async () => chain.blocks.get(hash.number)?.events ?? []), account: vi.fn(async () => ({ nonce: chain.finalizedNonce })) },
        ethBridge: {
          loadToIncomingRequestHash: async () => ({ toJSON: () => chain.imported ? chain.mapped : null }),
          requestStatuses: async (_id: number, id: string) => ({
            toJSON: () => chain.imported ? (id === REQUEST ? chain.importStatus : chain.loadStatus) : chain.requestStatus,
          }),
          requests: async () => ({
            isSome: Boolean(chain.imported),
            unwrap: () => ({ isIncoming: true, asIncoming: [{ isTransfer: true, asTransfer: chain.imported }, REQUEST] }),
          }),
        },
      },
    })),
  };

  const rpc = vi.fn(async (method: string) => {
    if (method === 'ethBridge_getRegisteredAssets') return REGISTERED;
    if (method === 'ethBridge_getApprovedRequests') return chain.approved;
    if (method === 'ethBridge_getRequests') throw new Error('unfinalized RPC');
    throw new Error(`unexpected ${method}`);
  });

  const call = (to: string, data: string): string => {
    const target = to.toLowerCase();

    if (target === MULTICALL3.toLowerCase()) {
      if (data.startsWith(multicall3Interface.getFunction('getEthBalance')!.selector)) return coder.encode(['uint256'], [chain.ethBalance]);
      if (!chain.multicall) throw new Error('no multicall');
      const [calls] = multicall3Interface.decodeFunctionData('aggregate3', data);
      const results = (calls as [string, boolean, string][]).map(([callTarget, , callData]) => {
        try {
          return [true, call(callTarget, callData)];
        } catch {
          return [false, '0x'];
        }
      });

      return multicall3Interface.encodeFunctionResult('aggregate3', [results]);
    }
    if (target === HASHI_BRIDGE_CONTRACT.toLowerCase() || target === HASHI_VAL_MASTER_CONTRACT.toLowerCase()) {
      const parsed = hashiBridgeInterface.parseTransaction({ data }) ?? hashiMasterInterface.parseTransaction({ data });

      if (parsed?.name === 'used') return coder.encode(['bool'], [chain.used.has(String(parsed.args[0]))]);
      if (parsed?.name === '_sidechainTokens') {
        return coder.encode(['address'], [String(parsed.args[0]) === PSWAP ? PSWAP_TOKEN : '0x' + '00'.repeat(20)]);
      }
    }

    const parsed = erc20Interface.parseTransaction({ data });

    if (parsed?.name === 'balanceOf') {
      const owner = String(parsed.args[0]).toLowerCase();
      const held = owner === HASHI_BRIDGE_CONTRACT.toLowerCase() ? chain.bridgeHeld[target] : chain.tokenBalances[target];

      return coder.encode(['uint256'], [held ?? 0n]);
    }
    if (parsed?.name === 'allowance') return coder.encode(['uint256'], [chain.allowance]);

    throw new Error(`unexpected call to ${to}`);
  };

  const provider = {
    send: vi.fn(async (method: string, params: unknown[]) => {
      switch (method) {
        case 'eth_chainId':
          return '0x1';
        case 'eth_call': {
          const { to, data } = params[0] as { to: string; data: string };

          return call(to, data);
        }
        case 'eth_getBalance':
          return `0x${chain.ethBalance.toString(16)}`;
        case 'eth_estimateGas':
          if (chain.estimateFails) throw new Error('execution reverted');
          return '0x30d40';
        case 'eth_getTransactionCount':
          return `0x${chain.latestNonce.toString(16)}`;
        case 'eth_getBlockByNumber':
          return { number: '0x64', hash: '0x' + 'bb'.repeat(32), transactions: Array.from(chain.receipts.keys()) };
        case 'eth_getTransactionReceipt': {
          const status = chain.receipts.get(String(params[0]));

          return status ? { status, transactionHash: params[0], blockNumber: '0x64', blockHash: '0x' + 'bb'.repeat(32) } : null;
        }
        case 'eth_getTransactionByHash':
          return chain.knownTransactions.has(String(params[0])) ? { hash: params[0] } : null;
        default:
          throw new Error(`unexpected ${method}`);
      }
    }),
    getFeeData: vi.fn(async () => ({ maxFeePerGas: chain.maxFeePerGas, maxPriorityFeePerGas: GWEI, gasPrice: chain.maxFeePerGas })),
  };

  return { chain, api, rpc, provider };
}

function createService(chainOverrides: Partial<Chain['chain']> = {}, envOverrides: Partial<HashiEnvironment> = {}) {
  const parts = createChain();
  Object.assign(parts.chain, chainOverrides);

  let stored: unknown = undefined;
  let time = 1_000_000;
  let ids = 0;
  const saves: HashiTransferRecords[] = [];
  const pair = { address: WALLET.soraAddress };
  const env: HashiEnvironment = {
    isResetting: () => false,
    captureSigningGuard: () => () => {},
    isEnabled: () => true,
    isMainnet: () => true,
    sora: async () => ({ api: parts.api, rpc: parts.rpc }),
    ethereum: () => parts.provider,
    soraSigner: () => pair,
    ethereumKey: () => KEY,
    broadcastEthereum: vi.fn(async (serialized: string) => {
      if (parts.chain.refuseBroadcast) throw new Error('insufficient funds');
      parts.chain.broadcasts.push(Transaction.from(serialized));

      return 'sent' as const;
    }),
    load: async () => stored,
    save: async (records) => {
      saves.push(JSON.parse(JSON.stringify(records)));
      stored = JSON.parse(JSON.stringify(records));
    },
    now: () => time,
    newId: () => `hashi-test-${String(++ids).padStart(4, '0')}`,
    wait: async (ms) => {
      time += ms;
    },
    ...envOverrides,
  };

  return {
    ...parts,
    env,
    pair,
    saves,
    service: new HashiBridgeService(env),
    advance: (ms: number) => {
      time += ms;
    },
    stored: () => stored as HashiTransferRecords,
    setStored: (value: unknown) => {
      stored = value;
    },
  };
}

const outgoing = { ...reviewed, direction: 'sora-to-ethereum' as const, assetId: HASHI_XOR_ASSET_ID, amount: '5' };

describe('HASHI assets and quotes', () => {
  it('lists the SORA assets the wallet holds, by symbol, without unsupported ones', async () => {
    const { service } = createService();
    const result = await service.listAssets(WALLET, 'sora-to-ethereum');

    expect(result.errors).toBeUndefined();
    expect(result.assets.map(({ symbol, balance }) => [symbol, balance])).toEqual([
      ['DAI', String(10n * E18)],
      ['PSWAP', String(50n * E18)],
      ['XOR', String(100n * E18)],
    ]);
  });

  it('lists the Ethereum tokens the wallet holds, resolving the ERC-20 of assets made on SORA', async () => {
    for (const multicall of [true, false]) {
      const { service } = createService({ multicall });
      const result = await service.listAssets(WALLET, 'ethereum-to-sora');

      expect(result.assets.map(({ symbol, tokenAddress, balance }) => [symbol, tokenAddress, balance])).toEqual([
        ['DAI', DAI_TOKEN, String(20n * E18)],
        ['PSWAP', PSWAP_TOKEN, String(3n * E18)],
      ]);
    }
  });

  it('quotes SORA → Ethereum with the SORA fee and the claim fee', async () => {
    const { service } = createService();
    const quote = await service.quote(WALLET, outgoing);

    expect(quote).toMatchObject({
      ok: true,
      errors: [],
      soraAmount: String(5n * E18),
      ethereumAmount: String(5n * E18),
      soraFee: String(7n * 10n ** 17n),
      // receiveBySidechainAssetId at 184,000 gas and 20 gwei.
      ethereumFee: String(184_000n * 20n * GWEI),
    });
    expect(quote.asset).toMatchObject({ symbol: 'XOR', kind: 'Thischain' });
  });

  it('refuses a SORA → Ethereum quote the wallet or the bridge cannot pay', async () => {
    expect((await createService({ ethBalance: 1000n }).service.quote(WALLET, outgoing)).errors).toEqual(['hashi_insufficient_eth_fee']);
    expect((await createService().service.quote(WALLET, { ...outgoing, amount: '99.5' })).errors).toEqual(['hashi_insufficient_xor_fee']);
    expect((await createService().service.quote(WALLET, { ...outgoing, amount: '200' })).errors).toEqual([
      'hashi_insufficient_balance',
      'hashi_insufficient_xor_fee',
    ]);
    expect((await createService().service.quote(WALLET, { ...outgoing, amount: 'x' })).errors).toEqual(['hashi_amount_invalid']);
    expect((await createService({ bridgeHeld: {} }).service.quote(WALLET, { ...outgoing, assetId: DAI, amount: '1' })).errors).toEqual([
      'hashi_insufficient_bridge_liquidity',
    ]);
    expect((await createService({ locked: 0n }).service.quote(WALLET, { ...outgoing, assetId: DAI, amount: '1' })).errors).toEqual([
      'hashi_insufficient_bridge_liquidity',
    ]);
  });

  it('stops when SORA names another bridge contract, or the asset is not registered', async () => {
    expect((await createService({ bridgeContract: '0x' + '99'.repeat(20) }).service.quote(WALLET, outgoing)).errors).toEqual([
      'hashi_contract_mismatch',
    ]);
    expect((await createService().service.quote(WALLET, { ...outgoing, assetId: '0x02000a0000000000000000000000000000000000000000000000000000000000' })).errors).toEqual([
      'hashi_asset_not_registered',
    ]);
  });

  it('is off when the policy or the network says so', async () => {
    expect((await createService({}, { isEnabled: () => false }).service.quote(WALLET, outgoing)).errors).toEqual(['hashi_disabled']);
    expect((await createService({}, { isMainnet: () => false }).service.listAssets(WALLET, 'sora-to-ethereum')).errors).toEqual(['hashi_mainnet_only']);
    expect(
      (await createService({}, { sora: async () => { throw new Error('closed'); } }).service.quote(WALLET, outgoing)).errors
    ).toEqual(['hashi_sora_unavailable']);
    expect(
      (await createService({}, { ethereum: () => { throw new HashiError('hashi_ethereum_unavailable'); } }).service.quote(WALLET, outgoing)).errors
    ).toEqual(['hashi_ethereum_unavailable']);
  });

  it('quotes Ethereum → SORA with the approval and the deposit', async () => {
    const { service } = createService();
    const quote = await service.quote(WALLET, { direction: 'ethereum-to-sora', assetId: DAI, amount: '2' });

    // approve: 200,000 estimated + 20% = 240,000; the deposit falls back to 53,000 until its approval is mined.
    expect(quote).toMatchObject({ ok: true, approvals: 1, ethereumFee: String((240_000n + 53_000n) * 20n * GWEI) });

    const withReset = await createService({ allowance: 1n }).service.quote(WALLET, { direction: 'ethereum-to-sora', assetId: DAI, amount: '2' });
    expect(withReset.approvals).toBe(2);

    const thischain = await createService({ locked: 0n }).service.quote(WALLET, { direction: 'ethereum-to-sora', assetId: PSWAP, amount: '1' });
    expect(thischain.errors).toEqual(['hashi_insufficient_bridge_liquidity']);
  });
});

describe('HASHI SORA → Ethereum', () => {
  it('resumes a slow finalized block scan and never skips a block returned for another height', async () => {
    const h = createService({ sendResult: 'unknown' });
    const request = { ...outgoing, approvedSoraFee: String(E18), approvedEthereumFee: String(E18) };
    await h.service.send(WALLET, request);
    h.chain.finalized = 200;
    const read = h.api.rpc.chain.getBlock.getMockImplementation()!;
    h.api.rpc.chain.getBlock.mockImplementationOnce(async hash => {
      h.advance(21_000);
      return read(hash);
    });
    expect((await h.service.list(WALLET)).records[0].soraScannedThrough).toBe(100);
    h.api.rpc.chain.getBlock.mockImplementationOnce(() => read({ number: 102 }));
    const mismatched = await h.service.list(WALLET);
    expect(mismatched.refreshIncomplete).toBe(true);
    expect(mismatched.records[0].soraScannedThrough).toBe(100);
    expect((await h.service.list(WALLET)).records[0].error).toBe('hashi_sora_not_included');
    expect(h.api.rpc.chain.getBlockHash).toHaveBeenLastCalledWith(164);
  });

  it('refuses a broadcast if storage acknowledged a missing reservation', async () => {
    const h = createService({ allowance: 2n * E18 }, { save: async () => {} });
    const result = await h.service.send(WALLET, { ...reviewed, direction: 'ethereum-to-sora', assetId: DAI,
      amount: '2', approvedEthereumFee: String(E18) });
    expect(result.errors).toEqual(['hashi_storage_unavailable']);
    expect(h.chain.broadcasts).toHaveLength(0);
  });

  it('keeps a sent transfer unresolved if final storage fails and recovers the signed hash', async () => {
    const h = createService();
    const save = h.env.save;
    h.env.save = async records => {
      if (Object.values(records).some(record => record.status === 'awaiting-approvals')) throw new Error('storage error');
      await save(records);
    };
    const request = { ...outgoing, approvedSoraFee: String(E18), approvedEthereumFee: String(E18) };
    expect((await h.service.send(WALLET, request)).errors).toEqual(['hashi_broadcast_dropped']);
    expect((await h.service.list(WALLET, false)).records[0]).toMatchObject({ status: 'sora-pending', soraTxHash: '0x' + 'cd'.repeat(32) });
    expect((await h.service.send(WALLET, request)).errors).toEqual(['hashi_previous_transfer_unresolved']);
    expect(h.chain.signed).toHaveLength(1);
  });

  it('rejects simultaneous submissions even when the first reaches finality before the second runs', async () => {
    const { service, chain } = createService();
    const request = { ...outgoing, approvedSoraFee: String(E18), approvedEthereumFee: String(E18) };
    const [first, second] = await Promise.all([service.send(WALLET, request), service.send(WALLET, request)]);
    expect(first.record?.status).toBe('awaiting-approvals');
    expect(second.errors).toEqual(['hashi_previous_transfer_unresolved']);
    expect(chain.signed).toHaveLength(1);
  });

  it('only trusts finalized request statuses and leaves the queue usable after a stalled RPC', async () => {
    vi.useFakeTimers();
    try {
      const { service, api, chain } = createService();
      const request = { ...outgoing, approvedSoraFee: String(E18), approvedEthereumFee: String(E18) };
      await service.send(WALLET, request);
      api.query.ethBridge.requestStatuses.mockResolvedValue({ toJSON: () => 'Failed' });
      chain.requestStatus = 'Pending';
      expect((await service.list(WALLET)).records[0].status).toBe('awaiting-approvals');
      let resume!: (value: { number: number }) => void;
      api.rpc.chain.getFinalizedHead.mockReturnValueOnce(new Promise(resolve => { resume = resolve; }));
      const list = service.list(WALLET);
      await vi.advanceTimersByTimeAsync(35_001);
      expect((await list).refreshIncomplete).toBe(true);
      chain.requestStatus = 'ApprovalsReady';
      expect((await service.list(WALLET)).records[0].status).toBe('ready-to-claim');
      chain.requestStatus = 'Failed';
      resume({ number: 110 });
      await vi.advanceTimersByTimeAsync(1);
      expect((await service.list(WALLET, false)).records[0].status).toBe('ready-to-claim');
    } finally {
      vi.useRealTimers();
    }
  });

  it('signs the SORA transfer, records it before sending, and follows it to the claim', async () => {
    const harness = createService();
    const { service, chain, saves, pair } = harness;
    const quote = await service.quote(WALLET, outgoing);
    const sent = await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });

    expect(sent.ok).toBe(true);
    expect(chain.signed).toEqual([[HASHI_XOR_ASSET_ID, WALLET.ethereumAddress, 5n * E18, 0, pair, { nonce: { toString: expect.any(Function) } }]]);
    // The record exists before the extrinsic leaves the wallet.
    expect(Object.values(saves[0])[0]).toMatchObject({ status: 'sora-pending', soraTxHash: '0x' + 'cd'.repeat(32), soraNonce: 7, soraSignedAtBlock: 100 });
    expect(sent.record).toMatchObject({ status: 'awaiting-approvals', requestHash: REQUEST, soraBlockHash: '0x' + 'bb'.repeat(32) });

    // Peers still signing.
    chain.requestStatus = 'Pending';
    expect((await service.list(WALLET)).records[0].status).toBe('awaiting-approvals');

    chain.requestStatus = { approvalsReady: null };
    const [ready] = (await service.list(WALLET)).records;
    expect(ready.status).toBe('ready-to-claim');

    const claimQuote = await service.continueQuote(WALLET, ready.id);
    expect(claimQuote).toMatchObject({ ok: true, ethereumFee: String(240_000n * 20n * GWEI) });

    const claimed = await service.continue(WALLET, { id: ready.id, approvedEthereumFee: claimQuote.ethereumFee! });
    expect(claimed).toMatchObject({ ok: true, record: { status: 'claim-pending', ethNonce: 5 } });

    const [transaction] = chain.broadcasts;
    expect(transaction.from).toBe(SIGNER.address);
    expect(transaction.chainId).toBe(1n);
    expect(transaction.to).toBe(HASHI_BRIDGE_CONTRACT);
    expect(transaction.gasLimit).toBe(240_000n);
    expect(transaction.maxFeePerGas).toBe(20n * GWEI);
    expect(claimed.record!.ethTxHash).toBe(transaction.hash);

    const decoded = hashiBridgeInterface.decodeFunctionData('receiveBySidechainAssetId', transaction.data);
    expect(decoded.map(String)).toEqual([
      HASHI_XOR_ASSET_ID,
      String(5n * E18),
      SIGNER.address,
      getAddress('0xe45e2455e619ebe573e1df577e9bfbe7a01cfe3d'),
      REQUEST,
      '27,28',
      `${'0x' + '01'.repeat(32)},${'0x' + '03'.repeat(32)}`,
      `${'0x' + '02'.repeat(32)},${'0x' + '04'.repeat(32)}`,
    ]);

    chain.receipts.set(transaction.hash!, '0x1');
    expect((await service.list(WALLET)).records[0].status).toBe('complete');
  });

  it('claims VAL through its master contract', async () => {
    const harness = createService({
      soraBalances: { [HASHI_XOR_ASSET_ID]: 100n * E18, [HASHI_VAL_ASSET_ID]: 9n * E18 },
      approved: approval(5n * E18, { currency_id: { TokenAddress: VAL_TOKEN } }),
      requestStatus: { approvalsReady: null },
    });
    const { service, chain } = harness;
    const request = { ...reviewed, direction: 'sora-to-ethereum' as const, assetId: HASHI_VAL_ASSET_ID, amount: '5' };
    const quote = await service.quote(WALLET, request);
    await service.send(WALLET, { ...request, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    const [ready] = (await service.list(WALLET)).records;

    await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(10n ** 18n) });
    expect(chain.broadcasts[0].to).toBe(HASHI_VAL_MASTER_CONTRACT);
    expect(hashiMasterInterface.parseTransaction({ data: chain.broadcasts[0].data })!.name).toBe('mintTokensByPeers');
  });

  it('refuses a higher SORA fee than the confirmation showed, and a second send while one is in doubt', async () => {
    const { service, chain } = createService();
    const quote = await service.quote(WALLET, outgoing);

    expect(await service.send(WALLET, { ...outgoing, approvedSoraFee: '1', approvedEthereumFee: quote.ethereumFee! })).toEqual({
      ok: false,
      errors: ['hashi_fee_changed'],
    });

    chain.sendResult = 'unknown';
    const unknown = await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    expect(unknown).toMatchObject({ ok: true, record: { status: 'sora-pending' } });

    expect(await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! })).toEqual({
      ok: false,
      errors: ['hashi_previous_transfer_unresolved'],
    });
    expect(chain.signed).toHaveLength(1);
  });

  it('marks a transfer SORA refused at dispatch as failed', async () => {
    const { service } = createService({ sendResult: 'dispatch-failed' });
    const quote = await service.quote(WALLET, outgoing);
    const sent = await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });

    expect(sent).toMatchObject({ ok: false, errors: ['hashi_sora_rejected'], record: { status: 'failed' } });
  });

  it('finds a SORA transfer whose confirmation was lost, or gives up after its era', async () => {
    const found = createService({ sendResult: 'unknown' });
    const quote = await found.service.quote(WALLET, outgoing);
    await found.service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });

    found.chain.best = 103;
    found.chain.finalized = 103;
    found.chain.blocks.set(102, {
      hash: '0x' + 'ee'.repeat(32),
      extrinsics: ['0x' + '00'.repeat(32), '0x' + 'cd'.repeat(32)],
      events: [
        { phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => 1 } }, event: { section: 'ethBridge', method: 'RequestRegistered', data: [{ toHex: () => REQUEST }] } },
        { phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => 1 } }, event: { section: 'system', method: 'ExtrinsicSuccess', data: [] } },
      ],
    });
    expect((await found.service.list(WALLET)).records[0]).toMatchObject({ status: 'awaiting-approvals', requestHash: REQUEST, soraBlockHash: '0x' + 'ee'.repeat(32) });

    const lost = createService({ sendResult: 'unknown' });
    await lost.service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    lost.chain.best = 150;
    expect((await lost.service.list(WALLET)).records[0].status).toBe('sora-pending');
    lost.chain.best = 181;
    expect((await lost.service.list(WALLET)).records[0].status).toBe('sora-pending');
    lost.chain.finalized = 181;
    lost.chain.finalizedNonce = 8;
    expect((await lost.service.list(WALLET)).records[0].status).toBe('sora-pending');
    lost.chain.finalizedNonce = 7;
    expect((await lost.service.list(WALLET)).records[0]).toMatchObject({ status: 'failed', error: 'hashi_sora_not_included' });
  });

  it('never sends a claim the node says would revert, or one claimed already', async () => {
    const harness = createService({ requestStatus: { approvalsReady: null } });
    const { service, chain } = harness;
    const quote = await service.quote(WALLET, outgoing);
    await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    const [ready] = (await service.list(WALLET)).records;

    chain.estimateFails = true;
    expect(await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(E18) })).toMatchObject({
      ok: false,
      errors: ['hashi_claim_would_fail'],
    });
    expect(chain.broadcasts).toHaveLength(0);

    chain.estimateFails = false;
    expect(await service.continue(WALLET, { id: ready.id, approvedEthereumFee: '1' })).toMatchObject({ ok: false, errors: ['hashi_fee_changed'] });

    chain.used.add(REQUEST);
    expect((await service.list(WALLET)).records[0].status).toBe('complete');
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('refuses approvals for another recipient or amount', async () => {
    for (const approved of [approval(5n * E18, { to: '0x' + '12'.repeat(20) }), approval(4n * E18)]) {
      const { service, chain } = createService({ requestStatus: { approvalsReady: null }, approved });
      const quote = await service.quote(WALLET, outgoing);
      await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
      const [ready] = (await service.list(WALLET)).records;

      expect(await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(E18) })).toMatchObject({ ok: false, errors: ['hashi_request_mismatch'] });
      expect(chain.broadcasts).toHaveLength(0);
    }
  });

  it('lets the user claim again after a finalized revert or a refused broadcast, while an unconfirmed claim stays pending', async () => {
    const harness = createService({ requestStatus: { approvalsReady: null } });
    const { service, chain } = harness;
    const quote = await service.quote(WALLET, outgoing);
    await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    const [ready] = (await service.list(WALLET)).records;

    chain.refuseBroadcast = true;
    expect(await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(E18) })).toMatchObject({
      ok: false,
      errors: ['hashi_broadcast_refused'],
      record: { status: 'ready-to-claim' },
    });

    chain.refuseBroadcast = false;
    const first = await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(E18) });
    chain.receipts.set(first.record!.ethTxHash!, '0x0');
    // The reverted claim was mined: it used nonce 5.
    chain.latestNonce = 6;
    expect((await service.list(WALLET)).records[0]).toMatchObject({ status: 'ready-to-claim', error: 'hashi_claim_reverted' });

    const second = await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(E18) });
    expect(second.record).toMatchObject({ status: 'claim-pending', ethNonce: 6 });
    expect(second.record!.ethTxHash).not.toBe(first.record!.ethTxHash);
    // Missing receipts and a consumed nonce do not establish which transaction was mined.
    expect((await service.list(WALLET)).records[0].status).toBe('claim-pending');
    harness.advance(16 * 60 * 1000);
    chain.latestNonce = 7;
    expect((await service.list(WALLET)).records[0]).toMatchObject({ status: 'claim-pending', ethTxHash: second.record!.ethTxHash });
  });

  it('asks to unlock the account when the Ethereum key waits for a password', async () => {
    const { service } = createService(
      { requestStatus: { approvalsReady: null } },
      {
        ethereumKey: () => {
          throw new Error('previous_password_required');
        },
      }
    );
    const quote = await service.quote(WALLET, outgoing);
    await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    const [ready] = (await service.list(WALLET)).records;

    expect(await service.continue(WALLET, { id: ready.id, approvedEthereumFee: String(E18) })).toMatchObject({
      ok: false,
      errors: ['hashi_account_not_signable'],
      accountAccess: 'previous_password_required',
    });
  });

  it('marks a request SORA failed', async () => {
    const { service, chain } = createService();
    const quote = await service.quote(WALLET, outgoing);
    await service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });

    chain.requestStatus = { failed: {} };
    expect((await service.list(WALLET)).records[0]).toMatchObject({ status: 'failed', error: 'hashi_sora_rejected' });
  });
});

describe('HASHI Ethereum → SORA', () => {
  const incoming = { ...reviewed, direction: 'ethereum-to-sora' as const, assetId: DAI, amount: '2' };

  it('approves exactly the amount, deposits once it is mined, and follows SORA to completion', async () => {
    const harness = createService();
    const { service, chain } = harness;
    const quote = await service.quote(WALLET, incoming);

    // The mined approval unlocks a deposit estimate that fits the reviewed fallback.
    const send = harness.provider.send.getMockImplementation()!;
    harness.provider.send.mockImplementation(async (method, params) =>
      method === 'eth_estimateGas' && chain.allowance ? '0x9c40' : send(method, params)
    );
    harness.env.broadcastEthereum = vi.fn(async (serialized: string) => {
      const transaction = Transaction.from(serialized);
      chain.broadcasts.push(transaction);
      if (transaction.to === '0x6B175474E89094C44Da98b954EedeAC495271d0F') {
        chain.receipts.set(transaction.hash!, '0x1');
        chain.allowance = 2n * E18;
      }

      return 'sent' as const;
    });

    const sent = await service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! });
    expect(sent).toMatchObject({ ok: true, record: { status: 'deposit-pending' } });

    const [approve, deposit] = chain.broadcasts;
    expect(erc20Interface.decodeFunctionData('approve', approve.data).map(String)).toEqual([HASHI_BRIDGE_CONTRACT, String(2n * E18)]);
    expect(deposit.to).toBe(HASHI_BRIDGE_CONTRACT);
    expect(hashiBridgeInterface.decodeFunctionData('sendERC20ToSidechain', deposit.data).map(String)).toEqual([
      WALLET.soraAccountId,
      String(2n * E18),
      '0x6B175474E89094C44Da98b954EedeAC495271d0F',
    ]);
    expect(sent.record).toMatchObject({ ethTxHash: deposit.hash, requestHash: deposit.hash, approveTxHashes: [approve.hash] });

    chain.receipts.set(deposit.hash!, '0x1');
    expect((await service.list(WALLET)).records[0].status).toBe('awaiting-sora');

    chain.imported = finalizedDeposit(deposit.hash!);
    expect((await service.list(WALLET)).records[0].status).toBe('awaiting-sora');
    chain.importStatus = 'Done';
    expect((await service.list(WALLET)).records[0].status).toBe('complete');
  });

  it('can read finality for a saved deposit while release policy forbids every new transaction', async () => {
    const h = createService({ allowance: 2n * E18 });
    const request = { ...incoming, approvedEthereumFee: String(E18) };
    const sent = await h.service.send(WALLET, request);
    const hash = sent.record!.ethTxHash!;
    h.chain.imported = finalizedDeposit(hash);
    h.chain.importStatus = 'Done';
    const paused = new HashiBridgeService({ ...h.env, isEnabled: () => false });
    const otherNetwork = new HashiBridgeService({ ...h.env, isEnabled: () => false, isMainnet: () => false });
    expect((await otherNetwork.list(WALLET, 'manual')).records[0].status).toBe('deposit-pending');
    expect((await paused.list(WALLET, false)).records[0].status).toBe('deposit-pending');
    expect((await paused.list(WALLET)).records[0].status).toBe('deposit-pending');
    expect((await paused.list(WALLET, 'manual')).records[0]).toMatchObject({ status: 'complete', ethTxHash: hash });
    expect((await paused.send(WALLET, request)).errors).toEqual(['hashi_disabled']);
    expect((await paused.continue(WALLET, { id: sent.record!.id, approvedEthereumFee: String(E18) })).errors).toEqual(['hashi_disabled']);
    expect(h.chain.broadcasts).toHaveLength(1);
  });

  it.each(['missing', 'offline', 'stall'])('recovers a finalized credit after restart when Ethereum is %s', async mode => {
    vi.useFakeTimers();
    try {
      const h = createService({ allowance: 2n * E18 });
      const sent = await h.service.send(WALLET, { ...incoming, approvedEthereumFee: String(E18) });
      const hash = sent.record!.ethTxHash!;
      h.chain.imported = finalizedDeposit(hash);
      h.chain.importStatus = 'Done';
      if (mode === 'offline') h.env.ethereum = () => { throw new Error('unavailable'); };
      if (mode === 'stall') h.provider.send.mockImplementationOnce(() => new Promise(() => {}));
      const restarted = new HashiBridgeService(h.env);
      const pending = restarted.list(WALLET);
      await vi.advanceTimersByTimeAsync(12_000);
      expect((await pending).records[0]).toMatchObject({ status: 'complete', ethTxHash: hash });
      expect(h.api.at).toHaveBeenCalledWith({ number: h.chain.finalized });
      expect(h.rpc.mock.calls.some(([method]) => method === 'ethBridge_getRequests')).toBe(false);
      expect((await new HashiBridgeService(h.env).list(WALLET, false)).records[0].status).toBe('complete');
      expect(h.chain.broadcasts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the reservation on incomplete or mismatched finalized data and never signs a second deposit', async () => {
    const h = createService({ allowance: 2n * E18 });
    const request = { ...incoming, approvedEthereumFee: String(E18) };
    const sent = await h.service.send(WALLET, request);
    const deposit = finalizedDeposit(sent.record!.ethTxHash!);
    h.chain.importStatus = 'Done';
    for (const changes of [
      { txHash: REQUEST }, { from: DAI_TOKEN }, { to: DAI }, { assetId: PSWAP }, { networkId: 1 },
      { amount: deposit.amount + 1n }, { amount: deposit.amount - 1n },
    ]) {
      h.chain.imported = { ...deposit, ...changes };
      expect((await h.service.list(WALLET)).records[0]).toEqual(sent.record);
    }
    h.chain.imported = deposit;
    h.chain.mapped = PSWAP;
    expect((await h.service.list(WALLET)).records[0]).toEqual(sent.record);
    h.chain.mapped = REQUEST;
    h.chain.loadStatus = 'Pending';
    expect((await h.service.list(WALLET)).records[0]).toEqual(sent.record);
    h.chain.loadStatus = 'Done';
    h.chain.importStatus = 'Failed';
    expect((await h.service.list(WALLET)).records[0]).toEqual(sent.record);
    expect((await h.service.send(WALLET, request)).errors).toEqual(['hashi_previous_transfer_unresolved']);
    expect(h.chain.broadcasts).toHaveLength(1);
  });

  it('ignores an unfinalized completion or failure and verifies the stored recipient before settling', async () => {
    const h = createService({ allowance: 2n * E18 });
    const sent = await h.service.send(WALLET, { ...incoming, approvedEthereumFee: String(E18) });
    const hash = sent.record!.ethTxHash!;
    h.chain.receipts.set(hash, '0x1');
    expect((await h.service.list(WALLET)).records[0].status).toBe('awaiting-sora');
    h.chain.imported = finalizedDeposit(hash);
    for (const status of ['Done', 'Failed']) {
      h.rpc.mockResolvedValueOnce({ Ok: [[{ Incoming: [{ Transfer: {
        to: WALLET.soraAddress, asset_id: DAI, amount: String(2n * E18), tx_hash: hash,
      } }, REQUEST] }, status]] });
      expect((await h.service.list(WALLET)).records[0].status).toBe('awaiting-sora');
    }
    h.chain.importStatus = 'Failed';
    h.chain.imported.to = PSWAP;
    expect((await h.service.list(WALLET)).records[0].status).toBe('awaiting-sora');
    h.chain.imported.to = WALLET.soraAccountId;
    expect((await h.service.list(WALLET)).records[0]).toMatchObject({ status: 'failed', error: 'hashi_sora_rejected' });
  });

  it.each([{ soraAddress: 'other' }, { ethereumAddress: DAI_TOKEN }, { ethereumAddress: '' }])(
    'refuses a review that did not authorize both selected accounts %o', async changed => {
      const h = createService();
      const result = await h.service.send(WALLET, { ...incoming, ...changed, approvedEthereumFee: String(E18) });
      expect(result.errors).toEqual(['hashi_wallet_changed']);
      expect(h.chain.broadcasts).toHaveLength(0);
      expect(h.saves).toHaveLength(0);
    }
  );

  it('waits for a slow approval and deposits when the user continues', async () => {
    const harness = createService();
    const { service, chain } = harness;
    const quote = await service.quote(WALLET, incoming);
    const sent = await service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! });

    expect(sent).toMatchObject({ ok: true, record: { status: 'approve-pending' } });
    expect(chain.broadcasts).toHaveLength(1);

    chain.receipts.set(chain.broadcasts[0].hash!, '0x1');
    chain.allowance = 2n * E18;
    const [ready] = (await service.list(WALLET)).records;
    expect(ready.status).toBe('ready-to-deposit');

    const next = await service.continueQuote(WALLET, ready.id);
    const deposited = await service.continue(WALLET, { id: ready.id, approvedEthereumFee: next.ethereumFee! });
    expect(deposited).toMatchObject({ ok: true, record: { status: 'deposit-pending' } });
    expect(chain.broadcasts).toHaveLength(2);
  });

  async function resumeAfterReset() {
    const h = createService({ allowance: E18 });
    const quote = await h.service.quote(WALLET, incoming);
    expect(quote.approvals).toBe(2);
    const sent = await h.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! });
    expect(sent.record!.status).toBe('approve-pending');
    expect(erc20Interface.decodeFunctionData('approve', h.chain.broadcasts[0].data)[1]).toBe(0n);
    h.chain.receipts.set(h.chain.broadcasts[0].hash!, '0x1');
    h.chain.allowance = 0n;
    h.chain.latestNonce++;
    const service = new HashiBridgeService(h.env);
    const [ready] = (await service.list(WALLET)).records;
    expect(ready.status).toBe('ready-to-deposit');
    const next = await service.continueQuote(WALLET, ready.id);
    expect(next).toMatchObject({ ok: true, approvalAmount: String(2n * E18) });
    const request = { id: ready.id, approvedEthereumFee: next.ethereumFee!, approvalAmount: next.approvalAmount };

    return { ...h, service, ready, request };
  }

  it.each([
    ['Ethereum amount', { ethereumAmount: '1' }],
    ['SORA amount', { soraAmount: '1' }],
    ['asset', { assetId: PSWAP }],
    ['token', { tokenAddress: PSWAP_TOKEN }],
    ['nonce', { ethNonce: 90210 }],
    ['fee cap', { approvedEthereumFee: '0' }],
    ['request hash', { requestHash: REQUEST }],
  ] as const)('stops before deposit broadcast if storage changes the %s', async (_, change) => {
    const h = createService({ allowance: 2n * E18 });
    const save = h.env.save;
    h.env.save = async records => {
      Object.assign(Object.values(records)[0], change);
      await save(records);
    };
    const result = await h.service.send(WALLET, { ...incoming, approvedEthereumFee: String(E18) });
    expect(result.errors).toEqual(['hashi_storage_unavailable']);
    expect(h.chain.broadcasts).toHaveLength(0);
  });

  it('requires the saved reset hash to match before submitting the next approval', async () => {
    const h = await resumeAfterReset();
    const save = h.env.save;
    h.env.save = async records => {
      records[h.ready.id].approveTxHashes![0] = REQUEST;
      await save(records);
    };
    const result = await h.service.continue(WALLET, h.request);
    expect(result.errors).toEqual(['hashi_storage_unavailable']);
    expect(h.chain.broadcasts).toHaveLength(1);
  });

  it('stores a canonical fee for initial and resumed approvals', async () => {
    const h = createService();
    const first = await h.service.send(WALLET, { ...incoming, approvedEthereumFee: '000' + E18 });
    expect(first).toMatchObject({ ok: true, record: { approvedEthereumFee: String(E18) } });
    expect(h.chain.broadcasts).toHaveLength(1);

    const resumed = await resumeAfterReset();
    const request = { ...resumed.request, approvedEthereumFee: '00' + resumed.request.approvedEthereumFee };
    const next = await resumed.service.continue(WALLET, request);
    expect(next).toMatchObject({ ok: true, record: { approvedEthereumFee: resumed.request.approvedEthereumFee } });
    expect(resumed.chain.broadcasts).toHaveLength(2);
  });

  it('resumes a slow reset with the exact grant, then reviews the deposit separately', async () => {
    const { service, chain, request } = await resumeAfterReset();
    const approved = await service.continue(WALLET, request);
    expect(approved.record?.status).toBe('approve-pending');
    expect(chain.broadcasts).toHaveLength(2);
    const grant = chain.broadcasts[1];
    expect(grant.to?.toLowerCase()).toBe(DAI_TOKEN);
    const args = erc20Interface.decodeFunctionData('approve', grant.data);
    expect(args[0].toLowerCase()).toBe(HASHI_BRIDGE_CONTRACT.toLowerCase());
    expect(args[1]).toBe(2n * E18);
    expect(approved.record?.approveTxHashes).toEqual(chain.broadcasts.map(tx => tx.hash));
    expect((await service.continue(WALLET, request)).ok).toBe(false);
    expect(chain.broadcasts).toHaveLength(2);
    chain.allowance = 2n * E18;
    chain.latestNonce++;
    chain.receipts.set(grant.hash!, '0x1');
    await service.list(WALLET);
    const deposit = await service.continueQuote(WALLET, request.id);
    expect(deposit.approvalAmount).toBeUndefined();
    expect((await service.continue(WALLET, request)).errors).toEqual(['hashi_approval_changed']);
    expect(chain.broadcasts).toHaveLength(2);
    const sent = await service.continue(WALLET, { id: request.id, approvedEthereumFee: deposit.ethereumFee! });
    expect(sent.record?.status).toBe('deposit-pending');
    expect(chain.broadcasts).toHaveLength(3);
    expect(chain.broadcasts[2].to?.toLowerCase()).toBe(HASHI_BRIDGE_CONTRACT.toLowerCase());
  });

  it('never turns a deposit review into an approval or signs a changed amount or fee', async () => {
    const { service, chain, request, env } = await resumeAfterReset();
    const key = vi.spyOn(env, 'ethereumKey');
    for (const approvalAmount of [undefined, '0', String(3n * E18)]) {
      expect((await service.continue(WALLET, { ...request, approvalAmount })).errors).toEqual(['hashi_approval_changed']);
    }
    chain.maxFeePerGas *= 2n;
    expect((await service.continue(WALLET, request)).errors).toEqual(['hashi_fee_changed']);
    expect(key).not.toHaveBeenCalled();
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('checks the registered token, simulation and balance before resuming a grant', async () => {
    const { service, chain, request, ready, setStored } = await resumeAfterReset();
    chain.estimateFails = true;
    expect((await service.continue(WALLET, request)).errors).toEqual(['hashi_deposit_would_fail']);
    chain.estimateFails = false;
    chain.ethBalance = 0n;
    expect((await service.continue(WALLET, request)).errors).toEqual(['hashi_insufficient_eth_fee']);
    setStored({ [ready.id]: { ...ready, tokenAddress: PSWAP_TOKEN } });
    expect((await service.continue(WALLET, request)).errors).toEqual(['hashi_contract_mismatch']);
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('restores a refused grant without repeating the reset and stops if two grants were already mined', async () => {
    const { service, chain, request, ready } = await resumeAfterReset();
    chain.refuseBroadcast = true;
    expect((await service.continue(WALLET, request)).errors).toEqual(['hashi_broadcast_refused']);
    expect((await service.list(WALLET)).records[0]).toMatchObject({ status: 'ready-to-deposit', approveTxHashes: ready.approveTxHashes });
    chain.refuseBroadcast = false;
    expect((await service.continue(WALLET, request)).record!.status).toBe('approve-pending');
    chain.receipts.set(chain.broadcasts[1].hash!, '0x1');
    await service.list(WALLET);
    expect((await service.continueQuote(WALLET, request.id)).errors).toEqual(['hashi_deposit_would_fail']);
    expect(chain.broadcasts).toHaveLength(2);
  });

  it('keeps a deposit reserved when the finalized block does not include the reported transaction', async () => {
    const { service, chain, provider } = createService({ allowance: 2n * E18 });
    const sent = await service.send(WALLET, { ...incoming, approvedEthereumFee: String(E18) });
    chain.receipts.set(sent.record!.ethTxHash!, '0x0');
    const original = provider.send.getMockImplementation()!;
    provider.send.mockImplementation(async (method, params) =>
      method === 'eth_getBlockByNumber' ? { number: '0x64', hash: '0x' + 'bb'.repeat(32), transactions: [REQUEST] } : original(method, params)
    );
    expect((await service.list(WALLET)).records[0].status).toBe('deposit-pending');
    expect((await service.send(WALLET, { ...incoming, approvedEthereumFee: String(E18) })).errors).toEqual(['hashi_previous_transfer_unresolved']);
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('deposits ETH with its value and no approval', async () => {
    const harness = createService({
      ethBalance: 3n * E18,
    });
    // ETH is a Sidechain asset whose token is the zero address.
    (REGISTERED.Ok as unknown[]).push(['Sidechain', ['0x0200070000000000000000000000000000000000000000000000000000000000', 18], ['0x' + '00'.repeat(20), 18]]);
    SYMBOLS['0x0200070000000000000000000000000000000000000000000000000000000000'] = 'ETH';
    try {
      const request = { ...reviewed, direction: 'ethereum-to-sora' as const, assetId: '0x0200070000000000000000000000000000000000000000000000000000000000', amount: '1' };
      const quote = await harness.service.quote(WALLET, request);
      expect(quote).toMatchObject({ ok: true, approvals: 0 });

      const sent = await harness.service.send(WALLET, { ...request, approvedEthereumFee: quote.ethereumFee! });
      expect(sent.record!.status).toBe('deposit-pending');
      expect(harness.chain.broadcasts[0].value).toBe(E18);
      expect(hashiBridgeInterface.parseTransaction({ data: harness.chain.broadcasts[0].data })!.name).toBe('sendEthToSidechain');
    } finally {
      (REGISTERED.Ok as unknown[]).pop();
      delete SYMBOLS['0x0200070000000000000000000000000000000000000000000000000000000000'];
    }
  });

  it('checks the final approval plan before even accessing the signing key', async () => {
    const ethereumKey = vi.fn(() => KEY);
    const h = createService({}, { ethereumKey });
    const quote = await h.service.quote(WALLET, incoming);
    const price = await h.provider.getFeeData();
    h.provider.getFeeData.mockResolvedValueOnce(price).mockResolvedValueOnce({ ...price, maxFeePerGas: 100n * GWEI });

    expect(await h.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! }))
      .toMatchObject({ ok: false, errors: ['hashi_fee_changed'] });
    expect(ethereumKey).not.toHaveBeenCalled();
    expect(h.chain.broadcasts).toHaveLength(0);
  });

  it.each([0n, E18])('counts every approval against the reviewed maximum with allowance %s', async (allowance) => {
    const ethereumKey = vi.fn(() => KEY);
    const h = createService({ allowance }, { ethereumKey });
    const quote = await h.service.quote(WALLET, incoming);
    const approvals = allowance ? 2 : 1;
    const broadcast = h.env.broadcastEthereum;
    h.env.broadcastEthereum = async (serialized, hash) => {
      const result = await broadcast(serialized, hash);
      h.chain.receipts.set(hash, '0x1');
      h.chain.latestNonce++;
      h.chain.allowance = h.chain.broadcasts.length === approvals ? 2n * E18 : 0n;

      return result;
    };

    const first = await h.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! });
    expect(first).toMatchObject({ ok: false, errors: ['hashi_fee_changed'], record: { status: 'ready-to-deposit' } });
    expect(h.chain.broadcasts).toHaveLength(approvals);
    expect(ethereumKey).toHaveBeenCalledTimes(approvals);
    const spent = h.chain.broadcasts.reduce((sum, tx) => sum + tx.gasLimit * tx.maxFeePerGas!, 0n);
    expect(spent).toBeLessThan(BigInt(quote.ethereumFee!));

    const id = first.record!.id;
    const next = await h.service.continueQuote(WALLET, id);
    expect(spent + BigInt(next.ethereumFee!)).toBeGreaterThan(BigInt(quote.ethereumFee!));
    expect(await h.service.continue(WALLET, { id, approvedEthereumFee: next.ethereumFee! }))
      .toMatchObject({ ok: true, record: { status: 'deposit-pending', approvedEthereumFee: next.ethereumFee } });
    expect(h.chain.broadcasts).toHaveLength(approvals + 1);
  });

  it.each([0n, 2n * E18])('unblocks an unsent approval or deposit after a wallet switch with allowance %s', async (allowance) => {
    let valid = true;
    const harness = createService({ allowance }, {
      captureSigningGuard: () => () => { if (!valid) throw new HashiError('hashi_account_not_signable'); },
    });
    const save = harness.env.save;
    harness.env.save = async (records) => { await save(records); valid = false; };
    const quote = await harness.service.quote(WALLET, incoming);
    const request = { ...incoming, approvedEthereumFee: quote.ethereumFee! };
    expect((await harness.service.send(WALLET, request)).errors).toEqual(['hashi_account_not_signable']);
    expect(harness.env.broadcastEthereum).not.toHaveBeenCalled();
    harness.env.save = save;
    valid = true;
    harness.advance(86_400_000);
    const restarted = new HashiBridgeService(harness.env);
    expect((await restarted.list(WALLET)).records).toEqual([]);
    expect((await restarted.send(WALLET, request)).ok).toBe(true);
    expect(harness.env.broadcastEthereum).toHaveBeenCalledTimes(1);
  });

  it('restores the existing transfer when a claim is interrupted before broadcast', async () => {
    const h = createService({ requestStatus: { approvalsReady: null } });
    const quote = await h.service.quote(WALLET, outgoing);
    const request = { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! };
    const save = h.env.save;
    h.env.save = async (records) => { await save(records); h.env.isEnabled = () => false; };
    expect((await h.service.send(WALLET, request)).errors).toEqual(['hashi_disabled']);
    expect(h.stored()).toEqual({});
    h.env.isEnabled = () => true;
    h.env.save = save;
    await h.service.send(WALLET, request);
    const [ready] = (await h.service.list(WALLET)).records;
    expect(ready.status).toBe('ready-to-claim');
    const next = { id: ready.id, approvedEthereumFee: String(E18) };
    h.env.save = async (records) => { await save(records); h.env.isEnabled = () => false; };
    expect((await h.service.continue(WALLET, next)).errors).toEqual(['hashi_disabled']);
    expect(h.env.broadcastEthereum).not.toHaveBeenCalled();
    expect(h.stored()[ready.id]).toEqual(ready);
    h.env.isEnabled = () => true;
    h.env.save = save;
    expect((await h.service.continue(WALLET, next)).ok).toBe(true);
  });

  it('keeps historical deposits with a lost hash reserved across background restarts', async () => {
    const harness = createService({ allowance: 2n * E18 });
    const request = { ...incoming, approvedEthereumFee: String(E18) };
    const { record } = await harness.service.send(WALLET, request);
    harness.setStored({ [record!.id]: { ...record, status: 'ready-to-deposit', error: 'hashi_broadcast_dropped', ethTxHash: undefined, requestHash: undefined } });
    const restarted = new HashiBridgeService(harness.env);
    expect((await restarted.list(WALLET)).records[0].status).toBe('deposit-pending');
    expect((await restarted.continue(WALLET, { id: record!.id, approvedEthereumFee: String(E18) })).errors).toContain('hashi_transfer_not_actionable');
    expect((await restarted.send(WALLET, request)).errors).toContain('hashi_previous_transfer_unresolved');
    expect(harness.chain.broadcasts).toHaveLength(1);
  });

  it('keeps history available offline when the release policy disables the bridge', async () => {
    const harness = createService({ allowance: 2n * E18 });
    const { record } = await harness.service.send(WALLET, { ...incoming, approvedEthereumFee: String(E18) });
    harness.provider.send.mockClear();
    harness.rpc.mockClear();
    harness.env.isEnabled = () => false;
    expect((await harness.service.list(WALLET)).records[0]).toEqual(record);
    expect(harness.provider.send).not.toHaveBeenCalled();
    expect(harness.rpc).not.toHaveBeenCalled();
  });

  it('records a finalized revert and keeps an unconfirmed deposit reserved', async () => {
    const reverted = createService();
    reverted.env.broadcastEthereum = vi.fn(async (serialized: string) => {
      const transaction = Transaction.from(serialized);
      reverted.chain.receipts.set(transaction.hash!, '0x0');

      return 'sent' as const;
    });
    const quote = await reverted.service.quote(WALLET, incoming);
    expect(await reverted.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! })).toMatchObject({
      ok: false,
      errors: ['hashi_approval_reverted'],
      record: { status: 'failed' },
    });

    const dropped = createService({ allowance: 2n * E18 });
    const depositQuote = await dropped.service.quote(WALLET, incoming);
    const sent = await dropped.service.send(WALLET, { ...incoming, approvedEthereumFee: depositQuote.ethereumFee! });
    expect(sent.record!.status).toBe('deposit-pending');
    dropped.advance(16 * 60 * 1000);
    dropped.chain.latestNonce = 6;
    expect((await dropped.service.list(WALLET)).records[0]).toMatchObject({ status: 'deposit-pending', ethTxHash: sent.record!.ethTxHash });

    const failedOnChain = createService({ allowance: 2n * E18 });
    const sentAgain = await failedOnChain.service.send(WALLET, { ...incoming, approvedEthereumFee: depositQuote.ethereumFee! });
    failedOnChain.chain.receipts.set(sentAgain.record!.ethTxHash!, '0x0');
    expect((await failedOnChain.service.list(WALLET)).records[0]).toMatchObject({ status: 'failed', error: 'hashi_deposit_reverted' });
  });

  it('ends a transfer whose approval the node refused, so it never blocks the next one', async () => {
    const harness = createService({ refuseBroadcast: true });
    const quote = await harness.service.quote(WALLET, incoming);

    expect(await harness.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! })).toMatchObject({
      ok: false,
      errors: ['hashi_broadcast_refused'],
      record: { status: 'failed', error: 'hashi_broadcast_refused' },
    });

    harness.chain.refuseBroadcast = false;
    expect((await harness.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! })).record!.status).toBe('approve-pending');
  });

  it('refuses a deposit the node says would revert', async () => {
    const harness = createService({ allowance: 2n * E18 });
    const quote = await harness.service.quote(WALLET, incoming);

    harness.chain.estimateFails = true;
    expect(await harness.service.send(WALLET, { ...incoming, approvedEthereumFee: quote.ethereumFee! })).toMatchObject({
      ok: false,
      errors: ['hashi_deposit_would_fail'],
    });
    expect(harness.chain.broadcasts).toHaveLength(0);
  });
});

describe('HASHI records', () => {
  it('shows each wallet only its own transfers and keeps a bounded history', async () => {
    const harness = createService();
    const base: HashiTransferRecord = {
      id: 'hashi-old-0000',
      direction: 'sora-to-ethereum',
      status: 'complete',
      assetId: HASHI_XOR_ASSET_ID,
      symbol: 'XOR',
      soraAmount: '1',
      ethereumAmount: '1',
      soraPrecision: 18,
      ethereumPrecision: 18,
      soraAddress: WALLET.soraAddress,
      ethereumAddress: WALLET.ethereumAddress,
      createdAt: 1,
      updatedAt: 1,
    };
    const records: HashiTransferRecords = {};

    for (let index = 0; index < 60; index++) {
      const id = `hashi-old-${String(index).padStart(4, '0')}`;
      records[id] = { ...base, id, createdAt: 900_000 - index, updatedAt: 900_000 - index };
    }
    records['hashi-other-01'] = { ...base, id: 'hashi-other-01', soraAddress: 'cnOther', createdAt: 999_999, updatedAt: 999_999 };
    harness.setStored(records);

    expect((await harness.service.list(WALLET)).records.map(({ id }) => id)).not.toContain('hashi-other-01');

    const quote = await harness.service.quote(WALLET, outgoing);
    await harness.service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });

    const own = (await harness.service.list(WALLET, false)).records;
    expect(own).toHaveLength(50);
    expect(own[0].status).toBe('awaiting-approvals');
    expect(Object.keys(harness.stored())).toContain('hashi-other-01');
  });

  it('reads transferable SORA balances', () => {
    expect(soraTransferable({ free: '10', frozen: '3' })).toBe(7n);
    expect(soraTransferable({ free: '10', miscFrozen: '12', feeFrozen: '1' })).toBe(0n);
    expect(soraTransferable({ free: '10' })).toBe(10n);
  });

  it('refuses another wallet\'s transfer', async () => {
    const harness = createService({ requestStatus: { approvalsReady: null } });
    const quote = await harness.service.quote(WALLET, outgoing);
    const sent = await harness.service.send(WALLET, { ...outgoing, approvedSoraFee: quote.soraFee!, approvedEthereumFee: quote.ethereumFee! });
    const other = { ...WALLET, soraAddress: 'cnOther' };

    expect(await harness.service.continue(other, { id: sent.record!.id, approvedEthereumFee: '1' })).toMatchObject({ ok: false, errors: ['hashi_transfer_not_found'] });
    expect(await harness.service.continueQuote(other, sent.record!.id)).toMatchObject({ ok: false, errors: ['hashi_transfer_not_found'] });
  });
});
