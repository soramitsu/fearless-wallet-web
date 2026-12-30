import { onScopeDispose, ref, watch } from 'vue';
import { setClipboard } from '@/helpers';

export function useNftMetadata(context: () => string) {
  const copyStatus = ref('');
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    copyStatus.value = '';
    revision++;
  };
  watch(context, reset, { flush: 'sync' });
  onScopeDispose(reset);

  const copyMetadata = async (metadata: Record<string, string | undefined>) => {
    reset();
    const request = revision;
    const copied = await setClipboard(JSON.stringify(metadata));
    if (request !== revision) return;
    copyStatus.value = copied ? 'common.copied' : 'ux.retry';
    timer = setTimeout(reset, 3000);
  };
  return { copyMetadata, copyStatus };
}
