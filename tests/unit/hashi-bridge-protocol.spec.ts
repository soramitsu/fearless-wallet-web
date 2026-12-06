import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Metadata, TypeRegistry } from '@polkadot/types';
import { expandMetadata } from '@polkadot/types/metadata';
import { decodeAddress } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import live from '../fixtures/hashi/live-20261125.json';
import type { HashiRegisteredAsset } from '@/hashi/types';
import {
  HASHI_BRIDGE_CONTRACT,
  HASHI_GAS_LIMITS,
  HASHI_VAL_ASSET_ID,
  HASHI_VAL_MASTER_CONTRACT,
  HASHI_XOR_ASSET_ID,
} from '@/hashi/constants';
import {
  formatUnits,
  hashiAmounts,
  inputPrecision,
  isOpenTransfer,
  isUnresolvedSend,
  parseApprovedTransfer,
  parseDecimalAmount,
  parseIncomingRequest,
  parseRegisteredAssets,
  parseRequestStatus,
  parseTransferRecords,
  readSoraEventsOutcome,
  readSoraExtrinsicOutcome,
  unsupportedAssetReason,
  unwrapRpcResult,
} from '@/hashi/protocol';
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
} from '@/hashi/ethereumCalls';

// Rows exactly as `ethBridge_getRegisteredAssets(0)` answered on SORA mainnet (spec 142).
const REGISTERED = {
  Ok: [
    ['Thischain', ['0x0200000000000000000000000000000000000000000000000000000000000000', 18], null],
    ['SidechainOwned', ['0x0200040000000000000000000000000000000000000000000000000000000000', 18], ['0xe88f8313e61a97cec1871ee37fbbe2a8bf3ed1e4', 18]],
    ['Thischain', ['0x0200050000000000000000000000000000000000000000000000000000000000', 18], null],
    ['Sidechain', ['0x0200070000000000000000000000000000000000000000000000000000000000', 18], ['0x0000000000000000000000000000000000000000', 18]],
    ['Sidechain', ['0x0200060000000000000000000000000000000000000000000000000000000000', 18], ['0x6b175474e89094c44da98b954eedeac495271d0f', 18]],
    ['Sidechain', ['0x009e114047177344617fd5ea6befbe757d91e85fdd696e63abd72646feec69d1', 18], ['0xaaaebe6fe48e54f431b0c390cfaf0b017d09d42d', 4]],
  ],
};

const assets = parseRegisteredAssets(REGISTERED);
const byId = (assetId: string): HashiRegisteredAsset => assets.find((asset) => asset.assetId === assetId)!;
const XOR = byId(HASHI_XOR_ASSET_ID);
const VAL = byId(HASHI_VAL_ASSET_ID);
const PSWAP = byId('0x0200050000000000000000000000000000000000000000000000000000000000');
const ETH = byId('0x0200070000000000000000000000000000000000000000000000000000000000');
const DAI = byId('0x0200060000000000000000000000000000000000000000000000000000000000');
const CEL = byId('0x009e114047177344617fd5ea6befbe757d91e85fdd696e63abd72646feec69d1');

const soraRuntime = (() => {
  const registry = new TypeRegistry();
  const metadata = new Metadata(registry, gunzipSync(readFileSync(resolve(__dirname, '../fixtures/metadata/sora-142.scale.gz'))));
  registry.setMetadata(metadata);

  return { registry, tx: expandMetadata(registry, metadata).tx };
})();

/** polkadot-js event objects as the API hands them out, rebuilt from the captured JSON. */
const toEvents = (events: { section: string; method: string; data: unknown[] }[], index: number) =>
  events.map(({ section, method, data }) => ({
    phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => index } },
    event: {
      section,
      method,
      data: data.map((value) => ({ toHex: () => String(value), toString: () => String(value) })),
    },
  }));

