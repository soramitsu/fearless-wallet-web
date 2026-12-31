import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const SRC = join(ROOT, 'src');
const ALIASES: [string, string][] = [
  ['@extension-base/', join(SRC, 'extension/background/extension-base/src/')],
  ['@/', `${SRC}/`],
];
const EXTENSIONS = ['', '.ts', '.vue', '.js', '.json', '/index.ts', '/index.js'];

// `import x from`, `import { x } from`, `import 'x'` and `export ... from`, but not `import type` or `import()`.
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\s)(?:[^;]*?\sfrom\s+)?['"]([^'"]+)['"]/gmu;

function scriptOf(file: string): string {
  const source = readFileSync(file, 'utf8');

  if (!file.endsWith('.vue')) return source;

  return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gu)].map(([, script]) => script).join('\n');
}

function resolveLocal(specifier: string, importer: string): string | undefined {
  const alias = ALIASES.find(([prefix]) => specifier.startsWith(prefix));
  const base = alias ? alias[1] + specifier.slice(alias[0].length) : specifier.startsWith('.') ? resolve(dirname(importer), specifier) : undefined;

  if (!base) return undefined;

  return EXTENSIONS.map((extension) => base.split('?')[0] + extension).find((candidate) => existsSync(candidate) && !candidate.endsWith('/'));
}

/** Every source file and package the module loads before it runs, following static imports only. */
function staticGraph(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [join(SRC, entry)];

  while (queue.length) {
    const file = queue.pop()!;

    if (files.has(file)) continue;
    files.add(file);
    if (!/\.(?:ts|vue|js)$/u.test(file)) continue;

    for (const [, specifier] of scriptOf(file).matchAll(STATIC_IMPORT)) {
      const local = resolveLocal(specifier, file);

      if (local) queue.push(local);
      else if (!specifier.startsWith('.') && !specifier.startsWith('@/') && !specifier.startsWith('@extension-base/'))
        packages.add(specifier);
    }
  }

  return { files: new Set([...files].map((file) => relative(SRC, file))), packages };
}

describe('what a popup start loads before the wallet appears', () => {
  const { files, packages } = staticGraph('bootstrap/mountApp.ts');

  it('follows the real startup graph', () => {
    // The walk reaches the router and the wallet home, or the checks below would pass for nothing.
    expect(files).toContain('router/routes.ts');
    expect(files).toContain('screens/wallet&asset/wallet/Wallet.vue');
    expect(files).toContain('screens/wallet&asset/asset/Asset.vue');
  });

  it('leaves the export, send and receive screens to their routes', () => {
    // Loaded at every start, these brought the TON and BIP-39 mnemonic libraries (every BIP-39 wordlist), @ton/core,
    // @ton/crypto, tweetnacl and the send form: ~1 MB of the ~3 MB the popup parsed before showing the wallet.
    for (const screen of [
      'screens/accounts/AccountsLayout.vue',
      'screens/accounts/ExportForm.vue',
      'screens/wallet&asset/SendForm.vue',
      'screens/wallet&asset/ReceiveForm.vue',
      'util/tonKeyring.ts',
      'helpers/receiveAddress.ts',
    ]) {
      expect(files, screen).not.toContain(screen);
    }
    for (const library of ['bip39', 'tonweb-mnemonic', '@ton/crypto', '@ton/core']) {
      expect([...packages].filter((name) => name === library || name.startsWith(`${library}/`)), library).toEqual([]);
    }
  });
});

describe('what the popup runs before its first paint', () => {
  it('carries no translation catalog', () => {
    // The startup surface's four strings brought the English and Russian catalogs (~160 KB) into the popup's first
    // script; the catalogs load with the wallet (src/locales), after the surface and the launch are on screen.
    const { files } = staticGraph('extension/entry/popup.ts');

    expect(files).toContain('bootstrap/startup.ts');
    expect([...files].filter((file) => file.endsWith('translation.json'))).toEqual([]);
  });
});
