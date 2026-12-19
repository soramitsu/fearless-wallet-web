<template>
  <Teleport to="body">
    <Popup
      v-if="active"
      sizeWidth="medium"
      data-testid="hidNfts"
      :showBorder="true"
      :showCloseButton="!saving"
      :closeByBackground="!saving"
      headerText="nft.hideNfts"
      @handlerClose="close"
    >
      <div class="nft-settings" :aria-busy="loading || saving">
        <span v-if="loading" role="status">{{ $t('portfolioPage.sync.pending') }}</span>
        <template v-else-if="!draft">
          <span role="alert">{{ $t('portfolioPage.sync.failed') }}</span>
          <FButton text="ux.retry" data-testid="retryNftSettings" @click="load" />
        </template>
        <template v-else>
          <div v-for="key in filters" :key="key" class="form-item">
            <span :data-testid="key">{{ $t(labels[key]) }}</span>
            <Switcher
              :data-testid="key + 'Switcher'"
              :ariaLabel="$t(labels[key])"
              :value="draft[key]"
              :disabled="saving"
              @change="setFilter(key, $event)"
            />
          </div>
          <span v-if="saveFailed" role="alert">{{ $t('migration.skipFailed') }}</span>
          <FButton
            data-testid="saveNftSettings"
            :text="saveFailed ? 'ux.retry' : 'common.save'"
            :loading="saving"
            :disabled="!changed || saving"
            @click="save"
          />
        </template>
      </div>
    </Popup>
  </Teleport>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { NftSettings } from '@extension-base/services/nft-service/types';
import { changeNftSettings, getNftSettings } from '@/extension/messaging/nfts';
import { useAccountsStore } from '@/stores/accounts';

const accountsStore = useAccountsStore();
const emit = defineEmits<{ handleClose: [] }>();
const filters = ['spam', 'airdrop'] as const;
const labels = { spam: 'nft.spam', airdrop: 'nft.airdrop' };
const owner = accountsStore.selectedWallet.ethereumAddress;
const active = ref(true);
const loading = ref(true);
const saving = ref(false);
const saveFailed = ref(false);
const original = ref<NftSettings>();
const draft = ref<NftSettings>();
const changed = computed(() => filters.some((key) => draft.value?.[key] !== original.value?.[key]));

function close() {
  if (!active.value) return;
  active.value = false;
  emit('handleClose');
}

watch(() => accountsStore.selectedWallet.ethereumAddress, close, { flush: 'sync' });
onBeforeUnmount(() => { active.value = false; });
onMounted(load);

async function load() {
  if (!owner) return close();
  loading.value = true;
  try {
    const settings = await getNftSettings(owner);
    if (!active.value) return;
    original.value = settings;
    draft.value = { ...settings };
  } catch {
    // An unread choice must never be replaced with a guessed default.
    draft.value = undefined;
  } finally {
    loading.value = false;
  }
}

function setFilter(key: keyof NftSettings, enabled: boolean) {
  if (!draft.value || saving.value) return;
  draft.value[key] = enabled;
  saveFailed.value = false;
}

async function save() {
  if (!active.value || !draft.value || saving.value || !changed.value) return;
  saving.value = true;
  saveFailed.value = false;
  try {
    await changeNftSettings({ address: owner, settings: { ...draft.value } });
    close();
  } catch {
    saveFailed.value = true;
  } finally {
    saving.value = false;
  }
}
</script>

<style lang="scss" scoped>
.nft-settings {
  display: flex;
  flex-flow: column;
  gap: 12px;
  padding: 0 16px 8px;
  color: $default-white;

  .form-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px solid palette($default-background-color, var(--fw-divider));
  }
}
</style>