describe('HASHI registered assets', () => {
  it('reads every kind SORA registers', () => {
    expect(XOR).toEqual({ assetId: HASHI_XOR_ASSET_ID, kind: 'Thischain', soraPrecision: 18, tokenAddress: null, ethereumPrecision: 18 });
    expect(VAL).toMatchObject({ kind: 'SidechainOwned', tokenAddress: '0xe88f8313e61a97cec1871ee37fbbe2a8bf3ed1e4' });
    expect(ETH).toMatchObject({ kind: 'Sidechain', tokenAddress: '0x0000000000000000000000000000000000000000' });
    expect(CEL).toMatchObject({ kind: 'Sidechain', soraPrecision: 18, ethereumPrecision: 4 });
  });

  it('refuses answers it cannot read instead of guessing', () => {
    expect(() => parseRegisteredAssets({ Err: 'x' })).toThrow('hashi_rpc_rejected');
    expect(() => parseRegisteredAssets({ Ok: {} })).toThrow('hashi_invalid_registered_assets');
    expect(() => parseRegisteredAssets([['Other', [HASHI_XOR_ASSET_ID, 18], null]])).toThrow('hashi_invalid_registered_assets');
    // Only an asset made on SORA has no Ethereum token.
    expect(() => parseRegisteredAssets([['Sidechain', [HASHI_XOR_ASSET_ID, 18], null]])).toThrow('hashi_invalid_registered_assets');
    // The bridge never adds digits on Ethereum.
    expect(() => parseRegisteredAssets([['Sidechain', [HASHI_XOR_ASSET_ID, 6], ['0x6b175474e89094c44da98b954eedeac495271d0f', 18]]])).toThrow();
    expect(() => parseRegisteredAssets([REGISTERED.Ok[0], REGISTERED.Ok[0]])).toThrow('hashi_invalid_registered_assets');
    expect(() => parseRegisteredAssets([['Thischain', ['0x02', 18], null]])).toThrow('hashi_invalid_registered_assets');
    expect(() => parseRegisteredAssets([['Thischain', [HASHI_XOR_ASSET_ID, 99], null]])).toThrow('hashi_invalid_precision');
  });

  it('leaves out the denominated TBCD and owned assets other than VAL', () => {
    expect(unsupportedAssetReason(XOR)).toBeNull();
    expect(unsupportedAssetReason(VAL)).toBeNull();
    expect(unsupportedAssetReason({ ...XOR, assetId: '0x02000a0000000000000000000000000000000000000000000000000000000000' })).toBe('denominated');
    expect(unsupportedAssetReason({ ...VAL, assetId: PSWAP.assetId })).toBe('owned');
  });

  it('unwraps RPC answers', () => {
    expect(unwrapRpcResult({ ok: 1 })).toBe(1);
    expect(unwrapRpcResult([1])).toEqual([1]);
    expect(() => unwrapRpcResult({ err: 1 })).toThrow('hashi_rpc_rejected');
  });
});

