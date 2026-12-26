#!/usr/bin/env node

import assert from 'node:assert/strict';
import console from 'node:console';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import {
  auditVendoredIrohaJsSdk,
  parseReviewedIrohaArchive,
  VENDORED_IROHA_ARCHIVE,
  VENDORED_IROHA_DEPENDENCY,
  VENDORED_IROHA_FILE_COUNT,
} from './audit-vendored-iroha-js-sdk.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'fearless-vendored-iroha-audit-test-'));
const fixtureArchive = path.join(temporaryDirectory, VENDORED_IROHA_ARCHIVE);
const installedDirectory = path.join(temporaryDirectory, 'node_modules/@iroha/iroha-js');
const peer = '@iroha/iroha-js-legacy';
const peerArchive = 'vendor/iroha-js/iroha-iroha-js-0.0.3-581c49d959.tgz';
const peerDependency = `file:${peerArchive}`;
const installedPeer = path.join(temporaryDirectory, 'node_modules', peer);
const dm5 = '@iroha/iroha-js-dm5';
const dm5Archive = 'vendor/iroha-js/iroha-iroha-js-0.0.3-cf0ee26667.tgz';
const dm5Dependency = `file:${dm5Archive}`;
const installedDm5 = path.join(temporaryDirectory, 'node_modules', dm5);

async function writePackageJson(dependency = VENDORED_IROHA_DEPENDENCY, devPeer = peerDependency, extra = {}, dm5Pin = dm5Dependency) {
  await fs.writeFile(
    path.join(temporaryDirectory, 'package.json'),
    JSON.stringify({
      dependencies: { '@iroha/iroha-js': dependency, ...(dm5Pin ? { [dm5]: dm5Pin } : {}), ...extra },
      devDependencies: devPeer ? { [peer]: devPeer } : {},
    })
  );
}

async function installFixture(archive, directory) {
  const fixture = path.join(temporaryDirectory, archive);
  await fs.copyFile(path.join(rootDir, archive), fixture);
  const archiveFiles = parseReviewedIrohaArchive(await fs.readFile(fixture));
  for (const [relativePath, contents] of archiveFiles) {
    const destination = path.join(directory, relativePath);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, contents);
  }
  return archiveFiles;
}

try {
  await fs.mkdir(path.dirname(fixtureArchive), { recursive: true });
  await writePackageJson();
  const archiveFiles = await installFixture(VENDORED_IROHA_ARCHIVE, installedDirectory);
  const dm5Files = await installFixture(dm5Archive, installedDm5);
  const peerFiles = await installFixture(peerArchive, installedPeer);

  const audit = () => auditVendoredIrohaJsSdk({ auditRoot: temporaryDirectory });
  const result = await audit();
  assert.equal(result.archiveFileCount, VENDORED_IROHA_FILE_COUNT);
  assert.equal(result.installedFileCount, VENDORED_IROHA_FILE_COUNT);

  // Link each extracted wallet package under browser conditions. Never run candidate code.
  // A historical 0.0.3 lacked NetworkId and both batch APIs despite passing the archive checks.
  for (const [name, files] of [['@iroha/iroha-js', archiveFiles], [dm5, dm5Files]]) {
    const linked = await build({
      absWorkingDir: temporaryDirectory,
      stdin: {
        resolveDir: temporaryDirectory,
        contents: `
          export { NetworkId } from '${name}/browser';
          export { generateKeyPair, sign } from '${name}/crypto';
          export {
            browserTransactionPayloadHashHex, buildBrowserExecutableBatchPayload, buildBrowserTransferPayload,
            finalizeBrowserSignedTransaction, validateBrowserExecutableBatchSignable, validateBrowserTransferSignable
          } from '${name}/transaction-codec';
        `,
      },
      // The data model 5 SDK needs newer @noble packages than the wallet; yarn installs them beside it.
      nodePaths: [path.join(rootDir, 'node_modules', name, 'node_modules'), path.join(rootDir, 'node_modules')],
      platform: 'browser',
      bundle: true,
      write: false,
      format: 'esm',
      metafile: true,
    });
    assert.equal(Object.values(linked.metafile.outputs)[0].exports.length, 9);
    // Do not let a fallback through nodePaths cover up a broken archive.
    const { exports: entrypoints } = JSON.parse(files.get('package.json'));
    for (const entrypoint of ['./browser', './crypto', './transaction-codec']) {
      const entry = path.posix.join('node_modules', name, entrypoints[entrypoint].browser);
      assert.ok(Object.hasOwn(linked.metafile.inputs, entry), `Expected packaged browser entry ${entry}`);
    }
  }

  const dm5Manifest = path.join(installedDm5, 'package.json');
  await fs.appendFile(dm5Manifest, '\n');
  await assert.rejects(audit, /iroha-js-dm5: installed package differs from the reviewed vendored archive/u);
  await fs.writeFile(dm5Manifest, dm5Files.get('package.json'));
  assert.equal(result.dataModel5.installedFileCount, 304);
  for (const pin of [null, VENDORED_IROHA_DEPENDENCY]) {
    await writePackageJson(undefined, undefined, {}, pin);
    await assert.rejects(audit, /must pin @iroha\/iroha-js-dm5/u);
  }
  await writePackageJson();

  const peerManifest = path.join(installedPeer, 'package.json');
  await fs.appendFile(peerManifest, '\n');
  await assert.rejects(audit, /installed package differs from the reviewed vendored archive/u);
  await fs.writeFile(peerManifest, peerFiles.get('package.json'));
  assert.equal(result.testPeer.installedFileCount, 259);
  assert.notEqual(result.testPeer.archiveSha256, result.archiveSha256);

  await writePackageJson(undefined, null);
  await assert.rejects(audit, /devDependencies must pin @iroha\/iroha-js-legacy/u);
  await writePackageJson(undefined, VENDORED_IROHA_DEPENDENCY);
  await assert.rejects(audit, /devDependencies must pin @iroha\/iroha-js-legacy/u);
  await writePackageJson(undefined, peerDependency, { [peer]: peerDependency });
  await assert.rejects(audit, /test-only/u);
  await writePackageJson();

  const peerFixture = path.join(temporaryDirectory, peerArchive);
  const peerBytes = await fs.readFile(peerFixture);
  peerBytes[32] ^= 0x01;
  await fs.writeFile(peerFixture, peerBytes);
  await assert.rejects(audit, /vendored archive SHA-256/u);
  await fs.copyFile(path.join(rootDir, peerArchive), peerFixture);

  const installedManifest = path.join(installedDirectory, 'package.json');
  await fs.appendFile(installedManifest, '\n');
  await assert.rejects(
    auditVendoredIrohaJsSdk({ auditRoot: temporaryDirectory }),
    /installed package differs from the reviewed vendored archive/u
  );
  await fs.writeFile(installedManifest, archiveFiles.get('package.json'));

  await writePackageJson('https://example.invalid/iroha-js.tgz');
  await assert.rejects(
    auditVendoredIrohaJsSdk({ auditRoot: temporaryDirectory }),
    /package\.json must pin @iroha\/iroha-js/u
  );
  await writePackageJson();

  const tamperedArchive = await fs.readFile(fixtureArchive);
  tamperedArchive[32] ^= 0x01;
  await fs.writeFile(fixtureArchive, tamperedArchive);
  await assert.rejects(auditVendoredIrohaJsSdk({ auditRoot: temporaryDirectory }), /vendored archive SHA-256/u);

  console.log('Vendored Iroha JS SDK audit self-test passed for both wallet SDKs and the test peer');
} finally {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}
