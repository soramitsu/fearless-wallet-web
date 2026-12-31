import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';

import * as source from './bitcoin-transfer-source.mjs';

const { transferPathFiles: files } = JSON.parse(readFileSync(new URL('./bitcoin-testnet-broadcast-evidence.json', import.meta.url)));
const root = mkdtempSync(path.join(os.tmpdir(), 'bitcoin-source-test-'));
const git = (...args) => execFileSync('/usr/bin/git', ['-C', root, ...args], {
  encoding: 'utf8',
  env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
}).trim();
const commit = () => {
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'fixture');

  return git('rev-parse', 'HEAD');
};
let checks = 0;
function check(expected, revision, paths = files) {
  assert.equal(source.bitcoinSourceMatches(root, revision, paths), expected, 'source check ' + (checks + 1));
  checks += 1;
}

try {
  git('init', '-q');
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), file);
  }
  git('add', '.');
  const original = commit();
  const target = files[0];
  const file = path.join(root, target);

  check(true, original);
  check(false, '0'.repeat(40));
  for (const omitted of files) check(false, original, files.filter((name) => name !== omitted));
  for (const bad of [target, 'missing.ts', '/etc/passwd', '../outside', 'src/*']) check(false, original, [...files, bad]);
  writeFileSync(path.join(root, 'other'), 'other');
  git('add', 'other');
  const unrelated = commit();

  check(true, original);
  const manifest = path.join(root, 'scripts/bitcoin-testnet-broadcast-evidence.json');
  const checkRelease = (status, enabled, evidence, failure) => {
    writeFileSync(manifest, JSON.stringify({ status, releaseEnabled: enabled, transferPathFiles: files, evidence }));
    const checkSource = () => source.requireBitcoinReleaseSource(root);

    if (failure) assert.throws(checkSource, failure);
    else assert.doesNotThrow(checkSource);
    checks += 1;
  };
  const current = { timestamp: new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z'), commit: original };

  mkdirSync(path.dirname(manifest));
  checkRelease('blocked', false, []);
  checkRelease('blocked', true, [], /consistent manifest/u);
  checkRelease('ready', true, [], /consistent manifest/u);
  checkRelease('ready', true, [current]);
  checkRelease('ready', true, [{ ...current, commit: '0'.repeat(40) }], /release transfer files/u);
  for (const timestamp of ['invalid', '2020-01-01T00:00:00Z', '2999-01-01T00:00:00Z']) {
    checkRelease('ready', true, [current, { ...current, timestamp }], /seven-day release window/u);
  }
  writeFileSync(file, 'changed');
  checkRelease('ready', true, [current], /release transfer files/u);
  check(false, unrelated);
  git('update-index', '--assume-unchanged', target);
  check(false, unrelated);
  git('update-index', '--no-assume-unchanged', target);
  git('add', target);
  writeFileSync(file, target);
  check(false, unrelated);
  const changed = commit();

  check(false, original);
  check(false, changed);
  writeFileSync(file, 'changed');
  check(true, changed);
  git('rm', '--cached', '-q', target);
  const missing = commit();

  check(false, missing);
  check(false, changed);
  rmSync(file);
  symlinkSync(path.join(root, 'other'), file);
  git('add', target);
  check(false, commit());
  console.log(checks + ' Bitcoin transfer source checks passed');
} finally {
  rmSync(root, { recursive: true, force: true });
}
