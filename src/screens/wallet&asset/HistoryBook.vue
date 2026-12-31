<template>
  <div class="history-book">
    <Scroll>
      <div class="history">
        <template v-if="showHistoryAndBook">
          <template v-if="showHistory">
            <div class="label" data-testid="recentLabel">
              {{ $t('assets.recent') }}
            </div>

            <div v-for="address in historyAddresses" :key="address" class="row" @click="setRecipient(address)">
              <div class="description">
                <img v-if="isTonWallet" :src="tonIcon" />

                <Identicon v-else :address="address" />

                <div class="full-description">
                  <div class="address" data-testid="address">{{ cut(address) }}</div>
                </div>
              </div>

              <button
                type="button"
                class="plus"
                data-testid="setAddress"
                :aria-label="$t('assets.createContact')"
                @click.stop="openEditBook(address)"
              >
                <Icon icon="plus-pink" width="15px" height="15px" />
              </button>
            </div>
          </template>

          <template v-for="[key, addressBook] in splitAddressBook" :key="key">
            <div class="label" data-testid="labelKey">{{ key }}</div>

            <div
              v-for="{ name, address } in addressBook"
              :key="JSON.stringify([name, address])"
              class="row"
              @click="setRecipient(address)"
            >
              <div class="description">
                <img v-if="isTonWallet" :src="tonIcon" />

                <Identicon v-else :address="address" />

                <div class="full-description">
                  <div class="name" data-testid="name">{{ name }}</div>

                  <div class="address" data-testid="address">{{ cut(address) }}</div>
                </div>
              </div>
            </div>
          </template>
        </template>

        <Loader v-else-if="loadingContacts || loadingHistory" />
        <div v-else-if="!contactLoadFailed && !historyLoadFailed" data-testid="noHistory">{{ $t('assets.noHistory') }}</div>
        <div v-if="historyLoadFailed" role="status">
          {{ $t('assets.historyUnavailable') }}
          <button type="button" data-testid="retryHistory" :disabled="loadingHistory" @click="loadHistory(true)">
            {{ $t('ux.retry') }}
          </button>
        </div>
        <button v-if="contactLoadFailed" type="button" data-testid="retryContacts" :disabled="loadingContacts" @click="loadContacts">
          {{ $t('ux.retry') }}
        </button>
      </div>
    </Scroll>

    <FButton
      size="big"
      fontSize="big"
      width="100%"
      text="assets.createContact"
      data-testid="createContactBtn"
      @click="openEditBook()"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { storage } from '@extension-base/stores/Storage';
import { toSvg } from 'jdenticon';
import type { SoraHistoryElement, TonEvent } from '@/interfaces/history';
import { usesEthereumAddress } from '@/helpers/addressNetwork';
import { cut, isSameString, isSora, isTonNetwork } from '@/helpers/';
import { addressKey, contactAddress, listedContactAddress } from '@/helpers/recipientAddress';
import { useNetworksStore } from '@/stores/networks';
import { useAccountsStore } from '@/stores/accounts';
import { TON_ICON } from '@/consts/networks';
import { withTimeout } from '@/util/endpointFailover';

const HISTORY_TIMEOUT_MS = 30_000;

type AddressBookEntry = {
  name: string;
  address: string;
};

type AddressBookMap = Partial<Record<string, AddressBookEntry[]>>;

