import { base58Decode } from '@polkadot/util-crypto';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  SPL_TOKEN_PROGRAM_ADDRESS,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  createSolanaSplTokenTransferTransaction,
  createSolanaSystemTransferTransaction,
  deriveAssociatedTokenAddress,
  estimateSolanaTransferFee,
  getSolanaNetworkKind,
  getSolanaRpcUrl,
  getSolanaRpcUrls,
  lamportsToSolString,
  makeSolanaTransfer,
  normalizeSolanaAddress,
  prepareSolanaTransferForTest,
  resolveSolanaTransferSource,
  solanaAmountToLamports,
  solanaTokenAmountToBaseUnits,
  type SolanaTransferClient,
} from '@extension-base/api/solana/transfer';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';
import * as solanaTransaction from '@/util/solanaTransaction';
import { WalletEcosystem } from '@/interfaces';
import { getTransferErrorLocaleKey } from '@/helpers/transferErrors';
import { getSolanaSerializedMessageBase64, parseSolanaSerializedTransaction } from '@/util/solanaTransaction';

const mnemonic = vectors.vectors[0].mnemonic;
const solanaAddress = vectors.vectors[0].expected.solana.address;
const recipient = vectors.vectors[1].expected.solana.address;
const otherMnemonic = vectors.vectors[1].mnemonic;
const storedAccount = 'stored-substrate-account';
const blockhash = '7GjNiPun3AzEazTZoFEjZgcBMeuaXdpjHq2raZTmTrfs';
const tokenMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const sourceTokenAccount = '5N3f1tj9v1vc5TUZ8S7mCAnVmjVKrfnzXWhxLaxyZAgt';
const recipientTokenAccount = 'GSpMV7g3LwYkMTXbaDKfX7H26kwFGS5qcA9pEGD9TbFa';

function standardSolanaTokenBalance(overrides: Record<string, unknown> = {}) {
  return {
    address: storedAccount,
    free: '100',
    frozen: '0',
    icon: 'solana',
    id: tokenMint,
    isNative: false,
    isUtility: false,
    locked: '0',
    mainNetwork: 'Solana',
    name: 'Solana',
    precision: 6,
    relayChain: 'solana',
    reserved: '0',
    solanaTokenAccountAddress: sourceTokenAccount,
    solanaTokenExtensions: [],
    solanaTokenMint: tokenMint,
    solanaTokenProgram: 'spl-token',
    solanaTokenProgramId: SPL_TOKEN_PROGRAM_ADDRESS,
    solanaTokenState: 'initialized',
    solanaTokenTransferFeeConfig: null,
    solanaTokenTransferHook: null,
    state: 'ready',
    symbol: 'USDC',
    total: '100',
    transferable: '100',
    type: 'solana',
    ...overrides,
  };
}

function solanaNetwork(name = 'Solana', chainId = 'solana:mainnet', overrides: Partial<NetworkJson> = {}): NetworkJson {
  return {
    active: true,
    addressPrefix: 0,
    assets: [{ id: 'SOL', isNative: true, isUtility: true, precision: 9, symbol: 'SOL' }],
    chain: name,
    chainId,
    currentProvider: 'rpc',
    customNodes: [],
    disabled: false,
    ecosystem: 'solana',
    favorite: [],
    genesisHash: `0x${chainId}`,
    icon: 'solana',
    key: name,
    name,
    nodes: [{ name: 'node-rpc', url: 'https://node.solana.example' }],
    options: chainId.includes('devnet') ? ['testnet'] : undefined,
    providers: { rpc: 'https://provider.solana.example' },
    ss58Format: 0,
    types: { name, url: '' },
    ...overrides,
  } as unknown as NetworkJson;
}

function createState({
  seed = mnemonic,
  sourceAddress = solanaAddress,
  tokenBalance,
  networks = {
    Solana: solanaNetwork(),
    'Solana Devnet': solanaNetwork('Solana Devnet', 'solana:devnet', {
      currentProvider: '',
      providers: {},
    }),
  },
}: {
  networks?: Record<string, NetworkJson>;
  seed?: string;
  sourceAddress?: string;
  tokenBalance?: ReturnType<typeof standardSolanaTokenBalance>;
} = {}) {
  return {
    balanceService: {
      fetchBalance: vi.fn(async () => []),
      getTokenBalance: vi.fn((_address: string, assetId: string, relayChain?: string) => {
        if (!tokenBalance || assetId !== tokenBalance.id || relayChain !== 'solana') throw new Error('token_not_found');

        return {
          balances: [tokenBalance],
          groupId: tokenBalance.id,
          relayChain: 'solana',
        };
      }),
    },
    keyringService: {
      exportMnemonic: vi.fn(() => ({ seed })),
      getAllAccounts: vi.fn(() => [
        {
          address: storedAccount,
          meta: {
            solanaAddress: sourceAddress,
            walletEcosystem: WalletEcosystem.Substrate,
          },
        },
      ]),
    },
    networkService: {
      networkMap: networks,
    },
  } as unknown as State;
}

const SYSTEM_ACCOUNT = { data: ['', 'base64'], executable: false, lamports: 5_000_000, owner: SYSTEM_PROGRAM_ADDRESS };

