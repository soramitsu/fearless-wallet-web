// @vitest-environment node
/**
 * The wallet's HASHI service against SORA mainnet and Ethereum mainnet, read-only.
 *
 * Run with `FEARLESS_E2E_HASHI_MAINNET=1 vitest run tests/e2e-chains/hashi-mainnet-readonly.spec.ts`; the ordinary unit
 * run skips it. It reads public nodes only: nothing is signed or sent. The probe accounts are the SORA and Ethereum
 * accounts of a public HASHI transfer in tests/fixtures/hashi/live-20261125.json.
 */
import { ApiPromise, WsProvider } from '@polkadot/api';
import { JsonRpcProvider } from 'ethers';
import { HashiBridgeService, type HashiEnvironment, type HashiWallet } from '@extension-base/services/hashi-bridge-service';
import live from '../fixtures/hashi/live-20261125.json';
import type { HashiTransferRecords } from '@/hashi/types';
import { HASHI_SORA_CHAIN_ID, HASHI_TBCD_ASSET_ID, HASHI_VAL_ASSET_ID, HASHI_XOR_ASSET_ID } from '@/hashi/constants';
import { parseApprovedTransfer } from '@/hashi/protocol';
import { buildClaimCall } from '@/hashi/ethereumCalls';
import schema from '@/sora/schema/types.json';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const ENABLED = env.FEARLESS_E2E_HASHI_MAINNET === '1';
const SORA_NODE = env.FEARLESS_E2E_SORA_NODE ?? 'wss://mof2.sora.org';
const ETHEREUM_NODE = env.FEARLESS_E2E_ETHEREUM_NODE ?? 'https://ethereum-rpc.publicnode.com';

const DAI = '0x0200060000000000000000000000000000000000000000000000000000000000';
const PSWAP = '0x0200050000000000000000000000000000000000000000000000000000000000';
const WALLET: HashiWallet = {
  soraAddress: 'cnWeiModLdWS4hC75QeZxEANGNUmekog7YaaJ9PevFH1UTnhh',
  soraAccountId: '0xe45e2455e619ebe573e1df577e9bfbe7a01cfe3d46799ae8e47a7b070e63b409',
  ethereumAddress: '0x523A7A746d57151553bfe46308D0E6827e8aed39',
};

