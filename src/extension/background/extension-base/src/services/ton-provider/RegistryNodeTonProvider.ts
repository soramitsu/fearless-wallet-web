import { Address, type Cell } from '@ton/core';
import {
  TonProviderError,
  type TonAccountBalance,
  type TonAccountStatus,
  type TonDataProvider,
  type TonHistoryAction,
  type TonHistoryEvent,
  type TonJettonScan,
  type TonNetworkKind,
  type TonWalletState,
} from './types';
import type { AccountEvent, Action, TokenRates, TonApiClient } from '@ton-api/client';

type TonApiClientLike = {
  accounts: Pick<TonApiClient['accounts'], 'getAccount' | 'getAccountJettonsBalances' | 'getAccountEvents'>;
  blockchain: Pick<TonApiClient['blockchain'], 'getBlockchainMasterchainHead' | 'sendBlockchainMessage'>;
  rates: Pick<TonApiClient['rates'], 'getRates'>;
  wallet: Pick<TonApiClient['wallet'], 'getAccountSeqno'>;
};

// The global id every TON block carries (config param 19).
const TON_GLOBAL_IDS: Record<TonNetworkKind, number> = { mainnet: -239, testnet: -3 };
// Without a key tonapi.io takes a burst of about ten requests, refuses the rest with HTTP 429 and no Retry-After, and
// answers again some ten seconds later. One refresh of several TON accounts is such a burst.
const THROTTLED_READ_RETRY_MS = [3_000, 8_000];

/**
 * TON through the registry's TON node, a TonAPI server (the node 3.0.5 used). Like TI it is used only after it has
 * proven the network: the masterchain head it serves must carry the requested network's global id.
 */
class RegistryNodeTonProvider implements TonDataProvider {
  readonly source = 'registry-node' as const;
  readonly canBroadcast = true;
  private verified = false;

  constructor(
    readonly baseUrl: string,
    readonly network: TonNetworkKind,
    private readonly client: TonApiClientLike
  ) {}

  async verify(): Promise<void> {
    let globalId: number | undefined;

    try {
      ({ globalId } = await retryThrottled(() => this.client.blockchain.getBlockchainMasterchainHead()));
    } catch (error) {
      throw new TonProviderError('ton_provider_unverified', `masterchain head: ${describeError(error)}`);
    }

    if (globalId !== TON_GLOBAL_IDS[this.network]) {
      throw new TonProviderError('ton_provider_network_mismatch', `asked for TON ${this.network}, node serves global id ${globalId}`);
    }

    this.verified = true;
  }

  async getAccountBalance(address: Address): Promise<TonAccountBalance> {
    this.assertVerified();

    const { balance, status } = await retryThrottled(() => this.client.accounts.getAccount(address));
    const amount = BigInt(balance);

    return { balance: amount, hasActivity: amount > 0n || String(status) !== 'nonexist' };
  }

  async getJettonBalances(address: Address, currency: string): Promise<TonJettonScan> {
    this.assertVerified();

    const { balances } = await retryThrottled(() => this.client.accounts.getAccountJettonsBalances(address, { currencies: [currency] }));

    // The wire decoder can return a wallet object with no inner address.
    for (const { jetton, walletAddress } of balances) {
      if (!Address.isAddress(jetton?.address) || !Address.isAddress(walletAddress?.address)) {
        throw new Error('Incomplete jetton address');
      }
    }

    return {
      holdings: balances.map(({ balance, jetton, walletAddress, price }) => ({
        master: jetton.address,
        wallet: walletAddress.address,
        balance: BigInt(balance),
        decimals: jetton.decimals,
        symbol: jetton.symbol,
        name: jetton.name,
        image: jetton.image,
        verified: String(jetton.verification).toLowerCase() === 'whitelist',
        price,
      })),
      complete: true,
    };
  }

  async getHistory(address: Address, limit: number): Promise<TonHistoryEvent[]> {
    this.assertVerified();

    const { events } = await retryThrottled(() => this.client.accounts.getAccountEvents(address, { limit }));

    return events.map(toHistoryEvent);
  }

  async getRates(tokens: string[], currency: string): Promise<Record<string, TokenRates>> {
    this.assertVerified();

    const { rates } = await retryThrottled(() => this.client.rates.getRates({ tokens, currencies: [currency] }));

    return rates;
  }