function createClient({
  accounts = { [recipient]: SYSTEM_ACCOUNT },
  balanceLamports = 10_000_000_000,
  feeLamports = 5000,
  sendSignature,
  signatureStatus = { confirmationStatus: 'confirmed', confirmations: 1, err: null, slot: 130 },
  simulationError = null,
}: {
  accounts?: Record<string, unknown>;
  balanceLamports?: number;
  feeLamports?: number | null;
  sendSignature?: string;
  signatureStatus?: unknown;
  simulationError?: unknown;
} = {}): SolanaTransferClient {
  return {
    getAccountInfo: vi.fn(async (address: string) => (accounts[address] ?? null) as never),
    getMultipleAccounts: vi.fn(async (addresses: string[]) => {
      const live: Record<string, unknown> = {
        [tokenMint]: {
          ...SYSTEM_ACCOUNT, owner: SPL_TOKEN_PROGRAM_ADDRESS, space: 82,
          data: { parsed: { type: 'mint', info: { decimals: 6, isInitialized: true } } },
        },
        [sourceTokenAccount]: {
          ...SYSTEM_ACCOUNT, owner: SPL_TOKEN_PROGRAM_ADDRESS, space: 165,
          data: { parsed: { type: 'account', info: {
            mint: tokenMint, owner: solanaAddress, state: 'initialized', tokenAmount: { decimals: 6, amount: '100000000' },
          } } },
        },
        ...accounts,
      };
      return addresses.map(address => (live[address] ?? null) as never);
    }),
    getBalance: vi.fn(async () => balanceLamports),
    getFeeForMessage: vi.fn(async () => ({ context: { slot: 124 }, value: feeLamports })),
    getLatestBlockhash: vi.fn(async () => ({
      context: { slot: 123 },
      value: { blockhash, lastValidBlockHeight: 456 },
    })),
    getMinimumBalanceForRentExemption: vi.fn(async (bytes: number) => (bytes === 0 ? 890_880 : 2_039_280)),
    getRecentPrioritizationFees: vi.fn(async () => [{ prioritizationFee: 0, slot: 120 }]),
    getSignatureStatuses: vi.fn(async () => [signatureStatus as never]),
    // The blockhash is still valid, so an unconfirmed signature stays pending.
    resolveSignatures: vi.fn(async (queries) => queries.map(() => ({ state: 'pending' }) as const)),
    sendRawTransaction: vi.fn(async () => sendSignature ?? ''),
    simulateTransaction: vi.fn(async () => ({
      context: { slot: 125 },
      value: {
        err: simulationError,
        logs: [],
      },
    })),
  };
}

const memoryPendingStore = () => {
  let records: Array<{ signature: string }> = [];

  return {
    list: vi.fn(async () => records as never[]),
    refuse: vi.fn(async () => {}),
    remove: vi.fn(async (signatures: string[]) => {
      records = records.filter(({ signature }) => !signatures.includes(signature));
    }),
    save: vi.fn(async (record: { signature: string }) => {
      records = [...records, record];
    }),
    get records() {
      return records;
    },
  };
};

const sendOptions = (pendingStore = memoryPendingStore()) => ({
  pendingStore,
  pollIntervalMs: 0,
  sleep: async () => undefined,
});

function transferParams(state = createState()) {
  return {
    amount: '1.25',
    approvedMaxFee: '1',
    assetId: 'SOL',
    from: storedAccount,
    networkKey: 'Solana',
    state,
    to: recipient,
  };
}

function tokenTransferParams(state = createState({ tokenBalance: standardSolanaTokenBalance() })) {
  return {
    amount: '12.345678',
    approvedMaxFee: '1',
    assetId: tokenMint,
    from: storedAccount,
    networkKey: 'Solana',
    state,
    to: recipient,
  };
}

function parseCompiledInstructions(transaction: Uint8Array) {
  const parsed = parseSolanaSerializedTransaction(transaction);
  const message = parsed.messageBytes;
  let offset = parsed.version === 0 ? 1 : 0;

  offset += 3;

  const accountCount = readCompactU16ForTest(message, offset);

  offset = accountCount.offset + accountCount.value * 32 + 32;

  const instructionCount = readCompactU16ForTest(message, offset);
  const instructions: { accountIndexes: number[]; data: number[]; programIndex: number }[] = [];

  offset = instructionCount.offset;

  for (let index = 0; index < instructionCount.value; index += 1) {
    const programIndex = message[offset];
    const accountIndexCount = readCompactU16ForTest(message, offset + 1);

    offset = accountIndexCount.offset;

    const accountIndexes = [...message.slice(offset, offset + accountIndexCount.value)];

    offset += accountIndexCount.value;

    const dataLength = readCompactU16ForTest(message, offset);

    offset = dataLength.offset;

    const data = [...message.slice(offset, offset + dataLength.value)];

    offset += dataLength.value;
    instructions.push({ accountIndexes, data, programIndex });
  }

  return { instructions, parsed };
}

function readCompactU16ForTest(bytes: Uint8Array, offset: number): { offset: number; value: number } {
  let value = 0;
  let shift = 0;

  for (let index = 0; index < 3; index += 1) {
    const byte = bytes[offset];

    offset += 1;
    value |= (byte & 0x7f) << shift;

    if ((byte & 0x80) === 0) return { offset, value };

    shift += 7;
  }

  throw new Error('invalid_compact_u16');
}

