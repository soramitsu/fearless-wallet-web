#!/usr/bin/env node

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

// @iroha/iroha-js 0.0.3 packed from hyperledger-iroha/iroha 0326eeb00625586512592b3970803255a96f2e4d
// (javascript/iroha_js); vendor/iroha-js/README.md records how to reproduce it.
export const VENDORED_IROHA_ARCHIVE = 'vendor/iroha-js/iroha-iroha-js-0.0.3.tgz';
export const VENDORED_IROHA_DEPENDENCY = `file:${VENDORED_IROHA_ARCHIVE}`;
export const VENDORED_IROHA_ARCHIVE_BYTES = 1_227_729;
export const VENDORED_IROHA_ARCHIVE_SHA256 = '6f62067af914ca5ed8b450ac7928daae4080972854e30a419f76b14ca4f822ba';
export const VENDORED_IROHA_FILE_COUNT = 285;
export const VENDORED_IROHA_VERSION = '0.0.3';

// Every release identifies itself as 0.0.3. Bind each installation to its own bytes.
const WALLET = {
  name: '@iroha/iroha-js',
  archive: VENDORED_IROHA_ARCHIVE,
  bytes: VENDORED_IROHA_ARCHIVE_BYTES,
  digest: VENDORED_IROHA_ARCHIVE_SHA256,
  files: VENDORED_IROHA_FILE_COUNT,
};
// Writes data model 5, which no pinned network runs yet. Packed from cf0ee26667fbf9a2fd8214e4104f4fee0846b923.
const WALLET_DM5 = {
  name: '@iroha/iroha-js-dm5',
  archive: 'vendor/iroha-js/iroha-iroha-js-0.0.3-cf0ee26667.tgz',
  bytes: 1_373_284,
  digest: '7fb8d3064823860f513ca9be4433aee9ce733c81919342e370c79d7a1401b1b7',
  files: 304,
};
const TEST_PEER = {
  name: '@iroha/iroha-js-legacy',
  archive: 'vendor/iroha-js/iroha-iroha-js-0.0.3-581c49d959.tgz',
  bytes: 1_082_778,
  digest: '1fefeae587873fed45821f4a59f7b5722eab72dcc161561ffa7ecdb97049dd41',
  files: 259,
};

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_PREFIX = 'package/';
// The wallet imports these entry points (NetworkId, browser cryptography and the transfer codec).
const REQUIRED_EXPORTS = {
  '.': { import: './dist/index.js', types: './index.d.ts' },
  './browser': {
    browser: './dist/browser.js',
    import: './dist/browser.js',
    types: './browser.d.ts',
  },
  './crypto': {
    browser: './dist/public/crypto.browser.js',
    import: './dist/public/crypto.js',
    types: './crypto.d.ts',
  },
  './transaction-codec': {
    browser: './dist/public/transactionCodec.js',
    import: './dist/public/transactionCodec.js',
    types: './transaction-codec.d.ts',
  },
};
// Without the wallet's address binding the SDK must still fail closed in browsers.
const BROWSER_NATIVE_FAILURE = 'Native binding required; the canonical Rust codec is unavailable in browsers';

