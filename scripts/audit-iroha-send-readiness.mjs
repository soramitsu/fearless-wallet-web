#!/usr/bin/env node

// Release gate for Iroha (Taira) sends in the browser extension.
//
// Offline it checks the readiness manifest against the vendored SDK, the pinned network and wire
// constants, the direct-Torii transport and the recorded evidence. A manifest may only claim
// `ready` with live transfer evidence produced by an ancestor commit whose transfer-path files are
// unchanged. `--live` additionally confirms on Taira that the genesis, global finality, and both
// sides of each recorded transfer still match the ledger.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';
import console from 'node:console';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = 'config/iroha-production-send-readiness.json';
const CONSTANTS_PATH = 'src/consts/universalWallet.ts';
const CODEC_PATH = 'src/extension/background/extension-base/src/api/iroha/productionTransferCodec.ts';
const VITE_CONFIG_PATH = 'vite.config.shared.mjs';
// Picks the SDK of a network's data model. Taira is written by the manifest's artifact.
const SDK_SELECTOR_PATH = 'src/util/irohaSdk.ts';
const NETWORK_ID = /^hash:[0-9A-F]{63}[13579BDF]#[0-9A-F]{4}$/u;
const TRANSACTION_HASH = /^[0-9a-f]{63}[13579bdf]$/u;
const QUANTITY = /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIVE_TIMEOUT_MS = 20_000;
const TAIRA_URL = 'https://taira.sora.org';
const TAIRA_XOR = '6TEAJqbb8oEPmLncoNiMRbLEK6tw';

class ReadinessError extends Error {}

function fail(message) {
  throw new ReadinessError(message);
}

