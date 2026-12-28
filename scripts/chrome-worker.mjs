import { createHash } from 'node:crypto';

// The small MV3 entry imports a separately bundled runtime. A change to either
// must give Chrome a new registration even when the manifest version is unchanged.
export function chromeWorkerScript(bootstrap, runtime) {
  const build = createHash('sha256').update(bootstrap).update(runtime).digest('hex');
  return `background.js?build=${build}`;
}
