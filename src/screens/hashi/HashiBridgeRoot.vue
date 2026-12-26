<template>
  <div class="hashi-root" data-testid="hashiBridge">
    <header class="workspace-header">
      <div>
        <h1>{{ t('hashiBridge.title') }}</h1>
        <p>{{ t(historyOnly ? 'hashiBridge.history' : 'hashiBridge.subtitle') }}</p>
      </div>
    </header>

    <ContentForm fillHeight>
      <Scroll>
        <div class="bridge">
          <div v-if="!historyOnly" class="direction" role="tablist">
            <button
              v-for="option in directions"
              :key="option.value"
              type="button"
              role="tab"
              :aria-selected="direction === option.value"
              :class="{ active: direction === option.value }"
              :data-testid="`hashiDirection-${option.value}`"
              :disabled="sending"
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
              <select v-model="assetId" :disabled="sending || !assets.length" data-testid="hashiAsset">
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
                  :disabled="sending"
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0"
                  data-testid="hashiAmount"
                  @input="scheduleQuote"
                />
                <button type="button" class="max" :disabled="sending" data-testid="hashiMax" @click="useMax">{{ t('hashiBridge.max') }}</button>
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
                  <dd>{{ formatUnits(quote.soraFee, 18) }} XOR</dd>
                </div>
                <div v-if="quote.ethereumFee">
                  <dt>{{ t('hashiBridge.ethereumFee') }}</dt>
                  <dd>{{ formatUnits(quote.ethereumFee, 18) }} ETH</dd>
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

            <span v-if="unresolved && !sendErrors.length" class="hint" role="status">
              {{ errorText('hashi_previous_transfer_unresolved') }}
            </span>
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
              <button type="button" class="link" data-testid="hashiRefresh" :disabled="refreshing" @click="loadTransfers('manual')">{{ t('hashiBridge.refresh') }}</button>
            </div>
            <p v-if="refreshIncomplete" class="error" role="status" data-testid="hashiRefreshIncomplete">
              {{ t('hashiBridge.refreshIncomplete') }}
            </p>
            <p v-else-if="!transfers.length && !refreshing" class="hint">{{ t('hashiBridge.noTransfers') }}</p>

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
                <a v-if="ethereumHash(record)" :href="ethereumExplorer(ethereumHash(record))" target="_blank" rel="noopener noreferrer">
                  {{ t(record.ethTxHash ? 'hashiBridge.ethereumTransaction' : 'hashiBridge.latestApproval') }}
                </a>
              </div>

              <template v-if="!loadingAssets && !historyOnly && (record.status === 'ready-to-claim' || record.status === 'ready-to-deposit')">
                <FButton
                  v-if="continuing?.id !== record.id"
                  type="secondary"
                  width="100%"
                  :text="record.status === 'ready-to-claim' ? 'hashiBridge.claim' : 'hashiBridge.continueDeposit'"
                  :data-testid="`hashiContinue-${record.id}`"
                  @click="prepareContinue(record)"
                />
                <template v-else>
                  <span v-if="continuing.approvalAmount" data-testid="hashiApprovalAmount">
                    {{ t('hashiBridge.missingApproval', { amount: formatUnits(continuing.approvalAmount, record.ethereumPrecision), symbol: record.symbol }) }}
                  </span>
                  <span v-for="code in continuing.errors" :key="code" class="error">{{ errorText(code) }}</span>
                  <FButton
                    v-if="continuing.errors.length"
                    type="secondary"
                    width="100%"
                    text="hashiBridge.refresh"
                    data-testid="hashiRefreshFee"
                    @click="prepareContinue(record)"
                  />
                  <FButton
                    v-else-if="continuing.fee"
                    width="100%"
                    :text="{
                      text: continuing.approvalAmount ? 'hashiBridge.confirmApproval'
                        : record.status === 'ready-to-claim' ? 'hashiBridge.confirmClaim' : 'hashiBridge.confirmDeposit',
                      localeProps: { fee: formatUnits(continuing.fee, 18) },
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
import { formatUnits, inputPrecision, isUnresolvedSend } from '@/hashi/protocol';
import { Components } from '@/router/routes';
import { useAccountsStore } from '@/stores/accounts';
import { useI18n } from '@/locales/useI18n';
import { withTimeout } from '@/util/endpointFailover';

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
const refreshIncomplete = ref(false);
let walletRevision = 0;
let transfersRequest = 0;
let continuationRequest = 0;
const readBridge = <T,>(operation: Promise<T>) => withTimeout(operation, 45_000, () => new Error('Bridge read timed out'));
const continuing = ref<{ id: string; fee?: string; approvalAmount?: string; errors: string[]; busy: boolean } | null>(null);

