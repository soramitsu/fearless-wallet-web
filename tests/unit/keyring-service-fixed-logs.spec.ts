import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The key service handles passwords, phrases and keys. Its logs are fixed lines: an error object can carry a
// library's message, a record or a stack with private values, so none is ever passed to the console.
const ROOT = join(__dirname, '../../src/extension/background/extension-base/src/services/keyring-service');
const CALL = /console\.(?:error|warn|info|log|debug)\b/g;
// One plain string and nothing else: no second argument, no template and no concatenation.
const FIXED = /^console\.(?:error|warn|info|log|debug)\(\s*(['"])[^'"`$\\]*\1\s*\)/;

function logsAValue(line: string): boolean {
  return [...line.matchAll(CALL)].some(({ index }) => !FIXED.test(line.slice(index)));
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:ts|js)$/.test(entry.name) ? [path] : [];
  });
}

describe('key service logs', () => {
  it('logs only fixed text, never an error object or value', () => {
    const found = sources(ROOT).flatMap((path) => readFileSync(path, 'utf8').split('\n')
      .map((line, index) => ({ at: `${path.slice(ROOT.length + 1)}:${index + 1}`, line: line.trim() }))
      .filter(({ line }) => logsAValue(line)));
    expect(found).toEqual([]);
  });
});
