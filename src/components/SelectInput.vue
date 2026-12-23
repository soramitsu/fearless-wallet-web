<template>
  <FCorners size="big" :isSelected="isSelected">
    <div :class="selectClasses">
      <div class="column left-column">
        <div class="header" data-testid="headerSelectInput">{{ header }}</div>

        <input
          ref="amountInput"
          v-model="amountInternal"
          placeholder="0.00"
          :aria-label="header"
          inputmode="decimal"
          :readonly="readonly"
          data-testid="amountInternal"
          @focus="setFocusValue(true)"
          @blur="setFocusValue(false)"
          @keypress="IsNumber"
          @beforeinput="noteEdit"
          @paste="checkAmountInsertion"
          @drop="checkAmountInsertion"
          @copy="copyPlainAmount"
          @cut="copyPlainAmount"
          @dragstart="copyPlainAmount"
        />

        <div v-if="priceUnavailable" class="price" data-testid="fiatAmount">{{ $t('portfolioPage.priceUnavailable') }}</div>
        <div v-else class="price" data-testid="fiatAmount">{{ accountsStore.fiatSymbol }}{{ valueCut }}</div>
      </div>

      <div class="column right-column">
        <FCorners class="FCorners-button">
          <button type="button" data-testid="selectBtn" :class="selectButtonClasses" :disabled="readonly || disableSelection" :aria-label="`${header}: ${asset || $t('common.select')}`" :aria-expanded="syncedIsRotate" @click="click">
            <template v-if="asset !== ''">
              <ExternalLogo class="asset-icon" :name="assetIcon" :width="32" />

              <div class="asset" data-testid="asset">{{ asset.toUpperCase() }}</div>
            </template>

            <div v-else class="select-label">{{ $t('common.select') }}</div>

            <Rotate v-if="showIconRotate" :isActive="syncedIsRotate" class="rotate-asset">
              <Icon icon="down" width="16px" height="16px" data-testid="rotateAsset" />
            </Rotate>
          </button>
        </FCorners>

        <!-- A balance no provider could load is unknown, not 0, and offers no Max. -->
        <div v-if="showBalance && balanceUnavailable" class="balance balance--failed" data-testid="balanceUnavailable">
          {{ $t('assets.balance') }}&nbsp;{{ $t('portfolioPage.balanceStatus.failed') }}
        </div>

        <div v-else-if="showBalance" class="balance" data-testid="balance">
          {{ $t('assets.balance') }}

          <button type="button" :class="balanceValueClasses" data-testid="balanceValue" :disabled="readonly" :aria-label="`${$t('common.max')}: ${$n(+totalAmount, 'decimal')} ${asset}`" @click="setMax">
            &nbsp;{{ $n(+totalAmount, 'decimal') }}
          </button>

          <button
            v-if="showMax"
            type="button"
            :class="maxButtonClasses"
            data-testid="maxBtn"
            :disabled="readonly"
            :aria-pressed="maxActive"
            @click="setMax"
          >
            {{ $t('common.max') }}
          </button>
        </div>
      </div>
    </div>
  </FCorners>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { formatAmountInput, isAmountInsertionText, readAmountEdit, readAmountInput, readAmountInsertion } from '@/helpers/amountInput';
import { useAccountsStore } from '@/stores/accounts';

