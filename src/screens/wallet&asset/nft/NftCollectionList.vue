<template>
  <Scroll>
    <div :class="containerClass">
      <span v-if="isEmpty" data-testid="noNft">{{ $t('nft.noNft') }}</span>

      <PortfolioNftNetworkSection
        v-for="section in filteredSections"
        v-else
        :key="section.key"
        :section="section"
        :search="filterValue"
      />
    </div>

    <NftSettings v-if="showAssetsManagementForm" @handleClose="onClose" />
  </Scroll>
</template>

<script lang="ts" setup>
import { useDocumentVisibility } from '@vueuse/core';
import { computed, onActivated, onDeactivated, onMounted, ref, watch } from 'vue';
import PortfolioNftNetworkSection from '@/screens/wallet&asset/nft/PortfolioNftNetworkSection.vue';
import NftSettings from '@/screens/wallet&asset/nft/NftSettings.vue';
import { fetchNfts } from '@/extension/messaging/nfts';
import { buildNftNetworkSections } from '@/portfolio/nftIdentity';
import { ALL_NETWORKS } from '@/consts/networks';
import { matchesNetworkSelection } from '@/helpers/networkSelection';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';

const emit = defineEmits(['toggleAssetsManagementForm']);
const props = defineProps<{ showAssetsManagementForm: boolean; filterValue: string }>();
const accountsStore = useAccountsStore();
const networksStore = useNetworksStore();

const selectedWallet = computed(() => accountsStore.selectedWallet);
const sections = computed(() =>
  buildNftNetworkSections({
    nfts: accountsStore.nfts,
    networks: networksStore.allNetworks,
    address: selectedWallet.value.ethereumAddress,
  })
);

const filteredSections = computed(() => {
  const selected = accountsStore.selectedNetwork;
  const search = props.filterValue.trim().toLowerCase();
  const values = selected.toLowerCase() === ALL_NETWORKS ? sections.value : sections.value.filter((section) =>
    matchesNetworkSelection(networksStore.getNetwork(section.chainId), selected, selectedWallet.value.address)
  );

  if (!search) return values;

  return values.filter(
    (section) =>
      section.name.toLowerCase().includes(search) ||
      section.collections.some((collection) =>
        `${collection.name ?? ''} ${collection.address}`.toLowerCase().includes(search)
      )
  );
});

const isEmpty = computed(() => filteredSections.value.length === 0);
const containerClass = computed(() => (isEmpty.value ? 'no-nfts' : 'nft-list'));

const browserVisibility = useDocumentVisibility();
const active = ref(false);
onMounted(() => { active.value = true; });
onActivated(() => { active.value = true; });
onDeactivated(() => { active.value = false; });

watch(
  () => active.value && browserVisibility.value === 'visible' && selectedWallet.value.ethereumAddress,
  (address, previous, onCleanup) => {
    if (!address) return;
    const refresh = () => fetchNfts(address).catch(() => {
      // Keep the last published collection available during a background reconnect.
    });
    if (!previous) return refresh();

    const timer = setTimeout(refresh, 2000);
    onCleanup(() => clearTimeout(timer));
  },
  { flush: 'sync' }
);

const onClose = () => emit('toggleAssetsManagementForm', false);
</script>

<style lang="scss" scoped>
.nft-list {
  display: block;
  height: 100%;
}

.no-nfts {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
  color: $grayish-white;
  font-size: 1em;
  font-weight: 400;
}
</style>
