<template>
  <AboveForm header="historyDetails.details" :fullScreen="true" @closeHandler="$emit('handlerClose')">
    <div class="details">
      <Scroll>
        <div class="descriptions">
          <div v-if="!isSora && !!extrinsicHash" class="item" data-testid="extrinsicHashLabel">
            {{ $t('historyDetails.extrinsicHash') }}

            <div class="item-value item-icon" data-testid="extrinsicHash">
              {{ displayExtrinsicHash }}

              <Icon icon="copy" className="copy" data-testid="copyBtn" @click="copy(extrinsicHash)" />
            </div>
          </div>

          <div v-if="!!blockHash" class="item" data-testid="extrinsicHashLabel">
            {{ $t('historyDetails.blockHash') }}

            <div class="item-value item-icon" data-testid="extrinsicHash">
              {{ displayBlockHash }}

              <Icon icon="copy" className="copy" data-testid="copyBtn" @click="copy(blockHash)" />
            </div>
          </div>

          <template v-if="isTransfer">
            <div v-if="fromAddress" class="item">
              {{ $t('historyDetails.from') }}

              <div class="item-value item-icon">
                <Identicon v-if="!isTon" :address="fromAddress" />

                {{ displayFromAddress }}

                <Icon icon="copy" className="copy" @click="copy(fromAddress)" />
              </div>
            </div>

            <div v-if="toAddress" class="item">
              {{ $t('historyDetails.to') }}

              <div class="item-value item-icon">
                <Identicon v-if="!isTon" :address="toAddress" />

                {{ displayToAddress }}

                <Icon icon="copy" className="copy" @click="copy(toAddress)" />
              </div>
            </div>
          </template>

          <div v-if="isReward" class="item">
            {{ $t('historyDetails.validator') }}

            <div class="item-value item-icon">
              <Identicon v-if="validator" :address="validator" />

              {{ displayValidator }}

              <Icon v-if="validator" icon="copy" className="copy" @click="copy(validator)" />
            </div>
          </div>

          <div v-if="statusIsSuccess !== undefined" class="item" data-testid="statusLabel">
            {{ $t('historyDetails.status') }}

            <div :class="statusClasses" data-testid="statusValue">{{ statusText }}</div>
          </div>

          <div class="item" data-testid="dateLabel">
            {{ $t('historyDetails.date') }}

            <div class="item-value" data-testid="dateValue">{{ date }}</div>
          </div>

          <div v-if="isReward" class="item" data-testid="eraLabel">
            {{ $t('historyDetails.era') }}

            <div class="item-value" data-testid="eraValue">{{ era }}</div>
          </div>

          <div v-if="!!moduleType" class="item" data-testid="moduleLabel">
            {{ $t('historyDetails.module') }}

            <div class="item-value" data-testid="moduleValue">{{ moduleType }}</div>
          </div>

          <div v-if="!!method" class="item" data-testid="methodLabel">
            {{ $t('historyDetails.method') }}

            <div class="item-value" data-testid="methodValue">{{ method }}</div>
          </div>

          <div v-if="showAmount" class="item" data-testid="amountLabel">
            {{ $t('historyDetails.amount') }}

            <div class="item-value" data-testid="amountValue">{{ value }}</div>
          </div>

          <div v-if="showTargetAmount" class="item" data-testid="amountLabel">
            {{ $t('historyDetails.targetAmount') }}

            <div class="item-value" data-testid="amountValue">{{ targetValue }}</div>
          </div>

          <div v-if="showFee" class="item" data-testid="feeLabel">
            {{ $t('historyDetails.transferFee') }}

            <div class="item-value" data-testid="feeValue">{{ transferFee }}</div>
          </div>
        </div>
      </Scroll>

      <FButton v-if="explorer" size="big" :text="$t(explorer.label)" @click="openExplorer" />
    </div>

    <Tooltip text="common.copied" target=".copy" placement="bottom" trigger="click" />
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { type TonEvent, type SoraHistoryElement, TransactionType } from '@/interfaces';
import { getType, getSignTransfer, getHistorySuccess, getHistoryValue, getHumanTransferFee } from '@/helpers/history';
import { TON_TESTNET } from '@/consts/networks';
import { cut, getFormattedDate, setClipboard } from '@/helpers';
import BaseApi from '@/util/BaseApi';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

