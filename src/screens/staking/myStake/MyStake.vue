<template>
  <AboveForm :fullScreen="true" :header="network" @closeHandler="closeStake">
    <Loader v-if="!stakingNetwork || !stakingCurrency" data-testid="loadingStake" />
    <div v-else class="my-stake">
      <div class="action-buttons">
        <BorderButton
          v-if="showBondExtraBtn"
          class="action-button"
          text="staking.bondExtra"
          iconName="stake"
          data-testid="stakeMore"
          @click="toggleVisible('showBondExtraForm', true)"
        />

        <BorderButton
          v-if="showUnbondBtn"
          class="action-button"
          text="staking.unbond"
          iconName="unbond"
          data-testid="unstake"
          @click="toggleVisible('showUnbondForm', true)"
        />

        <BorderButton
          v-if="showRebondBtn"
          class="action-button"
          text="staking.rebond"
          iconName="rebond"
          data-testid="rebond"
          @click="toggleVisible('showRebondForm', true)"
        />

        <BorderButton
          v-if="showRedeemBtn"
          class="action-button"
          text="staking.redeem"
          iconName="redeem"
          data-testid="redeem"
          @click="toggleVisible('showRedeemForm', true)"
        />

        <BorderButton
          v-if="showValidatorsBtn"
          class="action-button"
          text="staking.yourValidators"
          iconName="validators"
          data-testid="validators"
          @click="toggleVisible('showYourValidatorsForm', true)"
        />

        <BorderButton
          v-if="showControllerBtn"
          class="action-button"
          text="staking.setController"
          iconName="controller"
          data-testid="controller"
          @click="toggleVisible('showControllerAccountForm', true)"
        />

        <div class="menu">
          <Dropdown
            v-if="showDropdown"
            :options="actionOptions"
            type="dots-vertical"
            data-testid="menu"
            @handler="openForm"
          />
        </div>
      </div>

      <ContentForm :height="450">
        <Scroll>
          <div class="content">
            <MyStakeSettings
              data-testid="myStakingSettings"
              :activeTabName="activeTabName"
              :showAlertTab="showAlertTab"
              @update:activeTabName="updateActiveTabName"
            />

            <div v-if="historyFailed" role="alert">
              {{ $t('assets.historyUnavailable') }}
              <button type="button" data-testid="retryStakeHistory" @click="loadHistory">{{ $t('ux.retry') }}</button>
            </div>
            <About
              v-if="isAbout"
              data-testid="about"
              :stakingCurrency="stakingCurrency"
              :rewardedCurrency="rewardedCurrency"
              :network="network"
            />

            <Alerts v-else-if="isAlerts" data-testid="alerts" :alerts="alerts" @openForm="openForm" />

            <History
              v-else-if="isHistory"
              data-testid="history"
              :network="network"
              :stakingAssetId="stakingAssetId"
              :rewardedAssetId="rewardedAssetId"
              @openHistoryDetailsForm="openHistoryDetailsForm"
            />
          </div>
        </Scroll>
      </ContentForm>

      <MainStakingForm
        v-if="showMainStakingForm"
        :stakingCurrency="stakingCurrency"
        :rewardedCurrency="rewardedCurrency"
        :type="type"
        :stakingNetwork="stakingNetwork"
        @closeForm="closeStakingManagement"
      />

      <YourValidatorsManagement
        v-if="!recoveryOnly && showYourValidatorsForm"
        :stakingCurrency="stakingCurrency"
        :stakingNetwork="stakingNetwork"
        @closeForm="toggleVisible('showYourValidatorsForm', false)"
      />

      <PendingRewardForm
        v-if="showPendingRewardForm"
        :stakingCurrency="stakingCurrency"
        :rewardedCurrency="rewardedCurrency"
        :stakingNetwork="stakingNetwork"
        @closeForm="toggleVisible('showPendingRewardForm', false)"
      />

      <HistoryDetailsForm
        v-if="showHistoryDetailsForm"
        :historyElement="historyElement"
        :assetId="historyElement.method === 'rewarded' ? rewardedAssetId : stakingAssetId"
        :selectedNetwork="network"
        @handlerClose="closeHistoryDetailsForm"
      />
    </div>
  </AboveForm>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import type { MyStakingTab, HistoryElement } from '@/interfaces';
import MyStakeSettings from '@/screens/staking/myStake/MyStakeSettings.vue';
import About from '@/screens/staking/myStake/About.vue';
import Alerts from '@/screens/staking/myStake/Alerts.vue';
import History from '@/screens/staking/myStake/History.vue';
import MainStakingForm from '@/screens/staking/myStake/stakingForms/MainStakingForm.vue';
import { getUtilityAsset } from '@/helpers/currencies';
import { SORA_REWARD_ASSET } from '@/consts/sora';
import YourValidatorsManagement from '@/screens/staking/myStake/validators/YourValidatorsManagement.vue';
import PendingRewardForm from '@/screens/staking/myStake/rewards/PendingRewardForm.vue';
import { isSameString, isSora } from '@/helpers';
import { soraHistoryAssets } from '@/history/accountHistory';
import { Components } from '@/router/routes';
import HistoryDetailsForm from '@/screens/wallet&asset/asset/HistoryDetailsForm.vue';
import { useStakingStore } from '@/stores/staking';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { useWalletRecovery } from '@/util/useWalletRecovery';
import { isRecoveryStakingAction } from '@/util/walletRecoveryActions';