describe('HASHI amounts', () => {
  it('parses and formats decimal amounts exactly', () => {
    expect(parseDecimalAmount('1.5', 18)).toBe(1_500_000_000_000_000_000n);
    expect(parseDecimalAmount('.25', 2)).toBe(25n);
    expect(parseDecimalAmount('0', 18)).toBeNull();
    expect(parseDecimalAmount('1.123', 2)).toBeNull();
    expect(parseDecimalAmount('-1', 18)).toBeNull();
    expect(parseDecimalAmount('1e3', 18)).toBeNull();
    expect(formatUnits(1_500_000_000_000_000_000n, 18)).toBe('1.5');
    expect(formatUnits('400826042010988357050', 18)).toBe('400.82604201098835705');
    expect(formatUnits(-25n, 2)).toBe('-0.25');
    expect(formatUnits(100n, 0)).toBe('100');
  });

  it('keeps SORA digits for Thischain and owned assets', () => {
    expect(hashiAmounts(XOR, 'sora-to-ethereum', '100')).toEqual({ soraAmount: 10n ** 20n, ethereumAmount: 10n ** 20n });
    expect(hashiAmounts(VAL, 'ethereum-to-sora', '0.5')).toEqual({ soraAmount: 5n * 10n ** 17n, ethereumAmount: 5n * 10n ** 17n });
  });

  it('refuses digits Ethereum cannot hold and scales Sidechain amounts', () => {
    expect(hashiAmounts(CEL, 'sora-to-ethereum', '1.00001')).toBe('dust');
    expect(hashiAmounts(CEL, 'sora-to-ethereum', '1.0001')).toEqual({ soraAmount: 1_000_100_000_000_000_000n, ethereumAmount: 10_001n });
    expect(hashiAmounts(CEL, 'ethereum-to-sora', '2.5')).toEqual({ soraAmount: 2_500_000_000_000_000_000n, ethereumAmount: 25_000n });
    expect(hashiAmounts(CEL, 'ethereum-to-sora', '2.50001')).toBe('invalid');
    expect(hashiAmounts(DAI, 'sora-to-ethereum', 'abc')).toBe('invalid');
    expect(inputPrecision(CEL, 'sora-to-ethereum')).toBe(4);
    expect(inputPrecision(XOR, 'sora-to-ethereum')).toBe(18);
    expect(inputPrecision(CEL, 'ethereum-to-sora')).toBe(4);
  });
});

describe('HASHI request statuses', () => {
  it('maps every SORA request status', () => {
    expect(parseRequestStatus(null)).toBeNull();
    expect(parseRequestStatus('Pending')).toBe('pending');
    expect(parseRequestStatus({ approvalsReady: null })).toBe('ready');
    expect(parseRequestStatus('Done')).toBe('done');
    expect(parseRequestStatus({ failed: { module: { index: 31, error: '0x5b000000' } } })).toBe('failed');
    expect(parseRequestStatus({ Broken: [1, 2] })).toBe('pending');
    expect(parseRequestStatus('Frozen')).toBe('pending');
    expect(() => parseRequestStatus('Weird')).toThrow('hashi_invalid_request_status');
    expect(() => parseRequestStatus({ a: 1, b: 2 })).toThrow('hashi_invalid_request_status');
  });
});

