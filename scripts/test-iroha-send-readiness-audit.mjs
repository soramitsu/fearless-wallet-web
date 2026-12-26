#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import console from 'node:console';

import { auditIrohaSendReadiness, verifyTairaSettlement } from './audit-iroha-send-readiness.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = 'config/iroha-production-send-readiness.json';
const copiedFiles = [
  manifestPath,
  'src/util/releaseFeatures.ts',
  'src/extension/background/extension-base/src/api/iroha/transfer.ts',
  'src/consts/universalWallet.ts',
  'src/extension/background/extension-base/src/api/iroha/productionTransferCodec.ts',
  'src/util/irohaSdk.ts',
  'src/util/irohaSdkBrowserBinding.ts',
  'src/util/irohaSdkBrowserBindingV5.ts',
  'src/util/nexusKey.ts',
  'src/util/iroha.ts',
  'src/util/irohaKeyring.ts',
  'src/util/irohaQuantity.ts',
  'src/util/slip10Ed25519.ts',
  'src/extension/background/extension-base/src/services/iroha-torii-service/index.ts',
  'vendor/iroha-js/iroha-iroha-js-0.0.3.tgz',
  'vendor/iroha-js/iroha-iroha-js-0.0.3-cf0ee26667.tgz',
  'vite.config.shared.mjs',
];
const HASH = `${'ab'.repeat(31)}a1`;
let checks = 0;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function createFixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fearless-iroha-readiness-'));

  for (const file of copiedFiles) {
    await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await fs.copyFile(path.join(rootDir, file), path.join(directory, file));
  }
  await fs.writeFile(
    path.join(directory, 'package.json'),
    `${JSON.stringify({ dependencies: { '@iroha/iroha-js': 'file:vendor/iroha-js/iroha-iroha-js-0.0.3.tgz' } })}\n`
  );
  // Fixtures start blocked whatever the checked-in release state; its evidence commits are not in this repository.
  await editJson(directory, manifestPath, blockedManifest);
  git(directory, 'init', '-q');
  git(directory, 'add', '.');
  git(directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'fixture');

  return { commit: git(directory, 'rev-parse', 'HEAD'), directory };
}

async function editJson(directory, file, mutate) {
  const target = path.join(directory, file);
  const value = JSON.parse(await fs.readFile(target, 'utf8'));

  mutate(value);
  await fs.writeFile(target, `${JSON.stringify(value, null, 2)}\n`);
}

async function editText(directory, file, mutate) {
  const target = path.join(directory, file);

  await fs.writeFile(target, mutate(await fs.readFile(target, 'utf8')));
}

function blockedManifest(manifest) {
  manifest.status = 'blocked';
  manifest.releaseEnabled = false;
  manifest.blockers = ['taira-transfer-evidence-missing'];
  manifest.networks.taira.releaseEnabled = false;
  manifest.evidence = [];
}

function readyManifest(commit, overrides = {}) {
  return (manifest) => {
    manifest.status = 'ready';
    manifest.releaseEnabled = true;
    manifest.blockers = [];
    manifest.networks.taira.releaseEnabled = true;
    manifest.evidence = [
      {
        amount: '0.75',
        assetDefinitionId: manifest.networks.taira.feeAssetDefinitionId,
        blockHeight: 56,
        commit,
        fee: '0.01',
        network: 'taira',
        networkId: manifest.networks.taira.networkId,
        operator: 'fixture',
        recipient: 'testuRecipient',
        recordedAt: new Date(Date.UTC(2026, 9, 22, 13, 43, 55)).toISOString(),
        source: 'testuSource',
        transactionHash: HASH,
        ...overrides,
      },
    ];
  };
}

const NOW = Date.UTC(2026, 9, 23);

async function expectPass(root, options = {}) {
  await auditIrohaSendReadiness({ now: NOW, root, ...options });
  checks += 1;
}

