<template>
  <div class="hashi-root" data-testid="hashiBridge">
    <header class="workspace-header">
      <div>
        <h1>{{ t('hashiBridge.title') }}</h1>
        <p>{{ t('hashiBridge.subtitle') }}</p>
      </div>
    </header>

    <ContentForm fillHeight>
      <Scroll>
        <div class="bridge">
          <div class="direction" role="tablist">
            <button
              v-for="option in directions"
              :key="option.value"
              type="button"
              role="tab"
              :aria-selected="direction === option.value"
              :class="{ active: direction === option.value }"
              :data-testid="`hashiDirection-${option.value}`"
              @click="selectDirection(option.value)"
            >
              {{ t(option.label) }}
            </button>
          </div>

          <section v-if="blockingError" class="state" role="status" data-testid="hashiUnavailable">
            <Icon icon="info" className="state-icon" :hover="false" />
            <span>{{ errorText(blockingError) }}</span>
          </section>

          <template v-else>
            <div class="accounts">
              <div>
                <span>{{ t('hashiBridge.from') }}</span>
                <strong>{{ originNetwork }}</strong>
                <small>{{ short(originAddress) }}</small>
              </div>
              <div>
                <span>{{ t('hashiBridge.to') }}</span>
                <strong>{{ destinationNetwork }}</strong>
                <small>{{ short(destinationAddress) }}</small>
              </div>
            </div>

            <label>
              <span>{{ t('hashiBridge.asset') }}</span>
              <select v-model="assetId" :disabled="!assets.length" data-testid="hashiAsset">
                <option value="">{{ loadingAssets ? t('hashiBridge.loadingAssets') : t('hashiBridge.selectAsset') }}</option>
                <option v-for="asset in assets" :key="asset.assetId" :value="asset.assetId">
                  {{ asset.symbol }} · {{ display(asset.balance, asset.balancePrecision) }}
                </option>
              </select>
              <small v-if="!loadingAssets && !assets.length" class="hint">
                {{ t('hashiBridge.noAssets', { network: originNetwork }) }}
              </small>
            </label>

            <label v-if="selectedAsset">
              <span>{{ t('hashiBridge.amount') }}</span>
              <div class="amount">
                <input
                  v-model="amount"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0"
                  data-testid="hashiAmount"
                  @input="scheduleQuote"
                />
                <button type="button" class="max" data-testid="hashiMax" @click="useMax">{{ t('hashiBridge.max') }}</button>
              </div>
              <small class="hint">
                {{ t('hashiBridge.balance', { amount: display(selectedAsset.balance, selectedAsset.balancePrecision), symbol: selectedAsset.symbol }) }}
              </small>
            </label>

            <div v-if="quote && quote.asset" class="summary" data-testid="hashiQuote">
              <dl class="facts">
                <div>
                  <dt>{{ t('hashiBridge.receive') }}</dt>
                  <dd>{{ receiveLabel }}</dd>
                </div>
                <div v-if="quote.soraFee">
                  <dt>{{ t('hashiBridge.soraFee') }}</dt>
                  <dd>{{ display(quote.soraFee, 18) }} XOR</dd>
                </div>
                <div v-if="quote.ethereumFee">
                  <dt>{{ t('hashiBridge.ethereumFee') }}</dt>
                  <dd>{{ display(quote.ethereumFee, 18) }} ETH</dd>
                </div>
                <div v-if="quote.approvals">
                  <dt>{{ t('hashiBridge.approvals') }}</dt>
                  <dd>{{ quote.approvals }}</dd>
                </div>
                <div>
                  <dt>{{ t('hashiBridge.time') }}</dt>
                  <dd>{{ direction === 'sora-to-ethereum' ? t('hashiBridge.timeOutgoing') : t('hashiBridge.timeIncoming') }}</dd>
                </div>
              </dl>
              <small>{{ direction === 'sora-to-ethereum' ? t('hashiBridge.stepsOutgoing') : t('hashiBridge.stepsIncoming') }}</small>
            </div>

            <span v-for="code in quoteErrors" :key="code" class="error" data-testid="hashiError">{{ errorText(code) }}</span>

            <section v-if="confirming && quote" class="confirm" data-testid="hashiConfirm">
              <strong>{{ t('hashiBridge.confirmTitle') }}</strong>
              <span>{{ amount }} {{ quote.asset?.symbol }} · {{ originNetwork }} → {{ destinationNetwork }}</span>
              <div class="confirm-actions">
                <FButton type="secondary" text="hashiBridge.cancel" :disabled="sending" @click="confirming = false" />
                <FButton
                  :text="sending ? 'hashiBridge.sending' : 'hashiBridge.confirm'"
                  :disabled="sending"
                  data-testid="hashiConfirmButton"
                  @click="send"
                />
              </div>
            </section>

            <FButton
              v-else
              size="big"
              width="100%"
              text="hashiBridge.review"
              :disabled="!canReview"
              data-testid="hashiReview"
              @click="confirming = true"
            />

            <span v-if="sentMessage" class="notice" role="status">{{ sentMessage }}</span>
            <span v-for="code in sendErrors" :key="code" class="error" data-testid="hashiSendError">{{ errorText(code) }}</span>
            <FButton
              v-if="accountAccessAddress"
              type="secondary"
              text="hashiBridge.unlock"
              data-testid="hashiUnlock"
              @click="unlock"
            />
          </template>

          <section class="transfers" data-testid="hashiTransfers">
            <div class="transfers__heading">
              <h2>{{ t('hashiBridge.transfers') }}</h2>
              <button type="button" class="link" :disabled="refreshing" @click="loadTransfers(true)">{{ t('hashiBridge.refresh') }}</button>
            </div>
            <p v-if="!transfers.length" class="hint">{{ t('hashiBridge.noTransfers') }}</p>

            <article v-for="record in transfers" :key="record.id" class="transfer" :data-testid="`hashiTransfer-${record.status}`">
              <div class="transfer__heading">
                <strong>{{ display(record.direction === 'sora-to-ethereum' ? record.soraAmount : record.ethereumAmount, record.direction === 'sora-to-ethereum' ? record.soraPrecision : record.ethereumPrecision) }} {{ record.symbol }}</strong>
                <em :class="`status status--${record.status}`">{{ t(`hashiBridge.status.${record.status}`) }}</em>
              </div>
              <small>
                {{ record.direction === 'sora-to-ethereum' ? t('hashiBridge.soraToEthereum') : t('hashiBridge.ethereumToSora') }} ·
                {{ new Date(record.createdAt).toLocaleString() }}
              </small>
              <small v-if="record.error" class="error">{{ errorText(record.error) }}</small>
              <div class="links">
                <a v-if="record.soraTxHash" :href="soraExplorer(record.soraTxHash)" target="_blank" rel="noopener noreferrer">
                  {{ t('hashiBridge.soraTransaction') }}
                </a>
                <a v-if="record.ethTxHash" :href="ethereumExplorer(record.ethTxHash)" target="_blank" rel="noopener noreferrer">
                  {{ t('hashiBridge.ethereumTransaction') }}
                </a>
              </div>

              <template v-if="record.status === 'ready-to-claim' || record.status === 'ready-to-deposit'">
                <FButton
                  v-if="continuing?.id !== record.id"
                  type="secondary"
                  width="100%"
                  :text="record.status === 'ready-to-claim' ? 'hashiBridge.claim' : 'hashiBridge.continueDeposit'"
                  :data-testid="`hashiContinue-${record.id}`"
                  @click="prepareContinue(record)"
                />
                <template v-else>
                  <span v-for="code in continuing.errors" :key="code" class="error">{{ errorText(code) }}</span>
                  <FButton
                    v-if="continuing.fee"
                    width="100%"
                    :text="{
                      text: record.status === 'ready-to-claim' ? 'hashiBridge.confirmClaim' : 'hashiBridge.confirmDeposit',
                      localeProps: { fee: display(continuing.fee, 18) },
                    }"
                    :disabled="continuing.busy || continuing.errors.length > 0"
                    :data-testid="`hashiContinueConfirm-${record.id}`"
                    @click="confirmContinue(record)"
                  />
                </template>
              </template>
            </article>
          </section>
        </div>
      </Scroll>
    </ContentForm>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type {
  HashiAssetOption,
  HashiDirection,
  HashiErrorCode,
  HashiTransferRecord,
  ResponseHashiQuote,
} from '@/hashi/types';
import {
  continueHashiTransfer,
  getHashiAssets,
  getHashiTransfers,
  quoteHashiContinue,
  quoteHashiTransfer,
  sendHashiTransfer,
} from '@/extension/messaging';
import { HASHI_ETHEREUM_EXPLORER_TX, HASHI_SORA_EXPLORER_EXTRINSIC } from '@/hashi/constants';
import { formatUnits, inputPrecision } from '@/hashi/protocol';
import { Components } from '@/router/routes';
import { useAccountsStore } from '@/stores/accounts';
import { useI18n } from '@/locales/useI18n';

