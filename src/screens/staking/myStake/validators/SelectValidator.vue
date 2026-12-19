<template>
  <div class="select-validator">
    <ValidatorInfo
      v-if="showValidatorInfo"
      :validator="selectedValidator"
      :stakingNetwork="stakingNetwork"
      :stakingCurrency="stakingCurrency"
    />

    <template v-else>
      <div v-if="step === 5">
        <div data-testid="haveSelectedText">
          {{ $t('staking.haveSelected') }}

          <span class="highlight">{{ selectedQuantity }}</span>

          {{ $t('staking.outOf') }}

          <span class="highlight">{{ maxNominations }}&nbsp;</span>

          <span class="validators">{{ $t('staking.validators') }}</span>
        </div>

        <div class="settings">
          <SearchInput
            :value="filterValue"
            placeholder="common.searchByAddress"
            width="450px"
            class="search"
            data-testid="searchInput"
            @change="changeFilterValue"
          />

          <Icon icon="filter" @click="openFiltersPopup" class="filter" data-testid="filter" />
        </div>
      </div>

      <div class="validators-items">
        <Scroll>
          <template v-if="haveFilteredValidators">
            <ValidatorItem
              v-for="validator in filteredValidators"
              :key="validator.address"
              :validator="validator"
              :disabled="!validator.isSelect && selectedQuantity >= maxNominations"
              @onSelect="onSelect"
              @openValidatorInfo="openValidatorInfo"
            />
          </template>

          <div v-else class="nothing-found">{{ $t('common.nothingFound') }}</div>
        </Scroll>
      </div>
    </template>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { FWValidatorInfoFull } from '@extension-base/services/staking-service/types';
import { recommendedValidatorAddresses } from '@/helpers/staking';
import ValidatorItem from '@/screens/staking/myStake/validators/ValidatorItem.vue';
import ValidatorInfo from '@/screens/staking/myStake/validators/ValidatorInfo.vue';

export default defineComponent({ name: 'SelectValidator',
  components: {
    ValidatorItem,
    ValidatorInfo,
  },
  props: {
    step: { type: Number },
    onchainIdentity: { type: Boolean },
    notSlashed: { type: Boolean },
    notOversubscribed: { type: Boolean },
    limitValidatorsIdentity: { type: Boolean },
    sortByApy: { type: Boolean },
    validators: { type: Array },
    maxNominations: { type: Number },
    stakingNetwork: { type: Object },
    stakingCurrency: { type: Object },
    selectedValidator: { type: Object, default: null },
  },
  data() {
    return {
      filterValue: '',
    };
  },
  computed: {
    showValidatorInfo() {
      return this.selectedValidator !== null;
    },
    filteredValidatorsBySettings() {
      const identities = new Set<string>();
      return this.validators.filter(({ isOversubscribed, isKnownGood, isSlashed, identityKey }) => {
            if (this.onchainIdentity && !isKnownGood) return false;

            if (this.notSlashed && isSlashed !== false) return false;

            if (this.notOversubscribed && isOversubscribed) return false;

            if (this.limitValidatorsIdentity) {
              if (!identityKey || identities.has(identityKey)) return false;
              identities.add(identityKey);
            }

            return true;
          });
    },
    haveFilteredValidators() {
      return this.filteredValidators.length !== 0;
    },
    sortedValidators() {
      if (this.step === 4) {
        // Keep the suggestion list stable when a user unchecks one of its rows.
        const candidates = this.validators as FWValidatorInfoFull[];
        const byAddress = new Map(candidates.map((validator) => [validator.address, validator]));
        const suggested = recommendedValidatorAddresses(candidates, this.maxNominations);
        return Array.from(suggested, (address) => byAddress.get(address)!);
      }
      if (this.sortByApy) return [...this.filteredValidatorsBySettings].sort((left, right) => +right.apy - +left.apy);
      return this.filteredValidatorsBySettings;
    },
    filteredValidators() {
      if (this.step === 4) return this.sortedValidators;

          const filter = this.filterValue.trim().toLowerCase();

          return this.sortedValidators.filter(
            ({ address, name }) => address.toLowerCase().includes(filter) || name.toLowerCase().includes(filter)
          );
    },
    selectedQuantity() {
      return this.validators.filter(({ isSelect }) => isSelect).length;
    },
  },
  methods: {
    onSelect(value: boolean, address: string) {
      this.$emit('updateSelectedValidators', value, address);
    },
    openFiltersPopup() {
      this.$emit('openFiltersPopup');
    },
    openValidatorInfo(validator: FWValidatorInfoFull) {
      this.$emit('openValidatorInfo', validator);
    },
    changeFilterValue(value: string) {
      this.filterValue = value;
    },
  },
});
</script>

<style lang="scss" scoped>
.select-validator {
  color: $default-white;
  text-align: left;
  height: 100%;
  overflow-y: hidden;

  .highlight {
    font-weight: 700;
  }

  .validators {
    text-transform: lowercase;
  }

  .validators-items {
    height: 100%;

    .nothing-found {
      display: flex;
      align-items: center;
      height: 100%;
      justify-content: center;
    }
  }

  .settings {
    display: flex;
    justify-content: space-between;
    align-items: center;

    .search {
      margin: 10px 10px 10px 0;
    }

    .filter {
      width: 25px;
      height: 25px;
      color: $default-white;
      cursor: pointer;
    }
  }
}
</style>