// TON API supplies a hex hash. TI uses the logical time followed by a base64 transaction hash.
function tonTransactionHash(eventId?: string) {
  if (!eventId) return;
  if (/^[0-9a-f]{64}$/iu.test(eventId)) return eventId;
  const encoded = /^\d+:([A-Za-z0-9+/]{43}=)$/u.exec(eventId)?.[1];
  if (encoded) return Array.from(atob(encoded), (byte) => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

export default defineComponent({
  name: 'HistoryDetailsForm',
  props: {
    assetId: String,
    historyType: String,
    historyElement: Object,
  },
  data() {
    return {
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
    };
  },
  computed: {
    historyElementSoraType() {
      return this.historyElement as unknown as SoraHistoryElement;
    },
    historyElementTonType() {
      return this.historyElement as unknown as TonEvent;
    },
    showTargetAmount() {
      return this.isSora && this.historyElementSoraType.method === 'swap';
    },
    networkProps() {
      return this.networksStore.getNetwork(this.selectedNetwork);
    },
    address() {
      if (BaseApi.isEthereumNetwork(this.selectedNetwork) || this.networkProps?.ecosystem === 'ethereum') {
        return this.accountsStore.selectedWallet.ethereumAddress;
      }
      // A universal wallet's Substrate address is not its Bitcoin, Iroha or Solana account.
      if (
        BaseApi.isBitcoinNetwork(this.selectedNetwork) ||
        BaseApi.isIrohaNetwork(this.selectedNetwork) ||
        BaseApi.isSolanaNetwork(this.selectedNetwork)
      ) {
        return (
          this.historyElement.address ?? BaseApi.formatAddress(this.accountsStore.selectedWallet, this.selectedNetwork)
        );
      }

      return BaseApi.encodeAddress(this.accountsStore.selectedWallet.address, this.networkProps?.addressPrefix);
    },
    explorer() {
      const network = this.networkProps;
      const hash = this.isTon ? tonTransactionHash(this.historyElementTonType.eventId) : this.extrinsicHash;
      if (typeof hash !== 'string' || !hash.trim()) return null;

      for (const explorer of network?.externalApi?.explorers ?? []) {
        if (typeof explorer?.url !== 'string' || !explorer.url.includes('{value}') || !Array.isArray(explorer.types)) {
          continue;
        }
        const type = this.isTon
          ? explorer.types.find((value) => value === 'tonTransaction')
          : explorer.types.find((value) => value === 'tx' || value === 'extrinsic');
        if (!type) continue;

        try {
          const path = type === 'tonTransaction' ? 'transaction' : type;
          const url = new URL(explorer.url.replace('{type}', path).replace('{value}', encodeURIComponent(hash)));
          if (url.protocol !== 'https:') continue;
          // The production catalog currently lists the mainnet host for both TON networks.
          if (network.name.toLowerCase() === TON_TESTNET && url.hostname === 'tonviewer.com') {
            url.hostname = 'testnet.tonviewer.com';
          }
          const label = ['etherscan', 'subscan', 'tonviewer'].includes(explorer.type)
            ? `accounts.${explorer.type}`
            : 'ux.openExplorer';
          return { url: url.href, label };
        } catch {
          // Continue to the next configured transaction explorer.
        }
      }
      return null;
    },
    showFee() {
      if (!this.networkProps) return false;
      const outgoing = this.isTon ? this.historyElementTonType.isOutEvent : this.signTransfer === '-';
      return (
        (this.isTransfer || this.isSora) &&
        outgoing &&
        getHumanTransferFee(this.historyElement, this.selectedNetwork) !== null
      );
    },
    isTransfer() {
      return this.type === 'transfer' || this.isTon;
    },
    isReward() {
      return this.type === 'reward';
    },
    isSora() {
      return this.type === 'sora';
    },
    isTon() {
      return this.type === TransactionType.ton;
    },
    showAmount() {
      if (this.isSora || this.isTon) return true;

      return this.isTransfer;
    },
    statusIsSuccess() {
      if (this.isSora) return this.historyElementSoraType.execution.success;

      const success = getHistorySuccess(this.historyElement);
      if (success !== undefined || this.type === TransactionType.extrinsic) return success;
      return true;
    },
    validator() {
      return this.historyElement.reward?.validator;
    },
    displayValidator() {
      if (!this.validator) return this.$t('historyDetails.noValidatorInfo');

      return cut(this.validator, 10);
    },
    era() {
      return this.historyElement.reward?.era;
    },
    statusClasses() {
      if (this.statusIsSuccess === null) return ['item-value'];
      return ['item-value', this.statusIsSuccess ? 'status-success' : 'status-reject'];
    },
    statusText() {
      if (this.statusIsSuccess === null) return this.$t('assets.transactionUnconfirmed');
      return this.$t(this.statusIsSuccess ? 'historyDetails.completed' : 'historyDetails.rejected');
    },
    fromAddress() {
      if (this.isTon) return this.historyElementTonType?.from;

      return this.historyElement.transfer?.from;
    },
    displayFromAddress() {
      return cut(this.fromAddress, 10);
    },
    toAddress() {
      if (this.isTon) return this.historyElementTonType?.to;

      return this.historyElement.transfer?.to;
    },
    displayToAddress() {
      return cut(this.toAddress, 10);
    },
    moduleType() {
      if (this.isSora) return this.historyElementSoraType.module;

      return this.historyElement.module ?? this.historyElement.extrinsic?.module;
    },
    method() {
      if (this.isSora) return this.historyElementSoraType.method;

      if (this.isTon) return this.historyElementTonType.method;

      return this.historyElement.method ?? this.historyElement.extrinsic?.method;
    },
    transferFee() {
      const fees = getHumanTransferFee(this.historyElement, this.selectedNetwork);

      return fees === null ? '' : this.$n(fees, 'decimalPrecise');
    },
    date() {
      return getFormattedDate(this.historyElement.timestamp);
    },
    value() {
      if (!this.networkProps) return '—';
      const { value, signTransfer } = getHistoryValue(
        this.historyElement,
        this.assetId,
        this.selectedNetwork,
        this.address
      );

      return value === null ? '—' : `${signTransfer}${this.$n(value, 'decimalPrecise')}`;
    },
    targetValue() {
      if (!this.networkProps) return '—';
      const { targetValue } = getHistoryValue(this.historyElement, this.assetId, this.selectedNetwork, this.address);

      return this.$n(targetValue!, 'decimalPrecise');
    },
    type() {
      return getType(this.historyElement, this.selectedNetwork);
    },
    signTransfer() {
      return getSignTransfer(this.historyElement, this.address, this.selectedNetwork);
    },
    extrinsicHash() {
      const { extrinsicHash, extrinsic, blockHash } = this.historyElement;
      const transaction = extrinsicHash || extrinsic?.hash;
      if (transaction) return transaction;
      // These history adapters store the transaction ID in blockHash. Other providers use it for a block.
      const provider = this.networkProps?.externalApi?.history?.type;
      return ['etherscan', 'oklink', 'blockscout', 'vicscan', 'zeta'].includes(provider) ? blockHash : undefined;
    },
    displayExtrinsicHash() {
      return cut(this.extrinsicHash);
    },
    blockHash() {
      // Solana history stores the transaction signature in both fields.
      if (!this.isSora && this.historyElement.blockHash === this.extrinsicHash) return undefined;
      return this.historyElement.blockHash;
    },
    displayBlockHash() {
      return cut(this.blockHash);
    },
    selectedNetwork() {
      // TODO Переделать на одинаковое название параметра
      return this.$route.params.network || this.$route.params.selectedNetwork || '';
    },
  },
  methods: {
    copy(value?: string) {
      if (!value) return;

      setClipboard(value);
    },
    openExplorer() {
      if (this.explorer) window.open(this.explorer.url, '_blank', 'noopener,noreferrer');
    },
  },
});
</script>

<style lang="scss" scoped>
.details {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;

  .descriptions {
    padding: 0 $default-padding;

    .item {
      color: $default-white;
      border-bottom: $default-border;
      padding: $default-padding 0;
      display: flex;
      justify-content: space-between;
      height: 55px;

      .item-value {
        font-weight: 600;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
      }

      .item-icon {
        flex-direction: row;

        .copy {
          margin-left: 10px;
          filter: invert(0.35);
          width: 20px;
          height: 20px;

          &:hover {
            cursor: pointer;
            filter: invert(0.25);
          }
        }
      }

      .status-success {
        color: $success-color;
      }

      .status-reject {
        color: $reject-color;
      }

      .identicon {
        margin-right: 10px;
      }
    }
  }
}
</style>