const props = defineProps<{ requestedDirection?: string }>();

const { t } = useI18n();
const router = useRouter();
const accountsStore = useAccountsStore();

const directions = [
  { value: 'sora-to-ethereum' as const, label: 'hashiBridge.soraToEthereum' },
  { value: 'ethereum-to-sora' as const, label: 'hashiBridge.ethereumToSora' },
];

const direction = ref<HashiDirection>(props.requestedDirection === 'ethereum-to-sora' ? 'ethereum-to-sora' : 'sora-to-ethereum');
const assets = ref<HashiAssetOption[]>([]);
const loadingAssets = ref(false);
const assetErrors = ref<HashiErrorCode[]>([]);
const soraAddress = ref('');
const ethereumAddress = ref('');
const assetId = ref('');
const amount = ref('');
const quote = ref<ResponseHashiQuote | null>(null);
const confirming = ref(false);
const sending = ref(false);
const sendErrors = ref<string[]>([]);
const sentMessage = ref('');
const accountAccessAddress = ref('');
const transfers = ref<HashiTransferRecord[]>([]);
const refreshing = ref(false);
const continuing = ref<{ id: string; fee?: string; errors: string[]; busy: boolean } | null>(null);

const selectedAsset = computed(() => assets.value.find((asset) => asset.assetId === assetId.value));
const originNetwork = computed(() => (direction.value === 'sora-to-ethereum' ? 'SORA' : 'Ethereum'));
const destinationNetwork = computed(() => (direction.value === 'sora-to-ethereum' ? 'Ethereum' : 'SORA'));
const originAddress = computed(() => (direction.value === 'sora-to-ethereum' ? soraAddress.value : ethereumAddress.value));
const destinationAddress = computed(() => (direction.value === 'sora-to-ethereum' ? ethereumAddress.value : soraAddress.value));
const blockingError = computed(() => assetErrors.value[0] ?? '');
const quoteErrors = computed(() => (amount.value.trim() && quote.value ? quote.value.errors : []));
const canReview = computed(() => Boolean(quote.value?.ok && selectedAsset.value && !sending.value));
const receiveLabel = computed(() => {
  const value = quote.value;

  if (!value?.asset) return '';

  return direction.value === 'sora-to-ethereum'
    ? `${display(value.ethereumAmount ?? '0', value.asset.ethereumPrecision)} ${value.asset.symbol}`
    : `${display(value.soraAmount ?? '0', value.asset.soraPrecision)} ${value.asset.symbol}`;
});

