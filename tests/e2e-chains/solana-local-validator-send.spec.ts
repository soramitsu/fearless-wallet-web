// @vitest-environment node
/**
 * Solana send end-to-end against a local `solana-test-validator` only. Drives
 * the wallet's real background send code (`makeSolanaTransfer`,
 * `quoteSolanaTransfer`), real JSON-RPC client and the RPC balance reader. Run
 * with `node scripts/test-local-chain-sends.mjs`; skipped otherwise.
 */
import {
  SPL_TOKEN_PROGRAM_ADDRESS,
  deriveAssociatedTokenAddress,
  lamportsToSolString,
  makeSolanaTransfer,
  quoteSolanaTransfer,
} from '@extension-base/api/solana/transfer';
import { SOLANA_EXPIRY_TRUST_MS, type SolanaPendingSend } from '@extension-base/api/solana/pendingSends';
import SolanaBalanceService from '@extension-base/services/balance-service/SolanaBalanceService';
import { createSolanaRpcBalanceClient } from '@extension-base/services/balance-service/solanaRpcBalances';
import * as solanaRpc from '@extension-base/services/solana-rpc-service';
import { SolanaRpcClient, SolanaRpcError } from '@extension-base/services/solana-rpc-service';
import { NOTHING_TO_TELL } from '@extension-base/utils/onceShown';
import vectors from '../../docs/universal-wallet-v2-vectors.json';
import { randomSolanaAddress } from '../../scripts/local-chains/solana-genesis-accounts.mjs';
import type State from '@extension-base/background/handlers/State';
import type { NetworkJson } from '@extension-base/types';
import { fetchSolanaRpcHistory } from '@/history/solanaRpcHistory';
import { WalletEcosystem } from '@/interfaces';

// Modules see Vite's `process` polyfill; the runner's variables live on Node's own process.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const RPC_URL = env.FEARLESS_E2E_SOLANA_RPC_URL;
const MINT = env.FEARLESS_E2E_SOLANA_MINT ?? '';
const mnemonic = vectors.vectors[0].mnemonic;
const walletAddress = vectors.vectors[0].expected.solana.address;
const NETWORK_KEY = 'Solana Local';
const EXPIRY_WAIT_MS = 600_000;

