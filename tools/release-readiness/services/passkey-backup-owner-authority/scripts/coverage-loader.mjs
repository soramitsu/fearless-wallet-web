import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = value => createHash('sha256').update(value).digest('hex');
const sourceRoot = `${process.env.SERVICE_COVERAGE_ROOT}${sep}src${sep}`;
const bundle = readFileSync(process.env.SERVICE_COVERAGE_BUNDLE);
if (digest(bundle) !== process.env.SERVICE_COVERAGE_DIGEST) {
  throw new Error('Coverage bundle changed before loading');
}
const modules = new Map(JSON.parse(bundle.toString('utf8')));

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (url.startsWith('file:') && result.format === 'module') {
    const path = fileURLToPath(url);
    if (path.startsWith(sourceRoot) && path.endsWith('.js')) {
      const prepared = modules.get(path);
      if (!prepared || digest(String(result.source)) !== prepared.hash) {
        throw new Error(`Coverage source changed before loading: ${path}`);
      }
      return { ...result, source: prepared.code };
    }
  }
  return result;
}