/** A balance or fee for reading: at most eight decimals, rounded down, never in exponent notation. */
function display(value: string, decimals: number): string {
  const text = formatUnits(value, decimals);
  const [whole, fraction] = text.split('.');

  return fraction ? `${whole}.${fraction.slice(0, 8)}`.replace(/\.?0+$/, '') || '0' : whole;
}

const short = (address: string): string => (address.length > 18 ? `${address.slice(0, 8)}…${address.slice(-6)}` : address);
const soraExplorer = (hash: string): string => `${HASHI_SORA_EXPLORER_EXTRINSIC}${hash}`;
const ethereumExplorer = (hash: string): string => `${HASHI_ETHEREUM_EXPLORER_TX}${hash}`;

function errorText(code: string): string {
  const key = `hashiBridge.errors.${code}`;
  const text = t(key);

  return text === key ? code : text;
}

let assetsRequest = 0;

async function loadAssets(): Promise<void> {
  const request = ++assetsRequest;

  loadingAssets.value = true;
  try {
    const result = await getHashiAssets(direction.value);

    if (request !== assetsRequest) return;
    assets.value = result.assets;
    assetErrors.value = result.errors ?? [];
    soraAddress.value = result.soraAddress || soraAddress.value;
    ethereumAddress.value = result.ethereumAddress || ethereumAddress.value;
    if (!assets.value.some((asset) => asset.assetId === assetId.value)) assetId.value = '';
  } catch {
    if (request === assetsRequest) assetErrors.value = ['hashi_sora_unavailable'];
  } finally {
    if (request === assetsRequest) loadingAssets.value = false;
  }
}