export default defineComponent({ name: 'SelectInput' ,
  props: {
    text: { default: '' },
    asset: { default: '' },
    assetId: { default: '' },
    value: { default: '' },
    priceUnavailable: { type: Boolean, default: false },
    totalAmount: { default: 0 },
    /** No provider could load the balance: `totalAmount` is not known and is not shown. */
    balanceUnavailable: { type: Boolean, default: false },
    showBalance: { default: true },
    // A visible Max button next to the balance, for forms that handle setMax.
    showMax: { type: Boolean, default: false },
    maxActive: { type: Boolean, default: false },
    readonly: { default: false },
    disableSelection: { type: Boolean, default: false },
    showIcon: { default: true },
    showOriginValue: { default: false },
    amount: { type: String },
    isRotate: { type: Boolean },
  },
  data() {
    return {
      accountsStore: useAccountsStore(),
      inputIsFocused: false,
      // The edit the browser announced in beforeinput: what is left before it, what it inserts, what is left after.
      pendingEdit: null as [string, string, string] | null,
    };
  },
  computed: {
    showIconRotate() {
      return this.showIcon && !this.readonly && !this.disableSelection;
    },
    isSelected() {
      return this.inputIsFocused && !this.readonly;
    },
    // The text is formatted and read on its own (src/helpers/amountInput.ts): the field shows "1,250.5" for the kept
    // amount "1250.5", and what the user types is never rounded or padded by a number type.
    amountInternal: {
      get() {
        const amount = this.syncedAmount ?? '';

        return this.showOriginValue ? amount : formatAmountInput(amount);
      },
      set(text: string) {
        const edit = this.pendingEdit;
        const previous = this.syncedAmount ?? '';

        this.pendingEdit = null;
        // An edit the browser announced is read as such. Otherwise the text is read against the text the field showed,
        // so its own grouping commas are told from a comma the user entered.
        this.keepAmount(edit && edit.join('') === text
          ? readAmountEdit(edit[0], edit[1], edit[2], previous)
          : readAmountInput(text, previous, this.amountInternal));
      },
    },
    header() {
      return this.$t(this.text);
    },
    tokenGroup() {
      return this.accountsStore.balances.find(({ groupId }) => groupId === this.assetId);
    },
    assetIcon() {
      return this.tokenGroup?.icon;
    },
    valueCut() {
      return this.$n(+this.value, 'price');
    },
    balanceValueClasses() {
      return [
            'balance-value',
            {
              'balance-value-readonly': this.readonly,
            },
          ];
    },
    maxButtonClasses() {
      return ['max-button', { 'max-button-active': this.maxActive }];
    },
    selectButtonClasses() {
      return [
            'select-button',
            {
              'select-button-readonly': this.readonly,
            },
          ];
    },
    selectClasses() {
      return [
            'select',
            {
              'select-focused': this.inputIsFocused && !this.readonly,
            },
          ];
    },
    syncedAmount: {
      get() {
        return this.amount;
      },
      set(value) {
        this.$emit('update:amount', value);
      },
    },
    syncedIsRotate: {
      get() {
        return this.isRotate;
      },
      set(value) {
        this.$emit('update:isRotate', value);
      },
    },
  },
  methods: {
    keepAmount(amount: string) {
      if (amount !== this.syncedAmount) {
        this.syncedAmount = amount;

        return;
      }

      // A refused edit (or one that only removed a grouping comma) shows the kept amount again. Vue rewrites the
      // field only when the amount changes, and the field sits in FCorners' slot, so a re-render would not reach it.
      const input = this.$refs.amountInput as HTMLInputElement | undefined;

      if (input && input.value !== this.amountInternal) input.value = this.amountInternal;
    },
    // Typing, a keyboard's or input method's commit and a fill say what they insert and where. Read back from the
    // field, "1,25" put over "1,250" from a keyboard's clipboard strip would look like a deleted digit.
    noteEdit(event: InputEvent) {
      const input = event.target as HTMLInputElement;
      const entered = event.inputType.startsWith('insert') ? event.data ?? event.dataTransfer?.getData('text/plain') : null;
      const { selectionStart: start, selectionEnd: end } = input;

      this.pendingEdit = entered == null || start === null || end === null
        ? null
        : [input.value.slice(0, start), entered, input.value.slice(end)];
    },
    checkAmountInsertion(event: ClipboardEvent | DragEvent) {
      const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer;
      const text = data?.getData('text/plain') ?? '';

      if (this.readonly || !isAmountInsertionText(text)) return event.preventDefault();
      if (!text.includes(',')) return;

      // A comma is read here, where the inserted text is known: read back from the field, "1,25" pasted over "1,250"
      // would look like a deleted digit. It is the decimal point, unless the commas can only be grouping ("1,250.50",
      // "1,234,567"). A paste replaces the selection; a drop, whose point is not known yet, replaces the whole field.
      event.preventDefault();

      const input = this.$refs.amountInput as HTMLInputElement;
      const paste = event.type === 'paste';
      const start = paste ? input.selectionStart ?? input.value.length : 0;
      const end = paste ? input.selectionEnd ?? start : input.value.length;

      this.keepAmount(readAmountInsertion(input.value.slice(0, start), text, input.value.slice(end), this.syncedAmount ?? ''));
    },
    // The field's grouping never leaves it: copied, cut or dragged text carries the plain digits, which paste back as
    // the same amount, where "1,250" would be refused as ambiguous.
    copyPlainAmount(event: ClipboardEvent | DragEvent) {
      const input = this.$refs.amountInput as HTMLInputElement;
      const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer;
      const start = input.selectionStart ?? 0;
      const end = input.selectionEnd ?? start;
      const selected = input.value.slice(start, end);

      if (!data || !selected.includes(',')) return;

      data.setData('text/plain', selected.replaceAll(',', ''));
      if (event.type === 'dragstart') return;

      event.preventDefault();
      if (event.type === 'cut' && !this.readonly) {
        input.setRangeText('', start, end, 'end');
        input.dispatchEvent(new Event('input'));
      }
    },
    IsNumber(event: KeyboardEvent) {
      // A comma is the decimal point of comma-locale keyboards; the field reads it as one (readAmountInput).
      if (!/\d/.test(event.key) && event.key !== '.' && event.key !== ',') return event.preventDefault();
    },
    setFocusValue(value: boolean) {
      this.inputIsFocused = value;

          if (!value) {
            const [wholePart, fractionalPart] = (this.syncedAmount ?? '').split('.');

            if (+fractionalPart === 0) this.syncedAmount = wholePart;
          }
    },
    setMax() {
      if (this.readonly) return;

          this.$emit('setMax');
    },
    click() {
      if (this.readonly || this.disableSelection) return;

          this.$emit('togglePopupVisibility');
    },
  },
});
</script>

