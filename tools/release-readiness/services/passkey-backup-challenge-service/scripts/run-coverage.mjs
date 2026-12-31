import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import createInstrumenterPackage from 'istanbul-lib-instrument';
const { createInstrumenter } = createInstrumenterPackage;
import createCoverageMapPackage from 'istanbul-lib-coverage';
const { createCoverageMap } = createCoverageMapPackage;
import createContextPackage from 'istanbul-lib-report';
const { createContext } = createContextPackage;
import reports from 'istanbul-reports';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const output = resolve('coverage');
const raw = resolve(output, 'raw');
rmSync(raw, { recursive: true, force: true });
mkdirSync(raw, { recursive: true });
const files = readdirSync('src', { recursive: true }).filter(name => name.endsWith('.js')).sort();
assert(files.length, 'Production source inventory is empty');
const map = createCoverageMap({});
const hashes = {};
const modules = [];
const instrumenter = createInstrumenter({ esModules: true });
for (const name of files) {
  const path = resolve('src', name);
  const source = readFileSync(path, 'utf8');
  assert(!/istanbul\s+ignore/.test(source), `Unreviewed coverage exclusion: ${name}`);
  hashes[`src/${name}`] = createHash('sha256').update(source).digest('hex');
  // Seed AST statement/branch maps at zero before execution. Files that no test
  // loads remain in the denominator rather than silently disappearing.
  const code = instrumenter.instrumentSync(source, path);
  modules.push([path, { hash: hashes[`src/${name}`], code }]);
  map.addFileCoverage(instrumenter.lastFileCoverage());
}
const preload = pathToFileURL(resolve('scripts/coverage-register.mjs')).href;
const tests = readdirSync('test').filter(name => name.endsWith('.test.js')).sort().map(name => `test/${name}`);
assert(tests.length, 'Test inventory is empty');
// Workers and spawned servers reuse the exact code that seeded the counters.
// Bind it to this run, then remove it even when a child fails to start.
const temporary = mkdtempSync(resolve(output, 'instrumented-'));
let result;
try {
  const bundle = JSON.stringify(modules);
  const bundlePath = resolve(temporary, 'modules.json');
  writeFileSync(bundlePath, bundle, { flag: 'wx', mode: 0o600 });
  result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], {
    stdio: 'inherit', env: {
      ...process.env, SERVICE_COVERAGE_ROOT: root, SERVICE_COVERAGE_RAW: raw,
      SERVICE_COVERAGE_BUNDLE: bundlePath,
      SERVICE_COVERAGE_DIGEST: createHash('sha256').update(bundle).digest('hex'),
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`.trim(),
    },
  });
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
for (const name of readdirSync(raw)) map.merge(JSON.parse(readFileSync(resolve(raw, name), 'utf8')));
assert.deepEqual(map.files().sort(), files.map(name => resolve('src', name)).sort(), 'Unexpected coverage scope');
for (const [name, before] of Object.entries(hashes)) {
  assert.equal(createHash('sha256').update(readFileSync(name)).digest('hex'), before, `Source changed during run: ${name}`);
}
writeFileSync(resolve(output, 'source-hashes.json'), `${JSON.stringify(hashes, null, 2)}\n`);
const context = createContext({ dir: output, coverageMap: map });
for (const reporter of ['json', 'json-summary', 'lcovonly', 'text']) reports.create(reporter).execute(context);
if (result.error) throw result.error;
assert.equal(result.signal, null, `Test runner terminated by ${result.signal}`);
assert.equal(result.status, 0, 'Tests must pass before coverage can pass');
const summary = map.getCoverageSummary();
assert(summary.lines.total > 0 && summary.lines.pct >= 80, `Executable-line coverage ${summary.lines.pct}% is below 80%`);
console.log(`All ${files.length} production modules: ${summary.lines.covered}/${summary.lines.total} executable lines (${summary.lines.pct}%), ` +
  `${summary.branches.covered}/${summary.branches.total} branches (${summary.branches.pct}%)`);
