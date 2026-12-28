import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { chromeWorkerScript } from './chrome-worker.mjs';
import { resolveBuildNodeEnv } from './build-node-env.mjs';
import { createFirefoxBuildLogPolicy, polkadotIifePackageInfoPlugin } from './firefox-build-warning-policy.mjs';
import { auditSoraDependencyRemoval } from './audit-sora-dependency-removal.mjs';
import { auditKeyExfiltrationDirectory } from './audit-key-exfiltration.mjs';
import { readReleaseTransferFlags } from './release-transfer-flags.mjs';
import { copyLicenseAssets } from './copy-license-assets.mjs';

const require = createRequire(import.meta.url);
const makeManifest = require('../src/extension/makeManifest.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const watch = args.has('--watch');
const modeIndex = process.argv.indexOf('--mode');
const mode = modeIndex === -1 ? 'production' : process.argv[modeIndex + 1];
const browser = process.env.EXTENSION_TYPE || 'chrome';
const outputDir = process.env.OUTPUT_DIR || browser;
const outDir = path.resolve(root, 'dist/extension', outputDir);
export const PRODUCTION_RELEASE_FLAGS = Object.freeze({
  ...readReleaseTransferFlags(root),
  VUE_APP_ENABLE_IROHA_CONNECT: 'true',
  VUE_APP_ENABLE_SOLANA_TRANSFERS: 'true',
  VUE_APP_EXTENSION_SMOKE: 'false',
  VUE_APP_PORTFOLIO_DASHBOARD: 'true',
  VUE_APP_TEST_ONLY: 'false',
});

export function enforceProductionReleaseEnvironment(environment, buildMode, targetBrowser = environment.EXTENSION_TYPE || 'chrome') {
  if (buildMode === 'production') {
    Object.assign(environment, PRODUCTION_RELEASE_FLAGS);
    // The shipped OAuth client is registered for Chrome's redirect identity.
    // Keep Firefox backup unavailable until its own OAuth configuration is verified.
    if (targetBrowser === 'firefox') environment.OAUTH_CLIENT_ID = '';
  }
  return environment;
}

// Gives this build one NODE_ENV (resolveBuildNodeEnv) before it loads Vite. Left unset, Vite sets it to `production`
// during the first build, the popup's: the popup then read the development chain list and feature config while the
// worker and the content scripts, built later, read the production ones. Vue also picks its development or production
// template compiler from NODE_ENV once, when it is first loaded (vue/index.js, @vue/compiler-core/index.js), and
// vite.config.shared.mjs loads it through @vitejs/plugin-vue, so this script loads both only after the pin
// (loadBuildToolchain).
export function pinBuildNodeEnv(environment, buildMode) {
  environment.NODE_ENV = resolveBuildNodeEnv(buildMode, environment);
  return environment.NODE_ENV;
}

// Vite and the shared Vite config, loaded by run() after pinBuildNodeEnv.
let build;
let createLogger;
let commonViteConfig;

export async function loadBuildToolchain() {
  const [vite, shared] = await Promise.all([import('vite'), import('../vite.config.shared.mjs')]);

  return { build: vite.build, createLogger: vite.createLogger, commonViteConfig: shared.commonViteConfig };
}

// Records which source the artifact was built from so the release audit can
// reject stale or foreign ZIPs. A tree without its own Git metadata is recorded
// as unknown and can never pass the release audit.
export function readSourceProvenance(sourceRoot) {
  const git = (args) =>
    execFileSync('git', ['-C', sourceRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

  try {
    if (realpathSync(git(['rev-parse', '--show-toplevel'])) !== realpathSync(sourceRoot)) {
      return { sourceCommit: null, sourceDirty: null };
    }
    return {
      sourceCommit: git(['rev-parse', 'HEAD']),
      sourceDirty: git(['status', '--porcelain=v1', '--untracked-files=all']).length > 0,
    };
  } catch {
    return { sourceCommit: null, sourceDirty: null };
  }
}

// A commit or file change while the build runs means the artifact matches
// neither snapshot exactly, so it is recorded as dirty.
export function combineSourceProvenance(before, after) {
  if (before.sourceCommit === null) return before;
  return {
    sourceCommit: before.sourceCommit,
    sourceDirty: before.sourceDirty || after.sourceDirty !== false || after.sourceCommit !== before.sourceCommit,
  };
}

async function sha256File(file) {
  return createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex');
}

// Only Chrome packages carry Git provenance, because only the Chrome release
// audit binds a package to its source commit. AMO reviewers rebuild a Firefox
// package from a source archive that has no Git metadata and diff it against
// the uploaded XPI, so nothing in a Firefox package may depend on Git.
export async function createExtensionBuildMetadata({ browser, mode, environment, sourceRoot, sourceBefore }) {
  const sourceProvenance =
    browser === 'chrome' ? combineSourceProvenance(sourceBefore, readSourceProvenance(sourceRoot)) : null;

  return {
    browser,
    mode,
    releaseFlags: Object.fromEntries(Object.keys(PRODUCTION_RELEASE_FLAGS).map((key) => [key, environment[key] ?? ''])),
    schemaVersion: 2,
    ...(sourceProvenance && {
      sourceCommit: sourceProvenance.sourceCommit,
      sourceDirty: sourceProvenance.sourceDirty,
    }),
    yarnLockSha256: await sha256File(path.resolve(sourceRoot, 'yarn.lock')),
  };
}

function withBuild(overrides, configOptions = {}) {
  const { buildTarget, normalizePolkadotPackageInfo = false, ...sharedConfigOptions } = configOptions;
  const config = commonViteConfig({
    mode,
    outDir,
    emptyOutDir: false,
    publicDir: false,
    ...sharedConfigOptions,
  });
  const gateProductionWarnings = mode === 'production' && !watch;

  if (gateProductionWarnings && !buildTarget) {
    throw new Error('production extension builds must name a warning-policy target');
  }
  const buildLogPolicy = gateProductionWarnings
    ? createFirefoxBuildLogPolicy({ buildTarget, rootDir: root, baseLogger: createLogger() })
    : null;

  return {
    ...config,
    configFile: false,
    ...(buildLogPolicy ? { customLogger: buildLogPolicy.logger } : {}),
    base: './',
    plugins: [...config.plugins, ...(normalizePolkadotPackageInfo ? [polkadotIifePackageInfoPlugin()] : [])],
    build: {
      ...config.build,
      minify: mode === 'production',
      watch: watch ? {} : null,
      ...overrides,
      rollupOptions: {
        ...config.build.rollupOptions,
        ...(overrides.rollupOptions || {}),
        ...(buildLogPolicy ? { onLog: buildLogPolicy.onLog } : {}),
        output: {
          ...config.build.rollupOptions.output,
          ...(overrides.rollupOptions?.output || {}),
        },
      },
    },
  };
}

function manualVendorChunk(id) {
  const normalizedId = id.split(path.sep).join('/');
  const marker = '/node_modules/';
  const markerIndex = normalizedId.lastIndexOf(marker);

  if (markerIndex === -1) return undefined;

  const packagePath = normalizedId.slice(markerIndex + marker.length);
  const [scopeOrName, scopedName] = packagePath.split('/');
  const packageName = scopeOrName.startsWith('@') ? `${scopeOrName}/${scopedName}` : scopeOrName;

  return `vendor/${packageName.replace(/^@/, '').replace('/', '-')}`;
}

async function copyRecursive(from, to) {
  await fs.mkdir(to, { recursive: true });
  const entries = await fs.readdir(from, { withFileTypes: true });

  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);

    if (entry.isDirectory()) await copyRecursive(source, target);
    else await fs.copyFile(source, target);
  }
}

async function writeStaticAssets(sourceBefore) {
  await copyLicenseAssets({ sourceRoot: root, outDir });
  await copyRecursive(path.resolve(root, 'public/icons'), path.join(outDir, 'icons'));
  await fs.copyFile(path.resolve(root, 'public/favicon.ico'), path.join(outDir, 'favicon.ico'));
  const manifest = makeManifest(browser);
  // Watch mode starts independent writers and has no final pair of bundles to fingerprint.
  if (browser === 'chrome' && !watch) {
    manifest.background.service_worker = chromeWorkerScript(
      await fs.readFile(path.join(outDir, 'background.js')),
      await fs.readFile(path.join(outDir, 'background-runtime.js'))
    );
  }
  await fs.writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const metadata = await createExtensionBuildMetadata({
    browser,
    mode,
    environment: process.env,
    sourceRoot: root,
    sourceBefore,
  });
  await fs.writeFile(path.join(outDir, 'extension-build-metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  if (process.env.VUE_APP_EXTENSION_SMOKE === 'true') {
    await fs.writeFile(
      path.join(outDir, 'smoke-control.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>Fearless extension smoke control</title></head><body></body></html>\n'
    );
  }
}

// The extension pages. Chrome also gets the side panel, which loads the same entry as the popup.
const htmlPages = browser === 'chrome' ? ['popup', 'sidepanel'] : ['popup'];

async function normalizeExtensionPages() {
  for (const page of htmlPages) {
    const html = await fs.readFile(path.join(outDir, `src/extension/${page}.html`), 'utf8');

    await fs.writeFile(path.join(outDir, `${page}.html`), html.replaceAll('../../', './'));
  }
}

async function run() {
  enforceProductionReleaseEnvironment(process.env, mode, browser);
  pinBuildNodeEnv(process.env, mode);
  ({ build, createLogger, commonViteConfig } = await loadBuildToolchain());
  auditSoraDependencyRemoval(root);
  await auditKeyExfiltrationDirectory(path.join(root, 'src'));
  const sourceBefore = readSourceProvenance(root);
  if (!watch) await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  await build(
    withBuild(
      {
        outDir,
        rollupOptions: {
          input: Object.fromEntries(htmlPages.map((page) => [page, path.resolve(root, `src/extension/${page}.html`)])),
        },
      },
      { buildTarget: 'popup', nativeAsyncModules: true }
    )
  );
  await normalizeExtensionPages();

  await build(
    withBuild(
      {
        rollupOptions: {
          input: {
            background: path.resolve(root, 'src/extension/entry/backgroundRuntime.ts'),
          },
          preserveEntrySignatures: 'strict',
          output: {
            entryFileNames: 'background-runtime.js',
            chunkFileNames: 'chunks/background-[name]-[hash].js',
            manualChunks: manualVendorChunk,
          },
        },
      },
      { buildTarget: 'background' }
    )
  );

  // Keep MV3 wake listeners outside the async WASM dependency transform. Static
  // imports work in extension workers; dynamic import() is unsupported there.
  const bootstrapConfig = withBuild(
    {
      rollupOptions: {
        input: path.resolve(root, 'src/extension/entry/background.ts'),
        output: {
          entryFileNames: 'background.js',
        },
      },
    },
    { buildTarget: 'background', asyncWasm: false }
  );
  bootstrapConfig.plugins.push({
    name: 'external-background-runtime',
    enforce: 'pre',
    resolveId(source) {
      if (source === './backgroundRuntime') return { id: './background-runtime.js', external: true };
    },
  });
  await build(bootstrapConfig);

  for (const [entryName, globalName] of [
    ['content', 'FearlessContentScript'],
    ['page', 'FearlessInjectedPage'],
  ]) {
    await build(
      withBuild(
        {
          lib: {
            entry: path.resolve(root, `src/extension/entry/${entryName}.ts`),
            name: globalName,
            formats: ['iife'],
            fileName: () => `${entryName}.js`,
          },
          rollupOptions: {
            output: {
              entryFileNames: `${entryName}.js`,
            },
          },
        },
        {
          asyncWasm: false,
          buildTarget: entryName,
          normalizePolkadotPackageInfo: true,
        }
      )
    );
  }

  await writeStaticAssets(sourceBefore);
  if (!watch) await auditKeyExfiltrationDirectory(outDir);

  if (watch) {
    console.info(`Watching extension build in ${outDir}`);
    process.stdin.resume();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
