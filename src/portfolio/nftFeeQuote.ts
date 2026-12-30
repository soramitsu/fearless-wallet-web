import { reactive, ref, watch, type Ref } from 'vue';
import type { CheckNftResponse, NftTx } from '@extension-base/services/nft-service/types';

const ESTIMATE_TIMEOUT_MS = 45_000;

export function useNftFeeQuote(tx: Readonly<Ref<NftTx | null>>, check: (tx: NftTx) => Promise<CheckNftResponse>) {
  const attempt = ref(0);
  const quote = reactive({
    fee: '',
    pending: false,
    error: undefined as CheckNftResponse['error'],
    retry: () => { attempt.value++; },
  });

  watch([tx, attempt], async ([value], _, onCleanup) => {
    quote.fee = '';
    quote.error = undefined;
    quote.pending = !!value;
    if (!value) return;

    let active = true;
    const timeout = setTimeout(() => {
      active = false;
      quote.error = 'estimationFailed';
      quote.pending = false;
    }, ESTIMATE_TIMEOUT_MS);
    onCleanup(() => {
      active = false;
      clearTimeout(timeout);
    });

    try {
      const result = await check({ ...value });
      if (!active) return;
      const validFee = typeof result.fee === 'string' && /^\d+(?:\.\d+)?$/.test(result.fee) && Number.isFinite(+result.fee);
      if (!result.error && !validFee) throw new Error('Invalid fee quote');
      quote.fee = validFee ? result.fee : '';
      quote.error = result.error;
    } catch {
      if (active) quote.error = 'estimationFailed';
    } finally {
      clearTimeout(timeout);
      if (active) quote.pending = false;
    }
  }, { immediate: true, deep: true, flush: 'sync' });
  return quote;
}
