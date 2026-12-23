<template>
  <details class="bitcoin-recovery">
    <summary>{{ $t('assets.bitcoinOlderAddresses') }}</summary>
    <p id="bitcoin-recovery-description">{{ $t('assets.bitcoinRecoveryPrivacy') }}</p>
    <label>
      <input
        type="checkbox"
        data-testid="bitcoinRecovery"
        :checked="enabled"
        :disabled="busy || !loaded"
        aria-describedby="bitcoin-recovery-description"
        @change="toggle"
      />
      {{ $t('assets.bitcoinScanWrapped') }}
    </label>
    <p v-if="error" role="alert">{{ $t(error) }}</p>
    <p v-else-if="busy" role="status">{{ $t('assets.bitcoinRecoveryUpdating') }}</p>
  </details>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { fetchBalance } from '@/extension/messaging/balance';
import { WalletEcosystem, type NetworkName } from '@/interfaces';
import { readBitcoinRecovery, setBitcoinRecovery } from '@/util/bitcoinRecovery';

const props = defineProps<{ address: string; account: string; network: NetworkName }>();
const emit = defineEmits<{ changed: [] }>();
const busy = ref(false);
const enabled = ref(false);
const loaded = ref(false);
const error = ref('');
let disposed = false;

onBeforeUnmount(() => { disposed = true; });

onMounted(async () => {
  try {
    enabled.value = await readBitcoinRecovery(props.address);
    loaded.value = true;
  } catch {
    error.value = 'assets.bitcoinRecoveryError';
  }
});

async function toggle(event: Event) {
  const input = event.target as HTMLInputElement;
  const next = input.checked;
  input.checked = enabled.value;
  if (busy.value || !loaded.value || disposed) return;
  busy.value = true;
  error.value = '';
  try {
    await setBitcoinRecovery(props.address, next);
    enabled.value = next;
    if (disposed) return;
    try {
      const results = await fetchBalance({
        address: props.account, networks: [props.network], walletEcosystem: WalletEcosystem.Bitcoin, bitcoinRecoveryScan: true,
      });
      if (!results.length || (next && !results.some((row) => row.bitcoinRecoveryIncluded))) {
        error.value = 'assets.bitcoinRecoveryRefreshError';
      }
    } catch {
      error.value = 'assets.bitcoinRecoveryRefreshError';
    }
    if (!disposed) emit('changed');
  } catch {
    error.value = 'assets.bitcoinRecoveryError';
  } finally {
    busy.value = false;
  }
}
</script>

<style lang="scss" scoped>
.bitcoin-recovery {
  padding: 8px $default-padding;
  font-size: 13px;
  line-height: 1.45;

  summary, label, input {
    cursor: pointer;
  }

  label {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  p {
    margin: 8px 0;
  }
}
</style>