function fail(message) {
  throw new Error(message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function readString(buffer, start, length) {
  const field = buffer.subarray(start, start + length);
  const nul = field.indexOf(0);
  return field.subarray(0, nul === -1 ? field.length : nul).toString('utf8');
}

function readOctal(buffer, start, length, label) {
  const source = readString(buffer, start, length).trim();
  if (!/^[0-7]+$/u.test(source)) fail(`archive ${label} is not canonical octal`);
  const value = Number.parseInt(source, 8);
  if (!Number.isSafeInteger(value) || value < 0) fail(`archive ${label} is outside the safe integer range`);
  return value;
}

function isZeroBlock(buffer) {
  return buffer.every((value) => value === 0);
}

function validateArchivePath(archivePath) {
  if (
    !archivePath.startsWith(PACKAGE_PREFIX) ||
    archivePath === PACKAGE_PREFIX ||
    archivePath.endsWith('/') ||
    archivePath.includes('\\') ||
    path.posix.isAbsolute(archivePath)
  ) {
    fail(`archive path is outside the package root: ${JSON.stringify(archivePath)}`);
  }
  const segments = archivePath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    fail(`archive path contains an unsafe segment: ${JSON.stringify(archivePath)}`);
  }
  if (path.posix.normalize(archivePath) !== archivePath) {
    fail(`archive path is not normalized: ${JSON.stringify(archivePath)}`);
  }
}

export function parseReviewedIrohaArchive(compressedArchive) {
  const archive = gunzipSync(compressedArchive);
  const files = new Map();
  let offset = 0;
  let foundEndMarker = false;

  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (isZeroBlock(header)) {
      foundEndMarker = true;
      if (!isZeroBlock(archive.subarray(offset))) fail('archive contains non-zero data after its end marker');
      break;
    }

    const storedChecksum = readOctal(header, 148, 8, 'header checksum');
    const checksumHeader = Buffer.from(header);
    checksumHeader.fill(0x20, 148, 156);
    const computedChecksum = checksumHeader.reduce((sum, value) => sum + value, 0);
    if (storedChecksum !== computedChecksum) fail('archive header checksum mismatch');

    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const archivePath = prefix ? `${prefix}/${name}` : name;
    validateArchivePath(archivePath);

    const type = header[156];
    if (type !== 0 && type !== 0x30) {
      fail(`archive contains a link or special-file entry: ${archivePath}`);
    }
    const size = readOctal(header, 124, 12, `entry size for ${archivePath}`);
    const contentStart = offset + 512;
    const contentEnd = contentStart + size;
    if (contentEnd > archive.length) fail(`archive entry is truncated: ${archivePath}`);

    const relativePath = archivePath.slice(PACKAGE_PREFIX.length);
    if (files.has(relativePath)) fail(`archive contains a duplicate path: ${archivePath}`);
    files.set(relativePath, Buffer.from(archive.subarray(contentStart, contentEnd)));

    offset = contentStart + Math.ceil(size / 512) * 512;
  }

  if (!foundEndMarker) fail('archive is missing its zero-block end marker');
  return files;
}

function parseJsonFile(files, relativePath) {
  const value = files.get(relativePath);
  if (!value) fail(`archive is missing ${relativePath}`);
  try {
    return JSON.parse(value.toString('utf8'));
  } catch (error) {
    fail(`${relativePath} is not valid JSON: ${error.message}`);
  }
}

function validatePackageContents(files, expectedCount) {
  if (files.size !== expectedCount) {
    fail(`archive has ${files.size} files, expected ${expectedCount}`);
  }
  if ([...files.keys()].some((relativePath) => relativePath.toLowerCase().endsWith('.node'))) {
    fail('archive must not contain a native .node binary');
  }

  const pkg = parseJsonFile(files, 'package.json');
  if (pkg.name !== '@iroha/iroha-js' || pkg.version !== VENDORED_IROHA_VERSION) {
    fail(`unexpected package identity ${pkg.name ?? '<missing>'}@${pkg.version ?? '<missing>'}`);
  }
  if (pkg.type !== 'module' || pkg.license !== 'Apache-2.0' || pkg.private !== false) {
    fail('package module, license, or publication metadata is unexpected');
  }
  for (const [exportName, expected] of Object.entries(REQUIRED_EXPORTS)) {
    if (!isDeepStrictEqual(pkg.exports?.[exportName], expected)) {
      fail(`package export ${exportName} differs from the reviewed ${VENDORED_IROHA_VERSION} surface`);
    }
  }
  if (
    !isDeepStrictEqual(pkg.browser, {
      './dist/authenticatedBlockProofs.js': './dist/authenticatedBlockProofs.browser.js',
      './dist/crypto.js': './dist/cryptoInternal.browser.js',
      './dist/cryptoHash.js': './dist/cryptoHash.browser.js',
      './dist/native.js': './dist/native.browser.js',
    })
  ) {
    fail('package browser remapping differs from the reviewed fail-closed mapping');
  }

  const nativeBrowser = files.get('dist/native.browser.js')?.toString('utf8');
  if (!nativeBrowser?.includes(BROWSER_NATIVE_FAILURE)) {
    fail('browser native shim is missing the reviewed fail-closed error');
  }
}

async function collectInstalledFiles(packageDirectory) {
  const rootStat = await fs.lstat(packageDirectory).catch(() => null);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
    fail(`installed package is missing or is not a regular directory: ${packageDirectory}`);
  }

  const files = new Map();
  async function visit(directory, prefix = '') {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = path.join(directory, entry.name);
      // Nested dependencies are separate packages pinned by yarn.lock, not part of this archive.
      if (relativePath === 'node_modules' && entry.isDirectory()) continue;
      if (entry.isSymbolicLink()) fail(`installed package contains a symlink: ${relativePath}`);
      if (entry.isDirectory()) await visit(fullPath, relativePath);
      else if (entry.isFile()) files.set(relativePath, await fs.readFile(fullPath));
      else fail(`installed package contains a special file: ${relativePath}`);
    }
  }
  await visit(packageDirectory);
  return files;
}