function requireRecord(value, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${label} must be an object`);

  return value;
}

function requireString(value, label, pattern) {
  if (typeof value !== 'string' || !value || value !== value.trim() || (pattern && !pattern.test(value))) {
    fail(`${label} is missing or malformed`);
  }

  return value;
}

async function readText(root, relativePath) {
  try {
    return await fs.readFile(path.join(root, relativePath), 'utf8');
  } catch {
    fail(`${relativePath} is missing`);
  }
}

async function listSourceFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) files.push(...(await listSourceFiles(fullPath)));
    else if (/\.(?:ts|vue|js|mjs)$/u.test(entry.name)) files.push(fullPath);
  }

  return files;
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function validateManifestShape(manifest) {
  requireRecord(manifest, 'manifest');
  if (manifest.schemaVersion !== 2) fail('manifest schemaVersion must be 2');
  if (manifest.platform !== 'browser-extension') fail('manifest platform must be browser-extension');
  if (manifest.status !== 'blocked' && manifest.status !== 'ready') fail('manifest status must be blocked or ready');
  if (typeof manifest.releaseEnabled !== 'boolean') fail('manifest releaseEnabled must be a boolean');
  if (manifest.releaseEnabled !== (manifest.status === 'ready')) {
    fail('manifest releaseEnabled must be true exactly when status is ready');
  }
  if (!Array.isArray(manifest.blockers) || (manifest.status === 'ready' && manifest.blockers.length)) {
    fail('a ready manifest must have no blockers');
  }
  if (manifest.transport !== 'torii-rest') fail('manifest transport must be torii-rest');

  const networks = requireRecord(manifest.networks, 'networks');
  const taira = requireRecord(networks.taira, 'networks.taira');
  const nexus = requireRecord(networks.nexus, 'networks.nexus');

  if (taira.releaseEnabled !== manifest.releaseEnabled) fail('networks.taira.releaseEnabled must match releaseEnabled');
  requireString(taira.toriiBaseUrl, 'networks.taira.toriiBaseUrl', /^https:\/\/[^/?#\s]+$/u);
  if (taira.toriiBaseUrl !== TAIRA_URL || taira.feeAssetDefinitionId !== TAIRA_XOR) fail('wrong Taira endpoint or native XOR');
  requireString(taira.networkId, 'networks.taira.networkId', NETWORK_ID);
  if (taira.networkPrefix !== 369) fail('networks.taira.networkPrefix must be 369');
  requireString(taira.feeAssetDefinitionId, 'networks.taira.feeAssetDefinitionId', /^[1-9A-HJ-NP-Za-km-z]{20,64}$/u);
  if (nexus.releaseEnabled !== false || nexus.enabledByDefault !== false) {
    fail('SORA Minamoto sends must stay disabled until independently validated');
  }

  const artifact = requireRecord(manifest.artifact, 'artifact');

  requireString(artifact.package, 'artifact.package', /^@iroha\/iroha-js(?:-dm\d+)?$/u);
  requireString(artifact.path, 'artifact.path', /^vendor\/iroha-js\/[A-Za-z0-9._-]+\.tgz$/u);
  requireString(artifact.sha256, 'artifact.sha256', /^[0-9a-f]{64}$/u);
  requireString(artifact.sourceCommit, 'artifact.sourceCommit', COMMIT);
  if (!Number.isSafeInteger(artifact.bytes) || artifact.bytes <= 0) fail('artifact.bytes must be a positive integer');

  const wire = requireRecord(manifest.wire, 'wire');

  if (!Number.isSafeInteger(wire.dataModelVersion) || wire.dataModelVersion <= 0) fail('wire.dataModelVersion is malformed');
  requireString(wire.signedTransactionSchemaHash, 'wire.signedTransactionSchemaHash', /^[0-9a-f]{32}$/u);

  const policy = requireRecord(manifest.evidencePolicy, 'evidencePolicy');

  if (!Number.isSafeInteger(policy.maxAgeDays) || policy.maxAgeDays < 1 || policy.maxAgeDays > 90) {
    fail('evidencePolicy.maxAgeDays must be between 1 and 90');
  }
  if (!Array.isArray(policy.transferPathFiles) || policy.transferPathFiles.length === 0) {
    fail('evidencePolicy.transferPathFiles must list the transfer path');
  }
  for (const required of [CONSTANTS_PATH, CODEC_PATH, SDK_SELECTOR_PATH, VITE_CONFIG_PATH, 'src/util/releaseFeatures.ts',
    'src/extension/background/extension-base/src/api/iroha/transfer.ts',
    'src/extension/background/extension-base/src/services/iroha-torii-service/index.ts',
    'src/util/iroha.ts', 'src/util/irohaKeyring.ts', 'src/util/nexusKey.ts', 'src/util/irohaQuantity.ts', 'src/util/slip10Ed25519.ts',
    artifact.browserAddressBinding, artifact.path]) {
    if (!policy.transferPathFiles.includes(required)) fail(`transferPathFiles must include ${required}`);
  }
  if (!Array.isArray(manifest.evidence)) fail('manifest evidence must be an array');
  if (manifest.status === 'ready' && manifest.evidence.length === 0) fail('a ready manifest requires live transfer evidence');
  if (manifest.status === 'blocked' && manifest.evidence.length > 0 && manifest.releaseEnabled) {
    fail('blocked manifests cannot be release-enabled');
  }
}

async function auditArtifact(root, manifest) {
  const { artifact } = manifest;
  let bytes;

  try {
    bytes = await fs.readFile(path.join(root, artifact.path));
  } catch {
    fail(`${artifact.path} is missing`);
  }
  if (bytes.length !== artifact.bytes) fail(`${artifact.path} has ${bytes.length} bytes, expected ${artifact.bytes}`);

  const digest = createHash('sha256').update(bytes).digest('hex');

  if (digest !== artifact.sha256) fail(`${artifact.path} SHA-256 is ${digest}, expected ${artifact.sha256}`);

  const rootPackage = JSON.parse(await readText(root, 'package.json'));

  if (rootPackage.dependencies?.[artifact.package] !== `file:${artifact.path}`) {
    fail(`package.json must depend on ${artifact.package} through file:${artifact.path}`);
  }
}

async function auditSource(root, manifest) {
  const constants = await readText(root, CONSTANTS_PATH);
  const codec = await readText(root, CODEC_PATH);
  const selector = await readText(root, SDK_SELECTOR_PATH);
  const viteConfig = await readText(root, VITE_CONFIG_PATH);
  const { taira } = manifest.networks;

  const profile = constants.match(/taira: \{([^}]*)/su)?.[1] ?? '';
  if (!profile.includes(`networkId: '${taira.networkId}'`)) fail(`${CONSTANTS_PATH} must pin the manifest Taira networkId`);
  if (!constants.includes(`toriiBaseUrl: '${taira.toriiBaseUrl}'`)) fail(`${CONSTANTS_PATH} must use the manifest Taira Torii`);
  // Both data models report the same schema hash, so the profile must name its wire format.
  const { dataModelVersion, signedTransactionSchemaHash } = manifest.wire;
  if (!profile.includes(`transactionWire: IROHA_TRANSACTION_WIRES[${dataModelVersion}],`)) {
    fail(`${CONSTANTS_PATH} must pin the manifest data model version`);
  }
  if (!constants.includes(`  ${dataModelVersion}: { dataModelVersion: ${dataModelVersion}, signedTransactionSchemaHash: '${signedTransactionSchemaHash}' },`)) {
    fail(`${CONSTANTS_PATH} must pin the manifest signed-transaction schema hash`);
  }
  const { nexus } = manifest.networks;
  const minamoto = constants.match(/nexus: \{([^}]*)/su)?.[1] ?? '';
  if (!minamoto.includes('enabledByDefault: false,')) fail('Minamoto send profile must stay disabled by default');
  requireString(nexus.networkId, 'networks.nexus.networkId', NETWORK_ID);
  if (nexus.networkPrefix !== 753 || nexus.toriiBaseUrl !== 'https://minamoto.sora.org' || nexus.networkId === taira.networkId ||
      !minamoto.includes(`networkId: '${nexus.networkId}'`) || !minamoto.includes(`toriiBaseUrl: '${nexus.toriiBaseUrl}'`) ||
      !minamoto.includes(`chainDiscriminant: ${nexus.networkPrefix},`)) fail('Minamoto deployment identity mismatch');
  const features = await readText(root, 'src/util/releaseFeatures.ts');
  const transfer = await readText(root, 'src/extension/background/extension-base/src/api/iroha/transfer.ts');
  if (!features.includes('return chainId === UNIVERSAL_WALLET_IROHA_NETWORKS.taira.chainId && isIrohaTransfersEnabled();') ||
      !features.includes('return isIrohaSendNetwork(network.chainId);') ||
      transfer.split("if (!isIrohaSendNetwork(params.state.networkService.networkMap[params.networkKey]?.chainId)) throw new Error('iroha_transfer_disabled');").length !== 3) {
    fail('Iroha send and estimate must enforce Taira-only release evidence');
  }
  const sdkCodec = `${manifest.artifact.package}/transaction-codec`;
  if (!codec.includes("import { irohaSdk } from '@/util/irohaSdk';") || !selector.includes(`from '${sdkCodec}'`)) {
    fail(`${CODEC_PATH} must use the vendored ${sdkCodec}`);
  }
  if (!viteConfig.includes('fearless-iroha-sdk-browser-binding') || !viteConfig.includes(manifest.artifact.browserAddressBinding)) {
    fail(`${VITE_CONFIG_PATH} must route the SDK native import to ${manifest.artifact.browserAddressBinding}`);
  }
  await readText(root, manifest.artifact.browserAddressBinding);

  for (const file of await listSourceFiles(path.join(root, 'src'))) {
    const text = await fs.readFile(file, 'utf8');
    const relative = path.relative(root, file);

    if (text.includes('@iroha/iroha-js-legacy')) fail(`${relative} references the test-only Iroha SDK`);
    if (text.includes('/v1/mcp') || text.includes("'tools/call'")) fail(`${relative} calls Torii MCP; the wallet must use Torii REST`);
    if (text.includes('__IROHA_NATIVE_BINDING__')) fail(`${relative} reintroduces the global native-binding seam`);
  }
}

// What a payment looks like on the ledger's data model: its account IDs, and the fees the Taira smoke test accepts. On
// data model 5 the first payment of an account costs more, because it also records the account's key.
const PAYMENT_FORMATS = {
  4: { account: /^testu\S+$/u, fees: ['0.01'] },
  5: { account: /^testQ\S+$/u, fees: ['0.01', '0.01715'] },
};

function validatePayment(entry, { networks: { taira }, wire }, label) {
  const format = PAYMENT_FORMATS[wire.dataModelVersion] ?? fail(`no payment format is known for data model ${wire.dataModelVersion}`);


  requireRecord(entry, label);
  if (entry.network !== 'taira') fail(`${label}.network must be taira`);
  if (entry.networkId !== taira.networkId) fail(`${label} was recorded on another Taira genesis; record fresh evidence`);
  requireString(entry.transactionHash, `${label}.transactionHash`, TRANSACTION_HASH);
  if (!Number.isSafeInteger(entry.blockHeight) || entry.blockHeight < 1) fail(`${label}.blockHeight is malformed`);
  requireString(entry.amount, `${label}.amount`, QUANTITY);
  requireString(entry.fee, `${label}.fee`, QUANTITY);
  if (entry.amount === '0' || (entry.amount.split('.')[1]?.length ?? 0) > 9) fail('invalid Taira XOR amount');
  if (!format.fees.includes(entry.fee)) fail('evidence fee differs from the Taira smoke test');
  if (entry.assetDefinitionId !== taira.feeAssetDefinitionId) fail(`${label}.assetDefinitionId must be Taira XOR`);
  // An address in the format of another data model is no account of this ledger.
  requireString(entry.source, `${label}.source`, format.account);
  requireString(entry.recipient, `${label}.recipient`, format.account);
  if (entry.source === entry.recipient) fail(`${label} must transfer between distinct accounts`);
}

function auditEvidenceEntries(root, manifest, now) {
  const maxAgeMs = manifest.evidencePolicy.maxAgeDays * DAY_MS;
  const seen = new Set();

  for (const [index, entry] of manifest.evidence.entries()) {
    const label = `evidence[${index}]`;

    validatePayment(entry, manifest, label);
    if (seen.has(entry.transactionHash)) fail(`${label}.transactionHash is duplicated`);
    seen.add(entry.transactionHash);
    requireString(entry.commit, `${label}.commit`, COMMIT);
    requireString(entry.operator, `${label}.operator`);

    const recordedAt = Date.parse(requireString(entry.recordedAt, `${label}.recordedAt`));

    if (!Number.isFinite(recordedAt) || new Date(recordedAt).toISOString() !== entry.recordedAt) {
      fail(`${label}.recordedAt must be an exact UTC ISO timestamp`);
    }
    if (recordedAt > now + 5 * 60 * 1000 || now - recordedAt > maxAgeMs) {
      fail(`${label} is older than ${manifest.evidencePolicy.maxAgeDays} days or in the future`);
    }

    // The evidence must come from the code being released.
    try {
      git(root, ['merge-base', '--is-ancestor', entry.commit, 'HEAD']);
    } catch {
      fail(`${label}.commit is not an ancestor of HEAD`);
    }
    // Both staged and unstaged edits reach Vite, even when HEAD still matches the receipt.
    const files = manifest.evidencePolicy.transferPathFiles;
    // git diff alone ignores a new untracked module, even when Vite loads it.
    const tree = git(root, ['--literal-pathspecs', 'ls-tree', '-r', '-z', entry.commit, '--', ...files]);
    const tracked = new Set(
      tree.split('\0').filter((row) => /^100(?:644|755) blob /u.test(row)).map((row) => row.slice(row.indexOf('\t') + 1))
    );
    for (const file of files) {
      if (!tracked.has(file)) fail(`${label}.commit is missing transfer file ${file}; record fresh evidence`);
    }
    const changed = git(root, ['diff', '--name-only', entry.commit, '--', ...files]) ||
      git(root, ['diff', '--cached', '--name-only', entry.commit, '--', ...files]) ||
      git(root, ['diff', '--name-only', entry.commit, 'HEAD', '--', ...files]);

    if (changed) fail(`${label} predates transfer-path changes (${changed.split('\n').join(', ')}); record fresh evidence`);
  }
}

// Validate the independent settlement evidence on every page, including the
// recipient history. A single zero failure counter cannot establish coverage.
function checkRouting(headers, requirePublicRoute) {
  if (Array.from(headers.keys()).some(name => name.startsWith('x-iroha-fanout-routes-'))) {
    const attempted = headers.get('x-iroha-fanout-routes-attempted');
    if (!attempted || !/^[1-9]\d*$/u.test(attempted) || !Number.isSafeInteger(Number(attempted)) ||
        headers.get('x-iroha-fanout-routes-succeeded') !== attempted ||
        ['failed', 'denied', 'unavailable', 'not-found'].some(name => headers.get('x-iroha-fanout-routes-' + name) !== '0')) {
      fail('Incomplete Taira response (fanout)');
    }
  } else if (requirePublicRoute && (headers.get('x-iroha-route-lane-id') !== '0' ||
      headers.get('x-iroha-route-dataspace-id') !== '0' ||
      !['local', 'proxy', 'external'].includes(headers.get('x-iroha-routed-by')))) {
    fail('Incomplete Taira response (public route)');
  }
}

async function getJson(fetchFn, url, { requirePublicRoute = false } = {}) {
  const controller = new globalThis.AbortController();
  const timer = setTimeout(() => controller.abort(), LIVE_TIMEOUT_MS);

  try {
    const response = await fetchFn(url, {
      credentials: 'omit',
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    });
    if (response.ok) {
      if (response.status === 206 || response.headers.has('content-range')) fail('Incomplete Taira response (partial HTTP)');
      if (response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
        fail('Expected Taira JSON media type');
      }
      checkRouting(response.headers, requirePublicRoute);
    }
    const text = await response.text();

    return { body: text ? JSON.parse(text) : null, status: response.status };
  } finally {
    clearTimeout(timer);
  }
}

// A successful transaction can be unrelated to the claimed payment. Check the
// transfer on both accounts, including its time so old receipts cannot be redated.
async function checkHistory(fetchFn, entry, direction) {
  const outgoing = direction === 'outgoing';
  const account = outgoing ? entry.source : entry.recipient;
  const counterparty = outgoing ? entry.recipient : entry.source;
  const url = new URL(`/v1/accounts/${encodeURIComponent(account)}/history`, TAIRA_URL);
  const seen = new Set();

  url.searchParams.set('limit', '100');
  // Smoke tests use disposable accounts. Bound work even on a looping gateway.
  for (let page = 0; page < 5; page += 1) {
    const { status, body } = await getJson(fetchFn, url.href, { requirePublicRoute: true });

    if (status !== 200 || !Array.isArray(body?.items)) fail(`invalid ${direction} Taira history`);
    const matches = body.items.filter((row) => row?.tx_hash === entry.transactionHash &&
      row.type === 'TRANSFER' && row.direction === direction && row.account_id === account &&
      row.counterparty_account_id === counterparty && row.asset_definition_id === entry.assetDefinitionId &&
      row.amount === entry.amount && row.block_height === entry.blockHeight &&
      row.status === 'SUCCESS' && row.result_ok === true && Number.isSafeInteger(row.timestamp_ms) &&
      Math.abs(Date.parse(entry.recordedAt) - row.timestamp_ms) <= 5 * 60 * 1000);

    const cursor = body.next_cursor;

    if (cursor !== null && (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/u.test(cursor) || seen.has(cursor))) {
      fail(`invalid ${direction} Taira history cursor`);
    }
    if (matches.length === 1) return matches[0].timestamp_ms;
    if (matches.length > 1 || cursor === null) break;
    seen.add(cursor);
    url.searchParams.set('cursor', cursor);
  }
  fail(`cannot confirm ${direction} Taira transfer ${entry.transactionHash}`);
}

async function auditLive(manifest, fetchFn) {
  const { taira } = manifest.networks;
  const genesis = await getJson(fetchFn, `${taira.toriiBaseUrl}/v1/explorer/blocks/1`);

  if (genesis.status !== 200 || genesis.body?.height !== 1 || genesis.body?.prev_block_hash !== null ||
      genesis.body?.hash !== taira.networkId) {
    fail(`Taira genesis is ${genesis.body?.hash ?? `HTTP ${genesis.status}`}, expected ${taira.networkId}; Taira was reset`);
  }

  const capabilities = await getJson(fetchFn, `${taira.toriiBaseUrl}/v1/node/capabilities`);

  if (
    capabilities.status !== 200 ||
    capabilities.body?.data_model_version !== manifest.wire.dataModelVersion ||
    capabilities.body?.signed_transaction_schema_hash_hex !== manifest.wire.signedTransactionSchemaHash
  ) {
    fail('Taira no longer reports the wire format the vendored codec encodes');
  }

  for (const entry of manifest.evidence) await checkPayment(entry, fetchFn);
}

// A disposable smoke receipt can be checked before it is added to a manifest.
// Only auditIrohaSendReadiness checks the producing Git revision.
export async function verifyTairaSettlement(entry, fetchFn = globalThis.fetch) {
  const manifest = JSON.parse(await readText(ROOT_DIR, MANIFEST_PATH));

  validateManifestShape(manifest);
  validatePayment(entry, manifest, 'receipt');
  await auditLive({ ...manifest, evidence: [entry] }, fetchFn);
}

async function checkPayment(entry, fetchFn) {
  const status = await getJson(
    fetchFn,
    `${TAIRA_URL}/v1/pipeline/transactions/status?hash=${entry.transactionHash}&scope=global`
  );

  if (
    status.status !== 200 ||
    status.body?.resolved_from !== 'state' ||
    status.body?.status?.kind !== 'Applied' ||
    status.body?.scope !== 'global' ||
    status.body?.hash !== entry.transactionHash ||
    status.body?.status?.block_height !== entry.blockHeight
  ) {
    fail(`evidence transaction ${entry.transactionHash} is not state-resolved Applied on Taira`);
  }

  const outgoing = await checkHistory(fetchFn, entry, 'outgoing');
  const incoming = await checkHistory(fetchFn, entry, 'incoming');

  if (incoming !== outgoing) fail('Taira history timestamps disagree');
}

export async function auditIrohaSendReadiness({
  fetchFn = globalThis.fetch,
  live = false,
  now = Date.now(),
  requireReady = false,
  root = ROOT_DIR,
} = {}) {
  let manifest;

  try {
    manifest = JSON.parse(await readText(root, MANIFEST_PATH));
  } catch (error) {
    if (error instanceof ReadinessError) throw error;
    fail(`${MANIFEST_PATH} is not valid JSON`);
  }

  validateManifestShape(manifest);
  if (requireReady && manifest.status !== 'ready') fail(`${MANIFEST_PATH} is not ready: ${(manifest.blockers ?? []).join(', ')}`);
  await auditArtifact(root, manifest);
  await auditSource(root, manifest);
  auditEvidenceEntries(root, manifest, now);
  if (live) await auditLive(manifest, fetchFn);

  return {
    evidence: manifest.evidence.length,
    live,
    releaseEnabled: manifest.releaseEnabled,
    status: manifest.status,
  };
}

async function main(argv) {
  const options = { live: false, requireReady: false };

  for (const argument of argv) {
    if (argument === '--live') options.live = true;
    else if (argument === '--require-ready') options.requireReady = true;
    else {
      console.error(`[iroha-send-readiness][error] unknown argument ${argument}`);
      process.exit(2);
    }
  }

  try {
    const result = await auditIrohaSendReadiness(options);

    const liveResult = result.evidence > 0 ? ' live=verified' : ' live=network-only';

    console.log(
      `[iroha-send-readiness] ok: status=${result.status} releaseEnabled=${result.releaseEnabled} evidence=${result.evidence}${result.live ? liveResult : ''}`
    );
  } catch (error) {
    console.error(`[iroha-send-readiness][error] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
