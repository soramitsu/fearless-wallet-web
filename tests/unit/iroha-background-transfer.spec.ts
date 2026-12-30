import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  computeIrohaTransferFee,
  estimateIrohaTransferFee,
  getIrohaNetworkKey,
  irohaKeyRecordGas,
  isIrohaTransferEnabled,
  makeIrohaTransfer,
  normalizeIrohaAssetDefinitionId,
  normalizeIrohaToriiBaseUrl,
  normalizeIrohaTransferAmount,
  prepareIrohaTransfer,
  quoteIrohaTransfer,
  type IrohaTransferCodec,
  type IrohaTransferCodecInput,
  type IrohaTransferFrameSizer,
} from '@extension-base/api/iroha/transfer';
import {
  browserIrohaTransferCodec,
  getIrohaTransferFrameBytes,
  requireProductionIrohaTransferCodec,
} from '@extension-base/api/iroha/productionTransferCodec';
import {
  IrohaToriiWalletClient,
  IrohaTransactionRejectedError,
} from '@extension-base/services/iroha-torii-service';
import { irohaNodeCapabilities, PUBLIC_ROUTE } from '../helpers/irohaRouting';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';
import { UNIVERSAL_WALLET_IROHA_NETWORKS } from '@/consts/universalWallet';
import { encodeIrohaI105Address, encodeIrohaI105CanonicalHex } from '@/util/iroha';
import { deriveIrohaAddress } from '@/util/irohaKeyring';
import { WalletEcosystem } from '@/interfaces';

// Each test sends from an account with no earlier send; iroha-send-in-doubt.spec.ts tests the journal.
vi.mock('@extension-base/stores/Storage', () => ({ storage: { get: async () => ({}), set: async () => undefined } }));

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../docs/universal-wallet-v2-vectors.json'), 'utf8')) as {
  vectors: Array<{
    mnemonic: string;
    expected: {
      iroha: {
        nexus: { i105: string; publicKeyHex: string };
        taira: { publicKeyHex: string };
      };
    };
  }>;
};

const MNEMONIC = fixture.vectors[0].mnemonic;
const IROHA_PUBLIC_KEY = fixture.vectors[0].expected.iroha.taira.publicKeyHex;
const OTHER_PUBLIC_KEY = fixture.vectors[1].expected.iroha.taira.publicKeyHex;
const TAIRA_ACCOUNT_ID = encodeIrohaI105Address(IROHA_PUBLIC_KEY, 'taira');
const TAIRA_COUNTERPARTY = encodeIrohaI105Address(OTHER_PUBLIC_KEY, 'taira');
const NEXUS_COUNTERPARTY = fixture.vectors[1].expected.iroha.nexus.i105;
// This file also runs with Taira on data model 5: iroha-background-transfer-dm5.spec.ts.
const TAIRA_DATA_MODEL: number = UNIVERSAL_WALLET_IROHA_NETWORKS.taira.transactionWire.dataModelVersion;
const ON_DATA_MODEL_5 = TAIRA_DATA_MODEL === 5;
const OTHER_DATA_MODEL = ON_DATA_MODEL_5 ? 4 : 5;
const STORED_ACCOUNT = 'stored-substrate-account';
const TAIRA_CHAIN_ID = 'fc56984b-2be7-431d-840e-21514d1883f0';
const TAIRA_XOR_ASSET_ID = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';
const KINA_ASSET_ID = '5HFTUK41MFWnFdeHo5XySHC7PQun';
const NETWORK_ID = UNIVERSAL_WALLET_IROHA_NETWORKS.taira.networkId;
const TAIRA_FEES = {
  base_fee: '0',
  fee_asset_id: TAIRA_XOR_ASSET_ID,
  per_byte_fee: '0',
  per_gas_unit_fee: '0.00005',
  per_instruction_fee: '0.001',
};

type ToriiScript = {
  balances?: ReadonlyArray<{ asset: string; quantity: string }>;
  /** Account asset pages in order; every page but the last returns a cursor to the next one. */
  balancePages?: ReadonlyArray<ReadonlyArray<{ asset: string; quantity: string; scope?: string }>>;
  capabilities?: Record<string, unknown>;
  definitions?: Record<string, number>;
  fees?: Record<string, unknown>;
  genesis?: string;
  /** What the account route says: the key is on the ledger unless a test says otherwise. */
  keyRecord?: 'recorded' | 'absent' | 'no account';
  statuses?: Array<Record<string, unknown> | 'missing'>;
  submit?: (body: Uint8Array) => Response;
};

function irohaNetwork(
  name: string,
  chainId: string,
  options: Partial<NetworkJson> & { chainDiscriminant?: number } = {}
): NetworkJson {
  return {
    active: true,
    addressPrefix: 0,
    assets: [],
    chain: name,
    chainId,
    currentProvider: '',
    customNodes: [],
    disabled: false,
    ecosystem: 'iroha',
    favorite: [],
    genesisHash: chainId,
    icon: 'iroha',
    key: name,
    name,
    nodes: [],
    providers: {},
    ss58Format: 0,
    types: { name, url: '' },
    ...options,
  } as unknown as NetworkJson;
}

