import { tonAccount } from '@extension-base/services/ton-balance/tonAccount';
import { TonProviderError } from '@extension-base/services/ton-provider';
import { type RequestGetHistory } from '../../background/types/types';
import type { Address } from '@ton/core';
import type State from '@extension-base/background/handlers/State';
import { type TonEventTokens } from '@/interfaces';
import { TON_ID } from '@/consts/currencies';
import { TON_TESTNET } from '@/consts/networks';

// Сейчас здесь парсится только история для тон сети, тк она достается из ноды
// Вся остальная история парсится на клиенте
// TODO возможно стоит перенести парсинг всей истории в SW
export class HistoryService {
  private readonly tonHistoryCache = new Map<string, TonEventTokens>();

  constructor(private state: State) {}

  async fetchTonAssetsHistory({ address: _address, network }: RequestGetHistory): Promise<TonEventTokens> {
    const address = _address ?? this.state.currentAccount?.address;

    if (!address) return {};

    const readAddress = () => {
      try {
        return tonAccount(this.state, address)?.walletContract.address;
      } catch {
        return undefined;
      }
    };
    const owner = readAddress();
    if (!owner) return {};
    const contactAddress = owner.toString();
    const cacheKey = JSON.stringify([network.toLowerCase(), address, contactAddress]);
    const displayAddress = (value: Address) => network.toLowerCase() === TON_TESTNET
      ? value.toString({ bounceable: false, testOnly: true })
      : this.state.keyringService.tonKeyring.getUserFriendlyAddress(value);

    try {
      const provider = this.state.getTonApiMap[network.toLowerCase()]?.api;

      if (!provider) throw new TonProviderError('ton_provider_unavailable', `no TON provider for ${network}`);

      const history = await provider.getHistory(owner, 100);
      if (readAddress()?.toString() !== contactAddress) return {};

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
              const symbol = item.jettonOut?.symbol.toLowerCase() ?? '';
              const symbolIn = item.jettonIn?.symbol.toLowerCase() ?? '';
              const groupId = item.jettonOut?.master.toString() ?? '';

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

      this.setCachedTonHistory(cacheKey, events);

      return events;
    } catch (error) {
      console.warn('[TON][fetchTonAssetsHistory] Falling back to cached history after fetch error', error);

      return readAddress()?.toString() === contactAddress ? this.getCachedTonHistory(cacheKey) : {};
    }
  }

  private setCachedTonHistory(cacheKey: string, history: TonEventTokens): void {
    this.tonHistoryCache.set(cacheKey, this.cloneTonHistory(history));
  }

  private getCachedTonHistory(cacheKey: string): TonEventTokens {
    return this.cloneTonHistory(this.tonHistoryCache.get(cacheKey) ?? { [TON_ID]: [] });
  }

  private cloneTonHistory(history: TonEventTokens): TonEventTokens {
    return Object.entries(history).reduce<TonEventTokens>((result, [assetId, events]) => {
      result[assetId] = events.map((event) => ({ ...event }));

      return result;
    }, {});
  }
}
