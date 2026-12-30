<template>
  <AboveForm :fullScreen="true" :header="header" @closeHandler="onClose">
    <InfiniteScroll :key="availableKey" class="nft-list" :canLoadMore="canLoadMore" @onScroll="onScroll">
      <div class="nft-group" data-testid="nftGroupOwned">
        <NftItem
          v-for="nft in ownedNfts"
          data-testid="nftOwned"
          :collectionName="name"
          :chainId="chainId"
          class="ownedNfts"
          :key="nft.id"
          :nft="nft"
          @share="onShare"
        />
      </div>

      <template v-if="isAvailableNfts">
        <span>{{ additionalNftsHeader }}</span>

        <div class="nft-group" data-testid="nftGroupAvailable">
          <NftItem
            v-for="nft in nftCollectionFromStore"
            data-testid="nftAvailable"
            :collectionName="name"
            :chainId="chainId"
            :key="nft.id"
            :nft="nft"
            @share="onShare"
          />
        </div>
        <span v-if="copyStatus" class="copy-status" role="status">{{ $t(copyStatus) }}</span>
      </template>

      <FButton v-if="loadFailed" text="ux.retry" data-testid="retryNftPage" @click="retryPage" />
    </InfiniteScroll>
  </AboveForm>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { NftCollection, FearlessNft } from '@extension-base/services/nft-service/types';
import { useI18n } from '@/locales/useI18n';
import { fetchAvailableNftsForContract } from '@/extension/messaging/nfts';
import NftItem from '@/screens/wallet&asset/nft/NftItem.vue';
import { useNftMetadata } from '@/portfolio/useNftMetadata';
import { buildAvailableNftKey, findNftCollection } from '@/portfolio/nftIdentity';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';

const route = useRoute();
const router = useRouter();
const accountsStore = useAccountsStore();
const networksStore = useNetworksStore();

const { t } = useI18n();

const selectedWallet = computed(() => accountsStore.selectedWallet);

const routeParam = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] ?? '' : value ?? '');

const contract = computed(() => routeParam(route.params.contract));
const chainId = computed(() => routeParam(route.params.chainId));
const owner = computed(() => selectedWallet.value.ethereumAddress ?? '');
const availableKey = computed(() => buildAvailableNftKey(chainId.value, contract.value, owner.value));
const { copyStatus, copyMetadata } = useNftMetadata(() => availableKey.value);

const collection = computed<NftCollection | undefined>(() =>
  findNftCollection(accountsStore.nfts, networksStore.allNetworks, chainId.value, contract.value, owner.value)
);
const name = computed(() => collection.value?.name);
const ownedNfts = computed(() => collection.value?.ownedNfts ?? []);

const header = computed(() => (collection.value ? `${collection.value.name ?? contract.value} · ${collection.value.network}` : ''));
const additionalNftsHeader = computed(() => t('nft.availableNfts', { name: collection.value?.name }));
const network = computed<string>(() => collection.value?.network ?? '');

const ownedIds = computed(() => new Set(ownedNfts.value.map(({ id }) => id)));
const page = computed(() => {
  const cached = accountsStore.availableNfts[availableKey.value];
  // The provider client omitted owned tokens. After a transfer they may be missing even from a complete page.
  return cached?.excludedIds?.some((id) => !ownedIds.value.has(id)) ? undefined : cached;
});
const nftCollectionFromStore = computed(() =>
  page.value?.collection.filter(({ id }) => !ownedIds.value.has(id)) ?? []
);
const isAvailableNfts = computed(() => nftCollectionFromStore.value.length);
const loading = ref(false);
const loadFailed = ref(false);
const canLoadMore = computed(() => Boolean(
  network.value && !loading.value && !loadFailed.value && (!page.value || page.value.pageKey)
));
let revision = 0;
const loadedCursors = new Set<string>();

watch([availableKey, ownedIds], ([key, owned], [previousKey, previousOwned]) => {
  if (key === previousKey && [...previousOwned].every((id) => owned.has(id))) return;
  revision++;
  loadedCursors.clear();
  loading.value = false;
  loadFailed.value = false;
}, { flush: 'sync' });
onBeforeUnmount(() => { revision++; });

const onClose = () => router.back();

function onShare(nft: FearlessNft) {
  const dataToShare = {
    'My public address to recieve:': selectedWallet.value.ethereumAddress,
    collection: contract.value,
    owned: nft.ownedBy,
    creator: nft.creator,
    network: nft.network,
    'token Id': nft.id,
    type: nft.type,
  };

  return copyMetadata(dataToShare);
}

const onScroll = async () => {
  if (!canLoadMore.value) return;
  const request = ++revision;
  const previous = page.value;
  loading.value = true;

  try {
    const next = await fetchAvailableNftsForContract({
      contract: contract.value,
      network: network.value,
      address: selectedWallet.value.ethereumAddress,
      pageKey: previous?.pageKey,
    });
    if (request !== revision) return;

    if (previous?.pageKey) loadedCursors.add(previous.pageKey);
    const tokens = new Map(previous?.collection.map((nft) => [nft.id, nft]));
    next.nfts.forEach((nft) => tokens.set(nft.id, nft));
    accountsStore.setAvailableNfts({
      [availableKey.value]: {
        collection: [...tokens.values()],
        excludedIds: [...ownedIds.value],
        pageKey: next.pageKey && loadedCursors.has(next.pageKey) ? undefined : next.pageKey,
      },
    });
  } catch {
    if (request === revision) loadFailed.value = true;
  } finally {
    if (request === revision) loading.value = false;
  }
};

const retryPage = () => {
  loadFailed.value = false;
  return onScroll();
};
</script>

<style lang="scss" scoped>
.nft-list {
  display: flex;
  gap: 15px;
  flex-flow: column;
  align-items: self-start;

  .nft-group {
    display: flex;
    flex-flow: row wrap;
    gap: 15px;
  }
}

.copy-status {
  position: sticky;
  bottom: 8px;
  align-self: center;
  padding: 8px 16px;
  background-color: $secondary-background-color;
}

.ownedNfts {
  margin-right: auto;
}
</style>
