<template>
  <div class="qr-wrapper">
    <img v-if="qr" :src="qr" :class="qrClasses" alt="" />

    <Icon v-if="qr && showLogo" className="logo-qr" icon="logo-qr" :hover="false" />
    <button v-if="failed" type="button" data-testid="retryQR" @click="createQR">{{ $t('ux.retry') }}</button>
  </div>
</template>

<script lang="ts" setup>
import QRCode from 'qrcode';
import { watch, ref, computed, onBeforeUnmount } from 'vue';

type Props = {
  payload?: string;
  margin?: number;
  width?: number;
  foreground?: string;
  background?: string;
  showLogo?: boolean;
};
const qr = ref('');
const failed = ref(false);
const emit = defineEmits<{ ready: [payload: string, image: string] }>();
const props = withDefaults(defineProps<Props>(), {
  margin: 5,
  width: 300,
  foreground: '#0A0C1B',
  background: '#FFFFFF',
  showLogo: false,
});

const qrClasses = computed(() => {
  return [
    'qr-code',
    {
      'qr-code-margin': props.showLogo,
    },
  ];
});

let request = 0;
const createQR = async () => {
  const current = ++request;
  const payload = props.payload;
  qr.value = '';
  failed.value = false;
  if (!payload) return;

  try {
    const image = await QRCode.toDataURL(payload, {
      margin: props.margin,
      width: props.width,
      maskPattern: 5,
      errorCorrectionLevel: 'M',
      color: {
        dark: props.foreground,
        light: props.background,
      },
    });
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

watch(
  () => [props.payload, props.margin, props.width, props.foreground, props.background],
  createQR,
  { immediate: true }
);
onBeforeUnmount(() => { request++; });
</script>

<style lang="scss" scoped>
.qr-wrapper {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;

  .qr-code {
    max-width: 100%;
    height: auto;
    border-radius: 24px;
  }

  .qr-code-margin {
    border-radius: 24px;
  }

  // The round Yatagarasu badge, small enough for the code's error correction to read straight through it.
  .logo-qr {
    position: absolute;
    width: 44px;
    height: 44px;
  }
}
</style>
