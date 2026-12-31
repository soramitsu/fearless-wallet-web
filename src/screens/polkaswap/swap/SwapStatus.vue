<template>
  <div class="swap-status" data-testid="swapStatus">
    <span role="status" aria-atomic="true">
      <strong>{{ $t(`swapProgress.${stage ?? 'preparing'}`) }}</strong>
      <template v-if="detail">{{ $t(detail) }}<span aria-hidden="true"> · </span></template>
    </span>
    <!-- Keep the clock outside the live region so only a new stage is announced. -->
    <span role="timer">{{ $t('swapProgress.elapsed', { time: elapsed }) }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useTimestamp } from '@vueuse/core';
import type { SwapProgress } from '@extension-base/background/types/types';

const props = defineProps<{ stage: SwapProgress | null }>();
const detail = computed(() => {
  if (props.stage === 'broadcast') return 'swapProgress.sent';
  if (props.stage === 'inBlock') return 'swapProgress.included';
  if (props.stage === 'retracted') return 'swapProgress.blockChanged';
  return null;
});

const now = useTimestamp({ interval: 1000 });
const started = now.value;
const elapsed = computed(() => {
  const seconds = Math.max(0, Math.floor((now.value - started) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
});
</script>

<style scoped lang="scss">
.swap-status {
  text-align: center;
  color: palette($gray-color, var(--fw-text-2));
  font-size: 0.875rem;
  line-height: 1.25rem;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;

  [role='timer'] {
    white-space: nowrap;
  }

  strong {
    display: block;
    margin-bottom: 10px;
    color: palette($plain-white, var(--fw-text-1));
    font-size: 1rem;
    line-height: 1.5rem;
  }
}
</style>
