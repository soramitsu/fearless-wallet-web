<template>
  <Fragment v-if="isAuthExists">
    <WalletConnectAuthItem
      v-for="el in wcFilteredList"
      :key="el.topic"
      :request="el"
    />
  </Fragment>
  <div v-else class="no-auths">{{ $t('authorize.noconnections') }}</div>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import WalletConnectAuthItem from '@/screens/walletConnect/WalletConnectAuthItem.vue';
import { useAccountsStore } from '@/stores/accounts';
import { useExtensionStore } from '@/stores/extension';

const accountsStore = useAccountsStore();
const extensionStore = useExtensionStore();

const accounts = computed(() => accountsStore.accounts);

const wcFilteredList = computed(() =>
  extensionStore.wcSessions.filter(({ topic }) => accounts.value.every(({ wcTopic }) => wcTopic !== topic))
);

const isAuthExists = computed(() => wcFilteredList.value?.length);

</script>