<style lang="scss" scoped>
.select-focused {
  border: 1px solid $fw-focus-ring !important;
}

.select {
  padding: 16px;
  width: 100%;
  height: 96px;
  background-color: $secondary-background-color;
  clip-path: $big-clip-path-left-top-and-right-bottom;
  border-radius: $default-border-radius;
  border: $secondary-border;
  display: flex;
  justify-content: space-between;
  color: $gray-color;

  .column {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    max-width: 250px;
  }

  .left-column {
    text-align: left;

    .header {
      font-weight: 700;
      font-size: 0.75rem;
      text-transform: uppercase;
    }

    .price {
      font-size: 0.75rem;
    }

    input {
      margin: 5px 0;
      background: none;
      border: none;
      outline: none;
      color: white;
      width: 250px;
      font-weight: 700;
      font-size: 1.25rem;
    }

    // hide arrows
    /* Chrome, Safari, Edge, Opera */
    input::-webkit-outer-spin-button,
    input::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }

    /* Firefox */
    input[type='number'] {
      -moz-appearance: textfield;
    }
  }

  .select-label {
    color: $gray-color;
  }

  .right-column {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;

    .FCorners-button {
      width: fit-content;
    }

    .select-button {
      display: flex;
      justify-content: center;
      align-items: center;
      clip-path: $medium-clip-path-left-top-and-right-bottom;
      height: 42px;
      min-width: 100px;
      background-color: $secondary-background-color;
      color: white;
      border: $default-border;
      border-radius: 4px;
      min-width: 122px;
      cursor: pointer;

      .asset-icon {
        border-radius: 50%;
        height: 24px !important;
        width: 24px !important;
      }

      .asset {
        margin-left: 5px;
      }

      .rotate-asset {
        margin-left: 5px;
      }

      .s-icon-chevron-bottom-16 {
        color: $gray-color;
      }
    }

    .select-button-readonly {
      cursor: default;
      // opacity: 0.5;
    }

    .balance {
      display: flex;
      font-size: 0.75rem;
      user-select: none;
      max-width: 250px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      margin-top: 5px;

      .balance-value {
        cursor: pointer;
        color: $pink-lavender-color;
      }

      .balance-value-readonly {
        cursor: default;
      }

      &.balance--failed {
        color: $simple-orange-color;
      }
    }
  }
}

.fw-web {
  .select {
    .left-column {
      input {
        width: 100%;
      }
    }
  }
}
</style>

<style lang="scss" scoped>
.select {
  box-sizing: border-box;
  min-height: 128px;
  height: auto;
  gap: 12px;
}
.select .column { min-width: 0; }
.select .left-column { flex: 1; max-width: none; }
.select .left-column input { width: 100%; min-width: 0; box-sizing: border-box; }
.select .right-column .select-button { min-height: 44px; height: auto; padding: 8px; }
.select .right-column .balance { white-space: normal; overflow: visible; flex-wrap: wrap; align-items: center; justify-content: flex-end; }
.select .right-column .balance-value { background: transparent; border: 0; padding: 4px 0; font: inherit; min-height: 44px; overflow-wrap: anywhere; }
.select .right-column .select-button:disabled { cursor: default; }
.select .right-column .max-button {
  margin-left: 8px;
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid $pink-lavender-color;
  border-radius: 30px;
  background: transparent;
  color: $pink-lavender-color;
  font: inherit;
  font-weight: 700;
  text-transform: uppercase;
  cursor: pointer;

  &:hover:not(:disabled) { background: $pink-purple-color; }
  &:disabled { cursor: default; border-color: $gray-color; color: $gray-color; }
}
.select .right-column .max-button-active { background: $pink-purple-color; color: $plain-white; }
@include column-max-width(620px) {
  .select { flex-direction: column; }
  .select .column { max-width: none; }
  .select .right-column { flex-direction: row; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
  .select .right-column .balance { margin-top: 0; }
}
@include v1-palette {
  .select {
    background: var(--fw-sunken);
    border-color: var(--fw-stroke-control);
    border-radius: 12px;
  }
  .select-focused {
    outline: 2px solid var(--fw-focus);
    outline-offset: -2px;
  }
  .select .left-column input {
    font-variant-numeric: tabular-nums;
    color: var(--fw-text-1);
  }
  .select .right-column .select-button {
    clip-path: none;
    border-radius: 12px;
    border-color: var(--fw-stroke-control);
  }
  .select .right-column .select-button:focus-visible,
  .select .right-column .balance-value:focus-visible {
    outline: 2px solid var(--fw-focus);
    outline-offset: -2px;
  }
}
</style>
