import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import { TonProviderError } from '@extension-base/services/ton-provider';
import { type RequestGetHistory } from '../../background/types/types';
import type State from '@extension-base/background/handlers/State';
import type { TonEventTokens, TonHistorySnapshot } from '@/interfaces';
import type { Address } from '@ton/core';
import { TON_ID } from '@/consts/currencies';
import { TON_TESTNET } from '@/consts/networks';
import { isTonPage } from '@/history/accountHistory';
import { readLatestHistory } from '@/history/latestHistory';
import { withTimeout } from '@/util/endpointFailover';

// Leave time to return the fallback before the history screen's 30-second deadline.
const TON_HISTORY_TIMEOUT_MS = 25_000;

// Сейчас здесь парсится только история для тон сети, тк она достается из ноды
// Вся остальная история парсится на клиенте
// TODO возможно стоит перенести парсинг всей истории в SW
export class HistoryService {
  private readonly tonHistoryCache = new Map<string, TonHistorySnapshot>();

  constructor(private state: State) {}

  // Older popups and direct callers expect just the token map.
  fetchTonAssetsHistory(request: RequestGetHistory & { includeStatus: true }): Promise<TonHistorySnapshot>;
  fetchTonAssetsHistory(request: RequestGetHistory & { includeStatus?: false }): Promise<TonEventTokens>;
  fetchTonAssetsHistory(request: RequestGetHistory): Promise<TonEventTokens | TonHistorySnapshot>;
  async fetchTonAssetsHistory(request: RequestGetHistory) {
    const snapshot = await this.readTonHistory(request);
    return request.includeStatus ? snapshot : snapshot.events;
  }

  private async readTonHistory({ address: requestedAddress, network }: RequestGetHistory): Promise<TonHistorySnapshot> {
    const address = requestedAddress ?? this.state.currentAccount?.address;
    const unavailable = { events: {}, fetchedAt: null, stale: true };
    if (!address) return unavailable;

    const account = () => {
      try {
        return tonAccount(this.state, address)?.walletContract.address;
      } catch {
        return undefined;
      }
    };
    const chain = () => this.state.networkService?.getNetworkJson?.(network)?.chainId;
    const walletAddress = account();
    if (!walletAddress) return unavailable;

    const contactAddress = walletAddress.toString();
    const chainId = chain();
    const name = network.toLowerCase();
    const displayAddress = (value: Address) => name === TON_TESTNET
      ? value.toString({ bounceable: false, testOnly: true })
      : this.state.keyringService.tonKeyring.getUserFriendlyAddress(value);
    const cacheKey = JSON.stringify([name, chainId, address, contactAddress]);
    const provider = this.state.getTonApiMap[name]?.api;
    const stillCurrent = () => chain() === chainId && account()?.toString() === contactAddress;

    try {
      const history = await readLatestHistory(this, address, network, null, () => {
        if (!provider) throw new TonProviderError('ton_provider_unavailable', 'no TON provider');
        return withTimeout(
          provider.getHistory(walletAddress, 100),
          TON_HISTORY_TIMEOUT_MS,
          () => new TonProviderError('ton_provider_request_failed', 'history timed out')
        );
      });
      if (!stillCurrent()) return unavailable;
      if (!history || this.state.getTonApiMap[name]?.api !== provider) return this.getCachedTonHistory(cacheKey);

      const events = history.reduce<TonEventTokens>(
        (result, { actions, eventId, timestamp, fee }) => {
          // TI's transactions carry no fee: it stays unknown and is not shown, rather than shown as 0.
          const networkFee = fee;

          actions.forEach((item) => {
            if (item.type === 'ton-transfer') {
              const { amount, recipient: to, sender: from, comment } = item;

              const isOutEvent = from?.toString() === contactAddress;

              result[TON_ID].push({
                amount,
                to: to ? displayAddress(to) : '',
                from: from ? displayAddress(from) : '',
                comment,
                eventId,
                timestamp,
                method: 'transfer',
                success: item.success,
                symbol: 'ton',
                isOutEvent: isOutEvent,
                networkFee,
              });

              return;
            }

            if (item.type === 'jetton-transfer') {
              const { amount, comment } = item;
              const to = item.recipient ? displayAddress(item.recipient) : undefined;
              const from = item.sender ? displayAddress(item.sender) : undefined;
              const symbol = item.jetton.symbol.toLowerCase();
              const isOutEvent = item.sender?.toString() === contactAddress;
              const groupId = item.jetton.master.toString();

              if (!result[groupId]) result[groupId] = [];

              result[groupId].push({
                amount,
                to,
                from,
                comment,
                eventId,
                timestamp,
                method: 'transfer',
                success: item.success,
                symbol,
                isOutEvent,
                networkFee,
              });

              return;
            }

            if (item.type === 'jetton-swap') {
              const { amountIn, amountOut, dex } = item;
              const userWallet = item.userWallet ? displayAddress(item.userWallet) : undefined;
              const groupId = item.nativeOut ? TON_ID : item.jettonOut?.master.toString();
              if (!groupId) return;
              const symbol = item.nativeOut ? 'ton' : item.jettonOut?.symbol.toLowerCase() ?? '';
              const symbolIn = item.nativeIn ? 'ton' : item.jettonIn?.symbol.toLowerCase() ?? '';

              if (!result[groupId]) result[groupId] = [];

              result[groupId].push({
                amountIn,
                amountOut,
                dex,
                userWallet,
                eventId,
                timestamp,
                method: 'swap',
                symbol,
                symbolIn,
                isOutEvent: true,
                success: item.success,
                networkFee,
              });
            }
          });

          return result;
        },
        { [TON_ID]: [] }
      );

      if (!isTonPage(events)) throw new TonProviderError('ton_provider_invalid_response', 'invalid TON history');
      const snapshot = { events, fetchedAt: Date.now(), stale: false };
      this.tonHistoryCache.set(cacheKey, { ...snapshot, events: this.cloneTonHistory(events) });
      return snapshot;
    } catch (error) {
      console.warn('[TON][fetchTonAssetsHistory] Falling back to cached history after fetch error', error);
      return stillCurrent() ? this.getCachedTonHistory(cacheKey) : unavailable;
    }
  }

  private getCachedTonHistory(cacheKey: string): TonHistorySnapshot {
    const cached = this.tonHistoryCache.get(cacheKey);
    return { events: this.cloneTonHistory(cached?.events ?? {}), fetchedAt: cached?.fetchedAt ?? null, stale: true };
  }

  private cloneTonHistory(history: TonEventTokens): TonEventTokens {
    return Object.entries(history).reduce<TonEventTokens>((result, [assetId, events]) => {
      result[assetId] = events.map((event) => ({ ...event }));

      return result;
    }, {});
  }
}