const selectedAsset = computed(() => assets.value.find((asset) => asset.assetId === assetId.value));
const originNetwork = computed(() => (direction.value === 'sora-to-ethereum' ? 'SORA' : 'Ethereum'));
const destinationNetwork = computed(() => (direction.value === 'sora-to-ethereum' ? 'Ethereum' : 'SORA'));
const originAddress = computed(() => (direction.value === 'sora-to-ethereum' ? soraAddress.value : ethereumAddress.value));
const destinationAddress = computed(() => (direction.value === 'sora-to-ethereum' ? ethereumAddress.value : soraAddress.value));
const blockingError = computed(() => assetErrors.value[0] ?? '');
const historyOnly = computed(() => blockingError.value === 'hashi_disabled' || blockingError.value === 'hashi_mainnet_only');
const quoteErrors = computed(() => (amount.value.trim() && quote.value ? quote.value.errors : []));
const unresolved = computed(() => transfers.value.some(isUnresolvedSend));
const canReview = computed(() => Boolean(!unresolved.value && quote.value?.ok && selectedAsset.value && !sending.value &&
  quote.value.direction === direction.value && quote.value.asset?.assetId === assetId.value &&
  quote.value.soraAddress === soraAddress.value && quote.value.ethereumAddress === ethereumAddress.value));
const receiveLabel = computed(() => {
  const value = quote.value;

  if (!value?.asset) return '';

  return direction.value === 'sora-to-ethereum'
    ? `${formatUnits(value.ethereumAmount ?? '0', value.asset.ethereumPrecision)} ${value.asset.symbol}`
    : `${formatUnits(value.soraAmount ?? '0', value.asset.soraPrecision)} ${value.asset.symbol}`;
});

/** A balance or fee for reading: at most eight decimals, rounded down, never in exponent notation. */
function display(value: string, decimals: number): string {
  const text = formatUnits(value, decimals);
  const [whole, fraction] = text.split('.');

  return fraction ? `${whole}.${fraction.slice(0, 8)}`.replace(/\.?0+$/, '') || '0' : whole;
}

const short = (address: string): string => (address.length > 18 ? `${address.slice(0, 8)}…${address.slice(-6)}` : address);
const soraExplorer = (hash: string): string => `${HASHI_SORA_EXPLORER_EXTRINSIC}${hash}`;
const ethereumHash = (record: HashiTransferRecord) =>
  record.ethTxHash ?? record.approveTxHashes?.at(-1) ?? '';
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
    const result = await readBridge(getHashiAssets(direction.value));

    if (request !== assetsRequest) return;
    assets.value = result.assets;
    assetErrors.value = result.errors ?? [];
    soraAddress.value = result.soraAddress;
    ethereumAddress.value = result.ethereumAddress;
    if (!assets.value.some((asset) => asset.assetId === assetId.value)) assetId.value = '';
  } catch {
    if (request === assetsRequest) assetErrors.value = ['hashi_sora_unavailable'];
  } finally {
    if (request === assetsRequest) loadingAssets.value = false;
  }
}

let quoteTimer: ReturnType<typeof setTimeout> | undefined;
let quoteRequest = 0;

function invalidateQuote(): void {
  clearTimeout(quoteTimer);
  quoteRequest++;
  quote.value = null;
  confirming.value = false;
}

function scheduleQuote(): void {
  invalidateQuote();
  sentMessage.value = '';
  sendErrors.value = [];
  quoteTimer = setTimeout(() => void loadQuote(), 400);
}