export default defineComponent({ name: 'HistoryBook' ,
  props: {
    network: String,
    assetId: String,
  },
  data() {
    return {
      accountsStore: useAccountsStore(),
      networksStore: useNetworksStore(),
      addressBook: {} as AddressBookMap,
      loadingContacts: false,
      contactLoadFailed: false,
      loadingHistory: false,
      historyLoadFailed: false,
      historyRequest: 0,
      balanceTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      tonIcon: TON_ICON,
    };
  },
  computed: {
    showHistoryAndBook() {
      return this.showHistory || this.book.length !== 0;
    },
    showHistory() {
      return this.historyAddresses.length !== 0;
    },
    addressPrefix() {
      return this.networksStore.getNetwork(this.network)?.addressPrefix;
    },
    book(): AddressBookEntry[] {
      const network = this.network;
      if (!network) return [];

      const contacts = new Map<string, AddressBookEntry>();
      for (const [key, entries] of Object.entries(this.addressBook)) {
        if (key !== 'all' && !isSameString(key, network)) continue;
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (typeof entry?.name !== 'string' || !entry.name.trim()) continue;
          const address = listedContactAddress(entry.address, network, this.isTonWallet, this.addressPrefix);
          if (!address) continue;
          const name = entry.name.trim();
          const id = JSON.stringify([name, addressKey(address)]);
          // Network-specific preferences (e.g. TON bounceability) take priority over shared contacts.
          if (key !== 'all' || !contacts.has(id)) contacts.set(id, { name, address });
        }
      }
      return Array.from(contacts.values());
    },
    isTonWallet() {
      return this.accountsStore.selectedWallet.isTon || isTonNetwork(this.network ?? '');
    },
    historyTarget() {
      const chain = this.network && this.networksStore.getNetwork(this.network)?.chainId;
      return JSON.stringify([this.network, chain, this.assetId, this.accountsStore.selectedWallet.address, this.accountsStore.isBalanceLoading]);
    },
    history() {
      if (!this.network || !this.assetId) return;
      return this.networksStore.getHistory(this.assetId, this.network.toLowerCase());
    },
    historyAddresses(): string[] {
      const network = this.network;
      const nodes = this.history?.nodes;
      if (!network || !Array.isArray(nodes)) return [];
      const seen = new Set(this.book.map(({ address }) => addressKey(address)));
      const recent: string[] = [];
      const normalize = (value?: string) => value ? contactAddress(value, network, this.isTonWallet, this.addressPrefix) : '';
      const add = (to?: string, sender?: string, owner?: string) => {
        const address = normalize(to);
        const key = addressKey(address);
        if (!address || seen.has(key)) return;
        const from = normalize(sender);
        if (!from || key === addressKey(from)) return;
        if (owner && addressKey(normalize(owner)) !== addressKey(from)) return;
        seen.add(key);
        recent.push(address);
      };

      const wallet = this.accountsStore.selectedWallet;
      const fallback = usesEthereumAddress(network) ? wallet.ethereumAddress : wallet.address;
      const provider = this.networksStore.getNetwork(network)?.externalApi?.history?.type;
      const sora = isSora(network) || provider === 'sora' || provider === 'soraSubquery';
      for (const row of nodes) {
        if (!row || row.success === false || row.success === null) continue;
        if (this.isTonWallet) {
          const item = row as unknown as TonEvent;
          if (item.method === 'transfer' && item.isOutEvent && item.success) add(item.to, item.from);
        } else if (sora) {
          const item = row as unknown as SoraHistoryElement;
          if (item.method !== 'transfer' || item.execution?.success === false) continue;
          const owner = item.address || fallback;
          add(item.data?.to ?? item.dataTo, item.data?.from ?? item.dataFrom ?? owner, owner);
        } else {
          // GiantSquid omits the owner. SubQuery can report success on the extrinsic alone.
          if (row.extrinsic?.success === false || row.extrinsic?.success === null) continue;
          const owner = row.address || fallback;
          if (owner) add(row.transfer?.to, row.transfer?.from, owner);
        }
        if (recent.length === 11) break;
      }
      return recent;
    },
    splitAddressBook() {
      const sorted: AddressBookEntry[] = [...this.book].sort((a, b) => a.name.localeCompare(b.name));
      const groups: AddressBookMap = {};
      for (const entry of sorted) {
        const key = Array.from(entry.name)[0].toUpperCase();
        (groups[key] ??= []).push(entry);
      }
      return Object.entries(groups);
    },
  },
  watch: {
    historyTarget: { immediate: true, handler() { void this.loadHistory(); } },
    history(page) {
      // A slow provider may still deliver its page after the deadline.
      if (page && !page.stale) this.historyLoadFailed = false;
    },
  },
  beforeUnmount() {
    this.historyRequest++;
    clearTimeout(this.balanceTimer);
  },
  mounted() {
    void this.loadContacts();
  },
  methods: {
    async loadContacts() {
      if (this.loadingContacts) return;
      this.loadingContacts = true;
      try {
        const { addressBook } = await storage.get(['addressBook']);
        this.addressBook = addressBook ?? {};
        this.contactLoadFailed = false;
      } catch {
        this.contactLoadFailed = true;
      } finally {
        this.loadingContacts = false;
      }
    },
    async loadHistory(retry = false) {
      if (retry && this.loadingHistory) return;
      const request = ++this.historyRequest;
      clearTimeout(this.balanceTimer);
      if (!retry) this.historyLoadFailed = false;
      this.loadingHistory = false;
      if (!this.network || !this.assetId) return;
      const cached = this.history;
      if (!retry && cached && !cached.stale && cached.timestamp + 30_000 > Date.now()) return;
      this.loadingHistory = true;
      if (this.accountsStore.isBalanceLoading) {
        // Only the matching balance snapshot can start history via historyTarget.
        const unavailable = () => {
          if (request !== this.historyRequest) return;
          clearTimeout(this.balanceTimer);
          this.loadingHistory = false;
          this.historyLoadFailed = true;
        };
        this.balanceTimer = setTimeout(unavailable, HISTORY_TIMEOUT_MS);
        if (retry) {
          try {
            const { refreshWalletBalances } = await import('@/extension/messaging/balance');
            if (request === this.historyRequest && !(await refreshWalletBalances())) unavailable();
          } catch {
            unavailable();
          }
        }
        return;
      }
      let failed = false;
      try {
        const result = await withTimeout(
          this.networksStore.fetchHistory({ networkName: this.network, assetId: this.assetId }),
          HISTORY_TIMEOUT_MS, () => new Error('History refresh timed out')
        );
        failed = result === false;
      } catch {
        failed = true;
      } finally {
        if (request === this.historyRequest) {
          this.loadingHistory = false;
          this.historyLoadFailed = failed && (this.history === cached || !!this.history?.stale);
        }
      }
    },
    getJdenticon(address: string) {
      return toSvg(address, 24);
    },
    cut(value: string) {
      return cut(value);
    },
    setRecipient(address: string) {
      this.$emit('setRecipient', address);
      this.$emit('toggleHistoryBookVisibility');
    },
    openEditBook(address: string = '') {
      this.$emit('toggleEditBook', address);
    },
  },
});
</script>

<style lang="scss" scoped>
.history-book {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;

  .history {
    padding: 10px 16px;
    height: 100%;

    .label {
      font-weight: 700;
      font-size: 0.75rem;
      text-transform: uppercase;
      color: $default-white;
      text-align: left;
      margin: 20px 0 10px 0;
    }

    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: $default-border;

      &:last-child {
        border: none;
      }

      .plus {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        background: transparent;
        border: 0;
        cursor: pointer;
        opacity: 0.9;

        &:hover {
          opacity: 1;
        }
      }

      .description {
        display: flex;
        align-items: center;
        height: 65px;
        cursor: pointer;
        text-align: left;

        &:hover {
          .address {
            color: $default-white;
          }
        }

        .address {
          color: rgba(255, 255, 255, 0.64);
          font-size: 0.875em;
        }

        .full-description {
          margin-left: 25px;

          .address {
            margin-top: 5px;
          }
        }
      }
    }
  }
}
</style>