type ShowField =
  | 'showBondExtraForm'
  | 'showUnbondForm'
  | 'showRebondForm'
  | 'showRedeemForm'
  | 'showControllerAccountForm'
  | 'showPayeeForm'
  | 'showYourValidatorsForm'
  | 'showPendingRewardForm';

export default defineComponent({ name: 'MyStake',
  setup: () => ({ recoveryOnly: useWalletRecovery() }),
  components: {
    About,
    Alerts,
    History,
    MyStakeSettings,
    MainStakingForm,
    PendingRewardForm,
    HistoryDetailsForm,
    YourValidatorsManagement,
  },
  data() {
    return {
      stakingStore: useStakingStore(),
      networksStore: useNetworksStore(),
      accountsStore: useAccountsStore(),
      activeTabName: 'about',
      showBondExtraForm: false,
      showUnbondForm: false,
      showRedeemForm: false,
      showRebondForm: false,
      showControllerAccountForm: false,
      showYourValidatorsForm: false,
      showPayeeForm: false,
      showPendingRewardForm: false,
      historyElement: null,
      historyFailed: false,
      historyRequest: 0,
    };
  },
  computed: {
    actionOptions() {
      return [
            {
              label: 'staking.yourValidators',
              value: 'showYourValidatorsForm',
              visibility: !this.recoveryOnly && !this.showValidatorsBtn && !this.isOtherController,
            },
            {
              label: 'staking.setController',
              value: 'showControllerAccountForm',
              visibility: !this.recoveryOnly && !this.showControllerBtn && !this.isController,
            },
            {
              label: 'staking.setPayee',
              value: 'showPayeeForm',
              visibility: !this.recoveryOnly && (this.isController || !this.isOtherController),
            },
            {
              label: 'staking.pendingRewards',
              value: 'showPendingRewardForm',
              visibility: this.recoveryOnly || this.isController || !this.isOtherController,
            },
          ];
    },
    showAlertTab() {
      return this.alerts.length !== 0;
    },
    showDropdown() {
      return this.actionOptions.some(({ visibility }) => visibility);
    },
    isController() {
      return this.stakingNetwork.isController;
    },
    isOtherController() {
      return this.stakingNetwork.isOtherController;
    },
    showMainStakingForm() {
      if (this.recoveryOnly && !isRecoveryStakingAction(this.type)) return false;
      return (
            this.showBondExtraForm ||
            this.showUnbondForm ||
            this.showRedeemForm ||
            this.showRebondForm ||
            this.showControllerAccountForm ||
            this.showPayeeForm
          );
    },
    type() {
      if (this.showBondExtraForm) return 'bondExtra';

          if (this.showUnbondForm) return 'unbond';

          if (this.showRebondForm) return 'rebond';

          if (this.showRedeemForm) return 'redeem';

          if (this.showControllerAccountForm) return 'setController';

          if (this.showPayeeForm) return 'setPayee';

          return '';
    },
    showHistoryDetailsForm() {
      return this.historyElement !== null;
    },
    stakingNetwork() {
      return this.stakingStore.getStakingNetwork(this.network);
    },
    showControllerBtn() {
      if (this.recoveryOnly || this.isController) return false;

          return this.isOtherController;
    },
    showValidatorsBtn() {
      if (this.recoveryOnly || this.isOtherController) return false;

          return !(this.showRebondBtn || this.showRedeemBtn);
    },
    showBondExtraBtn() {
      return !this.recoveryOnly && !this.isController;
    },
    showUnbondBtn() {
      if (this.isOtherController) return false;

          return this.stakingNetwork.activeStake !== '0';
    },
    showRebondBtn() {
      if (this.recoveryOnly || this.isOtherController) return false;

          return this.stakingNetwork.unbond.sum !== '0';
    },
    showRedeemBtn() {
      if (this.isOtherController) return false;

          return this.stakingNetwork.redeemAmount !== '0';
    },
    isAbout() {
      return this.activeTabName === 'about';
    },
    isAlerts() {
      return this.activeTabName === 'alerts';
    },
    isHistory() {
      return this.activeTabName === 'history';
    },
    alerts() {
      return this.stakingNetwork.alerts.filter(({ formName }) => !this.recoveryOnly ||
        ['showUnbondForm', 'showRedeemForm', 'showPendingRewardForm'].includes(formName));
    },
    network() {
      return this.$route.params.network;
    },
    stakingCurrency() {
      return getUtilityAsset(this.accountsStore.balances, this.network);
    },
    stakingAssetId() {
      return this.stakingCurrency?.groupId ?? '';
    },
    historyAssets() {
      return soraHistoryAssets(this.networksStore.getNetwork(this.network)?.assets);
    },
    rewardedCurrency() {
      if (!isSora(this.network)) return this.stakingCurrency;
      const { reward, rewardAsset } = this.historyAssets;
      const group = this.accountsStore.balances.find(({ symbol, balances }) =>
        balances.some((item) => isSameString(item.name, this.network) &&
          (item.id === rewardAsset || (!item.id && isSameString(symbol, SORA_REWARD_ASSET))))
      );
      // Recovery actions can open before the wallet has loaded its VAL balance.
      return group ?? { groupId: rewardAsset, symbol: reward?.symbol ?? SORA_REWARD_ASSET, priceId: reward?.priceId };
    },
    rewardedAssetId() {
      return this.rewardedCurrency?.groupId ?? '';
    },
    historyTarget() {
      const position = this.stakingNetwork;
      const chainId = this.networksStore.getNetwork(this.network)?.chainId;
      return JSON.stringify([this.accountsStore.selectedWallet.address, this.network, chainId, this.stakingAssetId,
        this.historyAssets.nativeAsset, this.historyAssets.rewardAsset, position?.stashAddress,
        position?.payeeAddress, position?.isOtherPayee]);
    },
  },
  watch: {
    historyTarget: { immediate: true, handler: 'loadHistory' },
    'accountsStore.selectedWallet.address'() {
      this.closeStakingManagement();
      this.showYourValidatorsForm = false;
      this.showPendingRewardForm = false;
      this.historyElement = null;
      void this.refreshStakingParams();
    },
    recoveryOnly(restricted: boolean) {
      if (!restricted) return;
      this.closeStakingManagement();
      this.showYourValidatorsForm = false;
    },
  },
  created() {
    if (this.$route.params.paramsLoaded !== 'true') void this.refreshStakingParams();
  },
  methods: {
    async refreshStakingParams() {
      try {
        await this.stakingStore.getStakingParams();
      } catch (error) {
        console.warn('Unable to refresh staking details', error);
      }
    },
    async loadHistory() {
      const request = ++this.historyRequest;
      this.historyFailed = false;
      this.historyElement = null;
      const networkName = this.network;
      const position = this.stakingNetwork;
      if (!networkName || !position?.stashAddress || !this.stakingAssetId) return;
      const { nativeAsset, rewardAsset } = this.historyAssets;
      const assetId = isSora(networkName) ? nativeAsset : this.stakingAssetId;
      const targets = [{ address: position.stashAddress, id: assetId }];
      // A SORA fetch replaces all asset pages for this one account.
      if (position.isOtherPayee && position.payeeAddress && position.payeeAddress !== position.stashAddress) {
        targets.push({ address: position.payeeAddress, id: rewardAsset });
      }
      await Promise.all(targets.map(async ({ address, id }) => {
        const cached = this.networksStore.getHistory(id, networkName.toLowerCase(), address);
        if (cached && !cached.stale && cached.timestamp + 30_000 > Date.now()) return;
        try {
          const result = await this.networksStore.fetchHistory({ networkName, assetId, address });
          if (result === false && request === this.historyRequest) this.historyFailed = true;
        } catch {
          if (request === this.historyRequest) this.historyFailed = true;
        }
      }));
    },
    updateActiveTabName(name: MyStakingTab) {
      this.activeTabName = name;
    },
    closeStakingManagement() {
      this.showBondExtraForm = false;
          this.showUnbondForm = false;
          this.showRedeemForm = false;
          this.showRebondForm = false;
          this.showControllerAccountForm = false;
          this.showPayeeForm = false;
    },
    toggleVisible(field: ShowField, value: boolean) {
      if (value && this.recoveryOnly && !['showUnbondForm', 'showRedeemForm', 'showPendingRewardForm'].includes(field)) return;
      if (value) this.closeStakingManagement();
      this[field] = value;
    },
    openForm(field: ShowField) {
      this.toggleVisible(field, true);
    },
    closeStake() {
      this.$router.push({ name: Components.Staking });
    },
    openHistoryDetailsForm(historyElement: HistoryElement) {
      this.historyElement = historyElement;
    },
    closeHistoryDetailsForm() {
      this.historyElement = null;
    },
  },
});
</script>

<style lang="scss" scoped>
.my-stake {
  .content {
    padding: $default-padding $default-padding 0;
    height: 100%;
    display: flex;
    flex-direction: column;
  }

  .action-buttons {
    display: flex;
    justify-content: space-between;
    margin-bottom: 10px;

    .action-button {
      flex-grow: 1;
      margin-left: 5px;

      &:first-child {
        margin-left: 0;
      }
    }

    .menu {
      display: flex;
      flex-direction: column;
      justify-content: center;
      margin-left: 10px;
    }
  }
}

.fw-web {
  .action-buttons {
    flex-wrap: wrap;
    gap: 10px;
  }
}
</style>
