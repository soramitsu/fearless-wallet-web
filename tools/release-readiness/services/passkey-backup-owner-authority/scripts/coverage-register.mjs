import { register } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

register('./coverage-loader.mjs', import.meta.url);
// NODE_OPTIONS propagates this collector to forked workers and CLI tests. A
// process killed without its exit event contributes no hits (conservative).
process.on('exit', () => {
  if (globalThis.__coverage__) {
    writeFileSync(join(process.env.SERVICE_COVERAGE_RAW, `${process.pid}-${randomUUID()}.json`),
      JSON.stringify(globalThis.__coverage__));
  }
});