let quoteTimer: ReturnType<typeof setTimeout> | undefined;
let quoteRequest = 0;

function scheduleQuote(): void {
  confirming.value = false;
  sentMessage.value = '';
  clearTimeout(quoteTimer);
  quoteTimer = setTimeout(() => void loadQuote(), 400);
}

async function loadQuote(): Promise<void> {
  const request = ++quoteRequest;

  if (!selectedAsset.value || !amount.value.trim()) {
    quote.value = null;
    return;
  }

  try {
    const result = await quoteHashiTransfer({ direction: direction.value, assetId: assetId.value, amount: amount.value });

    if (request === quoteRequest) quote.value = result;
  } catch {
    if (request === quoteRequest) quote.value = null;
  }
}

function useMax(): void {
  const asset = selectedAsset.value;

  if (!asset) return;

  const digits = inputPrecision(asset, direction.value);
  const balance = BigInt(asset.balance);
  // Digits Ethereum cannot hold are left on SORA.
  const step = 10n ** BigInt(Math.max(0, asset.balancePrecision - digits));

  amount.value = formatUnits(balance - (balance % step), asset.balancePrecision);
  scheduleQuote();
}

function selectDirection(value: HashiDirection): void {
  if (direction.value === value) return;
  direction.value = value;
}

async function send(): Promise<void> {
  if (!quote.value?.ok || sending.value) return;

  sending.value = true;
  sendErrors.value = [];
  accountAccessAddress.value = '';
  try {
    const result = await sendHashiTransfer({
      direction: direction.value,
      assetId: assetId.value,
      amount: amount.value,
      approvedSoraFee: quote.value.soraFee,
      approvedEthereumFee: quote.value.ethereumFee ?? '0',
    });

    sendErrors.value = result.errors;
    if (result.accountAccess) accountAccessAddress.value = direction.value === 'sora-to-ethereum' ? soraAddress.value : ethereumAddress.value;
    if (result.ok) {
      sentMessage.value = t('hashiBridge.sent');
      amount.value = '';
      quote.value = null;
      confirming.value = false;
      void loadAssets();
    }
    if (result.record) await loadTransfers(false);
  } catch (error) {
    sendErrors.value = [error instanceof Error ? error.message : String(error)];
  } finally {
    sending.value = false;
    if (sendErrors.value.length) confirming.value = false;
  }
}

async function loadTransfers(refresh: boolean): Promise<void> {
  if (refreshing.value) return;

  refreshing.value = true;
  try {
    transfers.value = (await getHashiTransfers(refresh)).records;
  } catch {
    // The list stays as it was; the next refresh tries again.
  } finally {
    refreshing.value = false;
  }
}

async function prepareContinue(record: HashiTransferRecord): Promise<void> {
  continuing.value = { id: record.id, errors: [], busy: true };
  try {
    const result = await quoteHashiContinue(record.id);

    if (continuing.value?.id === record.id) continuing.value = { id: record.id, fee: result.ethereumFee, errors: result.errors, busy: false };
  } catch {
    if (continuing.value?.id === record.id) continuing.value = { id: record.id, errors: ['hashi_ethereum_unavailable'], busy: false };
  }
}

async function confirmContinue(record: HashiTransferRecord): Promise<void> {
  const current = continuing.value;

  if (!current?.fee || current.id !== record.id) return;

  continuing.value = { ...current, busy: true };
  accountAccessAddress.value = '';
  try {
    const result = await continueHashiTransfer({ id: record.id, approvedEthereumFee: current.fee });

    if (result.accountAccess) accountAccessAddress.value = ethereumAddress.value;
    continuing.value = result.ok ? null : { id: record.id, fee: current.fee, errors: result.errors, busy: false };
    await loadTransfers(false);
  } catch (error) {
    continuing.value = { id: record.id, fee: current.fee, errors: [error instanceof Error ? error.message : String(error)], busy: false };
  }
}

function unlock(): void {
  router.push({ name: Components.AccountAccessRecovery, query: { address: accountAccessAddress.value } });
}

watch(direction, () => {
  assetId.value = '';
  amount.value = '';
  quote.value = null;
  confirming.value = false;
  sendErrors.value = [];
  void loadAssets();
});