describe.skipIf(!RPC_URL)('Solana send on a local test validator', () => {
  let rpc: SolanaRpcClient;
  let balances: ReturnType<typeof createSolanaRpcBalanceClient>;
  beforeAll(() => {
    rpc = new SolanaRpcClient({ rpcUrls: [RPC_URL!] });
    balances = createSolanaRpcBalanceClient(rpc);
  });
  // Only substitute the validator's ephemeral genesis hash in this local suite.
  // The real client must still verify the genesis before reading the history.
  async function readLocalHistory(owner: string, mint?: string) {
    const local = new SolanaRpcClient({ rpcUrls: [RPC_URL!], expectedGenesisHash: await rpc.getGenesisHash() });
    const factory = vi.spyOn(solanaRpc, 'createClusterBoundSolanaRpcClient').mockReturnValue(local);
    try {
      return await fetchSolanaRpcHistory('devnet', owner, mint, [RPC_URL!]);
    } finally {
      factory.mockRestore();
    }
  }

  const tokenBalanceItem = async (mint = MINT) => {
    const { tokens } = await balances.getBalances(walletAddress);
    const owned = tokens.filter((item) => item.mint === mint);
    const token = owned[0];

    return {
      id: mint,
      solanaTokenAccountAddresses: owned.map(({ accountAddress }) => accountAddress),
      name: NETWORK_KEY,
      precision: token.decimals,
      solanaTokenAccountAddress: token.accountAddress,
      solanaTokenExtensions: [],
      solanaTokenMint: mint,
      solanaTokenProgram: token.program,
      solanaTokenProgramId: token.programId,
      solanaTokenSourceAmount: token.amount,
      solanaTokenState: token.state,
      solanaTokenTransferFeeConfig: null,
      solanaTokenTransferHook: null,
    };
  };
  let currentTokenItem: Awaited<ReturnType<typeof tokenBalanceItem>>;
  const state = {
    balanceService: {
      fetchBalance: vi.fn(async () => []),
      getTokenBalance: vi.fn(() => ({ balances: [currentTokenItem], groupId: MINT, relayChain: 'solana' })),
    },
    keyringService: {
      exportMnemonic: vi.fn(() => ({ seed: mnemonic })),
      getAllAccounts: vi.fn(() => [
        { address: 'e2e-account', meta: { solanaAddress: walletAddress, walletEcosystem: WalletEcosystem.Substrate } },
      ]),
    },
    networkService: {
      networkMap: {
        [NETWORK_KEY]: {
          chainId: 'solana:devnet',
          currentProvider: 'local',
          customNodes: [],
          ecosystem: 'solana',
          key: NETWORK_KEY,
          name: NETWORK_KEY,
          nodes: [],
          options: ['testnet'],
          providers: { local: RPC_URL },
        } as unknown as NetworkJson,
      },
    },
  } as unknown as State;
  let pendingRecords: SolanaPendingSend[] = [];
  const pendingStore = {
    list: async () => pendingRecords,
    refuse: async (signature: string) => {
      pendingRecords = pendingRecords.map((record) => (record.signature === signature ? { ...record, refused: true } : record));
    },
    remove: async (signatures: string[]) => {
      pendingRecords = pendingRecords.filter(({ signature }) => !signatures.includes(signature));
    },
    save: async (record: SolanaPendingSend) => {
      pendingRecords = [...pendingRecords, record];
    },
  };
  const options = { maxConfirmationWaitMs: 150_000, pendingStore, pollIntervalMs: 500 };
  const params = (to: string, amount: string, assetId = 'SOL') => ({
    amount,
    approvedMaxFee: '1',
    assetId,
    callback: vi.fn(() => NOTHING_TO_TELL),
    from: 'e2e-account',
    networkKey: NETWORK_KEY,
    state,
    to,
  });
  const lamports = async (address: string) => BigInt(await rpc.getBalance(address));
  const tokenAmount = async (owner: string) => {
    const account = await rpc.getAccountInfo(deriveAssociatedTokenAddress({ mint: MINT, owner }));
    const info = (account?.data as { parsed?: { info?: { tokenAmount?: { amount: string } } } })?.parsed?.info;

    return account ? BigInt(info?.tokenAmount?.amount ?? '0') : null;
  };
  const toLamports = (sol: string) => {
    const [whole, fraction = ''] = sol.split('.');

    return BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9, '0'));
  };

  beforeAll(async () => {
    process.env.VUE_APP_ENABLE_SOLANA_TRANSFERS = 'true';
    currentTokenItem = await tokenBalanceItem();
  });

  it('sends SOL to a new account, confirms it and charges exactly the quoted fee', async () => {
    const recipient = randomSolanaAddress();
    const before = await lamports(walletAddress);
    const quote = await quoteSolanaTransfer(params(recipient, '1.5'), rpc);
    const transfer = params(recipient, '1.5');

    expect(quote.unavailableReason).toBeUndefined();
    expect(quote.accountCreationDeposit).toBe('0');

    await makeSolanaTransfer({ ...transfer, solanaComputeUnitPriceMicroLamports: quote.computeUnitPriceMicroLamports }, rpc, options);

    expect(transfer.callback).toHaveBeenCalledWith({ status: true });
    expect(await lamports(recipient)).toBe(1_500_000_000n);
    await vi.waitFor(async () => {
      expect(await readLocalHistory(recipient)).toMatchObject([
        { success: true, transfer: { amount: '1500000000', to: recipient } },
      ]);
    }, { timeout: 30_000, interval: 750 });
    expect(before - (await lamports(walletAddress))).toBe(1_500_000_000n + toLamports(quote.fee));
    expect(pendingRecords).toEqual([]);
  });

  it('refuses a first deposit below the rent-exempt minimum without sending anything', async () => {
    const before = await lamports(walletAddress);

    await expect(makeSolanaTransfer(params(randomSolanaAddress(), '0.0001'), rpc, options)).rejects.toThrow(
      'solana_amount_below_rent'
    );
    expect(await lamports(walletAddress)).toBe(before);
  });

  it('sends a token, creating the recipient token account once and charging its deposit', async () => {
    const recipient = randomSolanaAddress();
    const beforeSol = await lamports(walletAddress);
    const beforeTokens = BigInt(currentTokenItem.solanaTokenSourceAmount);
    const firstQuote = await quoteSolanaTransfer(params(recipient, '12.5', MINT), rpc);

    expect(firstQuote.accountCreationDeposit).toBe('0.00203928');

    await makeSolanaTransfer({ ...params(recipient, '12.5', MINT), solanaComputeUnitPriceMicroLamports: firstQuote.computeUnitPriceMicroLamports }, rpc, options);

    expect(await tokenAmount(recipient)).toBe(12_500_000n);
    expect(beforeSol - (await lamports(walletAddress))).toBe(toLamports(firstQuote.fee));

    currentTokenItem = await tokenBalanceItem();
    expect(BigInt(currentTokenItem.solanaTokenSourceAmount)).toBe(beforeTokens - 12_500_000n);

    const secondQuote = await quoteSolanaTransfer(params(recipient, '0.5', MINT), rpc);
    const beforeSecond = await lamports(walletAddress);

    expect(secondQuote.accountCreationDeposit).toBe('0');

    await makeSolanaTransfer({ ...params(recipient, '0.5', MINT), solanaComputeUnitPriceMicroLamports: secondQuote.computeUnitPriceMicroLamports }, rpc, options);

    expect(await tokenAmount(recipient)).toBe(13_000_000n);
    await vi.waitFor(async () => {
      const rows = await readLocalHistory(recipient, MINT);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining(['12500000', '500000'].map((amount) =>
        expect.objectContaining({ success: true, transfer: expect.objectContaining({ amount, to: recipient }) })
      )));
    }, { timeout: 30_000, interval: 750 });
    expect(beforeSecond - (await lamports(walletAddress))).toBe(toLamports(secondQuote.fee));
    currentTokenItem = await tokenBalanceItem();
  });

  it('refuses token accounts and programs as SOL recipients', async () => {
    const holder = randomSolanaAddress();

    await makeSolanaTransfer(params(holder, '0.25', MINT), rpc, options);
    currentTokenItem = await tokenBalanceItem();

    await expect(
      makeSolanaTransfer(params(deriveAssociatedTokenAddress({ mint: MINT, owner: holder }), '0.1'), rpc, options)
    ).rejects.toThrow('solana_recipient_token_account');
    await expect(makeSolanaTransfer(params(SPL_TOKEN_PROGRAM_ADDRESS, '0.1'), rpc, options)).rejects.toThrow(
      'solana_recipient_program'
    );
  });

  it.each([
    ['SPL', env.FEARLESS_E2E_SOLANA_SPLIT_MINT],
    ['Token-2022', env.FEARLESS_E2E_SOLANA_SPLIT_MINT_2022],
  ])('combines %s accounts for one payment, then pays Max to the same destination', async (_, mint) => {
    if (!mint) throw new Error('Missing local split token mint');
    const recipient = randomSolanaAddress();
    const units = async (owner: string) =>
      (await balances.getBalances(owner)).tokens.filter((item) => item.mint === mint)
        .map(({ amount }) => BigInt(amount)).sort((a, b) => Number(b - a));

    expect(await units(walletAddress)).toEqual([8_000_000n, 5_500_000n, 4_000_000n]);
    for (const first of [true, false]) {
      currentTokenItem = await tokenBalanceItem(mint);
      const beforeSol = await lamports(walletAddress);
      const quote = await quoteSolanaTransfer(params(recipient, first ? '12.5' : '0', mint), rpc);
      expect(quote.unavailableReason).toBeUndefined();
      expect(quote.maxSendable).toBe(first ? '17.5' : '5');
      expect(quote.tokenPlan?.debits.map(({ amount }) => amount)).toEqual(first ? ['8', '4.5'] : ['4', '1']);
      expect(toLamports(quote.accountCreationDeposit) > 0n).toBe(first);
      const transfer = params(recipient, first ? '12.5' : quote.maxSendable, mint);
      await makeSolanaTransfer({
        ...transfer,
        solanaTokenPlan: quote.tokenPlan,
        approvedMaxFee: quote.fee,
        solanaComputeUnitPriceMicroLamports: quote.computeUnitPriceMicroLamports,
      }, rpc, options);
      expect(transfer.callback).toHaveBeenCalledWith({ status: true });
      expect(beforeSol - (await lamports(walletAddress))).toBe(toLamports(quote.fee));
      expect(await units(walletAddress)).toEqual(first ? [4_000_000n, 1_000_000n] : []);
      expect(await units(recipient)).toEqual([first ? 12_500_000n : 17_500_000n]);
      expect(pendingRecords).toEqual([]);
    }
    await vi.waitFor(async () => {
      for (const owner of [walletAddress, recipient]) {
        const rows = await readLocalHistory(owner, mint);
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(expect.arrayContaining(['12500000', '5000000'].map((amount) =>
          expect.objectContaining({ success: true, transfer: expect.objectContaining({ amount, ...(owner === recipient ? { to: owner } : { from: owner }) }) })
        )));
      }
    }, { timeout: 30_000, interval: 750 });
    currentTokenItem = await tokenBalanceItem();
  });

  it('pays PayPal USD, a Token-2022 mint with eight extensions, to a new and then an existing account', async () => {
    const mint = env.FEARLESS_E2E_SOLANA_PYUSD_MINT;
    if (!mint) throw new Error('Missing local PayPal USD mint');
    const recipient = randomSolanaAddress();
    const units = async (owner: string) =>
      (await balances.getBalances(owner)).tokens.filter((item) => item.mint === mint).map(({ amount }) => BigInt(amount));
    const [metadata] = (await balances.getTokenMetadataBatch([mint])).tokens;
    expect(metadata).toMatchObject({ decimals: 6, program: 'token-2022', symbol: 'PYUSD' });
    expect(metadata.extensions).toEqual(expect.arrayContaining(['transferFeeConfig', 'transferHook', 'permanentDelegate']));

    for (const first of [true, false]) {
      currentTokenItem = { ...(await tokenBalanceItem(mint)), solanaTokenExtensions: metadata.extensions } as typeof currentTokenItem;
      const beforeSol = await lamports(walletAddress);
      const quote = await quoteSolanaTransfer(params(recipient, '1.25', mint), rpc);
      expect(quote.unavailableReason).toBeUndefined();
      // 187 bytes, as for every PayPal USD account on mainnet.
      expect(toLamports(quote.accountCreationDeposit)).toBe(first ? BigInt(await rpc.getMinimumBalanceForRentExemption(187)) : 0n);
      const transfer = params(recipient, '1.25', mint);
      await makeSolanaTransfer({ ...transfer, solanaTokenPlan: quote.tokenPlan, approvedMaxFee: quote.fee,
        solanaComputeUnitPriceMicroLamports: quote.computeUnitPriceMicroLamports }, rpc, options);
      expect(transfer.callback).toHaveBeenCalledWith({ status: true });
      expect(beforeSol - (await lamports(walletAddress))).toBe(toLamports(quote.fee));
      expect(await units(recipient)).toEqual([first ? 1_250_000n : 2_500_000n]);
      expect(await units(walletAddress)).toEqual([first ? 18_750_000n : 17_500_000n]);
      expect(pendingRecords).toEqual([]);
    }
    currentTokenItem = await tokenBalanceItem();
  });

  it('pays a token from the balance the wallet shows while no service lists its token accounts', async () => {
    const mint = env.FEARLESS_E2E_SOLANA_PYUSD_MINT;
    if (!mint) throw new Error('Missing local PayPal USD mint');
    const recipient = randomSolanaAddress();
    const refuseListing = vi.fn(async () => { throw new SolanaRpcError('refused', 403); });
    const reader = createSolanaRpcBalanceClient({
      getBalance: (address) => rpc.getBalance(address),
      getMultipleAccounts: (...args) => rpc.getMultipleAccounts(...args),
      getTokenAccountsByOwner: refuseListing,
    });
    const network = {
      ...state.networkService.networkMap[NETWORK_KEY],
      active: true,
      assets: [
        { id: 'SOL', isNative: true, isUtility: true, name: 'Solana', precision: 9, symbol: 'sol', type: 'solana' },
        { currencyId: mint, id: 'pyusd', isNative: false, isUtility: false, name: 'PayPal USD', precision: 6, symbol: 'pyusd', type: 'solana' },
      ],
    } as unknown as NetworkJson;
    const balanceMap: Record<string, Array<{ balances: Array<typeof currentTokenItem & { total?: string }> }>> = {};
    const shown = {
      balanceService: { balanceMap, publishBalance: vi.fn(), updateBalanceStore: vi.fn() },
      networkService: { activeNetworkByEcosystem: { solana: [network] }, networkMap: { [NETWORK_KEY]: network } },
      timeoutService: { lazyNext: (_key: string, callback: () => void) => callback() },
    } as unknown as State;

    await new SolanaBalanceService(shown, reader).fetchBalance({ address: 'e2e-account', networks: [NETWORK_KEY], solanaAddress: walletAddress });
    expect(refuseListing).toHaveBeenCalled();
    const item = balanceMap['e2e-account'].flatMap((group) => group.balances).find(({ solanaTokenMint }) => solanaTokenMint === mint);
    const held = (await balances.getBalances(walletAddress)).tokens.find((token) => token.mint === mint);
    expect(item).toMatchObject({ solanaTokenAccountAddress: held?.accountAddress, total: held?.uiAmountString });

    currentTokenItem = item!;
    const quote = await quoteSolanaTransfer(params(recipient, '0.5', mint), rpc);
    expect(quote.unavailableReason).toBeUndefined();
    const transfer = params(recipient, '0.5', mint);
    await makeSolanaTransfer({ ...transfer, solanaTokenPlan: quote.tokenPlan, approvedMaxFee: quote.fee,
      solanaComputeUnitPriceMicroLamports: quote.computeUnitPriceMicroLamports }, rpc, options);
    expect(transfer.callback).toHaveBeenCalledWith({ status: true });
    expect((await balances.getBalances(recipient)).tokens.filter((token) => token.mint === mint).map(({ amount }) => amount)).toEqual(['500000']);
    currentTokenItem = await tokenBalanceItem();
  });

  it('confirms exactly one transfer when the first broadcast response is lost', async () => {
    const recipient = randomSolanaAddress();
    let calls = 0;
    const flaky = Object.assign(new SolanaRpcClient({ rpcUrls: [RPC_URL!] }), {});
    const forward = flaky.sendRawTransaction.bind(flaky);

    flaky.sendRawTransaction = async (transaction: string, sendOptions?: Parameters<typeof forward>[1]) => {
      calls += 1;
      if (calls === 1) throw new SolanaRpcError('solana_rpc_unavailable');

      return forward(transaction, sendOptions);
    };

    await makeSolanaTransfer(params(recipient, '0.7'), flaky, options);

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(await lamports(recipient)).toBe(700_000_000n);
    expect(pendingRecords).toEqual([]);
  });

  it('lands exactly one transfer when a node relays it but its answer is lost and the next node is asked', async () => {
    const recipient = randomSolanaAddress();
    const lostUrl = `${RPC_URL!.replace(/\/+$/u, '')}/lost-response`;
    const posts: Array<{ skipPreflight: unknown; url: string }> = [];
    const fetchFn = async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body));

      if (body.method === 'sendTransaction') posts.push({ skipPreflight: body.params[1].skipPreflight, url });
      if (url !== lostUrl) return fetch(url, init);

      const relayed = await fetch(RPC_URL!, init);

      // This node relays the transaction, but its answer never arrives.
      return body.method === 'sendTransaction' ? new Promise<Response>(() => {}) : relayed;
    };
    const failover = new SolanaRpcClient({ fetchFn, requestTimeoutMs: 2_000, rpcUrls: [lostUrl, RPC_URL!] });
    const transfer = params(recipient, '0.4');

    await makeSolanaTransfer(transfer, failover, options);

    // Reported as sent, not as "nothing was sent", and paid exactly once.
    expect(transfer.callback).toHaveBeenCalledWith({ status: true });
    expect(posts.slice(0, 2)).toEqual([
      { skipPreflight: false, url: lostUrl },
      { skipPreflight: true, url: RPC_URL!.replace(/\/+$/u, '') },
    ]);
    expect(await lamports(recipient)).toBe(400_000_000n);
    expect(pendingRecords).toEqual([]);
  });

  // The blockhash expires after 150 blocks, about a minute on an idle machine.
  // A loaded machine slows the validator's block production, so this case waits
  // for the real expiry instead of a wall-clock guess. One local node can never
  // corroborate an expiry (that takes two hosts), so the record holds every later
  // send while a second host could still check it. Six hours on, no node need hold
  // its history any more, and the next send releases it with a warning instead of
  // reporting "nothing sent".
  it('holds later sends for a transaction that never reached the network, then releases it with a warning, with nothing sent', async () => {
    const recipient = randomSolanaAddress();
    const before = await lamports(walletAddress);
    const silent = new SolanaRpcClient({ rpcUrls: [RPC_URL!] });

    const broadcast = vi.fn(async () => {
      throw new SolanaRpcError('solana_rpc_unavailable');
    });

    silent.sendRawTransaction = broadcast;

    await expect(
      makeSolanaTransfer(params(recipient, '0.3'), silent, { ...options, maxConfirmationWaitMs: 5_000 })
    ).rejects.toThrow('solana_broadcast_ambiguous');
    expect(pendingRecords).toHaveLength(1);

    const [record] = pendingRecords;
    const { lastValidBlockHeight } = record;
    const deadline = Date.now() + EXPIRY_WAIT_MS;

    while ((await rpc.getBlockHeight('finalized')) <= lastValidBlockHeight) {
      if (Date.now() > deadline) throw new Error('The blockhash did not expire in time');
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }

    // An expired transaction can never land, so it is not rebroadcast either.
    broadcast.mockClear();
    await expect(makeSolanaTransfer(params(recipient, '0.3'), silent, options)).rejects.toThrow('solana_previous_send_pending');
    expect(pendingRecords).toEqual([record]);

    const now = () => record.createdAt + SOLANA_EXPIRY_TRUST_MS;

    await expect(makeSolanaTransfer(params(recipient, '0.3'), silent, { ...options, now })).rejects.toThrow(
      'solana_previous_send_unverified'
    );
    expect(pendingRecords).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
    expect(await rpc.getAccountInfo(recipient)).toBeNull();
    expect(await lamports(walletAddress)).toBe(before);
  }, EXPIRY_WAIT_MS + 60_000);

  it('sends the quoted SOL maximum, leaving the account empty', async () => {
    const recipient = randomSolanaAddress();
    const quote = await quoteSolanaTransfer(params(recipient, '0'), rpc);

    expect(toLamports(quote.maxSendable)).toBe((await lamports(walletAddress)) - toLamports(quote.fee));

    await makeSolanaTransfer(
      { ...params(recipient, quote.maxSendable), solanaComputeUnitPriceMicroLamports: quote.computeUnitPriceMicroLamports },
      rpc,
      options
    );

    expect(await lamports(walletAddress)).toBe(0n);
    expect(lamportsToSolString(await lamports(recipient))).toBe(quote.maxSendable);
  });
});
