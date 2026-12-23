<template>
  <div class="key-choice">
    <button
      class="key-trigger" type="button" aria-haspopup="dialog" data-testid="nexusKeyChoice"
      :disabled="disabled" @click="open"
    >
      <Icon icon="key" width="20px" height="20px" :hover="false" />
      <span class="key-label">
        <strong>{{ $t('nexusKey.title') }}</strong>
        <span>{{ $t('nexusKey.networks') }}</span>
      </span>
      <strong class="key-name">{{ selected.name }}</strong>
      <Icon icon="chevron-right" width="16px" height="16px" :hover="false" />
    </button>
    <p v-if="selected.postQuantum" class="warning" role="status">{{ $t('nexusKey.warning') }}</p>
    <p v-if="restoring || modelValue !== 'ed25519'" class="hint">
      {{ restoring ? $t('nexusKey.restore') : $t('nexusKey.backup', { algorithm: selected.name }) }}
    </p>

    <dialog ref="dialog" aria-labelledby="nexus-title" aria-describedby="nexus-scope" data-testid="nexusKeyDialog">
      <header>
        <h2 id="nexus-title">{{ $t('nexusKey.title') }}</h2>
        <button type="button" class="close" :aria-label="$t('common.close')" @click="dialog?.close()">
          <Icon icon="close" width="20px" height="20px" :hover="false" />
        </button>
      </header>
      <div ref="body" class="body">
        <p id="nexus-scope">{{ $t('nexusKey.scope') }}</p>
        <fieldset>
          <legend>{{ $t('nexusKey.compare') }}</legend>
          <label v-for="(key, algorithm) in nexusKeys" :key="algorithm" class="option" :class="{ active: draft === algorithm }">
            <input v-model="draft" type="radio" name="nexus-algorithm" :value="algorithm" @change="selectOption" />
            <span>
              <span class="name">
                <strong>{{ key.name }}</strong>
                <small v-if="key.postQuantum" class="local">{{ $t('nexusKey.local') }}</small>
                <small>{{ $t('nexusKey.signature', { size: key.signatureBytes }) }}</small>
              </span>
              <span>{{ $t('nexusKey.' + algorithm) }}</span>
            </span>
          </label>
        </fieldset>
        <p class="recovery">{{ $t(restoring ? 'nexusKey.restore' : 'nexusKey.recovery') }}</p>
      </div>
      <footer>
        <template v-if="pending.postQuantum">
          <p role="status" class="warning">{{ $t('nexusKey.warning') }}</p>
          <label class="confirm">
            <input v-model="confirmed" type="checkbox" data-testid="confirmNexusRisk" />
            {{ $t('nexusKey.confirm') }}
          </label>
        </template>
        <button type="button" class="apply" :disabled="!canApply" data-testid="applyNexusKey" @click="apply">
          {{ $t('nexusKey.use', { algorithm: pending.name }) }}
        </button>
      </footer>
    </dialog>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onDeactivated, ref } from 'vue';
import type { IrohaKeyAlgorithm } from '@/util/iroha';
import { nexusKeys } from '@/util/nexusKey';

const props = defineProps<{ modelValue: IrohaKeyAlgorithm; restoring?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [algorithm: IrohaKeyAlgorithm] }>();
const dialog = ref<HTMLDialogElement>();
const body = ref<HTMLElement>();
const draft = ref<IrohaKeyAlgorithm>(props.modelValue);
const confirmed = ref(false);
const selected = computed(() => nexusKeys[props.modelValue]);
const pending = computed(() => nexusKeys[draft.value]);
const canApply = computed(() => !props.disabled && (!pending.value.postQuantum || confirmed.value));

function open() {
  draft.value = props.modelValue;
  confirmed.value = false;
  if (body.value) body.value.scrollTop = 0;
  dialog.value?.showModal();
  if (draft.value !== 'ed25519') void revealSelection();
}