watch(assetId, () => {
  amount.value = '';
  quote.value = null;
  confirming.value = false;
});

watch(
  () => accountsStore.selectedWallet.address,
  () => {
    assetId.value = '';
    amount.value = '';
    quote.value = null;
    continuing.value = null;
    void loadAssets();
    void loadTransfers(true);
  }
);

let refreshTimer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  void loadAssets();
  void loadTransfers(true);
  // Open transfers move on without the user: the bridge signs, Ethereum mines, SORA credits.
  refreshTimer = setInterval(() => {
    if (transfers.value.some(({ status }) => status !== 'complete' && status !== 'failed')) void loadTransfers(true);
  }, 20_000);
});

onBeforeUnmount(() => {
  clearTimeout(quoteTimer);
  clearInterval(refreshTimer);
});
</script>

<style lang="scss" scoped>
.hashi-root {
  display: flex;
  flex-direction: column;
}

.workspace-header {
  min-height: 56px;
  margin-bottom: 8px;
  text-align: left;

  h1 {
    margin: 0;
    font-size: 1.35rem;
  }

  p {
    margin: 4px 0 0;
    color: $gray-color;
    font-size: 0.72rem;
  }
}

.bridge {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px 16px 16px;
  text-align: left;
}

.direction {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 4px;
  border: $default-border;
  border-radius: 12px;

  button {
    min-height: 38px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: $gray-color;
    font: inherit;
    font-weight: 700;
    cursor: pointer;

    &.active {
      background: $default-background-color;
      color: $plain-white;
    }
  }
}

.accounts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;

  div {
    display: grid;
    gap: 4px;
    padding: 10px 12px;
    border-left: 2px solid $gray-color;
  }

  span,
  small {
    color: $gray-color;
    font-size: 0.7rem;
  }
}

label {
  display: flex;
  flex-direction: column;
  gap: 7px;

  > span {
    color: $gray-color;
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
  }
}

select,
input {
  width: 100%;
  min-height: 46px;
  padding: 0 12px;
  border: $default-border;
  border-radius: 10px;
  background: $default-background-color;
  color: $plain-white;
  font: inherit;
}

.amount {
  display: flex;
  gap: 8px;

  .max {
    flex: 0 0 auto;
    padding: 0 14px;
    border: $default-border;
    border-radius: 10px;
    background: transparent;
    color: $plain-white;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
}

.hint {
  color: $gray-color;
  font-size: 0.68rem;
  line-height: 1.4;
}

.summary,
.state,
.confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 0;
  border-top: $default-border;
  border-bottom: $default-border;

  small,
  span {
    color: $gray-color;
    line-height: 1.4;
  }
}

.confirm {
  border-bottom: 0;
}

.state {
  padding: 14px 16px;
  border: $default-border;
  border-left: 2px solid $orange-color;
  border-radius: 10px;
}

.confirm-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.facts {
  display: grid;
  gap: 8px;
  margin: 0;

  div {
    display: flex;
    justify-content: space-between;
    gap: 16px;
  }

  dt {
    color: $gray-color;
  }

  dd {
    margin: 0;
    text-align: right;
  }
}

.error {
  color: $pink-lavender-color;
  font-weight: 700;
  line-height: 1.4;
}

.notice {
  color: $success-color;
  line-height: 1.4;
}

.transfers {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 6px;
  padding-top: 18px;
  border-top: $default-border;

  h2 {
    margin: 0;
    color: $gray-color;
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
}

.transfers__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.link {
  border: 0;
  background: transparent;
  color: $plain-white;
  font: inherit;
  font-size: 0.72rem;
  text-decoration: underline;
  cursor: pointer;
}

.transfer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 0;
  border-top: $default-border;

  small {
    color: $gray-color;
    font-size: 0.68rem;
  }
}

.transfer__heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.links {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;

  a {
    color: $plain-white;
    font-size: 0.68rem;
  }
}

.status {
  flex: 0 0 auto;
  color: $orange-color;
  font-size: 0.62rem;
  font-style: normal;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-align: right;
  text-transform: uppercase;
}

.status--complete {
  color: $success-color;
}

.status--failed {
  color: $pink-lavender-color;
}

.status--ready-to-claim,
.status--ready-to-deposit {
  color: $plain-white;
}

.state-icon {
  width: 24px;
  color: $grayish-white;
}
</style>
