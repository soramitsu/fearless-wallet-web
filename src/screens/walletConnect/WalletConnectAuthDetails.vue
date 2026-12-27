<template>
  <div class="update-accounts">
    <WalletConnectHeader v-if="url" :title="title" :url="url" />

    <Scroll>
      <WalletConnectAccess
        v-if="request"
        :key="request.topic"
        :origin="request.peer.metadata.url"
        :namespaces="request.namespaces"
        :networks="networksStore.allNetworks ?? networksStore.networks"
        :expiry="request.expiry"
        :pending="request.acknowledged === false"
        :requires-reconnect="request.requiresReconnect"
      />
    </Scroll>

    <FButton
      v-if="request"
      class="connect-button"
      width="100%"
      size="big"
      fontSize="big"
      text="authorize.disconnect"
      @click="onWCRemoveuth"
    />
  </div>
</template>

<script lang="ts" setup>
import { computed, onBeforeMount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import WalletConnectHeader from './WalletConnectHeader.vue';
import WalletConnectAccess from './WalletConnectAccess.vue';
import { useI18n } from '@/locales/useI18n';
import { useNetworksStore } from '@/stores/networks';
import { disconnectWalletConnectConnection } from '@/extension/messaging/wallet-connect-requests';
import { useExtensionStore } from '@/stores/extension';

const route = useRoute();
const router = useRouter();
const extensionStore = useExtensionStore();
const { t } = useI18n();
const topic = computed(() => (Array.isArray(route.params.topic) ? route.params.topic[0] : route.params.topic) ?? '');

const request = computed(() => {
  const list = extensionStore.wcSessions;

  return list?.find((request) => request.topic === topic.value);
});

const checkAuth = () => {
  if (!request.value) router.back();
};

onBeforeMount(async () => {
  checkAuth();
});

const url = computed(() => request.value?.peer.metadata.url);
const title = computed(() => t('authorize.connectedTo', { url: request.value?.peer.metadata.name ?? '' }).toString());

const networksStore = useNetworksStore();

const onWCRemoveuth = async () => {
  await disconnectWalletConnectConnection(topic.value);
  checkAuth();
};
</script>

<style lang="scss" scoped>
.update-accounts {
  display: flex;
  flex-flow: column;
  justify-content: space-between;
  align-items: center;
  height: 100%;
  min-height: 0;
  overflow-wrap: anywhere;
}

.connect-button {
  margin-top: 16px;
  flex-shrink: 0;
}
</style>