describe('HASHI claims rebuilt from real approvals', () => {
  const claimAsset: Record<string, HashiRegisteredAsset> = {
    receiveBySidechainAssetId: XOR,
    receiveByEthereumAssetAddress: DAI,
  };

  it.each(live.claims)('reproduces the successful claim $ethTxHash byte for byte', (claim) => {
    const approved = parseApprovedTransfer(claim.approved, claim.requestHash)!;
    const signed = claim.approved.Ok[0][0] as { Transfer: { currency_id: { AssetId?: string } } };
    const asset = signed.Transfer.currency_id.AssetId === PSWAP.assetId ? PSWAP : claimAsset[claim.method];
    const call = buildClaimCall(asset, approved);

    expect(call.to).toBe(claim.ethTo);
    expect(call.method).toBe(claim.method);
    expect(call.data).toBe(claim.input);
    expect(call.value).toBe(0n);
    // The peers' recovery ids (0 or 1) are what Ethereum's ecrecover takes as 27 or 28.
    expect(approved.v.every((v) => v === 27 || v === 28)).toBe(true);
  });

  it('refuses an approval for another request, asset or token', () => {
    const [xorClaim, daiClaim] = live.claims;
    const xorApproved = parseApprovedTransfer(xorClaim.approved, xorClaim.requestHash)!;
    const daiApproved = parseApprovedTransfer(daiClaim.approved, daiClaim.requestHash)!;

    expect(() => parseApprovedTransfer(xorClaim.approved, daiClaim.requestHash)).toThrow('hashi_request_mismatch');
    expect(() => buildClaimCall(PSWAP, xorApproved)).toThrow('hashi_request_mismatch');
    expect(() => buildClaimCall(DAI, xorApproved)).toThrow('hashi_request_mismatch');
    expect(() => buildClaimCall({ ...DAI, tokenAddress: CEL.tokenAddress }, daiApproved)).toThrow('hashi_request_mismatch');
    expect(() => buildClaimCall(XOR, daiApproved)).toThrow('hashi_request_mismatch');
    expect(() => buildClaimCall(VAL, xorApproved)).toThrow('hashi_request_mismatch');
  });

  it('claims VAL through its master contract with the legacy argument order', () => {
    const approved = parseApprovedTransfer(
      { Ok: [[{ Transfer: { currency_id: { TokenAddress: VAL.tokenAddress }, amount: '0x10', to: '0x' + '11'.repeat(20), from: '0x' + '22'.repeat(20), tx_hash: '0x' + '33'.repeat(32) } }, [{ r: '0x' + '44'.repeat(32), s: '0x' + '55'.repeat(32), v: 28 }]]] },
      '0x' + '33'.repeat(32)
    )!;
    const call = buildClaimCall(VAL, approved);

    expect(call.to).toBe(HASHI_VAL_MASTER_CONTRACT);
    expect(call.method).toBe('mintTokensByPeers');
    expect(claimContract(VAL.assetId)).toBe(HASHI_VAL_MASTER_CONTRACT);
    expect(claimContract(XOR.assetId)).toBe(HASHI_BRIDGE_CONTRACT);
    expect(claimGasLimit(VAL)).toBe(HASHI_GAS_LIMITS.mintTokensByPeers);
    expect(claimGasLimit(ETH)).toBe(HASHI_GAS_LIMITS.receiveByEthereumAssetAddressEth);
    expect(claimGasLimit(DAI)).toBe(HASHI_GAS_LIMITS.receiveByEthereumAssetAddressToken);
    expect(claimGasLimit(XOR)).toBe(HASHI_GAS_LIMITS.receiveBySidechainAssetId);
  });

  it('refuses malformed approvals', () => {
    const hash = '0x' + '33'.repeat(32);
    const transfer = { currency_id: { AssetId: HASHI_XOR_ASSET_ID }, amount: '1', to: '0x' + '11'.repeat(20), from: '0x' + '22'.repeat(20), tx_hash: hash };
    const signature = { r: '0x' + '44'.repeat(32), s: '0x' + '55'.repeat(32), v: 0 };

    expect(parseApprovedTransfer({ Ok: [] }, hash)).toBeNull();
    expect(() => parseApprovedTransfer({ Ok: {} }, hash)).toThrow('hashi_invalid_approved_request');
    expect(() => parseApprovedTransfer({ Ok: [[{ AddAsset: {} }, [signature]]] }, hash)).toThrow('hashi_request_not_transfer');
    expect(() => parseApprovedTransfer({ Ok: [[{ Transfer: transfer }, []]] }, hash)).toThrow('hashi_invalid_signature');
    expect(() => parseApprovedTransfer({ Ok: [[{ Transfer: transfer }, [{ ...signature, v: 5 }]]] }, hash)).toThrow('hashi_invalid_signature');
    expect(() => parseApprovedTransfer({ Ok: [[{ Transfer: transfer }, [{ ...signature, r: [1, 2] }]]] }, hash)).toThrow('hashi_invalid_signature');
    expect(() => parseApprovedTransfer({ Ok: [[{ Transfer: { ...transfer, currency_id: { Other: 1 } } }, [signature]]] }, hash)).toThrow('hashi_invalid_approved_request');
    expect(() => parseApprovedTransfer({ Ok: [[{ Transfer: { ...transfer, to: 'cn' } }, [signature]]] }, hash)).toThrow('hashi_invalid_approved_request');
    expect(() => parseApprovedTransfer({ Ok: [[{ Transfer: { ...transfer, amount: '-1' } }, [signature]]] }, hash)).toThrow('hashi_invalid_amount');
  });
});