  async getWalletState(address: Address): Promise<TonWalletState> {
    this.assertVerified();

    const { status } = await this.client.accounts.getAccount(address);

    if (String(status) === 'frozen') throw new TonProviderError('ton_provider_invalid_response', 'wallet is frozen');
    if (String(status) !== 'active') return { seqno: 0, deployed: false };

    const { seqno } = await this.client.wallet.getAccountSeqno(address);

    return { seqno, deployed: true };
  }

  async getAccountStatus(address: Address): Promise<TonAccountStatus> {
    this.assertVerified();

    const status = String((await this.client.accounts.getAccount(address)).status);

    if (status === 'uninit') return 'uninitialized';
    if (status === 'active' || status === 'frozen' || status === 'nonexist') return status;

    throw new TonProviderError('ton_provider_invalid_response', `account status ${status}`);
  }

  /** Whether the node knows the address as one, usually an exchange's, that credits payments only by their memo. */
  async recipientRequiresMemo(address: Address): Promise<boolean> {
    this.assertVerified();

    return (await retryThrottled(() => this.client.accounts.getAccount(address))).memoRequired === true;
  }

  async sendMessage(boc: Cell): Promise<void> {
    this.assertVerified();

    try {
      await this.client.blockchain.sendBlockchainMessage({ boc });
    } catch (error) {
      // Only the node's HTTP status is kept: it tells a refused request from one that may have been passed on.
      const status = httpStatusOf(error);

      throw new TonProviderError(
        'ton_provider_request_failed',
        status === undefined ? 'sendBlockchainMessage failed' : `sendBlockchainMessage: HTTP ${status}`,
        status
      );
    }
  }

  private assertVerified(): void {
    if (!this.verified) throw new TonProviderError('ton_provider_unverified', 'network not checked');
  }
}

function toHistoryEvent({ eventId, timestamp, extra, actions }: AccountEvent): TonHistoryEvent {
  return {
    eventId,
    timestamp,
    fee: extra.toString(),
    actions: actions.flatMap(toHistoryAction),
  };
}

function toHistoryAction(action: Action): TonHistoryAction[] {
  const success = action.status === 'ok';

  if (action.type === 'TonTransfer' && action.TonTransfer) {
    const { amount, recipient, sender, comment } = action.TonTransfer;

    return [
      { type: 'ton-transfer', success, amount: amount.toString(), recipient: recipient?.address, sender: sender?.address, comment },
    ];
  }

  if (action.type === 'JettonTransfer' && action.JettonTransfer) {
    const { amount, recipient, sender, comment, jetton } = action.JettonTransfer;

    return [
      {
        type: 'jetton-transfer',
        success,
        amount: amount.toString(),
        recipient: recipient?.address,
        sender: sender?.address,
        comment,
        jetton: { master: jetton.address, symbol: jetton.symbol },
      },
    ];
  }

  if (action.type === 'JettonSwap' && action.JettonSwap) {
    const { amountIn, amountOut, tonIn, tonOut, dex, userWallet, jettonMasterIn, jettonMasterOut } = action.JettonSwap;
    const nativeIn = !jettonMasterIn && tonIn != null;
    const nativeOut = !jettonMasterOut && tonOut != null;

    return [
      {
        type: 'jetton-swap',
        success,
        amountIn: (nativeIn ? tonIn : amountIn)?.toString(),
        amountOut: (nativeOut ? tonOut : amountOut)?.toString(),
        nativeIn,
        nativeOut,
        dex: String(dex),
        userWallet: userWallet?.address,
        jettonIn: jettonMasterIn ? { master: jettonMasterIn.address, symbol: jettonMasterIn.symbol } : undefined,
        jettonOut: jettonMasterOut ? { master: jettonMasterOut.address, symbol: jettonMasterOut.symbol } : undefined,
      },
    ];
  }

  return [];
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Repeats a read the node refused only for its rate. Sends never come here. */
async function retryThrottled<T>(read: () => Promise<T>): Promise<T> {
  for (const delay of THROTTLED_READ_RETRY_MS) {
    try {
      return await read();
    } catch (error) {
      if (httpStatusOf(error) !== 429) throw error;
      await new Promise((resolve) => { setTimeout(resolve, delay); });
    }
  }

  return read();
}

/** The HTTP status of a response @ton-api/client refused, which it keeps as the error's cause; none for a failed fetch. */
function httpStatusOf(error: unknown): number | undefined {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  const status: unknown = typeof cause === 'object' && cause !== null && !(cause instanceof Error)
    ? (cause as { status?: unknown }).status : undefined;

  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

export { RegistryNodeTonProvider, TON_GLOBAL_IDS, type TonApiClientLike };
