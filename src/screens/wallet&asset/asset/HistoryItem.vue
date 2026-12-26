<template>
  <div class="history-item">
    <ExternalLogo :name="token.icon" class="asset-icon" />

    <div class="column">
      <div class="first-row">
        <div data-testid="hash">{{ addressHistory }}</div>

        <div :class="valueClasses" data-testid="valueHistory">{{ value }} {{ assetToUpperCase }}</div>
      </div>

      <div class="second-row">
        <div data-testid="tModule">{{ typeHistory }}</div>

        <div data-testid="date">{{ date }}</div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { TonEvent } from '@/interfaces';
import { getType, getTypeFormatted, getHistorySuccess, getHistoryValue, getSignTransfer, TransferType } from '@/helpers/history';
import { getFormattedDate, cut, isSora, isTonNetwork } from '@/helpers';
import { type SoraHistoryElement, TransactionType } from '@/interfaces/history';
import BaseApi from '@/util/BaseApi';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'HistoryItem' ,
  props: {
    historyElement: Object,
    token: Object,
    network: String,
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
    };
  },
  computed: {
    signTransfer() {
      return getSignTransfer(this.historyElement, this.address, this.network);
    },
    address() {
      if (BaseApi.isEthereumNetwork(this.network.toLowerCase()) || this.networksStore.getNetwork(this.network)?.ecosystem === 'ethereum') {
        return this.accountsStore.selectedWallet.ethereumAddress;
      }
      // A universal wallet's Substrate address is not its Bitcoin, Iroha or Solana account.
      if (
        BaseApi.isBitcoinNetwork(this.network) ||
        BaseApi.isIrohaNetwork(this.network) ||
        BaseApi.isSolanaNetwork(this.network)
      ) {
        return this.historyElement.address ?? BaseApi.formatAddress(this.accountsStore.selectedWallet, this.network);
      }

          const network = this.networksStore.getNetwork(this.network);

          return BaseApi.encodeAddress(this.accountsStore.selectedWallet.address, network.addressPrefix);
    },
    asset() {
      return this.token.symbol;
    },
    isSora() {
      return isSora(this.network);
    },
    isTon() {
      return isTonNetwork(this.network);
    },
    success() {
      return getHistorySuccess(this.historyElement);
    },
    valueClasses() {
      return { reject: this.success === false };
    },
    date() {
      if (this.success === null) return this.$t('assets.transactionUnconfirmed');
      return getFormattedDate(this.historyElement.timestamp);
    },
    assetToUpperCase() {
      return this.asset.toUpperCase();
    },
    type() {
      return getType(this.historyElement, this.network);
    },
    networkJson() {
      return this.networksStore.getNetwork(this.network);
    },
    networkHistoryType() {
      return this.networkJson.externalApi?.history?.type;
    },
    value() {
      const assetId = this.$route.params.assetId || this.token.groupId;
      const values = getHistoryValue(this.historyElement, assetId, this.network, this.address, true);

      return values.value === null ? '—' : `${values.signTransfer}${this.$n(values.value, 'decimalPrecise')}`;
    },
    addressHistory() {
      if (this.isSora) {
        const element = this.historyElement as unknown as SoraHistoryElement;
        return this.$t(`history.${element.method}`);
      }

      if (this.isTon) {
        const element = this.historyElement as unknown as TonEvent;
        if (element.method === 'swap') {
          return element.symbolIn
            ? `${element.symbolIn.toUpperCase()} → ${this.assetToUpperCase}`
            : element.dex || this.assetToUpperCase;
        }
        return cut(this.typeFormatted === TransferType.Incoming ? element.from : element.to);
      }

      const { transfer, reward } = this.historyElement;
      if (this.type === TransactionType.transfer) {
        return cut(this.typeFormatted === TransferType.Incoming ? transfer.from : transfer.to);
      }

      if (this.type === TransactionType.reward) {
        return reward.validator ? cut(reward.validator) : this.$t('historyDetails.noValidatorInfo');
      }

      const call = this.historyElement.extrinsic ?? this.historyElement;
      return [call.module, call.method].filter(Boolean).join('.') ||
        this.historyElement.name || cut(this.historyElement.extrinsicHash || call.hash || this.historyElement.id);
    },
    typeFormatted() {
      return getTypeFormatted(this.historyElement, this.address, this.network);
    },
    typeHistory() {
      if (this.type === TransactionType.extrinsic) {
        return this.$t(this.historyElement.entityType === 'EVENT' ? 'assets.transaction' : 'assets.extrinsic');
      }
      if (this.isTon || this.typeFormatted === TransferType.Incoming || this.typeFormatted === TransferType.Outgoing)
        return this.$t(`history.${this.typeFormatted}`);

      return this.typeFormatted;
    },
  },
});
</script>

<style lang="scss" scoped>
.history-item {
  display: flex;
  margin: 0 16px;
  padding: $default-padding 0;
  border-bottom: $default-border;

  &:hover {
    cursor: pointer;
  }

  &:last-child {
    border: none;
  }

  .reject {
    color: $reject-color;
  }

  .asset-icon {
    border-radius: 50%;
  }

  .column {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 100%;
    margin-left: 13px;

    .first-row {
      display: flex;
      justify-content: space-between;
      font-weight: 600;
    }

    .second-row {
      display: flex;
      justify-content: space-between;
      color: rgba(255, 255, 255, 0.64);
      font-size: 0.875em;
      margin-top: 2px;
    }
  }
}
</style>