function createState({
  publicKeyHex = IROHA_PUBLIC_KEY,
  seed = MNEMONIC,
  networks = {
    Taira: irohaNetwork('Taira', TAIRA_CHAIN_ID, { chainDiscriminant: 369 }),
    Nexus: irohaNetwork('Nexus', 'sora:nexus:global', { chainDiscriminant: 753 }),
  },
}: {
  publicKeyHex?: string;
  seed?: string;
  networks?: Record<string, NetworkJson>;
} = {}) {
  return {
    balanceService: {
      fetchBalance: vi.fn(async () => []),
    },
    keyringService: {
      exportMnemonic: vi.fn(() => ({ seed })),
      getAllAccounts: vi.fn(() => [
        {
          address: STORED_ACCOUNT,
          meta: {
            irohaAddress: TAIRA_ACCOUNT_ID,
            irohaPublicKeyHex: publicKeyHex,
            walletEcosystem: WalletEcosystem.Iroha,
          },
        },
      ]),
    },
    networkService: {
      networkMap: networks,
    },
  } as unknown as State;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(body && typeof body === 'object' && 'items' in body ? PUBLIC_ROUTE : {}),
    },
    status,
  });
}

function scriptedTorii(script: ToriiScript = {}) {
  const submitted: Uint8Array[] = [];
  const statusHashes: string[] = [];
  const statuses = [...(script.statuses ?? [])];
  const fetchFn = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input.toString());
    const path = decodeURIComponent(url.pathname);

    if (path === '/v1/explorer/blocks/1') {
      return jsonResponse({ hash: script.genesis ?? NETWORK_ID, height: 1, prev_block_hash: null });
    }
    if (path === '/v1/node/capabilities') {
      return jsonResponse(
        script.capabilities ?? irohaNodeCapabilities()
      );
    }
    if (path === '/v1/parameters') {
      return jsonResponse({ custom: { root_fees_v1: { id: 'root_fees_v1', payload: script.fees ?? TAIRA_FEES } } });
    }
    if (path.startsWith('/v1/assets/definitions/')) {
      const id = path.slice('/v1/assets/definitions/'.length);
      const scale = (script.definitions ?? { [TAIRA_XOR_ASSET_ID]: 9, [KINA_ASSET_ID]: 2 })[id];

      return scale === undefined
        ? jsonResponse({ code: 'not_found', message: 'unknown asset' }, 404)
        : jsonResponse({ id, spec: { scale } });
    }
    if (path === `/v1/accounts/${TAIRA_ACCOUNT_ID}`) {
      return script.keyRecord === 'no account'
        ? jsonResponse({ code: 'account_not_found', message: 'none' }, 404)
        : jsonResponse({ account_id: TAIRA_ACCOUNT_ID, controller: { status: script.keyRecord ?? 'recorded' } });
    }
    if (path === `/v1/accounts/${TAIRA_ACCOUNT_ID}/assets`) {
      const pages = script.balancePages ?? [script.balances ?? [{ asset: TAIRA_XOR_ASSET_ID, quantity: '100' }]];
      const cursor = url.searchParams.get('cursor');
      const index = cursor === null ? 0 : Number(cursor.slice('page'.length));

      return jsonResponse({
        items: pages[index].map(({ asset, quantity, scope = 'global' }) => ({
          account_id: TAIRA_ACCOUNT_ID,
          asset,
          quantity,
          scope,
        })),
        next_cursor: index + 1 < pages.length ? `page${index + 1}` : null,
      });
    }
    if (path === '/v1/pipeline/transactions' && init.method === 'POST') {
      const body = new Uint8Array(init.body as Uint8Array);

      submitted.push(body);

      return script.submit ? script.submit(body) : jsonResponse({ payload: {} }, 202);
    }
    if (path === '/v1/pipeline/transactions/status') {
      const hash = url.searchParams.get('hash') ?? '';
      const next = statuses.shift() ?? { kind: 'Applied', block_height: 7 };

      statusHashes.push(hash);
      if (next === 'missing') {
        return jsonResponse({ code: 'pipeline_transaction_status_not_found', message: 'none' }, 404);
      }

      return jsonResponse({ hash, scope: 'global', resolved_from: 'state', status: next });
    }

    throw new Error(`unexpected ${init.method ?? 'GET'} ${path}`);
  });
  const client = new IrohaToriiWalletClient({ baseUrl: 'https://taira.sora.org', fetchFn, network: 'taira' });

  return { client, fetchFn, statusHashes, submitted };
}

function transferParams(state = createState(), overrides: Record<string, unknown> = {}) {
  return {
    amount: '12.34',
    approvedMaxFee: '0.01',
    assetId: TAIRA_XOR_ASSET_ID,
    callback: vi.fn(),
    from: TAIRA_ACCOUNT_ID,
    networkKey: 'Taira',
    state,
    to: TAIRA_COUNTERPARTY,
    ...overrides,
  };
}