function compareInstalledPackage(archiveFiles, installedFiles) {
  const archivePaths = [...archiveFiles.keys()].sort();
  const installedPaths = [...installedFiles.keys()].sort();
  if (!isDeepStrictEqual(installedPaths, archivePaths)) {
    fail('installed package file inventory differs from the reviewed vendored archive');
  }
  for (const relativePath of archivePaths) {
    if (!archiveFiles.get(relativePath).equals(installedFiles.get(relativePath))) {
      fail(`installed package differs from the reviewed vendored archive: ${relativePath}`);
    }
  }
}

async function auditInstallation(auditRoot, pin) {
  const archivePath = path.join(auditRoot, pin.archive);
  const archiveStat = await fs.lstat(archivePath).catch(() => null);
  if (!archiveStat?.isFile() || archiveStat.isSymbolicLink()) {
    fail(`vendored archive is missing or is not a regular file: ${archivePath}`);
  }
  if (archiveStat.size !== pin.bytes) {
    fail(`${pin.name} vendored archive has ${archiveStat.size} bytes, expected ${pin.bytes}`);
  }

  const compressedArchive = await fs.readFile(archivePath);
  const archiveSha256 = sha256(compressedArchive);
  if (archiveSha256 !== pin.digest) {
    fail(`${pin.name} vendored archive SHA-256 is ${archiveSha256}, expected ${pin.digest}`);
  }
  const archiveFiles = parseReviewedIrohaArchive(compressedArchive);
  validatePackageContents(archiveFiles, pin.files);

  const installedDirectory = path.join(auditRoot, 'node_modules', pin.name);
  const installedFiles = await collectInstalledFiles(installedDirectory);
  try {
    compareInstalledPackage(archiveFiles, installedFiles);
  } catch (error) {
    fail(`${pin.name}: ${error.message}`);
  }

  return {
    archiveBytes: compressedArchive.length,
    archiveFileCount: archiveFiles.size,
    archivePath,
    archiveSha256,
    dependency: `file:${pin.archive}`,
    installedFileCount: installedFiles.size,
    version: VENDORED_IROHA_VERSION,
  };
}

export async function auditVendoredIrohaJsSdk({ auditRoot = rootDir } = {}) {
  const pkg = JSON.parse(await fs.readFile(path.join(auditRoot, 'package.json'), 'utf8'));
  if (pkg.dependencies?.[WALLET.name] !== VENDORED_IROHA_DEPENDENCY) {
    fail(`package.json must pin @iroha/iroha-js to ${VENDORED_IROHA_DEPENDENCY}`);
  }
  const dm5Dependency = `file:${WALLET_DM5.archive}`;
  if (pkg.dependencies?.[WALLET_DM5.name] !== dm5Dependency) {
    fail(`package.json must pin ${WALLET_DM5.name} to ${dm5Dependency}`);
  }
  const peerDependency = `file:${TEST_PEER.archive}`;
  if (pkg.devDependencies?.[TEST_PEER.name] !== peerDependency) {
    fail(`package.json devDependencies must pin ${TEST_PEER.name} to ${peerDependency}`);
  }
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const dependencies = pkg[section] ?? {};
    if (Object.hasOwn(dependencies, TEST_PEER.name) || Object.values(dependencies).includes(peerDependency)) {
      fail(`${TEST_PEER.name} is test-only and cannot appear in ${section}`);
    }
  }
  const wallet = await auditInstallation(auditRoot, WALLET);
  const dataModel5 = await auditInstallation(auditRoot, WALLET_DM5);
  const testPeer = await auditInstallation(auditRoot, TEST_PEER);
  return { ...wallet, dataModel5, testPeer };
}

async function main() {
  try {
    if (process.argv.length !== 2) fail('this audit accepts no path or digest overrides');
    const result = await auditVendoredIrohaJsSdk();
    console.log(`Verified ${WALLET_DM5.name} (${result.dataModel5.archiveFileCount} files, SHA-256 ${result.dataModel5.archiveSha256})`);
    console.log(`Verified test peer ${TEST_PEER.name} (${result.testPeer.archiveFileCount} files, SHA-256 ${result.testPeer.archiveSha256})`);
    console.log(
      `Vendored Iroha JS SDK audit passed: ${result.version}; ${result.archiveFileCount} files; ${result.archiveBytes} bytes; SHA-256 ${result.archiveSha256}; installed package matches exactly`
    );
  } catch (error) {
    console.error(`Vendored Iroha JS SDK audit failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
