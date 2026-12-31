<template>
  <section class="connection-review" data-testid="walletConnectAccess">
    <h3>{{ t(proposal ? 'access.connect' : 'access.session') }}</h3>
    <bdi dir="ltr" class="connection-review__origin">{{ site.before }}<strong>{{ site.domain }}</strong>{{ site.after }}</bdi>
    <p v-if="warning" role="alert" class="connection-review__warning">
      {{ t(warning) }}
      <bdi v-if="verified?.validation === 'INVALID'" dir="ltr">{{ signingRequester(verified.origin).origin }}</bdi>
    </p>
    <p v-if="expires">{{ t(proposal ? 'access.proposalExpiry' : 'access.sessionExpiry') }} · {{ expires }}</p>
    <p v-if="requiresReconnect" role="alert" class="connection-review__warning">{{ t('access.reconnect') }}</p>
    <p v-else-if="pending">{{ t('access.pending') }}</p>

    <div v-for="group in groups" :key="group.key" class="connection-review__group">
      <h4>{{ group.networks.join(' · ') || group.key }}</h4>
      <p v-if="group.addresses.length">{{ t('walletConnect.permissions.viewAddress') }}</p>
      <bdi v-for="address in group.addresses" :key="address" class="connection-review__address" dir="ltr">{{ address }}</bdi>
      <ul v-if="group.actions.length">
        <li v-for="action in group.actions" :key="action">{{ t('access.' + action) }}</li>
      </ul>
      <p v-if="!requiresReconnect && !group.canSign">{{ t('access.noSigning') }}</p>
      <p v-if="group.unavailable.length" class="connection-review__warning">
        {{ t('access.unavailable') }}
        <bdi dir="ltr">{{ group.unavailable.join(', ') }}</bdi>
      </p>
    </div>
    <p v-if="groups.some((group) => group.canSign)" class="connection-review__boundary">{{ t('access.review') }}</p>
    <p v-if="!proposal">{{ t('access.disconnect') }}</p>
    <details>
      <summary>{{ t('access.details') }}</summary>
      <template v-for="section in sections" :key="section.title">
        <h4>{{ t(section.title) }}</h4>
        <dl v-for="(scope, key) in section.scopes" :key="key">
          <dt><bdi dir="ltr">{{ key }}</bdi></dt>
          <dd v-for="chain in scope.chains" :key="chain" dir="ltr">{{ chain }}</dd>
          <dd v-for="account in scope.accounts" :key="account" dir="ltr">{{ account }}</dd>
          <dt>{{ t('access.methods') }}</dt>
          <dd dir="ltr">{{ requiresReconnect ? '—' : scope.methods.join(', ') || '—' }}</dd>
          <dt>{{ t('access.events') }}</dt>
          <dd dir="ltr">{{ scope.events.join(', ') || '—' }}</dd>
        </dl>
      </template>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { walletConnectNamespaceMethods } from '@extension-base/services/wallet-connect-service/consts';
import { getChainInfoByChainId, getChainInfoByHalfGenesisHash } from '@extension-base/services/network-service/helpers';
import type { WcProposal, WcProposalNamespace, WcSessionNamespaces, WcVerifyContext } from '@extension-base/services/wallet-connect-service/protocol/types';
import type { NetworkJson } from '@extension-base/types';
import { signingRequester } from '@/screens/extension-ui/signing/requester';
import { useI18n } from '@/locales/useI18n';

const props = defineProps<{
  origin: string;
  proposal?: WcProposal;
  verified?: WcVerifyContext['verified'];
  expiry?: number;
  pending?: boolean;
  requiresReconnect?: boolean;
  namespaces: WcSessionNamespaces;
  networks: NetworkJson[];
}>();
const { t, locale } = useI18n();
const site = computed(() => signingRequester(props.origin));
const warning = computed(() => {
  if (props.verified?.isScam) return 'access.flagged';
  if (props.verified?.validation === 'INVALID') return 'access.mismatch';
  if (props.proposal && props.verified?.validation !== 'VALID') return 'access.unverified';
  return '';
});
const expires = computed(() => {
  const seconds = props.proposal?.expiryTimestamp ?? props.proposal?.expiry ?? props.expiry;
  if (!seconds || !Number.isFinite(seconds)) return '';
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(locale?.value === 'ru-RU' ? 'ru-RU' : 'en-US') : '';
});
const groups = computed(() => {
  const networkMap = Object.fromEntries(props.networks.entries());
  return Object.entries(props.namespaces).map(([key, scope]) => {
    const supported = walletConnectNamespaceMethods(key.split(':')[0]);
    const methods = props.requiresReconnect ? [] : scope.methods.filter((method) => supported.includes(method));
    const actions = [];
    if (methods.includes('eth_sendTransaction')) actions.push('send');
    if (methods.includes('polkadot_signTransaction')) actions.push('signTx');
    if (methods.some((method) => ['personal_sign', 'eth_sign', 'polkadot_signMessage'].includes(method))) actions.push('message');
    if (methods.some((method) => method.startsWith('eth_signTypedData'))) actions.push('typed');
    if (scope.events.includes('accountsChanged')) actions.push('accountChanges');
    if (scope.events.includes('chainChanged')) actions.push('networkChanges');
    if (scope.events.some((event) => !['accountsChanged', 'chainChanged'].includes(event))) actions.push('notifications');
    // A stored session can omit chains. Preserve each full CAIP-10 identifier in the detailed view.
    const accounts = scope.accounts.map((account) => account.split(':'));
    const ids = new Set([...(scope.chains ?? []), ...accounts.map((parts) => parts.slice(0, 2).join(':'))]);
    const networks = Array.from(ids, (id) => {
      const [family, reference] = id.split(':');
      if (family === 'eip155') return getChainInfoByChainId(networkMap, Number(reference))?.name || id;
      if (family === 'polkadot') return getChainInfoByHalfGenesisHash(networkMap, reference)?.name || id;
      return id;
    });
    return {
      key, networks, actions,
      addresses: [...new Set(accounts.map((parts) => parts.slice(2).join(':')).filter(Boolean))],
      canSign: methods.length > 0,
      unavailable: scope.methods.filter((method) => !supported.includes(method)),
    };
  });
});
type Detail = { title: string; scopes: Record<string, WcProposalNamespace & { accounts?: string[] }> };
const sections = computed<Detail[]>(() => {
  const list: Detail[] = [{ title: 'access.included', scopes: props.namespaces }];
  if (props.proposal) list.push(
    { title: 'access.required', scopes: props.proposal.requiredNamespaces },
    { title: 'access.optional', scopes: props.proposal.optionalNamespaces }
  );
  return list.filter(({ scopes }) => Object.keys(scopes).length);
});
</script>

<style scoped lang="scss" src="../extension-ui/connectionReview.scss"></style>
