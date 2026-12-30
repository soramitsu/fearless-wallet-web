// Both the funded broadcast audit and the local Chrome release check must
// validate the files consumed by the build, even for a receipt from HEAD.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

const required = [
  'src/extension/background/extension-base/src/api/bitcoin/transfer.ts',
  'src/extension/background/extension-base/src/services/bitcoin-indexer-service/index.ts',
  'src/util/bitcoin.ts',
  'src/util/bitcoinDiscovery.ts',
  'src/util/bitcoinKeyring.ts',
  'src/util/bitcoinSend.ts',
  'src/util/bitcoinTransaction.ts',
];

function bitcoinSourceMatches(root, commit, files) {
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/u.test(commit) || !Array.isArray(files) ||
      !required.every((file) => files.includes(file)) || new Set(files).size !== files.length ||
      !files.every((file) => typeof file === 'string' && /^[A-Za-z0-9._/-]+$/u.test(file) &&
        file.split('/').every((part) => part && part !== '.' && part !== '..'))) return false;

  const git = (...args) => execFileSync('/usr/bin/git', ['-C', root, '--literal-pathspecs', ...args], {
    encoding: 'utf8',
    env: {
      PATH: '/usr/bin:/bin', HOME: '/', LANG: 'C', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000,
  });

  try {
    git('merge-base', '--is-ancestor', commit, 'HEAD');
    const entries = git('ls-tree', '-r', '-z', commit, '--', ...files).split('\0').filter(Boolean);

    if (entries.length !== files.length) return false;
    // Read the actual bytes as well. Git diff may ignore assume-unchanged
    // files or apply a clean filter that does not run during bundling.
    for (const entry of entries) {
      const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(entry);

      if (!match || !files.includes(match[2])) return false;
      const filename = path.join(root, match[2]);

      if (!lstatSync(filename).isFile()) return false;
      const bytes = readFileSync(filename);
      const objectId = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');

      if (objectId !== match[1]) return false;
    }
    git('diff', '--no-ext-diff', '--quiet', commit, 'HEAD', '--', ...files);
    git('diff', '--no-ext-diff', '--quiet', '--cached', commit, '--', ...files);
    git('diff', '--no-ext-diff', '--quiet', commit, '--', ...files);
    return true;
  } catch {
    return false;
  }
}

// The standalone artifact command checks source and receipt age offline.
// Release preparation separately authenticates the broadcast at the indexer.
function requireBitcoinReleaseSource(root) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'scripts/bitcoin-testnet-broadcast-evidence.json'), 'utf8'));

  if (manifest.status === 'blocked' && manifest.releaseEnabled === false) return;
  if (manifest.status !== 'ready' || manifest.releaseEnabled !== true ||
      !Array.isArray(manifest.evidence) || !manifest.evidence.length) {
    throw new Error('Bitcoin release needs a consistent manifest and funded testnet evidence');
  }
  const now = Date.now();

  for (const receipt of manifest.evidence) {
    const time = Date.parse(receipt?.timestamp);

    if (!Number.isFinite(time) || time > now + 5 * 60_000 || now - time > 7 * 86_400_000 ||
        new Date(time).toISOString().replace('.000Z', 'Z') !== receipt.timestamp) {
      throw new Error('Bitcoin broadcast evidence is outside the seven-day release window');
    }
  }
  if (!manifest.evidence.some((entry) => bitcoinSourceMatches(root, entry.commit, manifest.transferPathFiles))) {
    throw new Error('Bitcoin broadcast evidence does not match the release transfer files');
  }
}

export { bitcoinSourceMatches, requireBitcoinReleaseSource };