async function expectFail(root, pattern, options = {}) {
  await assert.rejects(auditIrohaSendReadiness({ now: NOW, root, ...options }), pattern);
  checks += 1;
}

const routed = {
  'x-iroha-route-lane-id': '0',
  'x-iroha-route-dataspace-id': '0',
  'x-iroha-routed-by': 'local',
};
const completeFanout = {
  'x-iroha-fanout-routes-attempted': '2',
  'x-iroha-fanout-routes-succeeded': '2',
  'x-iroha-fanout-routes-failed': '0',
  'x-iroha-fanout-routes-denied': '0',
  'x-iroha-fanout-routes-unavailable': '0',
  'x-iroha-fanout-routes-not-found': '0',
};

function liveFetch({
  genesis, kind = 'Applied', resolvedFrom = 'state', schema = '7ab5ff9c572efb316deac478f19209c5',
  dataModel = 4, history = {}, historyStatus = 200, historyHeaders = routed, historyCursor = null, paginate = false, cursorLoop = false,
  hash = HASH, height = 56, scope = 'global', headers = {}, capabilityStatus = 200,
} = {}) {
  return async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/history')) {
      const outgoing = pathname === '/v1/accounts/testuSource/history';
      if (!outgoing) assert.equal(pathname, '/v1/accounts/testuRecipient/history');
      const row = {
        account_id: outgoing ? 'testuSource' : 'testuRecipient',
        counterparty_account_id: outgoing ? 'testuRecipient' : 'testuSource',
        direction: outgoing ? 'outgoing' : 'incoming',
        tx_hash: HASH, block_height: 56, type: 'TRANSFER', result_ok: true, status: 'SUCCESS',
        asset_definition_id: '6TEAJqbb8oEPmLncoNiMRbLEK6tw', amount: '0.75',
        timestamp_ms: Date.UTC(2026, 9, 22, 13, 43, 54),
        ...(outgoing ? {} : history),
      };
      const page = cursorLoop || (paginate && !searchParams.has('cursor'))
        ? { items: [], next_cursor: 'next_page' }
        : { items: [row], next_cursor: outgoing ? null : historyCursor };

      return globalThis.Response.json(page, {
        status: historyStatus,
        headers: outgoing || (paginate && !searchParams.has('cursor')) ? routed : historyHeaders,
      });
    }
    const body =
      pathname === '/v1/explorer/blocks/1'
        ? { hash: genesis, height: 1, prev_block_hash: null }
        : pathname === '/v1/node/capabilities'
          ? { data_model_version: dataModel, signed_transaction_schema_hash_hex: schema }
          : { hash, resolved_from: resolvedFrom, scope, status: { kind, block_height: height } };

    return new globalThis.Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json', ...headers },
      status: pathname === '/v1/node/capabilities' ? capabilityStatus : 200,
    });
  };
}

const fixtures = [];

