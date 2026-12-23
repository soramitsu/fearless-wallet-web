<template>
  <ContentForm class="direction-form">
    <div class="direction" :class="{ 'direction--stacked': stacked }">
      <div class="column left-column">
        <div class="amount" data-testid="sendAmount">{{ amount1Cut }}</div>
        <div class="price" data-testid="sendPrice">{{ value1Cut }}</div>
      </div>

      <div class="partition">
        <div class="hr"></div>

        <div class="direction-icon" data-testid="directionIcon">
          <Icon :icon="icon" :class="directionIcons" />
        </div>
      </div>

      <div class="column right-column">
        <div class="amount" data-testid="receiveAmount">{{ amount2Cut }}</div>
        <div class="price" data-testid="receivePrice">{{ value2Cut }}</div>
      </div>
    </div>
  </ContentForm>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import { formatTransferAmount } from '@/helpers/numbers';
import { useI18n } from '@/locales/useI18n';
import { useAccountsStore } from '@/stores/accounts';

interface Props {
  isExchangeB?: boolean;
  asset1: string;
  asset2: string;
  amount1: string;
  amount2: string;
  /**
   * The fiat value of each amount, worked out by the screen from the portfolio's trusted price of that asset
   * (getTransferAssetPrice). `null`, the default, means the asset has no trusted price: "Price unavailable", never $ 0.00.
   */
  value1?: string | null;
  value2?: string | null;
  icon?: string;
}

const props = withDefaults(defineProps<Props>(), {
  isExchangeB: false,
  asset1: '',
  asset2: '',
  amount1: '',
  amount2: '',
  value1: null,
  value2: null,
  icon: 'chevron-right',
});

const { n, t, locale } = useI18n();
const accountsStore = useAccountsStore();

const directionIcons = computed(() => [
  'img',
  {
    'img-margin': props.icon === 'chevron-right',
  },
]);

const amount1Cut = computed(() => `${formatTransferAmount(props.amount1, locale?.value)} ${props.asset1.toUpperCase()}`);
const amount2Cut = computed(() => `${formatTransferAmount(props.amount2, locale?.value)} ${props.asset2.toUpperCase()}`);

// Keep long decimal quantities together instead of splitting them across narrow columns.
const stacked = computed(() => Math.max(amount1Cut.value.length, amount2Cut.value.length) > 14);

const fiatSymbol = computed<string>(() => accountsStore.fiatSymbol);

const valueCut = (value: string | null) =>
  value === null ? t('portfolioPage.priceUnavailable') : `${fiatSymbol.value} ${n(+value, 'price')}`;

const value1Cut = computed(() => valueCut(props.value1));
const value2Cut = computed(() => valueCut(props.value2));
</script>

<style lang="scss" scoped>
.direction-form {
  margin-bottom: 10px !important;

  .direction {
    display: flex;
    justify-content: space-between;
    min-height: 95px;

    .column {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
      max-width: 220px;
      overflow-wrap: anywhere;
      align-self: center;
      padding: 24px 16px;

      .amount {
        font-weight: 800;
        font-size: 1.375em;
        color: white;
        margin-bottom: 5px;

        .price {
          font-size: 0.75rem;
          color: $gray-color;
        }
      }
    }

    .left-column {
      text-align: left;
    }

    .right-column {
      text-align: right;
    }

    &.direction--stacked {
      flex-direction: column;

      .column {
        width: 100%;
        max-width: none;
        padding: 12px 16px;
        text-align: center;

        .amount {
          font-size: 1rem;
          font-variant-numeric: tabular-nums;
        }
      }

      .partition {
        height: 28px;

        .hr {
          width: 100%;
          height: 1px;
          background: palette($secondary-background-color, var(--fw-divider));
        }

        .direction-icon {
          min-width: 32px;
          min-height: 32px;
        }

        .img-margin {
          transform: rotate(90deg);
        }
      }
    }

    .partition {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      position: relative;

      .hr {
        position: absolute;
        height: 100%;
        width: 1px;
        border-left: 2px solid palette($secondary-background-color, var(--fw-divider));
      }

      .direction-icon {
        border-radius: 50%;
        background-color: rgb(29, 29, 29);
        min-width: 46px;
        min-height: 46px;
        display: flex;
        justify-content: center;
        align-items: center;
        border: $secondary-border;
        opacity: 1;
        cursor: pointer;
        position: relative;
      }
    }
  }
}

.img {
  height: 20px;
  width: 20px;
  color: #ee0077;
}

.img-margin {
  margin-left: 4px;
}
</style>