describe('HASHI deposits rebuilt from real transfers', () => {
  it.each(live.deposits)('reproduces the deposit $ethTxHash that SORA imported', (deposit) => {
    const imported = parseIncomingRequest(deposit.request, deposit.ethTxHash)!;
    const accountId = u8aToHex(decodeAddress(imported.to));
    const parsed = hashiBridgeInterface.parseTransaction({ data: deposit.input, value: BigInt(deposit.value) })!;
    const token = parsed.name === 'sendEthToSidechain' ? ETH.tokenAddress! : String(parsed.args[2]);
    const amount = parsed.name === 'sendEthToSidechain' ? BigInt(deposit.value) : BigInt(parsed.args[1]);
    const call = buildDepositCall(token, accountId, amount);

    expect(imported.status).toBe('done');
    expect(call.to).toBe(deposit.ethTo);
    expect(call.data).toBe(deposit.input);
    expect(call.value).toBe(BigInt(deposit.value));
    // SORA credited the amount deposited (both tokens have 18 decimals on each side).
    expect(imported.amount).toBe(amount);
  });

  it('approves exactly the deposit, resetting a smaller allowance first', () => {
    expect(approvalsNeeded(ETH.tokenAddress!, 0n, 5n)).toEqual([]);
    expect(approvalsNeeded(DAI.tokenAddress!, 5n, 5n)).toEqual([]);
    expect(approvalsNeeded(DAI.tokenAddress!, 0n, 5n)).toEqual([5n]);
    expect(approvalsNeeded(DAI.tokenAddress!, 3n, 5n)).toEqual([0n, 5n]);

    const approve = buildApproveCall(DAI.tokenAddress!, 5n);
    const [spender, amount] = erc20Interface.decodeFunctionData('approve', approve.data);

    expect(spender).toBe(HASHI_BRIDGE_CONTRACT);
    expect(amount).toBe(5n);
    expect(approve.to).toBe('0x6B175474E89094C44Da98b954EedeAC495271d0F');
  });

  it('refuses a deposit without a SORA account or amount', () => {
    expect(() => buildDepositCall(DAI.tokenAddress!, '0x12', 1n)).toThrow('hashi_invalid_recipient');
    expect(() => buildDepositCall(DAI.tokenAddress!, '0x' + '11'.repeat(32), 0n)).toThrow('hashi_amount_invalid');
  });

  it('waits while the peers have not imported a deposit and refuses another request', () => {
    expect(parseIncomingRequest({ Ok: [] }, '0x' + '11'.repeat(32))).toBeNull();
    expect(() => parseIncomingRequest(live.deposits[0].request, '0x' + '11'.repeat(32))).toThrow('hashi_request_mismatch');
    expect(() => parseIncomingRequest({ Ok: [[{ Outgoing: [] }, 'Done']] }, '0x' + '11'.repeat(32))).toThrow('hashi_invalid_request');
  });
});

describe('HASHI SORA transfers on the live runtime', () => {
  it.each(live.outgoing)('encodes the transferToSidechain call SORA registered as $requestHash', (outgoing) => {
    const [assetId, to, amount, networkId] = outgoing.args as [{ code: string }, string, string, number];
    const call = soraRuntime.tx.ethBridge.transferToSidechain(assetId.code, to, BigInt(amount), networkId);

    expect(call.toHex()).toBe(outgoing.callHex);
  });

  it.each(live.outgoing)('reads the request hash of $requestHash from its block events', (outgoing) => {
    const events = toEvents(outgoing.events, outgoing.extrinsicIndex);
    const other = toEvents([{ section: 'ethBridge', method: 'RequestRegistered', data: ['0x' + 'ff'.repeat(32)] }], outgoing.extrinsicIndex + 1);

    expect(readSoraExtrinsicOutcome([...other, ...events], outgoing.extrinsicIndex)).toEqual({ success: true, requestHash: outgoing.requestHash });
  });

  it('reports a failed extrinsic and one without a single request', () => {
    const failed = [{ section: 'system', method: 'ExtrinsicFailed', data: [] }];
    const twice = [
      { section: 'ethBridge', method: 'RequestRegistered', data: [{ toString: () => '0x' + '11'.repeat(32) }] },
      { section: 'ethBridge', method: 'RequestRegistered', data: [{ toString: () => '0x' + '22'.repeat(32) }] },
      { section: 'system', method: 'ExtrinsicSuccess', data: [] },
    ];

    expect(readSoraEventsOutcome(failed)).toEqual({ success: false, requestHash: null, dispatchFailed: true });
    expect(readSoraEventsOutcome(twice)).toEqual({ success: false, requestHash: null });
    expect(readSoraEventsOutcome([{ section: 'system', method: 'ExtrinsicSuccess', data: [] }])).toEqual({ success: false, requestHash: null });
  });
});