try {
  const blocked = await createFixture();
  fixtures.push(blocked.directory);
  await expectPass(blocked.directory);
  await expectFail(blocked.directory, /is not ready/u, { requireReady: true });

  const ready = await createFixture();
  fixtures.push(ready.directory);
  await editJson(ready.directory, manifestPath, readyManifest(ready.commit));
  await expectPass(ready.directory, { requireReady: true });

  const manifest = JSON.parse(await fs.readFile(path.join(ready.directory, manifestPath), 'utf8'));
  const { networkId } = manifest.networks.taira;

  const [payment] = manifest.evidence;

  await verifyTairaSettlement(payment, liveFetch({ genesis: networkId }));
  // Only on data model 5 does the first payment of an account also pay for recording its key.
  await assert.rejects(verifyTairaSettlement({ ...payment, fee: '0.01715' }, liveFetch()), /evidence fee/u);
  await assert.rejects(verifyTairaSettlement({ ...payment, networkId: 'foreign' }, liveFetch()), /another Taira genesis/u);
  await assert.rejects(verifyTairaSettlement({ ...payment, fee: '1' }, liveFetch()), /evidence fee/u);
  checks += 4;

  await expectPass(ready.directory, { fetchFn: liveFetch({ genesis: networkId }), live: true });
  await expectFail(ready.directory, /Taira was reset/u, {
    fetchFn: liveFetch({ genesis: 'hash:0000000000000000000000000000000000000000000000000000000000000001#2E2B' }),
    live: true,
  });
  await expectFail(ready.directory, /wire format/u, { fetchFn: liveFetch({ genesis: networkId, schema: '00'.repeat(16) }), live: true });
  await expectFail(ready.directory, /wire format/u, { fetchFn: liveFetch({ genesis: networkId, dataModel: 5 }), live: true });
  await expectFail(ready.directory, /not state-resolved Applied/u, {
    fetchFn: liveFetch({ genesis: networkId, kind: 'Rejected' }),
    live: true,
  });
  await expectFail(ready.directory, /not state-resolved Applied/u, {
    fetchFn: liveFetch({ genesis: networkId, resolvedFrom: 'cache' }),
    live: true,
  });
  await expectFail(ready.directory, /older than 30 days/u, { now: NOW + 40 * 24 * 60 * 60 * 1000 });

  // Taira's next data model, which the wallet already speaks: other account IDs, another SDK and a dearer first payment.
  const next = await createFixture();
  fixtures.push(next.directory);
  const nextArchive = 'vendor/iroha-js/iroha-iroha-js-0.0.3-cf0ee26667.tgz';
  const nextBytes = await fs.readFile(path.join(next.directory, nextArchive));
  const onDataModel5 = (overrides) => (value) => {
    readyManifest(next.commit, { fee: '0.01715', source: 'testQSource', recipient: 'testQRecipient', ...overrides })(value);
    value.wire.dataModelVersion = 5;
    value.artifact = {
      ...value.artifact, package: '@iroha/iroha-js-dm5', path: nextArchive, bytes: nextBytes.length,
      browserAddressBinding: 'src/util/irohaSdkBrowserBindingV5.ts', sha256: createHash('sha256').update(nextBytes).digest('hex'),
    };
  };
  await editText(next.directory, 'src/consts/universalWallet.ts', (t) => t.replace('transactionWire: IROHA_TRANSACTION_WIRES[4]', 'transactionWire: IROHA_TRANSACTION_WIRES[5]'));
  await editJson(next.directory, 'package.json', (p) => (p.dependencies = { '@iroha/iroha-js-dm5': `file:${nextArchive}` }));
  git(next.directory, 'add', '.');
  git(next.directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'data model 5');
  next.commit = git(next.directory, 'rev-parse', 'HEAD');
  await editJson(next.directory, manifestPath, onDataModel5({}));
  await expectPass(next.directory, { requireReady: true });
  for (const [overrides, pattern] of [
    [{ recipient: 'testuRecipient' }, /recipient is missing or malformed/u], [{ fee: '0.02' }, /evidence fee/u],
  ]) {
    await editJson(next.directory, manifestPath, onDataModel5(overrides));
    await expectFail(next.directory, pattern);
  }

  for (const overrides of [{ hash: 'cd'.repeat(32) }, { height: 57 }, { height: null }, { scope: 'local' }]) {
    await expectFail(ready.directory, /not state-resolved Applied/u, {
      fetchFn: liveFetch({ genesis: networkId, ...overrides }), live: true,
    });
  }
  await expectFail(ready.directory, /wire format/u, {
    fetchFn: liveFetch({ genesis: networkId, capabilityStatus: 503 }), live: true,
  });
  for (const suffix of ['failed', 'denied', 'unavailable', 'not-found']) {
    const headers = { ['X-Iroha-Fanout-Routes-' + suffix]: '1' };
    await expectFail(ready.directory, /Incomplete Taira response/u, {
      fetchFn: liveFetch({ genesis: networkId, headers }), live: true,
    });
  }
  await expectFail(ready.directory, /Incomplete Taira response/u, {
    fetchFn: liveFetch({ genesis: networkId, headers: { 'X-Iroha-Fanout-Routes-Failed': '0' } }), live: true,
  });
  await expectPass(ready.directory, {
    fetchFn: liveFetch({ genesis: networkId, headers: completeFanout, historyHeaders: completeFanout }), live: true,
  });
  for (const historyCursor of [false, 12, '', ' ', 'bad/cursor', 'next_page']) {
    await expectFail(ready.directory, /invalid incoming Taira history cursor/u, {
      fetchFn: liveFetch({ genesis: networkId, paginate: true, historyCursor }), live: true,
    });
  }
  for (const historyHeaders of [
    { ...routed, 'content-range': 'bytes 0-99/200' },
    {}, { ...routed, 'x-iroha-routed-by': 'unknown' }, { ...routed, 'x-iroha-route-lane-id': '1' },
    { ...routed, 'x-iroha-route-dataspace-id': '0, 0' }, { ...routed, 'x-iroha-fanout-routes-denied': '0' },
    { ...completeFanout, 'x-iroha-fanout-routes-succeeded': '1' },
    { ...completeFanout, 'x-iroha-fanout-routes-attempted': '02' },
    { ...completeFanout, 'x-iroha-fanout-routes-attempted': '0', 'x-iroha-fanout-routes-succeeded': '0' },
    { ...completeFanout, 'x-iroha-fanout-routes-attempted': '9007199254740992', 'x-iroha-fanout-routes-succeeded': '9007199254740992' },
  ]) {
    await expectFail(ready.directory, /Incomplete Taira response/u, {
      fetchFn: liveFetch({ genesis: networkId, paginate: true, historyHeaders }), live: true,
    });
  }
  await expectFail(ready.directory, /Taira JSON media type/u, {
    fetchFn: liveFetch({ genesis: networkId, historyHeaders: { ...routed, 'content-type': 'text/plain' } }), live: true,
  });

  await expectPass(ready.directory, { fetchFn: liveFetch({ genesis: networkId, paginate: true }), live: true });
  for (const history of [
    { account_id: 'testuOther' }, { counterparty_account_id: 'testuOther' }, { direction: 'outgoing' },
    { tx_hash: 'ab'.repeat(32) }, { block_height: 55 }, { type: 'RAW_ON_CHAIN' }, { result_ok: false },
    { status: 'FAILED' }, { amount: '0.76' }, { asset_definition_id: 'foreign' },
    { timestamp_ms: Date.UTC(2026, 8, 1) }, { timestamp_ms: null },
  ]) {
    await expectFail(ready.directory, /cannot confirm incoming Taira transfer/u, {
      fetchFn: liveFetch({ genesis: networkId, history }), live: true,
    });
  }
  for (const options of [{ historyStatus: 503 }, { cursorLoop: true }]) {
    await expectFail(ready.directory, /invalid outgoing Taira history/u, {
      fetchFn: liveFetch({ genesis: networkId, ...options }), live: true,
    });
  }
  await expectFail(ready.directory, /timestamps disagree/u, {
    fetchFn: liveFetch({ genesis: networkId, history: { timestamp_ms: Date.UTC(2026, 9, 22, 13, 43, 53) } }),
    live: true,
  });

  const cases = [
    ['ready with blockers', (dir) => editJson(dir, manifestPath, (m) => { readyManifest(blocked.commit)(m); m.blockers = ['hold']; }), /no blockers/u],
    ['wrong Taira endpoint', (dir) => editJson(dir, manifestPath, (m) => (m.networks.taira.toriiBaseUrl = 'https://foreign.invalid')), /wrong Taira endpoint/u],
    ['wrong native XOR', (dir) => editJson(dir, manifestPath, (m) => (m.networks.taira.feeAssetDefinitionId = '1'.repeat(28))), /native XOR/u],
    ['a blocked manifest that claims release', (dir) => editJson(dir, manifestPath, (m) => (m.releaseEnabled = true)), /exactly when status is ready/u],
    ['ready without evidence', (dir) => editJson(dir, manifestPath, (m) => { readyManifest(blocked.commit)(m); m.evidence = []; }), /requires live transfer evidence/u],
    ['a tampered SDK archive', async (dir) => {
      const archive = path.join(dir, 'vendor/iroha-js/iroha-iroha-js-0.0.3.tgz');
      const bytes = await fs.readFile(archive);
      bytes[64] ^= 1;
      await fs.writeFile(archive, bytes);
    }, /SHA-256/u],
    ['an incomplete evidence scope', (dir) => editJson(dir, manifestPath, (m) => m.evidencePolicy.transferPathFiles.pop()), /transferPathFiles must include/u],
    ['a foreign SDK dependency', (dir) => editJson(dir, 'package.json', (p) => (p.dependencies['@iroha/iroha-js'] = '0.0.3')), /must depend on @iroha\/iroha-js through/u],
    ['a different pinned Taira genesis', (dir) => editText(dir, 'src/consts/universalWallet.ts', (t) => t.replace(/networkId: 'hash:[^']+'/u, "networkId: 'hash:0000000000000000000000000000000000000000000000000000000000000001#2E2B'")), /pin the manifest Taira networkId/u],
    ['a different wire schema', (dir) => editText(dir, 'src/consts/universalWallet.ts', (t) => t.replaceAll('7ab5ff9c572efb316deac478f19209c5', '00'.repeat(16))), /schema hash/u],
    ['the other data model that the wallet speaks', (dir) => editText(dir, 'src/consts/universalWallet.ts', (t) => t.replace('transactionWire: IROHA_TRANSACTION_WIRES[4]', 'transactionWire: IROHA_TRANSACTION_WIRES[5]')), /data model version/u],
    ['Minamoto sends enabled by default', (dir) => editText(dir, 'src/consts/universalWallet.ts', (t) => t.replace(/(nexus: \{[^}]*enabledByDefault: )false/su, '$1true')), /Minamoto send profile must stay disabled/u],
    ['a different Minamoto endpoint', (dir) => editText(dir, 'src/consts/universalWallet.ts', (t) => t.replace('https://minamoto.sora.org', 'https://taira.sora.org')), /Minamoto deployment identity/u],
    ['a removed network gate', (dir) => editText(dir, 'src/util/releaseFeatures.ts', (t) => t.replace('chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId && ', '')), /Taira-only release/u],
    ['an unguarded estimate', (dir) => editText(dir, 'src/extension/background/extension-base/src/api/iroha/transfer.ts', (t) => t.replace('if (!isIrohaSendNetwork(', 'if (false && !isIrohaSendNetwork(')), /Taira-only release/u],
    ['Minamoto sends enabled in the manifest', (dir) => editJson(dir, manifestPath, (m) => (m.networks.nexus.releaseEnabled = true)), /Minamoto sends must stay disabled/u],
    ['the test peer in wallet source', (dir) => fs.writeFile(path.join(dir, 'src/util/peer.ts'), "export * from '@iroha/iroha-js-legacy/browser';\n"), /test-only Iroha SDK/u],
    ['an MCP call in wallet source', (dir) => fs.writeFile(path.join(dir, 'src/util/mcp.ts'), "export const url = 'https://taira.sora.org/v1/mcp';\n"), /calls Torii MCP/u],
    ['the global native-binding seam', (dir) => fs.writeFile(path.join(dir, 'src/util/seam.ts'), 'export const seam = globalThis.__IROHA_NATIVE_BINDING__;\n'), /native-binding seam/u],
    ['a codec outside the vendored SDK', (dir) => editText(dir, 'src/extension/background/extension-base/src/api/iroha/productionTransferCodec.ts', (t) => t.replace("from '@/util/irohaSdk'", "from './localCodec'")), /vendored @iroha\/iroha-js\/transaction-codec/u],
    ['an SDK selector without the reviewed SDK', (dir) => editText(dir, 'src/util/irohaSdk.ts', (t) => t.replace("from '@iroha/iroha-js/transaction-codec'", "from './localCodec'")), /vendored @iroha\/iroha-js\/transaction-codec/u],
    ['a missing SDK native redirect', (dir) => editText(dir, 'vite.config.shared.mjs', (t) => t.replaceAll('fearless-iroha-sdk-browser-binding', 'other-plugin')), /route the SDK native import/u],
  ];

  for (const [label, mutate, pattern] of cases) {
    const fixture = await createFixture();
    fixtures.push(fixture.directory);
    await mutate(fixture.directory);
    await expectFail(fixture.directory, pattern).catch((error) => {
      throw new Error(`${label}: ${error.message}`);
    });
  }

  const evidenceCases = [
    ['zero amount', { amount: '0' }, /invalid Taira XOR amount/u],
    ['fractional base unit', { amount: '0.0000000001' }, /invalid Taira XOR amount/u],
    ['wrong smoke fee', { fee: '0' }, /evidence fee/u],
    ['evidence from another Taira genesis', { networkId: 'hash:0000000000000000000000000000000000000000000000000000000000000001#2E2B' }, /another Taira genesis/u],
    ['a noncanonical transaction hash', { transactionHash: `${'ab'.repeat(31)}a0` }, /transactionHash is missing or malformed/u],
    ['an address of the other data model', { recipient: 'testQRecipient' }, /recipient is missing or malformed/u],
    ['a self-transfer', { recipient: 'testuSource' }, /distinct accounts/u],
    ['an unknown commit', { commit: '0'.repeat(40) }, /not an ancestor of HEAD/u],
    ['a future timestamp', { recordedAt: new Date(NOW + 60 * 60 * 1000).toISOString() }, /older than 30 days or in the future/u],
  ];

  for (const [label, overrides, pattern] of evidenceCases) {
    const fixture = await createFixture();
    fixtures.push(fixture.directory);
    await editJson(fixture.directory, manifestPath, readyManifest(fixture.commit, overrides));
    await expectFail(fixture.directory, pattern).catch((error) => {
      throw new Error(`${label}: ${error.message}`);
    });
  }

  // A local file present in Vite but absent from Git cannot be covered by a receipt.
  const missing = await createFixture();
  fixtures.push(missing.directory);
  git(missing.directory, 'rm', '--cached', 'src/util/nexusKey.ts');
  git(missing.directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'untrack');
  await editJson(missing.directory, manifestPath, readyManifest(git(missing.directory, 'rev-parse', 'HEAD')));
  await expectFail(missing.directory, /missing transfer file src\/util\/nexusKey\.ts/u);

  // Evidence recorded before a transfer-path change no longer describes the released code.
  const stale = await createFixture();
  fixtures.push(stale.directory);
  await editJson(stale.directory, manifestPath, readyManifest(stale.commit));
  await editText(stale.directory, 'src/util/irohaSdkBrowserBinding.ts', (t) => `${t}\n// changed\n`);
  await expectFail(stale.directory, /record fresh evidence/u);
  git(stale.directory, 'add', '.');
  await expectFail(stale.directory, /record fresh evidence/u);
  git(stale.directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'change');
  await expectFail(stale.directory, /record fresh evidence/u);

  console.log(`Iroha send readiness fixtures passed (${checks} checks)`);
  // Run the checked-in release gate after the independent fixture checks.
  await expectPass(rootDir, { now: Date.now() });
  console.log(`Iroha send readiness audit self-test passed (${checks} checks)`);
} finally {
  await Promise.all(fixtures.map((directory) => fs.rm(directory, { force: true, recursive: true })));
}
