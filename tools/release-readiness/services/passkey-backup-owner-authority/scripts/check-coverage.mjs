import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, relative, extname } from 'node:path';

// Node reports only loaded modules. Require every production JS module to be
// represented so an untested file cannot silently disappear from the gate.
const records = readFileSync('coverage/lcov.info', 'utf8').split('end_of_record');
const files = new Set();
let found = 0, hit = 0;
for (const record of records) {
  const fields = Object.fromEntries(record.split('\n').filter(line => line.includes(':')).map(line => {
    const at = line.indexOf(':');
    return [line.slice(0, at), line.slice(at + 1)];
  }));
  if (!fields.SF) continue;
  const file = relative(process.cwd(), resolve(fields.SF));
  assert(file.startsWith('src/'), `Unexpected coverage input: ${file}`);
  files.add(file);
  found += Number(fields.LF ?? 0);
  hit += Number(fields.LH ?? 0);
}
const expected = readdirSync('src', { recursive: true }).filter(file => extname(file) === '.js').map(file => `src/${file}`);
assert.deepEqual([...files].sort(), expected.sort(), 'Every production module must be included');
assert(found > 0 && hit / found >= 0.8, `Line coverage ${hit}/${found} is below 80%`);
console.log(`All ${files.size} production modules included: ${hit}/${found} lines (${(100 * hit / found).toFixed(2)}%)`);