describe('background Iroha transfer', () => {
  const originalEnableIrohaTransfers = process.env.VUE_APP_ENABLE_IROHA_TRANSFERS;

  beforeEach(() => {
    process.env.VUE_APP_ENABLE_IROHA_TRANSFERS = 'true';
  });

  afterEach(() => {
    if (originalEnableIrohaTransfers === undefined) delete process.env.VUE_APP_ENABLE_IROHA_TRANSFERS;
    else process.env.VUE_APP_ENABLE_IROHA_TRANSFERS = originalEnableIrohaTransfers;
  });

  it.each(['ml-dsa', 'ml-dsa-87'] as const)('refuses unsupported %s senders and recipients before signing', async (algorithm) => {
    const { client, submitted } = scriptedTorii();
    const codec = { buildAndSignTransfer: vi.fn() };
    const key = deriveIrohaAddress({ mnemonic: MNEMONIC, algorithm });
    await expect(makeIrohaTransfer(transferParams(createState({ publicKeyHex: key.publicKeyHex })),
      codec, getIrohaTransferFrameBytes, client)).rejects.toThrow('iroha_signing_algorithm_unavailable');
    await expect(makeIrohaTransfer(transferParams(createState(), { to: key.address }),
      codec, getIrohaTransferFrameBytes, client)).rejects.toThrow('iroha_recipient_algorithm_unavailable');
    expect(codec.buildAndSignTransfer).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it('refuses a recipient address in another format of the network, before the phrase is read', async () => {
    const digest = 'ab'.repeat(48);
    const other = encodeIrohaI105Address(OTHER_PUBLIC_KEY, 'taira', OTHER_DATA_MODEL);
    const nexus = (hex: string) => encodeIrohaI105CanonicalHex(hex, 'nexus');
    // Multisig and protocol accounts exist on data model 5, but the wallet has no reviewed way to pay them.
    const shared = ON_DATA_MODEL_5 ? 'iroha_recipient_algorithm_unavailable' : 'iroha_recipient_address_newer';

    for (const [networkKey, assetId, to, code] of [
      ['Taira', TAIRA_XOR_ASSET_ID, other, ON_DATA_MODEL_5 ? 'iroha_recipient_address_retired' : 'iroha_recipient_address_newer'],
      // SORA Nexus has not changed its format: an address of the next one is not a mistyped address.
      ['Nexus', UNIVERSAL_WALLET_IROHA_NETWORKS.nexus.nativeAsset.id, nexus(`0x0401${digest}`), 'iroha_recipient_address_newer'],
      ['Taira', TAIRA_XOR_ASSET_ID, encodeIrohaI105CanonicalHex(`0x0c00${digest}`, 'taira'), shared],
      ['Taira', TAIRA_XOR_ASSET_ID, encodeIrohaI105CanonicalHex(`0x1400${digest}`, 'taira'), shared],
    ] as const) {
      const state = createState();

      expect(() => prepareIrohaTransfer(transferParams(state, { networkKey, assetId, to }))).toThrow(code);
      expect(state.keyringService.exportMnemonic).not.toHaveBeenCalled();
    }
  });

  it.runIf(ON_DATA_MODEL_5)('refuses a recipient whose key suite it does not know before it signs', async () => {
    const { client, submitted } = scriptedTorii();
    const codec = { buildAndSignTransfer: vi.fn() };
    const to = encodeIrohaI105CanonicalHex(`0x0463${'ab'.repeat(48)}`, 'taira');

    await expect(makeIrohaTransfer(transferParams(createState(), { to }), codec, getIrohaTransferFrameBytes, client))
      .rejects.toThrow('iroha_recipient_algorithm_unavailable');
    expect(codec.buildAndSignTransfer).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it('signs with the present address of a wallet that stored its address in the other format', async () => {
    const irohaAddress = encodeIrohaI105Address(IROHA_PUBLIC_KEY, 'taira', OTHER_DATA_MODEL);
    const state = createState();
    const stored = (meta: Record<string, string>) =>
      vi.mocked(state.keyringService.getAllAccounts).mockReturnValue([
        { address: STORED_ACCOUNT, meta: { irohaAddress, ...meta, walletEcosystem: WalletEcosystem.Iroha } },
      ] as never);

    // An address of data model 4 holds its key. One of data model 5, which 4.2.13 wrote for Taira, needs the stored key.
    for (const meta of [{ irohaPublicKeyHex: IROHA_PUBLIC_KEY }, ...(ON_DATA_MODEL_5 ? [{}] : [])]) {
      stored(meta);
      for (const from of [TAIRA_ACCOUNT_ID, STORED_ACCOUNT]) {
        expect(prepareIrohaTransfer(transferParams(state, { from }))).toMatchObject({
          source: { irohaAddress: TAIRA_ACCOUNT_ID, publicKeyHex: IROHA_PUBLIC_KEY },
          sourceAssetId: `${TAIRA_XOR_ASSET_ID}#${TAIRA_ACCOUNT_ID}`,
        });
      }
    }
    if (ON_DATA_MODEL_5) return;
    stored({});
    expect(() => prepareIrohaTransfer(transferParams(state, { from: STORED_ACCOUNT }))).toThrow();
  });

  it('rejects an increased or missing approved fee before signing or submitting', async () => {
    for (const approvedMaxFee of ['0.009', undefined]) {
      const { client, submitted } = scriptedTorii();
      const codec = { buildAndSignTransfer: vi.fn() };

      await expect(
        makeIrohaTransfer(transferParams(createState(), { approvedMaxFee }), codec, getIrohaTransferFrameBytes, client)
      ).rejects.toThrow(approvedMaxFee === undefined ? 'transfer_fee_approval_required' : 'transfer_fee_changed');
      expect(codec.buildAndSignTransfer).not.toHaveBeenCalled();
      expect(submitted).toHaveLength(0);
    }
  });

  it('rejects malformed SDK transaction bytes and hash before submission', async () => {
    const hash = 'a'.repeat(63) + '1';

    for (const malformed of [
      { signedTransaction: new Uint8Array(), signedTransactionHashHex: hash },
      { signedTransaction: [1, 2, 3], signedTransactionHashHex: hash },
      { signedTransaction: new Uint8Array([1]), signedTransactionHashHex: 'f'.repeat(63) },
      { signedTransaction: new Uint8Array([1]), signedTransactionHashHex: '0'.repeat(64) },
    ]) {
      const { client, submitted } = scriptedTorii();
      const codec = { buildAndSignTransfer: vi.fn().mockResolvedValue(malformed) };

      await expect(makeIrohaTransfer(transferParams(), codec, getIrohaTransferFrameBytes, client)).rejects.toThrow(
        malformed.signedTransactionHashHex === hash ? 'invalid_iroha_signed_transaction' : 'invalid_iroha_transaction_hash'
      );
      expect(codec.buildAndSignTransfer).toHaveBeenCalledTimes(1);
      expect(submitted).toHaveLength(0);
    }
  });

  it('rejects Nexus SDK signing when the stored mnemonic does not match the account public key', async () => {
    const nexus = UNIVERSAL_WALLET_IROHA_NETWORKS.nexus;
    const sender = fixture.vectors[0].expected.iroha.nexus;

    await expect(browserIrohaTransferCodec.buildAndSignTransfer({
      amount: '1',
      authority: sender.i105,
      creationTimeMs: 1_792_674_000_000,
      derivationPath: "m/44'/617'/0'/0'",
      destinationAccountId: NEXUS_COUNTERPARTY,
      feeAssetDefinitionId: nexus.nativeAsset.id,
      maxFee: '0.01',
      mnemonicOrSeed: fixture.vectors[1].mnemonic,
      networkId: nexus.networkId,
      networkPrefix: nexus.chainDiscriminant,
      signingPublicKeyHex: sender.publicKeyHex,
      sourceAssetId: nexus.nativeAsset.id + '#' + sender.i105,
      ttlMs: 60_000,
    })).rejects.toThrow('iroha_signing_key_mismatch');
  });

  it('stays disabled without the release flag and makes no request', async () => {
    process.env.VUE_APP_ENABLE_IROHA_TRANSFERS = 'false';
    const { client, fetchFn } = scriptedTorii();

    expect(isIrohaTransferEnabled()).toBe(false);
    await expect(estimateIrohaTransferFee(transferParams(), getIrohaTransferFrameBytes, client)).rejects.toThrow(
      'iroha_transfer_disabled'
    );
    await expect(
      makeIrohaTransfer(transferParams(), browserIrohaTransferCodec, getIrohaTransferFrameBytes, client)
    ).rejects.toThrow('iroha_transfer_disabled');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('normalizes the transfer request against the stored Taira account', () => {
    const state = createState({
      networks: {
        Taira: irohaNetwork('Taira', TAIRA_CHAIN_ID, {
          chainDiscriminant: 369,
          currentProvider: 'torii',
          providers: { torii: 'https://taira.sora.org/v1/mcp' },
        }),
      },
    });

    expect(prepareIrohaTransfer(transferParams(state, { amount: '12.3400' }))).toMatchObject({
      amount: '12.34',
      assetDefinitionId: TAIRA_XOR_ASSET_ID,
      destinationAccountId: TAIRA_COUNTERPARTY,
      network: 'taira',
      networkKey: 'Taira',
      source: { accountAddress: STORED_ACCOUNT, irohaAddress: TAIRA_ACCOUNT_ID, publicKeyHex: IROHA_PUBLIC_KEY },
      sourceAssetId: `${TAIRA_XOR_ASSET_ID}#${TAIRA_ACCOUNT_ID}`,
      toriiBaseUrl: 'https://taira.sora.org',
    });
    expect(() => prepareIrohaTransfer(transferParams(state, { to: NEXUS_COUNTERPARTY }))).toThrow();
    expect(() => prepareIrohaTransfer(transferParams(state, { assetId: 'xor#sora' }))).toThrow('invalid_iroha_asset_id');
  });

  it('checks the recipient, amount, asset and node before it reads the phrase', () => {
    const state = createState();
    const exported = vi.mocked(state.keyringService.exportMnemonic);

    expect(() => prepareIrohaTransfer(transferParams(state, { to: NEXUS_COUNTERPARTY }))).toThrow();
    expect(() => prepareIrohaTransfer(transferParams(state, { amount: '0' }))).toThrow('invalid_iroha_amount');
    expect(() => prepareIrohaTransfer(transferParams(state, { assetId: 'xor#sora' }))).toThrow('invalid_iroha_asset_id');
    const insecure = createState({
      networks: { Taira: irohaNetwork('Taira', TAIRA_CHAIN_ID, { chainDiscriminant: 369, currentProvider: 'torii', providers: { torii: 'http://taira.sora.org' } }) },
    });
    expect(() => prepareIrohaTransfer(transferParams(insecure, {}))).toThrow('invalid_iroha_torii_url');
    expect(exported).not.toHaveBeenCalled();
    expect(insecure.keyringService.exportMnemonic).not.toHaveBeenCalled();

    prepareIrohaTransfer(transferParams(state, {}));
    expect(exported).toHaveBeenCalledOnce();
  });

  it('reads the phrase once for a fee estimate, including a placeholder recipient', async () => {
    const { client } = scriptedTorii();
    const state = createState();

    await expect(estimateIrohaTransferFee(transferParams(state, { amount: '0', to: '' }), getIrohaTransferFrameBytes, client))
      .resolves.toBe('0.01');
    expect(state.keyringService.exportMnemonic).toHaveBeenCalledOnce();
  });

  it.each(['0', '0.000', '-1', ' 1', '1e3', '01', '1.', '.5', '1.12345678901234567890123456789'])(
    'rejects the noncanonical amount %j',
    (amount) => {
      expect(() => normalizeIrohaTransferAmount(amount)).toThrow('invalid_iroha_amount');
    }
  );

  it('keeps only https or loopback Torii endpoints', () => {
    expect(normalizeIrohaToriiBaseUrl('https://taira.sora.org/')).toBe('https://taira.sora.org');
    expect(normalizeIrohaToriiBaseUrl('http://127.0.0.1:8080/v1/mcp')).toBe('http://127.0.0.1:8080');
    expect(() => normalizeIrohaToriiBaseUrl('http://taira.sora.org')).toThrow('invalid_iroha_torii_url');
    expect(() => normalizeIrohaToriiBaseUrl('https://taira.sora.org?q=1')).toThrow('invalid_iroha_torii_url');
    expect(normalizeIrohaAssetDefinitionId(TAIRA_XOR_ASSET_ID)).toBe(TAIRA_XOR_ASSET_ID);
  });

  it('maps Iroha networks by registry chain id and I105 discriminant', () => {
    expect(getIrohaNetworkKey(irohaNetwork('Taira', TAIRA_CHAIN_ID, { chainDiscriminant: 369 }))).toBe('taira');
    expect(getIrohaNetworkKey(irohaNetwork('Nexus', 'sora:nexus:global'))).toBe('nexus');
    expect(() => getIrohaNetworkKey(irohaNetwork('Taira', TAIRA_CHAIN_ID, { chainDiscriminant: 753 }))).toThrow(
      'ambiguous_iroha_network'
    );
    expect(() => getIrohaNetworkKey(irohaNetwork('Other', 'other', { chainDiscriminant: 369 }))).toThrow(
      'noncanonical_iroha_chain_id'
    );
  });

  it('prices a transfer exactly from the live fee schedule', async () => {
    const { client } = scriptedTorii();

    await expect(estimateIrohaTransferFee(transferParams(), getIrohaTransferFrameBytes, client)).resolves.toBe('0.01');
    expect(
      computeIrohaTransferFee(
        {
          assetDefinitionId: TAIRA_XOR_ASSET_ID,
          baseFee: '0.5',
          perByteFee: '0.000001',
          perGasUnitFee: '0.00005',
          perInstructionFee: '0.001',
        },
        600
      )
    ).toBe('0.5106');
  });

  // On data model 5 the first transaction of an account also pays for writing its key to the ledger. A cap without that
  // gas is refused before the key is written, so the account could never pay. On data model 4 there is no such record.
  it.each(['absent', 'no account'] as const)('prices the key record of an account that never signed: %s', async (keyRecord) => {
    const { client } = scriptedTorii({ keyRecord });

    await expect(estimateIrohaTransferFee(transferParams(), getIrohaTransferFrameBytes, client))
      .resolves.toBe(ON_DATA_MODEL_5 ? '0.01715' : '0.01');
  });

  it.runIf(ON_DATA_MODEL_5)('signs a fee cap that covers the key record of a first payment', async () => {
    const { client } = scriptedTorii({ keyRecord: 'absent' });
    const buildAndSignTransfer = vi.fn(browserIrohaTransferCodec.buildAndSignTransfer);
    const send = (approvedMaxFee: string) => makeIrohaTransfer(
      transferParams(createState(), { approvedMaxFee }), { buildAndSignTransfer }, getIrohaTransferFrameBytes, client
    );

    await expect(send('0.01')).rejects.toThrow('transfer_fee_changed');
    expect(buildAndSignTransfer).not.toHaveBeenCalled();
    await send('0.01715');
    expect(buildAndSignTransfer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ maxFee: '0.01715' }));
  });

  it.runIf(ON_DATA_MODEL_5)('does not price an account whose state the node could not read', async () => {
    const { client, fetchFn } = scriptedTorii();
    const answer = fetchFn.getMockImplementation()!;
    fetchFn.mockImplementation(async (input, init) =>
      decodeURIComponent(new URL(input.toString()).pathname) === `/v1/accounts/${TAIRA_ACCOUNT_ID}`
        ? jsonResponse({ code: 'internal_error', message: 'state unavailable' }, 500)
        : answer(input, init));

    await expect(estimateIrohaTransferFee(transferParams(), getIrohaTransferFrameBytes, client)).rejects.toThrow('state unavailable');
  });

  it('counts the key record as Iroha encodes it', () => {
    // Iroha's own controller of one Ed25519 key: `controller/single` in base_model_wire_identity_frames.json.
    const controller =
      '000000004a2100000000000000010001c1016801290120012601fb014301c10147011001b101d10196014f017501b4014d01d3015c01db01ef' +
      '010f018601540198015b01ad01a7017801fc01bc01e8';
    expect(irohaKeyRecordGas(IROHA_PUBLIC_KEY)).toBe(64 + controller.length / 2);
    // Ed25519, secp256k1, ML-DSA-65 and ML-DSA-87. Its policy_bound_tests.rs pins members of 79, 81, 3,921 and 5,201 bytes.
    expect([32, 33, 1952, 2592].map((bytes) => irohaKeyRecordGas('00'.repeat(bytes)))).toEqual([143, 145, 3984, 5264]);
  });

  it('quotes Minamoto fees only for its own genesis and XOR definition', async () => {
    const profile = UNIVERSAL_WALLET_IROHA_NETWORKS.nexus;
    const params = transferParams(createState(), {
      networkKey: 'Nexus', assetId: profile.nativeAsset.id, from: STORED_ACCOUNT, to: NEXUS_COUNTERPARTY,
    });
    const script = {
      capabilities: irohaNodeCapabilities('nexus'), genesis: profile.networkId, definitions: { [profile.nativeAsset.id]: 9 },
      fees: { ...TAIRA_FEES, fee_asset_id: profile.nativeAsset.id },
    };
    await expect(estimateIrohaTransferFee(params, getIrohaTransferFrameBytes)).rejects.toThrow('iroha_transfer_disabled');
    await expect(makeIrohaTransfer(params, undefined, getIrohaTransferFrameBytes)).rejects.toThrow('iroha_transfer_disabled');
    const quote = (overrides: ToriiScript) =>
      quoteIrohaTransfer(scriptedTorii({ ...script, ...overrides }).client, prepareIrohaTransfer(params), getIrohaTransferFrameBytes, Date.now());
    await expect(quote({})).resolves.toMatchObject({ fee: '0.01' });
    await expect(quote({ genesis: NETWORK_ID })).rejects.toThrow('iroha_network_reset');
    // Its own genesis with the next data model: SORA Nexus has migrated and needs a wallet update.
    await expect(quote({ capabilities: { ...irohaNodeCapabilities('nexus'), data_model_version: 5 } })).rejects.toThrow('iroha_node_protocol_unsupported');
    await expect(quote({ fees: TAIRA_FEES })).rejects.toThrow('iroha_fee_estimation_unavailable');
    expect(() => prepareIrohaTransfer({ ...params, to: TAIRA_COUNTERPARTY })).toThrow();
  });

  it('prices an incomplete send form as a placeholder transfer', async () => {
    const { client } = scriptedTorii();

    await expect(
      estimateIrohaTransferFee(transferParams(createState(), { amount: '0', to: '' }), getIrohaTransferFrameBytes, client)
    ).resolves.toBe('0.01');
    await expect(
      estimateIrohaTransferFee(transferParams(createState(), { to: NEXUS_COUNTERPARTY }), getIrohaTransferFrameBytes, client)
    ).resolves.toBe('0.01');
  });

  it('settles the signed fee cap when the fee depends on the encoded size', async () => {
    const { client } = scriptedTorii({ fees: { ...TAIRA_FEES, per_byte_fee: '0.000001' } });
    const sizes: string[] = [];
    const sizer: IrohaTransferFrameSizer = (input) => {
      sizes.push(input.maxFee);

      return getIrohaTransferFrameBytes(input);
    };
    const fee = await estimateIrohaTransferFee(transferParams(), sizer, client);
    const frameBytes = getIrohaTransferFrameBytes({
      amount: '12.34',
      authority: TAIRA_ACCOUNT_ID,
      creationTimeMs: 1,
      destinationAccountId: TAIRA_COUNTERPARTY,
      feeAssetDefinitionId: TAIRA_XOR_ASSET_ID,
      maxFee: fee,
      networkId: NETWORK_ID,
      networkPrefix: 369,
      signingPublicKeyHex: IROHA_PUBLIC_KEY,
      sourceAssetId: `${TAIRA_XOR_ASSET_ID}#${TAIRA_ACCOUNT_ID}`,
      ttlMs: 60_000,
    });

    expect(fee).toBe(
      computeIrohaTransferFee(
        {
          assetDefinitionId: TAIRA_XOR_ASSET_ID,
          baseFee: '0',
          perByteFee: '0.000001',
          perGasUnitFee: '0.00005',
          perInstructionFee: '0.001',
        },
        frameBytes
      )
    );
    expect(sizes.at(-1)).toBe(fee);
  });

  it.each([
    ['a reset Taira genesis', { genesis: 'hash:0000000000000000000000000000000000000000000000000000000000000001#2E2B' }, 'iroha_network_reset'],
    [
      'a newer data model',
      { capabilities: { ...irohaNodeCapabilities(), data_model_version: 6 } },
      'iroha_node_protocol_unsupported',
    ],
    [
      'a new transaction schema under the same data model',
      { capabilities: { ...irohaNodeCapabilities(), signed_transaction_schema_hash_hex: '00'.repeat(16) } },
      'iroha_node_protocol_unsupported',
    ],
    [
      'the pinned genesis under the other data model that the wallet speaks',
      { capabilities: { ...irohaNodeCapabilities(), data_model_version: OTHER_DATA_MODEL } },
      'iroha_node_protocol_unsupported',
    ],
    ['a missing fee schedule', { fees: { fee_asset_id: TAIRA_XOR_ASSET_ID } }, 'iroha_fee_estimation_unavailable'],
  ] as const)('refuses to sign against %s', async (_label, script, message) => {
    const { client, submitted } = scriptedTorii(script);
    const codec = { buildAndSignTransfer: vi.fn() };

    await expect(makeIrohaTransfer(transferParams(), codec, getIrohaTransferFrameBytes, client)).rejects.toThrow(message);
    expect(codec.buildAndSignTransfer).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it('refuses amounts finer than the asset scale', async () => {
    const { client } = scriptedTorii();

    await expect(
      estimateIrohaTransferFee(transferParams(createState(), { amount: '1.0000000001' }), getIrohaTransferFrameBytes, client)
    ).rejects.toThrow('invalid_iroha_amount_precision');
  });

  it.each([
    ['the amount plus fee', { balances: [{ asset: TAIRA_XOR_ASSET_ID, quantity: '12.34' }] }, {}, 'iroha_insufficient_balance'],
    [
      'the fee in XOR for another asset',
      { balances: [{ asset: KINA_ASSET_ID, quantity: '50' }] },
      { amount: '5', assetId: KINA_ASSET_ID },
      'iroha_insufficient_fee_balance',
    ],
  ] as const)('refuses to sign without funds for %s', async (_label, script, overrides, message) => {
    const { client, submitted } = scriptedTorii(script);
    const codec = { buildAndSignTransfer: vi.fn() };

    await expect(
      makeIrohaTransfer(transferParams(createState(), overrides), codec, getIrohaTransferFrameBytes, client)
    ).rejects.toThrow(message);
    expect(codec.buildAndSignTransfer).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  const countingCodec = () => {
    const signed: IrohaTransferCodecInput[] = [];
    const codec: IrohaTransferCodec = {
      async buildAndSignTransfer(input) {
        signed.push(input);

        return browserIrohaTransferCodec.buildAndSignTransfer(input);
      },
    };

    return { codec, signed };
  };
  const xor = (quantity: string, scope?: string) => ({ asset: TAIRA_XOR_ASSET_ID, quantity, scope });

  it.each([
    ['a repeated asset row', { balances: [xor('60'), xor('60')] }, 'iroha_duplicate_account_asset_scope'],
    ['an asset row repeated on the next page', { balancePages: [[xor('60')], [xor('60')]] }, 'iroha_duplicate_account_asset_scope'],
    [
      'a cursor past the tenth page',
      { balancePages: [[xor('1000')], ...Array.from({ length: 10 }, () => [])] },
      'iroha_incomplete_account_asset_snapshot',
    ],
  ] as const)('refuses to sign from a balance walk with %s', async (_label, script, message) => {
    const { client, submitted } = scriptedTorii(script);
    const { codec, signed } = countingCodec();
    const params = transferParams(createState(), { amount: '100' });
    const outcome = await makeIrohaTransfer(params, codec, getIrohaTransferFrameBytes, client).then(
      () => 'sent',
      (error: Error) => error.message
    );

    expect(signed).toHaveLength(0);
    expect(submitted).toHaveLength(0);
    expect(outcome).toBe(message);
  });

  it.each([
    ['sends from a walk that ends on the tenth page', '50', 'sent'],
    ['pays only from the global row, not a row of another scope', '100', 'iroha_insufficient_balance'],
  ])('%s', async (_label, amount, expected) => {
    const { client, submitted } = scriptedTorii({
      balancePages: [
        ...Array.from({ length: 9 }, () => []),
        [xor('60'), xor('60', 'dataspace:1'), { asset: KINA_ASSET_ID, quantity: '60' }],
      ],
    });
    const { codec, signed } = countingCodec();
    const params = transferParams(createState(), { amount });
    const outcome = await makeIrohaTransfer(params, codec, getIrohaTransferFrameBytes, client).then(
      () => 'sent',
      (error: Error) => error.message
    );

    expect(outcome).toBe(expected);
    expect(signed).toHaveLength(expected === 'sent' ? 1 : 0);
    expect(submitted).toHaveLength(expected === 'sent' ? 1 : 0);
  });

  it('signs with the bundled browser codec and submits the exact bytes to Torii', async () => {
    const { client, statusHashes, submitted } = scriptedTorii({ statuses: ['missing', { kind: 'Queued' }] });
    const inputs: IrohaTransferCodecInput[] = [];
    const codec: IrohaTransferCodec = {
      async buildAndSignTransfer(input) {
        inputs.push(input);

        return browserIrohaTransferCodec.buildAndSignTransfer(input);
      },
    };
    const params = transferParams();

    await makeIrohaTransfer(params, codec, getIrohaTransferFrameBytes, client);

    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      amount: '12.34',
      authority: TAIRA_ACCOUNT_ID,
      destinationAccountId: TAIRA_COUNTERPARTY,
      feeAssetDefinitionId: TAIRA_XOR_ASSET_ID,
      maxFee: '0.01',
      networkId: NETWORK_ID,
      networkPrefix: 369,
      signingPublicKeyHex: IROHA_PUBLIC_KEY,
      sourceAssetId: `${TAIRA_XOR_ASSET_ID}#${TAIRA_ACCOUNT_ID}`,
      ttlMs: 60_000,
    });
    expect(submitted).toHaveLength(1);
    expect(submitted[0][0]).toBe(1);
    expect(new Set(statusHashes).size).toBe(1);
    expect(statusHashes[0]).toMatch(/^[0-9a-f]{63}[13579bdf]$/u);
    expect(params.callback).toHaveBeenCalledWith({ status: true });
    expect(params.state.balanceService.fetchBalance).toHaveBeenCalledWith(
      expect.objectContaining({ irohaAddress: TAIRA_ACCOUNT_ID, irohaNetworks: ['Taira'] })
    );
  });

  // balance-privacy supplement: the console gets fixed messages, never the hash, the account or a raw error.
  it('logs no transaction hash, account or raw error after a send', async () => {
    const logs = (['info', 'warn', 'error'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined));
    try {
      const { client, statusHashes } = scriptedTorii({ statuses: ['missing', { kind: 'Queued' }] });
      const params = transferParams();
      vi.mocked(params.state.balanceService.fetchBalance).mockRejectedValue(new Error(`node refused ${TAIRA_ACCOUNT_ID}`));

      await makeIrohaTransfer(params, browserIrohaTransferCodec, getIrohaTransferFrameBytes, client);
      await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('Failed to refresh Iroha balance after transfer'));

      const printed = logs.flatMap(log => log.mock.calls).flat().map(String).join('\n');
      expect(printed).not.toContain(statusHashes[0]);
      expect(printed).not.toContain(TAIRA_ACCOUNT_ID);
      expect(printed).not.toContain('node refused');
    } finally {
      logs.forEach(log => log.mockRestore());
    }
  });

  it('surfaces a ledger rejection without reporting success', async () => {
    const { client } = scriptedTorii({ statuses: [{ kind: 'Rejected', reason: 'insufficient funds' }] });
    const params = transferParams();
    const error = await makeIrohaTransfer(params, browserIrohaTransferCodec, getIrohaTransferFrameBytes, client).catch(
      (caught: unknown) => caught
    );

    expect(error).toBeInstanceOf(IrohaTransactionRejectedError);
    expect(params.callback).not.toHaveBeenCalled();
  });

  it('produces deterministic canonical bytes and refuses a key that does not control the account', async () => {
    const input: IrohaTransferCodecInput = {
      amount: '1.5',
      authority: TAIRA_ACCOUNT_ID,
      creationTimeMs: 1_792_674_000_000,
      derivationPath: "m/44'/617'/0'/0'",
      destinationAccountId: TAIRA_COUNTERPARTY,
      feeAssetDefinitionId: TAIRA_XOR_ASSET_ID,
      maxFee: '0.01',
      mnemonicOrSeed: MNEMONIC,
      networkId: NETWORK_ID,
      networkPrefix: 369,
      signingPublicKeyHex: IROHA_PUBLIC_KEY,
      sourceAssetId: `${TAIRA_XOR_ASSET_ID}#${TAIRA_ACCOUNT_ID}`,
      ttlMs: 60_000,
    };
    const first = await browserIrohaTransferCodec.buildAndSignTransfer(input);
    const second = await (await requireProductionIrohaTransferCodec()).buildAndSignTransfer(input);
    const otherAmount = await browserIrohaTransferCodec.buildAndSignTransfer({ ...input, amount: '1.6' });

    expect(Array.from(first.signedTransaction)).toEqual(Array.from(second.signedTransaction));
    expect(first.signedTransactionHashHex).toBe(second.signedTransactionHashHex);
    expect(otherAmount.signedTransactionHashHex).not.toBe(first.signedTransactionHashHex);
    await expect(
      browserIrohaTransferCodec.buildAndSignTransfer({ ...input, signingPublicKeyHex: OTHER_PUBLIC_KEY })
    ).rejects.toThrow('iroha_signing_key_mismatch');
    await expect(
      browserIrohaTransferCodec.buildAndSignTransfer({ ...input, sourceAssetId: `${TAIRA_XOR_ASSET_ID}#${TAIRA_COUNTERPARTY}` })
    ).rejects.toThrow();
  });
});