describe('HASHI gas', () => {
  it('signs the estimate with a margin, never below the known need', () => {
    expect(gasLimitFor(null, 100n)).toBe(100n);
    expect(gasLimitFor(0n, 100n)).toBe(100n);
    expect(gasLimitFor(50n, 100n)).toBe(100n);
    expect(gasLimitFor(200n, 100n)).toBe(240n);
  });
});

describe('HASHI stored records', () => {
  const base = {
    id: 'hashi-0123456789',
    direction: 'sora-to-ethereum',
    status: 'awaiting-approvals',
    assetId: HASHI_XOR_ASSET_ID,
    symbol: 'XOR',
    soraAmount: '1',
    ethereumAmount: '1',
    soraPrecision: 18,
    ethereumPrecision: 18,
    soraAddress: 'cnWeiModLdWS4hC75QeZxEANGNUmekog7YaaJ9PevFH1UTnhh',
    ethereumAddress: '0x523A7A746d57151553bfe46308D0E6827e8aed39',
    createdAt: 1,
    updatedAt: 1,
    requestHash: live.claims[0].requestHash,
  };

  it('keeps well-formed records and drops anything it cannot follow', () => {
    const records = parseTransferRecords({
      [base.id]: base,
      'hashi-bad-id': { ...base },
      'hashi-1111111111': { ...base, id: 'hashi-1111111111', status: 'deposit-pending' },
      'hashi-2222222222': { ...base, id: 'hashi-2222222222', requestHash: undefined },
      'hashi-3333333333': { ...base, id: 'hashi-3333333333', soraAmount: '1.5' },
      'hashi-4444444444': { ...base, id: 'hashi-4444444444', direction: 'ethereum-to-sora', status: 'approve-pending', approveTxHashes: [] },
      'hashi-5555555555': { ...base, id: 'hashi-5555555555', status: 'sora-pending' },
      'hashi-6666666666': { ...base, id: 'hashi-6666666666', ethTxHash: 'nope' },
      'hashi-7777777777': { ...base, id: 'hashi-7777777777', approvedEthereumFee: '-1' },
      'hashi-8888888888': { ...base, id: 'hashi-8888888888', ethereumAddress: 'cn' },
      'hashi-9999999999': 'text',
    });

    expect(Object.keys(records)).toEqual([base.id]);
    expect(parseTransferRecords(null)).toEqual({});
    expect(parseTransferRecords([])).toEqual({});
  });

  it('knows which transfers are open and which are in doubt', () => {
    expect(isOpenTransfer({ status: 'ready-to-claim' })).toBe(true);
    expect(isOpenTransfer({ status: 'complete' })).toBe(false);
    expect(isOpenTransfer({ status: 'failed' })).toBe(false);
    expect(isUnresolvedSend({ status: 'sora-pending' })).toBe(true);
    expect(isUnresolvedSend({ status: 'deposit-pending' })).toBe(true);
    expect(isUnresolvedSend({ status: 'ready-to-claim' })).toBe(false);
  });
});