const originalSolanaFlag = process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;

describe('background Solana transfer adapter', () => {
  beforeEach(() => {
    process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = 'true';
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalSolanaFlag === undefined) delete process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS;
    else process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = originalSolanaFlag;
  });

  it('normalizes SOL amounts without floating point loss and rejects unsafe input', () => {
    expect(solanaAmountToLamports('0.000000001')).toBe(1n);
    expect(solanaAmountToLamports('1.23456789')).toBe(1_234_567_890n);
    expect(solanaAmountToLamports('10')).toBe(10_000_000_000n);
    expect(lamportsToSolString(1_234_567_890n)).toBe('1.23456789');
    expect(lamportsToSolString(5000n)).toBe('0.000005');

    expect(() => solanaAmountToLamports('0')).toThrow('invalid_solana_amount');
    expect(() => solanaAmountToLamports(' 1')).toThrow('invalid_solana_amount');
    expect(() => solanaAmountToLamports('1e3')).toThrow('invalid_solana_amount');
    expect(() => solanaAmountToLamports('0.0000000001')).toThrow('invalid_solana_amount');
    expect(() => solanaAmountToLamports('18446744074')).toThrow('invalid_solana_amount');
  });

  it('normalizes SPL token amounts and derives associated token accounts deterministically', () => {
    expect(solanaTokenAmountToBaseUnits('12.345678', 6)).toBe(12_345_678n);
    expect(solanaTokenAmountToBaseUnits('1', 0)).toBe(1n);
    expect(solanaTokenAmountToBaseUnits('18446744073709.551615', 6)).toBe(18_446_744_073_709_551_615n);
    expect(deriveAssociatedTokenAddress({ mint: tokenMint, owner: solanaAddress })).toBe(sourceTokenAccount);
    expect(deriveAssociatedTokenAddress({ mint: tokenMint, owner: recipient })).toBe(recipientTokenAccount);

    expect(() => solanaTokenAmountToBaseUnits('0', 6)).toThrow('invalid_solana_amount');
    expect(() => solanaTokenAmountToBaseUnits('1.0000001', 6)).toThrow('invalid_solana_amount');
    expect(() => solanaTokenAmountToBaseUnits('1.1', 0)).toThrow('invalid_solana_amount');
    expect(() => solanaTokenAmountToBaseUnits('18446744073709.551616', 6)).toThrow('invalid_solana_amount');
  });

  it('detects Solana network kind and uses selected RPC providers before defaults', () => {
    const mainnet = solanaNetwork();
    const devnet = solanaNetwork('Solana Devnet', 'solana:devnet', {
      currentProvider: '',
      providers: {},
    });
    const custom = solanaNetwork('Solana Custom', 'solana:mainnet', {
      currentProvider: 'user',
      customProviders: { user: 'https://custom.solana.example' },
      providers: {},
    });

    expect(getSolanaNetworkKind(mainnet)).toBe('mainnet');
    expect(getSolanaNetworkKind(devnet)).toBe('devnet');
    expect(getSolanaRpcUrl(mainnet)).toBe('https://provider.solana.example');
    expect(getSolanaRpcUrl(devnet)).toBe('https://node.solana.example');
    expect(getSolanaRpcUrl(custom)).toBe('https://custom.solana.example');
    // The selected node comes first, then registry nodes, then public mainnet nodes.
    expect(getSolanaRpcUrls(mainnet)).toEqual([
      'https://provider.solana.example',
      'https://node.solana.example',
      'https://solana-rpc.publicnode.com',
      'https://public.rpc.solanavibestation.com',
    ]);
    expect(getSolanaRpcUrls(devnet)).toEqual(['https://node.solana.example', 'https://api.devnet.solana.com']);
    expect(getSolanaRpcUrls(mainnet).some((url) => url.includes('si.soramitsu.io'))).toBe(false);
    expect(() => getSolanaNetworkKind({ ecosystem: 'substrate' } as NetworkJson)).toThrow('unsupported_solana_network');
  });

  it('puts the node the user chose first, whether the state names a provider or stores its address', () => {
    const chosen = 'https://chosen.solana.example/?api-key=key';
    const stored = solanaNetwork('Solana', 'solana:mainnet', {
      currentProvider: chosen,
      customNodes: [
        { name: 'first', url: 'https://first.solana.example' },
        { name: 'chosen', url: chosen },
      ],
    });

    // The node screen stores the chosen node's address, not a provider key, and the other custom nodes follow it.
    expect(getSolanaRpcUrls(stored)).toEqual([
      chosen,
      'https://first.solana.example',
      'https://node.solana.example',
      'https://solana-rpc.publicnode.com',
      'https://public.rpc.solanavibestation.com',
    ]);
    expect(getSolanaRpcUrl(stored)).toBe(chosen);
  });

  it('does not trust a selected address that is no longer one of the listed nodes', () => {
    // The node screen stores the address of the chosen node; deleting that node leaves the address behind.
    const deleted = solanaNetwork('Solana', 'solana:mainnet', {
      currentProvider: 'https://deleted.solana.example/?api-key=key',
      customNodes: [],
    });
    const registry = solanaNetwork('Solana', 'solana:mainnet', { currentProvider: 'https://node.solana.example' });

    expect(getSolanaRpcUrls(deleted)).toEqual([
      'https://node.solana.example',
      'https://solana-rpc.publicnode.com',
      'https://public.rpc.solanavibestation.com',
    ]);
    // A registry node the user picked is listed, so it is still tried first.
    expect(getSolanaRpcUrls(registry)[0]).toBe('https://node.solana.example');
  });

  it('ignores node addresses it cannot use, so the public nodes still serve', () => {
    const network = solanaNetwork('Solana', 'solana:mainnet', {
      currentProvider: 'wss://ws.solana.example',
      customNodes: [
        { name: 'insecure', url: 'http://insecure.solana.example' },
        { name: 'credentials', url: 'https://user:secret@solana.example' },
        { name: 'local', url: 'http://localhost:8899' },
      ],
      nodes: [],
    });

    expect(getSolanaRpcUrls(network)).toEqual([
      'http://localhost:8899',
      'https://solana-rpc.publicnode.com',
      'https://public.rpc.solanavibestation.com',
    ]);
  });

  it('builds a canonical legacy SystemProgram transfer transaction', () => {
    const transaction = createSolanaSystemTransferTransaction({
      from: solanaAddress,
      lamports: 1_250_000_000n,
      recentBlockhash: blockhash,
      to: recipient,
    });
    const parsed = parseSolanaSerializedTransaction(transaction);

    expect(parsed.version).toBe('legacy');
    expect(parsed.requiredSignatures).toBe(1);
    expect(parsed.accountKeys).toEqual([solanaAddress, recipient, SYSTEM_PROGRAM_ADDRESS]);
    expect(parsed.recentBlockhash).toBe(blockhash);
    expect(parsed.instructionCount).toBe(1);
    expect(parsed.readonlyUnsignedAccounts).toBe(1);
    expect(getSolanaSerializedMessageBase64(transaction)).toMatch(/^[A-Za-z0-9+/]+={0,2}$/u);
    expect(base58Decode(parsed.accountKeys[0])).toHaveLength(32);
  });

  it('builds a standard SPL Token transfer with idempotent recipient ATA creation', () => {
    const transaction = createSolanaSplTokenTransferTransaction({
      amount: 12_345_678n,
      decimals: 6,
      from: solanaAddress,
      mint: tokenMint,
      recentBlockhash: blockhash,
      sourceTokenAccount,
      toOwner: recipient,
      tokenProgramId: SPL_TOKEN_PROGRAM_ADDRESS,
    });
    const { instructions, parsed } = parseCompiledInstructions(transaction);

    expect(parsed.version).toBe('legacy');
    expect(parsed.requiredSignatures).toBe(1);
    expect(parsed.readonlySignedAccounts).toBe(0);
    expect(parsed.readonlyUnsignedAccounts).toBe(5);
    expect(parsed.accountKeys).toEqual([
      solanaAddress,
      recipientTokenAccount,
      sourceTokenAccount,
      recipient,
      tokenMint,
      SYSTEM_PROGRAM_ADDRESS,
      SPL_TOKEN_PROGRAM_ADDRESS,
      ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    ]);
    expect(parsed.instructionCount).toBe(2);
    expect(instructions[0]).toEqual({
      accountIndexes: [0, 1, 3, 4, 5, 6],
      data: [1],
      programIndex: 7,
    });
    expect(instructions[1]).toEqual({
      accountIndexes: [2, 4, 1, 0],
      data: [12, 78, 97, 188, 0, 0, 0, 0, 0, 6],
      programIndex: 6,
    });
  });

  it('resolves the stored universal-wallet Solana source and rejects unsafe source states', () => {
    const state = createState();
    const source = resolveSolanaTransferSource(state, solanaAddress);

    expect(source).toMatchObject({
      accountAddress: storedAccount,
      mnemonicOrSeed: mnemonic,
      solanaAddress,
      walletEcosystem: WalletEcosystem.Substrate,
    });
    expect(state.keyringService.exportMnemonic).toHaveBeenCalledWith({
      address: storedAccount,
      walletEcosystem: WalletEcosystem.Substrate,
    });

    expect(() => normalizeSolanaAddress(`${solanaAddress} `)).toThrow('invalid_solana_address');
    expect(() => normalizeSolanaAddress('1111111111111111111111111111111')).toThrow('invalid_solana_address');
    expect(() => resolveSolanaTransferSource(createState(), 'missing')).toThrow('solana_account_not_found');
    expect(() => resolveSolanaTransferSource(createState({ seed: '' }), storedAccount)).toThrow(
      'solana_mnemonic_unavailable'
    );
    expect(() => resolveSolanaTransferSource(createState({ seed: otherMnemonic }), storedAccount)).toThrow(
      'invalid_solana_source_address'
    );
  });

  it('estimates SOL transfer fees through configured Solana RPC', async () => {
    const client = createClient();

    await expect(estimateSolanaTransferFee(transferParams(), client)).resolves.toBe('0.000005');
    expect(client.getLatestBlockhash).toHaveBeenCalledWith('confirmed');
    expect(client.getFeeForMessage).toHaveBeenCalledWith(expect.any(String), 'confirmed');

    await expect(estimateSolanaTransferFee({ ...transferParams(), assetId: 'USDC' }, client)).rejects.toThrow(
      'unsupported_solana_asset'
    );
    await expect(estimateSolanaTransferFee({ ...transferParams(), to: 'bad-address' }, client)).rejects.toThrow(
      'invalid_solana_recipient'
    );
    await expect(estimateSolanaTransferFee(transferParams(), createClient({ feeLamports: null }))).rejects.toThrow(
      'solana_fee_unavailable'
    );
  });

  it('estimates standard SPL token transfer fees from stored Solana token metadata', async () => {
    const state = createState({ tokenBalance: standardSolanaTokenBalance() });
    const client = createClient();

    // The recipient has no token account yet: the fee includes the one-time
    // rent-exempt deposit that creates it.
    await expect(estimateSolanaTransferFee(tokenTransferParams(state), client)).resolves.toBe('0.00204428');
    expect(state.balanceService.getTokenBalance).toHaveBeenCalledWith(storedAccount, tokenMint, 'solana');

    const existingTokenAccountClient = createClient({
      accounts: {
        [recipient]: SYSTEM_ACCOUNT,
        [recipientTokenAccount]: {
          data: { parsed: { info: {
            mint: tokenMint, owner: recipient, state: 'initialized', tokenAmount: { decimals: 6, amount: '0' },
          }, type: 'account' } },
          space: 165,
          executable: false,
          lamports: 2_039_280,
          owner: SPL_TOKEN_PROGRAM_ADDRESS,
        },
      },
    });

    await expect(estimateSolanaTransferFee(tokenTransferParams(state), existingTokenAccountClient)).resolves.toBe(
      '0.000005'
    );
    expect(client.getLatestBlockhash).toHaveBeenCalledWith('confirmed');
    expect(client.getFeeForMessage).toHaveBeenCalledWith(expect.any(String), 'confirmed');
  });

  it('prepares, signs, and broadcasts standard SPL token transfers', async () => {
    vi.useFakeTimers();

    const state = createState({ tokenBalance: standardSolanaTokenBalance() });
    const prepareClient = createClient();
    const prepared = await prepareSolanaTransferForTest(tokenTransferParams(state), prepareClient);
    const sendClient = createClient({ sendSignature: prepared.signed.signatureBase58 });
    const callback = vi.fn();
    const { parsed } = parseCompiledInstructions(prepared.unsignedTransaction);

    expect(prepared.transferKind).toBe('spl-token');
    expect(prepared.amountBaseUnits).toBe(12_345_678n);
    expect(prepared.token).toMatchObject({
      decimals: 6,
      mint: tokenMint,
      sourceTokenAccount,
      tokenProgramId: SPL_TOKEN_PROGRAM_ADDRESS,
    });
    expect(parsed.accountKeys).toContain(recipientTokenAccount);

    await makeSolanaTransfer({ ...tokenTransferParams(state), callback }, sendClient, sendOptions());

    expect(sendClient.simulateTransaction).toHaveBeenCalledWith(prepared.signed.signedTransactionBase64, {
      commitment: 'confirmed',
      replaceRecentBlockhash: false,
      sigVerify: true,
    });
    expect(sendClient.sendRawTransaction).toHaveBeenCalledWith(prepared.signed.signedTransactionBase64, {
      maxRetries: 3,
      preflightCommitment: 'confirmed',
      skipPreflight: false,
    }, expect.any(Function));
    expect(callback).toHaveBeenCalledWith({ status: true });

    await vi.advanceTimersByTimeAsync(8000);
    expect(state.balanceService.fetchBalance).toHaveBeenCalledWith({
      address: storedAccount,
      ethereumAddress: '',
      solanaAddress,
      solanaNetworks: ['Solana'],
      walletEcosystem: WalletEcosystem.Solana,
    });
  });

  it('revalidates a plain Token-2022 mint and account, then signs TransferChecked with the correct rent and program', async () => {
    const owner = TOKEN_2022_PROGRAM_ADDRESS;
    const state = createState({ tokenBalance: standardSolanaTokenBalance({ solanaTokenProgram: 'token-2022', solanaTokenProgramId: owner }) });
    const mint = { ...SYSTEM_ACCOUNT, owner, space: 82, data: { parsed: { type: 'mint', info: { decimals: 6, isInitialized: true } } } };
    const info = { mint: tokenMint, owner: solanaAddress, state: 'initialized', tokenAmount: { decimals: 6, amount: '100000000' },
      extensions: [{ extension: 'immutableOwner' }] };
    const source = { ...SYSTEM_ACCOUNT, owner, space: 170, data: { parsed: { type: 'account', info } } };
    const accounts = { [recipient]: SYSTEM_ACCOUNT, [tokenMint]: mint, [sourceTokenAccount]: source };
    const client = createClient({ accounts });
    const prepared = await prepareSolanaTransferForTest(tokenTransferParams(state), client);
    expect(client.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(170);
    expect(prepared.token?.tokenProgramId).toBe(owner);
    const { parsed } = parseCompiledInstructions(prepared.unsignedTransaction);
    expect(parsed.accountKeys).toContain(owner);
    expect(parsed.accountKeys).toContain(deriveAssociatedTokenAddress({ mint: tokenMint, tokenProgramId: owner, owner: recipient }));
    const destination = deriveAssociatedTokenAddress({ mint: tokenMint, tokenProgramId: owner, owner: recipient });
    const existing = { ...source, data: { parsed: { type: 'account', info: { ...info, owner: recipient } } } };
    await expect(estimateSolanaTransferFee(tokenTransferParams(state), createClient({ accounts: { ...accounts, [destination]: existing } }))).resolves.toBe('0.000005');
    for (const change of [
      { [tokenMint]: { ...mint, space: 278 } },
      { [tokenMint]: { ...mint, owner: SPL_TOKEN_PROGRAM_ADDRESS } },
      { [tokenMint]: { ...mint, data: { parsed: { type: 'mint', info: { ...mint.data.parsed.info, extensions: [{ extension: 'transferHook' }] } } } } },
      { [sourceTokenAccount]: { ...source, data: { parsed: { type: 'account', info: { ...info, owner: recipient } } } } },
      { [sourceTokenAccount]: { ...source, space: 165 } },
      { [sourceTokenAccount]: { ...source, data: { parsed: { type: 'account', info: { ...info, state: 'frozen' } } } } },
      { [destination]: { ...existing, space: 190 } },
    ]) {
      await expect(prepareSolanaTransferForTest(tokenTransferParams(state), createClient({ accounts: { ...accounts, ...change } }))).rejects.toThrow();
    }
  });

  describe('Token-2022 mints with extensions', () => {
    const owner = TOKEN_2022_PROGRAM_ADDRESS;
    const destination = deriveAssociatedTokenAddress({ mint: tokenMint, tokenProgramId: owner, owner: recipient });
    const noFee = { epoch: 605, maximumFee: 0, transferFeeBasisPoints: 0 };
    const fee = { epoch: 900, maximumFee: 5_000_000, transferFeeBasisPoints: 25 };
    const freeFees = { extension: 'transferFeeConfig', state: { newerTransferFee: noFee, olderTransferFee: noFee, withheldAmount: 0 } };
    const noHook = { extension: 'transferHook', state: { authority: tokenMint, programId: null } };
    // The extensions PayPal USD carries on mainnet, 2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo, read 2026-12-31.
    const paypalUsd = [
      { extension: 'mintCloseAuthority', state: { closeAuthority: tokenMint } },
      { extension: 'permanentDelegate', state: { delegate: tokenMint } },
      freeFees,
      { extension: 'confidentialTransferMint', state: { autoApproveNewAccounts: false } },
      { extension: 'confidentialTransferFeeConfig', state: { harvestToMintEnabled: true, withheldAmount: '' } },
      noHook,
      { extension: 'metadataPointer', state: { metadataAddress: tokenMint } },
      { extension: 'tokenMetadata', state: { name: 'PayPal USD', symbol: 'PYUSD' } },
    ];
    const immutable = { extension: 'immutableOwner' };
    const held = (holder: string, extensions: unknown[], space: number, state = 'initialized') => ({
      ...SYSTEM_ACCOUNT, owner, space,
      data: { parsed: { type: 'account', info: { mint: tokenMint, owner: holder, state, tokenAmount: { decimals: 6, amount: '100000000' }, extensions } } },
    });
    const prepare = (mintExtensions: unknown[], existing?: unknown, source: unknown = held(solanaAddress, [immutable], 170)) => {
      const client = createClient({ accounts: {
        [recipient]: SYSTEM_ACCOUNT,
        [tokenMint]: { ...SYSTEM_ACCOUNT, owner, space: 600, data: { parsed: { type: 'mint', info: { decimals: 6, isInitialized: true, extensions: mintExtensions } } } },
        [sourceTokenAccount]: source,
        ...(existing ? { [destination]: existing } : {}),
      } });
      // The cached row lists extensions too: only the mint read for this payment decides.
      const state = createState({ tokenBalance: standardSolanaTokenBalance({
        solanaTokenProgram: 'token-2022', solanaTokenProgramId: owner, solanaTokenExtensions: ['transferFeeConfig'],
        solanaTokenTransferFeeConfig: {}, solanaTokenTransferHook: {},
      }) });
      return { client, result: prepareSolanaTransferForTest(tokenTransferParams(state), client) };
    };

    it.each([
      ['a name stored on the mint', paypalUsd.slice(6), 170],
      ['PayPal USD', paypalUsd, 187],
      ['transfers that can be paused', [{ extension: 'pausableConfig', state: { authority: tokenMint, paused: false } }, noHook], 179],
      ['accounts that start ready', [{ extension: 'defaultAccountState', state: { accountState: 'initialized' } }], 170],
      ['a fee capped at zero', [{ extension: 'transferFeeConfig', state: { newerTransferFee: { ...fee, maximumFee: 0 }, olderTransferFee: noFee } }], 182],
    ])('sends a token with %s, at the rent its new account really needs', async (_case, extensions, bytes) => {
      const { client, result } = prepare(extensions);
      const prepared = await result;

      expect(client.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(bytes);
      const { parsed } = parseCompiledInstructions(prepared.unsignedTransaction);
      expect(parsed.accountKeys).toEqual(expect.arrayContaining([owner, destination]));
    });

    it.each([
      ['a fee now', 'solana_token_transfer_fee', [{ extension: 'transferFeeConfig', state: { newerTransferFee: noFee, olderTransferFee: fee } }]],
      ['a fee from a later epoch', 'solana_token_transfer_fee', [{ extension: 'transferFeeConfig', state: { newerTransferFee: fee, olderTransferFee: noFee } }]],
      ['an unreadable fee', 'solana_token_transfer_fee', [{ extension: 'transferFeeConfig', state: {} }]],
      ['a hook program', 'solana_token_transfer_hook', [{ extension: 'transferHook', state: { programId: tokenMint } }]],
      ['an unreadable hook', 'solana_token_transfer_hook', [{ extension: 'transferHook' }]],
      ['paused transfers', 'solana_token_paused', [{ extension: 'pausableConfig', state: { paused: true } }]],
      ['no transfers', 'solana_token_non_transferable', [{ extension: 'nonTransferable' }]],
      ['a scaled amount', 'solana_token_scaled_amount', [{ extension: 'scaledUiAmountConfig', state: { multiplier: '2' } }]],
      ['interest in the shown amount', 'solana_token_scaled_amount', [{ extension: 'interestBearingConfig', state: { currentRate: 5 } }]],
      ['an unknown extension', 'solana_token_rule_unknown', [{ extension: 'unparseableExtension' }]],
      ['an unknown account state', 'solana_token_rule_unknown', [{ extension: 'defaultAccountState', state: { accountState: 'other' } }]],
      ['confidential fees without a public fee', 'solana_token_rule_unknown', [paypalUsd[4]]],
      ['accounts the issuer must approve', 'solana_token_recipient_not_approved', [{ extension: 'defaultAccountState', state: { accountState: 'frozen' } }]],
      ['the same extension twice', 'unsupported_solana_asset', [noHook, noHook]],
      ['an unlisted extension', 'unsupported_solana_asset', []],
    ])('refuses a token with %s, and says why', async (_case, code, extensions) => {
      const { client, result } = prepare(extensions);

      await expect(result).rejects.toThrow(code);
      expect(client.getFeeForMessage).not.toHaveBeenCalled();
      expect(getTransferErrorLocaleKey(code)).toMatch(/^assets\.(solana|unsupportedSolana)/u);
    });

    it('sends to an account the issuer has already approved', async () => {
      const frozenFirst = [{ extension: 'defaultAccountState', state: { accountState: 'frozen' } }];
      await expect(prepare(frozenFirst, held(recipient, [immutable], 170)).result).resolves.toBeDefined();
      await expect(prepare(frozenFirst, held(recipient, [immutable], 170, 'frozen')).result).rejects.toThrow('solana_recipient_token_account_frozen');
    });

    it('checks what the existing accounts of both sides carry', async () => {
      const memo = (required: unknown) => held(recipient, [immutable, { extension: 'memoTransfer', state: { requireIncomingTransferMemos: required } }], 175);
      const confidential = (open: boolean) => held(recipient, [immutable, { extension: 'confidentialTransferAccount', state: { allowNonConfidentialCredits: open } }], 469);
      const full = [immutable, { extension: 'transferFeeAmount', state: { withheldAmount: 0 } }, { extension: 'transferHookAccount', state: { transferring: false } }];
      await expect(prepare(paypalUsd, held(recipient, full, 187), held(solanaAddress, full, 187)).result).resolves.toBeDefined();
      await expect(prepare(paypalUsd, memo(false)).result).resolves.toBeDefined();
      await expect(prepare(paypalUsd, memo(true)).result).rejects.toThrow('solana_recipient_requires_memo');
      await expect(prepare(paypalUsd, memo(undefined)).result).rejects.toThrow('solana_recipient_requires_memo');
      await expect(prepare(paypalUsd, confidential(true)).result).resolves.toBeDefined();
      await expect(prepare(paypalUsd, confidential(false)).result).rejects.toThrow('solana_recipient_token_account');
      await expect(prepare(paypalUsd, undefined, held(solanaAddress, full, 186)).result).rejects.toThrow('unsupported_solana_asset');
      await expect(prepare(paypalUsd, undefined, held(solanaAddress, [immutable, { extension: 'nonTransferableAccount' }], 174)).result).rejects.toThrow('unsupported_solana_asset');
    });
  });

  it('fails closed before RPC when SPL token metadata is unsupported or incomplete', async () => {
    const unsupportedBalances = [
      standardSolanaTokenBalance({ solanaTokenProgram: 'token-2022' }),
      standardSolanaTokenBalance({ solanaTokenProgramId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' }),
      standardSolanaTokenBalance({ solanaTokenState: 'frozen' }),
      standardSolanaTokenBalance({ solanaTokenAccountAddress: undefined }),
      standardSolanaTokenBalance({ solanaTokenMint: recipient }),
      standardSolanaTokenBalance({ precision: 256 }),
    ];

    for (const tokenBalance of unsupportedBalances) {
      const state = createState({ tokenBalance });
      const client = createClient();

      await expect(estimateSolanaTransferFee(tokenTransferParams(state), client)).rejects.toThrow(
        'unsupported_solana_asset'
      );
      expect(client.getLatestBlockhash).not.toHaveBeenCalled();
      expect(client.getFeeForMessage).not.toHaveBeenCalled();
    }

    const missingState = createState();
    const missingClient = createClient();

    await expect(estimateSolanaTransferFee(tokenTransferParams(missingState), missingClient)).rejects.toThrow(
      'unsupported_solana_asset'
    );
    expect(missingClient.getLatestBlockhash).not.toHaveBeenCalled();
  });

  it.each(['fee lookup', 'simulation', 'pending save'])('does not broadcast after reset during %s', async boundary => {
    const state = createState();
    const reset = () => Object.assign(state.keyringService, { isResetting: false, walletResetRevision: 1 });
    const prepared = await prepareSolanaTransferForTest(transferParams(state), createClient());
    const client = createClient({ sendSignature: prepared.signed.signatureBase58 });
    const sign = vi.spyOn(solanaTransaction, 'signSolanaSerializedTransaction');
    const pendingStore = memoryPendingStore();
    if (boundary === 'fee lookup') vi.mocked(client.getFeeForMessage).mockImplementation(async () => {
      reset(); return { context: { slot: 124 }, value: 5000 };
    });
    if (boundary === 'simulation') vi.mocked(client.simulateTransaction).mockImplementation(async () => {
      reset(); return { context: { slot: 125 }, value: { err: null, logs: [] } };
    });
    if (boundary === 'pending save') pendingStore.save.mockImplementation(async () => { reset(); });
    await expect(makeSolanaTransfer(transferParams(state), client, sendOptions(pendingStore)))
      .rejects.toThrow('Wallet changed during transfer');
    expect(client.sendRawTransaction).not.toHaveBeenCalled();
    if (boundary === 'fee lookup') {
      expect(sign).not.toHaveBeenCalled();
      expect(client.simulateTransaction).not.toHaveBeenCalled();
    }
    if (boundary === 'pending save') expect(pendingStore.remove).not.toHaveBeenCalled();
    else expect(pendingStore.save).not.toHaveBeenCalled();
    sign.mockRestore();
  });

  it('stops Solana rebroadcast after reset and retains an already-submitted pending record', async () => {
    const state = createState();
    const prepared = await prepareSolanaTransferForTest(transferParams(state), createClient());
    const client = createClient({ sendSignature: prepared.signed.signatureBase58, signatureStatus: null });
    const pendingStore = memoryPendingStore();
    let polls = 0;
    vi.mocked(client.getSignatureStatuses).mockImplementation(async () => {
      if (++polls === 2) Object.assign(state.keyringService, { isResetting: false, walletResetRevision: 1 });
      return [null];
    });
    await expect(makeSolanaTransfer(transferParams(state), client, sendOptions(pendingStore)))
      .rejects.toThrow('Wallet changed during transfer');
    expect(client.sendRawTransaction).toHaveBeenCalledOnce();
    expect(pendingStore.remove).not.toHaveBeenCalled();
    expect(pendingStore.records).toHaveLength(1);
  });

  it('signs, simulates, broadcasts, and schedules a Solana balance refresh', async () => {
    vi.useFakeTimers();

    const state = createState();
    const prepareClient = createClient();
    const prepared = await prepareSolanaTransferForTest(transferParams(state), prepareClient);
    const sendClient = createClient({ sendSignature: prepared.signed.signatureBase58 });
    const callback = vi.fn();

    await makeSolanaTransfer({ ...transferParams(state), callback }, sendClient, sendOptions());

    expect(prepared.signed.signer).toBe(solanaAddress);
    expect(sendClient.simulateTransaction).toHaveBeenCalledWith(prepared.signed.signedTransactionBase64, {
      commitment: 'confirmed',
      replaceRecentBlockhash: false,
      sigVerify: true,
    });
    expect(sendClient.sendRawTransaction).toHaveBeenCalledWith(prepared.signed.signedTransactionBase64, {
      maxRetries: 3,
      preflightCommitment: 'confirmed',
      skipPreflight: false,
    }, expect.any(Function));
    expect(callback).toHaveBeenCalledWith({ status: true });

    await vi.advanceTimersByTimeAsync(8000);
    expect(state.balanceService.fetchBalance).toHaveBeenCalledWith({
      address: storedAccount,
      ethereumAddress: '',
      solanaAddress,
      solanaNetworks: ['Solana'],
      walletEcosystem: WalletEcosystem.Solana,
    });
  });

  it('fails closed on simulation errors and broadcast signature mismatches', async () => {
    const prepared = await prepareSolanaTransferForTest(transferParams(), createClient());

    await expect(
      makeSolanaTransfer(
        transferParams(),
        createClient({ sendSignature: prepared.signed.signatureBase58, simulationError: {} }),
        sendOptions()
      )
    ).rejects.toThrow('solana_simulation_failed');
    await expect(
      makeSolanaTransfer(transferParams(), createClient({ sendSignature: recipient }), sendOptions())
    ).rejects.toThrow('solana_broadcast_signature_mismatch');
  });
});