async function loadQuote(): Promise<void> {
  const request = ++quoteRequest;

  if (!selectedAsset.value || !amount.value.trim()) {
    quote.value = null;
    return;
  }

  try {
    const result = await readBridge(quoteHashiTransfer({ direction: direction.value, assetId: assetId.value, amount: amount.value }));
    if (request !== quoteRequest) return;
    if (result.ok && (result.soraAddress !== soraAddress.value || result.ethereumAddress !== ethereumAddress.value ||
        result.direction !== direction.value || result.asset?.assetId !== assetId.value)) {
      invalidateQuote();
      sendErrors.value = ['hashi_wallet_changed'];
      return;
    }
    quote.value = result;
  } catch {
    if (request !== quoteRequest) return;
    quote.value = null;
    sendErrors.value = ['hashi_fee_unavailable'];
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
  if (!confirming.value || !canReview.value || !quote.value) return;
  const owner = walletRevision;

  sending.value = true;
  sendErrors.value = [];
  accountAccessAddress.value = '';
  try {
    const result = await sendHashiTransfer({
      soraAddress: quote.value.soraAddress,
      ethereumAddress: quote.value.ethereumAddress,
      direction: direction.value,
      assetId: assetId.value,
      amount: amount.value,
      approvedSoraFee: quote.value.soraFee,
      approvedEthereumFee: quote.value.ethereumFee ?? '0',
    });

    if (owner !== walletRevision) return;
    sendErrors.value = result.errors;
    if (result.errors.includes('hashi_wallet_changed')) {
      invalidateQuote();
      void loadAssets();
    }
    if (result.accountAccess) accountAccessAddress.value = direction.value === 'sora-to-ethereum' ? soraAddress.value : ethereumAddress.value;
    if (result.ok) {
      sentMessage.value = t('hashiBridge.sent');
      amount.value = '';
      quote.value = null;
      confirming.value = false;
      void loadAssets();
    }
    if (result.errors.includes('hashi_fee_changed')) {
      invalidateQuote();
      if (result.record?.status === 'ready-to-deposit' && result.record.approveTxHashes?.length) {
        // Continue this exact transfer with a fresh, explicitly confirmed deposit fee.
        amount.value = '';
        await prepareContinue(result.record);
      } else {
        await loadQuote();
      }
    }
    if (owner === walletRevision && (result.record || result.errors.includes('hashi_previous_transfer_unresolved') ||
        result.errors.includes('hashi_broadcast_dropped'))) await loadTransfers(false);
  } catch {
    if (owner !== walletRevision) return;
    invalidateQuote();
    sendErrors.value = ['hashi_broadcast_dropped'];
    await loadTransfers(false);
  } finally {
    if (owner === walletRevision) {
      sending.value = false;
      if (sendErrors.value.length) confirming.value = false;
    }
  }
}

async function loadTransfers(refresh: boolean | 'manual'): Promise<void> {
  if (refreshing.value && refresh) return;
  const request = ++transfersRequest;
  refreshing.value = true;
  try {
    const result = await readBridge(getHashiTransfers(refresh));
    if (request !== transfersRequest) return;
    transfers.value = result.records;
    if (refresh) refreshIncomplete.value = Boolean(result.refreshIncomplete);
  } catch {
    if (request === transfersRequest) refreshIncomplete.value = true;
  } finally {
    if (request === transfersRequest) refreshing.value = false;
  }
}

function hasOpenTransfers(): boolean {
  return transfers.value.some(({ status }) => status !== 'complete' && status !== 'failed');
}

async function restoreTransfers(): Promise<void> {
  const owner = walletRevision;
  // Display the saved hashes even when the chain is offline or still starting up.
  await loadTransfers(false);
  if (owner === walletRevision && !historyOnly.value && hasOpenTransfers()) await loadTransfers(true);
}

async function prepareContinue(record: HashiTransferRecord): Promise<void> {
  const request = ++continuationRequest;
  continuing.value = { id: record.id, errors: [], busy: true };
  try {
    const result = await readBridge(quoteHashiContinue(record.id));

    if (request === continuationRequest && continuing.value?.id === record.id) {
      continuing.value = { id: record.id, fee: result.ethereumFee, approvalAmount: result.approvalAmount, errors: result.errors, busy: false };
    }
  } catch {
    if (request === continuationRequest && continuing.value?.id === record.id) continuing.value = { id: record.id, errors: ['hashi_ethereum_unavailable'], busy: false };
  }
}

async function confirmContinue(record: HashiTransferRecord): Promise<void> {
  const current = continuing.value;

  if (!current?.fee || current.id !== record.id || current.busy || current.errors.length) return;

  const request = ++continuationRequest;
  continuing.value = { ...current, busy: true };
  accountAccessAddress.value = '';
  try {
    const result = await continueHashiTransfer({
      id: record.id,
      approvedEthereumFee: current.fee,
      ...(current.approvalAmount ? { approvalAmount: current.approvalAmount } : {}),
    });

    if (request !== continuationRequest) return;
    if (result.accountAccess) accountAccessAddress.value = ethereumAddress.value;
    continuing.value = result.ok ? null : { id: record.id, fee: current.fee, errors: result.errors, busy: false };
    await loadTransfers(false);
  } catch {
    if (request !== continuationRequest) return;
    continuing.value = { id: record.id, errors: ['hashi_broadcast_dropped'], busy: false };
    await loadTransfers(false);
  }
}

function unlock(): void {
  router.push({ name: Components.AccountAccessRecovery, query: { address: accountAccessAddress.value } });
}

watch(direction, () => {
  assetId.value = '';
  amount.value = '';
  invalidateQuote();
  sendErrors.value = [];
  void loadAssets();
});

watch(assetId, () => {
  amount.value = '';
  invalidateQuote();
});

watch(
  () => accountsStore.selectedWallet.address,
  () => {
    assetId.value = '';
    amount.value = '';
    walletRevision++;
    continuationRequest++;
    invalidateQuote();
    sending.value = false;
    sendErrors.value = [];
    sentMessage.value = '';
    accountAccessAddress.value = '';
    assets.value = [];
    assetErrors.value = [];
    soraAddress.value = '';
    ethereumAddress.value = '';
    continuing.value = null;
    transfers.value = [];
    refreshIncomplete.value = false;
    void loadAssets();
    void restoreTransfers();
  },
  { flush: 'sync' }
);

let refreshTimer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  void loadAssets();
  void restoreTransfers();
  // Open transfers move on without the user: the bridge signs, Ethereum mines, SORA credits.
  refreshTimer = setInterval(() => {
    if (!historyOnly.value && (refreshIncomplete.value || hasOpenTransfers())) void loadTransfers(true);
  }, 20_000);
});

onBeforeUnmount(() => {
  walletRevision++;
  transfersRequest++;
  continuationRequest++;
  assetsRequest++;
  quoteRequest++;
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
