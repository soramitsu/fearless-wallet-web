<template>
  <div class="add-contact">
    <div class="form">
      <FInput
        :value="name"
        placeholder="common.name"
        typeText="uppercase"
        size="big"
        class="row"
        :maxlength="45"
        :disabled="saving"
        data-testid="nameInput"
        @change="changeName"
      />

      <ValidatedInput
        :value="address"
        :isError="isErrorAddress"
        :maxlength="128"
        :disabled="saving"
        placeholder="assets.walletAddress"
        class="row"
        errorDescriptions="accounts.invalidAccountAddress"
        data-testId="walletAddressInput"
        @change="changeAddress"
      />

      <Checkbox
        :value="saveForAllNetworks"
        :disabled="saving"
        :label="$t('assets.saveAddressForAllNetwork')"
        size="medium"
        class="row"
        data-testid="saveForAllNetworks"
        @change="onSave"
      />
      <p v-if="saveFailed" role="alert">{{ $t('assets.contactSaveFailed') }}</p>
    </div>

    <FButton
      size="big"
      text="common.save"
      :disabled="buttonDisabled"
      :loading="saving"
      data-testid="updateContact"
      @click="updateContact"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import { storage } from '@extension-base/stores/Storage';
import { addressKey, contactAddress } from '@/helpers/recipientAddress';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworksStore } from '@/stores/networks';
import { isTonNetwork } from '@/helpers';

// Each save replaces the whole address book. Serialize the read and write across
// windows when Web Locks are available, and across local editors otherwise.
let pendingSave = Promise.resolve();
function withAddressBookLock(write: () => Promise<void>): Promise<void> {
  if (navigator.locks?.request) return navigator.locks.request('fearless-address-book', write);
  const result = pendingSave.then(write);
  pendingSave = result.catch(() => undefined);
  return result;
}

export default defineComponent({
  name: 'EditAddressBook',
  props: {
    _name: { type: String, default: '' },
    _address: { type: String, default: '' },
    network: String,
    isActive: { type: Boolean, default: true },
  },
  data() {
    return {
      accountStore: useAccountsStore(),
      revision: 0,
      name: this._name,
      address: this._address,
      saving: false,
      saveFailed: false,
      saveForAllNetworks: false,
    };
  },
  computed: {
    editorContext(): string {
      const { address, isTon } = this.accountStore.selectedWallet;
      const chainId = this.network && useNetworksStore().getNetwork(this.network)?.chainId;
      return JSON.stringify([this.network, chainId, address, isTon, this.isActive]);
    },
    isTonContact() {
      return isTonNetwork(this.network ?? '') || this.accountStore.selectedWallet.isTon;
    },
    storedAddress(): string {
      return contactAddress(this.address, this.network ?? '', this.isTonContact);
    },
    buttonDisabled() {
      return !this.isActive || this.saving || !this.name.trim() || !this.storedAddress;
    },
    isErrorAddress() {
      return Boolean(this.address.trim()) && !this.storedAddress;
    },
  },
  watch: {
    editorContext: { flush: 'sync', handler() { this.resetDraft('', ''); } },
    _name: 'prefillDraft',
    _address: 'prefillDraft',
  },
  beforeUnmount() {
    this.revision++;
  },
  deactivated() {
    this.resetDraft('', '');
  },
  methods: {
    prefillDraft() {
      this.resetDraft(this._name, this._address);
    },
    resetDraft(name: string, address: string) {
      this.revision++;
      this.name = name;
      this.address = address;
      this.saveForAllNetworks = false;
      this.saveFailed = false;
      this.saving = false;
    },
    changeName(value: string) {
      this.name = value;
    },
    changeAddress(value: string) {
      this.address = value;
    },
    async updateContact() {
      if (this.buttonDisabled || !this.network) return;
      const revision = ++this.revision;
      const current = () => revision === this.revision;
      const network = this.network;
      const isTon = this.isTonContact;
      const key = this.saveForAllNetworks ? 'all' : network;
      const entry = { name: this.name.trim(), address: this.storedAddress };
      this.saving = true;
      this.saveFailed = false;
      try {
        await withAddressBookLock(async () => {
          if (!current()) return;
          const { addressBook = {} } = await storage.get(['addressBook']);
          if (!current()) return;
          if (!addressBook || typeof addressBook !== 'object' || Array.isArray(addressBook)) {
            throw new Error('Invalid address book');
          }
          const entries = addressBook[key] === undefined ? [] : addressBook[key];
          if (!Array.isArray(entries)) throw new Error('Invalid contact list');

          const recipient = addressKey(entry.address);
          const duplicate = entries.some((existing) =>
            typeof existing?.name === 'string' && existing.name.trim() === entry.name &&
            typeof existing.address === 'string' && addressKey(contactAddress(existing.address, network, isTon)) === recipient,
          );
          if (!duplicate) await storage.set({ addressBook: { ...addressBook, [key]: [...entries, entry] } });
        });
      } catch {
        if (current()) this.saveFailed = true;
        return;
      } finally {
        if (current()) this.saving = false;
      }
      if (current()) this.$emit('toggleEditBook');
    },
    onSave(value: boolean) {
      this.saveForAllNetworks = value;
    },
  },
});
</script>

<style lang="scss" scoped>
.add-contact {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;

  .row {
    margin-top: 16px;
  }

  .form {
    text-align: left;
  }
}
</style>