// The risk confirmation can reduce the remaining height of a browser popup.
// Scroll the full explanation into view after the footer has been laid out.
async function revealSelection() {
  await nextTick();
  const option = body.value?.querySelector<HTMLElement>('.option.active');
  option?.scrollIntoView?.({ block: 'nearest' });
}

function selectOption() {
  confirmed.value = false;
  void revealSelection();
}

function apply() {
  if (!canApply.value) return;
  emit('update:modelValue', draft.value);
  dialog.value?.close();
}

onDeactivated(() => dialog.value?.close());
</script>

<style lang="scss" scoped>
.key-choice {
  margin-top: 24px;
  color: $grayish-white;
  font-size: 0.875rem;
  line-height: 1.45;
  text-align: left;
  strong, h2 { color: $plain-white; }
  button { border: 0; color: inherit; font: inherit; background: none; cursor: pointer; }
  button:disabled { cursor: default; opacity: .6; }
  button:focus-visible, input:focus-visible { outline: 2px solid $fw-focus-ring; outline-offset: 2px; }
  p, h2 { margin: 0; }
  .hint, .warning { margin-top: 10px; }
  .warning, .local { color: $simple-orange-color; }
}
.key-choice .key-trigger {
  display: flex;
  align-items: center;
  text-align: left;
  gap: 10px;
  width: 100%;
  padding: 14px 0;
  border-block: $default-border;
  .key-label { display: grid; gap: 2px; flex: 1; }
  .key-name { color: $pink-lavender-color; white-space: nowrap; }
  &:hover { background: $secondary-background-color; }
}
dialog {
  width: min(482px, calc(100vw - 24px));
  max-width: none;
  max-height: calc(100dvh - 24px);
  margin: auto;
  padding: 0;
  box-sizing: border-box;
  background: $fw-panel-surface;
  color: inherit;
  border: 1px solid $fw-strong-edge;
  border-radius: 20px;
  &::backdrop { background: var(--fw-scrim); }
  &[open] { display: flex; flex-direction: column; }
  header, footer { padding: 12px 20px; flex: none; }
  header { display: flex; align-items: center; justify-content: space-between; padding-bottom: 0; }
  h2 { font-size: 1.2rem; line-height: 1.25; font-weight: 650; }
  .close { width: 44px; height: 44px; margin-right: -10px; flex-shrink: 0; }
  .body { min-height: 120px; overflow-y: auto; padding: 4px 20px 12px; overscroll-behavior: contain; }
  fieldset { min-width: 0; margin: 16px 0 10px; padding: 0; border: 0; }
  legend { padding: 0 0 8px; color: $plain-white; font-weight: 600; }
  label { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
  input { flex: 0 0 18px; height: 18px; margin: 2px 0; accent-color: $fw-primary-fill; cursor: pointer; }
  .option {
    scroll-margin-block: 10px;
    border: 1px solid transparent;
    border-radius: 12px;
    padding: 10px;
    margin: 0 -10px;
    &:hover { background: $secondary-background-color; }
    &.active { background: $fw-row-selection; border-color: palette($pink-color, var(--fw-select-edge)); }
  }
  .name { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; margin-bottom: 2px; }
  strong { font-size: 1rem; }
  small { font-size: .75rem; font-variant-numeric: tabular-nums; }
  small:last-child { margin-left: auto; }
  .recovery { padding-top: 12px; border-top: $default-border; }
  footer { border-top: $default-border; padding-bottom: 16px; }
  footer .warning { margin: 0; }
  .confirm { margin: 10px 0 14px; color: $plain-white; }
  .apply { width: 100%; min-height: 48px; color: palette(white, var(--fw-on-accent)); background: $fw-primary-fill; font-weight: 600; border-radius: 12px; }
  @media (max-height: 500px) {
    &[open] { display: block; }
    .body { overflow-y: visible; }
  }
  @media (prefers-reduced-motion: no-preference) {
    &[open] { animation: enter 150ms ease-out; }
    .option { transition: background-color 120ms, border-color 120ms; }
  }
}
@keyframes enter { from { opacity: 0; transform: translateY(6px); } }
</style>
