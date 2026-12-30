<template>
  <div class="qr-wrapper">
    <img v-if="qr" class="qr-code" :src="qr" :width="width" :height="width" alt="" />
    <button v-if="failed" type="button" data-testid="retryQR" @click="createQR">{{ $t('ux.retry') }}</button>
  </div>
</template>

<script lang="ts" setup>
import { watch, ref, onBeforeUnmount } from 'vue';
import { drawQRCode } from '@/util/qrCode';

type Props = {
  payload?: string;
  width?: number;
  showLogo?: boolean;
};
const qr = ref('');
const failed = ref(false);
const emit = defineEmits<{ ready: [payload: string, image: string] }>();
const props = withDefaults(defineProps<Props>(), {
  width: 300,
  showLogo: false,
});

let request = 0;
const createQR = async () => {
  const current = ++request;
  const payload = props.payload;
  qr.value = '';
  failed.value = false;
  if (!payload) return;

  try {
    const image = await drawQRCode(payload, { width: props.width, showLogo: props.showLogo });
    if (current !== request) return;
    if (!image.startsWith('data:image/png;base64,')) {
      failed.value = true;
      return;
    }
    qr.value = image;
    emit('ready', payload, image);
  } catch {
    if (current === request) failed.value = true;
  }
};

watch(() => [props.payload, props.width, props.showLogo], createQR, { immediate: true });
onBeforeUnmount(() => { request++; });
</script>

<style lang="scss" scoped>
.qr-wrapper {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;

  // The picture has its own quiet zone; a larger radius would cut into it.
  .qr-code {
    max-width: 100%;
    height: auto;
    border-radius: 16px;
  }
}
</style>