describe.skipIf(!ENABLED)('HASHI on SORA mainnet and Ethereum mainnet (read-only)', () => {
  let api: ApiPromise;
  let ws: WsProvider;
  let ethereum: JsonRpcProvider;
  let service: HashiBridgeService;
  const report: Record<string, unknown> = {};

  beforeAll(async () => {
    ws = new WsProvider(SORA_NODE, 0);
    await ws.connect();
    api = await ApiPromise.create({
      provider: ws,
      types: schema as never,
      noInitWarn: true,
      signedExtensions: { ChargeTransactionPayment2: { extrinsic: { charge_fee_info: 'ChargeFeeInfo' }, payload: {} } },
    });
    ethereum = new JsonRpcProvider(ETHEREUM_NODE, 1, { staticNetwork: true });

    let records: HashiTransferRecords = {};
    const readOnly = () => {
      throw new Error('read-only run');
    };
    const environment: HashiEnvironment = {
      isResetting: () => false,
      captureSigningGuard: () => () => {},
      isEnabled: () => true,
      isMainnet: () => true,
      sora: async () => {
        if (api.genesisHash.toHex() !== `0x${HASHI_SORA_CHAIN_ID}`) throw new Error('not SORA mainnet');

        return { api, rpc: (method, params) => ws.send(method, params) };
      },
      ethereum: () => ethereum,
      soraSigner: readOnly,
      ethereumKey: readOnly,
      broadcastEthereum: readOnly,
      load: async () => records,
      save: async (next) => {
        records = next;
      },
      now: () => Date.now(),
      newId: () => `hashi-${crypto.randomUUID()}`,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
    service = new HashiBridgeService(environment);
    report.soraSpec = api.runtimeVersion.specVersion.toNumber();
    report.soraBest = (await api.rpc.chain.getHeader()).number.toNumber();
    report.ethereumBlock = await ethereum.getBlockNumber();
  }, 60_000);

  afterAll(async () => {
    console.info(`HASHI mainnet read-only report ${JSON.stringify(report, null, 2)}`);
    await api?.disconnect();
    ethereum?.destroy();
  });

  it('reads the registered assets with their SORA symbols, leaving out TBCD', async () => {
    type Registered = { assetId: string; kind: string; symbol: string; tokenAddress: string | null };
    const assets = await (service as unknown as { registeredAssets: (sora: unknown) => Promise<Registered[]> }).registeredAssets({
      api,
      rpc: (method: string, params: unknown[]) => ws.send(method, params),
    });
    const byId = new Map(assets.map((asset) => [asset.assetId, asset]));

    report.registeredAssets = assets.length;
    expect(assets.length).toBeGreaterThan(150);
    expect(byId.get(HASHI_XOR_ASSET_ID)).toMatchObject({ kind: 'Thischain', symbol: 'XOR' });
    expect(byId.get(HASHI_VAL_ASSET_ID)).toMatchObject({ kind: 'SidechainOwned', symbol: 'VAL' });
    expect(byId.get(DAI)).toMatchObject({ kind: 'Sidechain', symbol: 'DAI', tokenAddress: '0x6b175474e89094c44da98b954eedeac495271d0f' });
    expect(byId.has(HASHI_TBCD_ASSET_ID)).toBe(false);
  }, 60_000);

  it('lists balances on both networks', async () => {
    const sora = await service.listAssets(WALLET, 'sora-to-ethereum');
    const ethereumSide = await service.listAssets(WALLET, 'ethereum-to-sora');

    report.soraHoldings = sora.assets.map(({ symbol }) => symbol);
    report.ethereumHoldings = ethereumSide.assets.map(({ symbol }) => symbol);
    expect(sora.errors).toBeUndefined();
    expect(ethereumSide.errors).toBeUndefined();
  }, 120_000);

  it('quotes SORA → Ethereum with the live SORA fee and claim fee, on the pinned contracts', async () => {
    for (const assetId of [HASHI_XOR_ASSET_ID, DAI, HASHI_VAL_ASSET_ID]) {
      const quote = await service.quote(WALLET, { direction: 'sora-to-ethereum', assetId, amount: '1' });

      report[`quoteOut:${quote.asset?.symbol}`] = { errors: quote.errors, soraFee: quote.soraFee, ethereumFee: quote.ethereumFee };
      expect(quote.errors.filter((code) => !['hashi_insufficient_balance', 'hashi_insufficient_xor_fee', 'hashi_insufficient_eth_fee'].includes(code))).toEqual([]);
      expect(BigInt(quote.soraFee!)).toBeGreaterThan(0n);
      expect(BigInt(quote.soraFee!)).toBeLessThan(10n ** 19n);
      expect(BigInt(quote.ethereumFee!)).toBeGreaterThan(0n);
    }
  }, 120_000);

  it('quotes Ethereum → SORA, resolving the ERC-20 of an asset made on SORA', async () => {
    for (const assetId of [DAI, PSWAP, HASHI_XOR_ASSET_ID]) {
      const quote = await service.quote(WALLET, { direction: 'ethereum-to-sora', assetId, amount: '1' });

      report[`quoteIn:${quote.asset?.symbol}`] = { errors: quote.errors, approvals: quote.approvals, ethereumFee: quote.ethereumFee };
      expect(quote.errors.filter((code) => !['hashi_insufficient_balance', 'hashi_insufficient_eth_fee'].includes(code))).toEqual([]);
      expect([0, 1, 2]).toContain(quote.approvals);
      expect(BigInt(quote.ethereumFee!)).toBeGreaterThan(0n);
    }
  }, 120_000);

  it.each(live.claims)('rebuilds the on-chain claim $ethTxHash from the live approvals', async ({ ethTxHash, requestHash }) => {
    const approved = parseApprovedTransfer(await ws.send('ethBridge_getApprovedRequests', [[requestHash], 0]), requestHash)!;
    const transaction = await ethereum.getTransaction(ethTxHash);
    const assetId = approved.currency.kind === 'AssetId' ? approved.currency.assetId : DAI;
    const call = buildClaimCall(
      approved.currency.kind === 'AssetId'
        ? { assetId, kind: 'Thischain', soraPrecision: 18, tokenAddress: null, ethereumPrecision: 18 }
        : { assetId, kind: 'Sidechain', soraPrecision: 18, tokenAddress: approved.currency.tokenAddress, ethereumPrecision: 18 },
      approved
    );

    expect(call.data).toBe(transaction!.data);
    expect(call.to).toBe(transaction!.to);
  }, 60_000);
});
