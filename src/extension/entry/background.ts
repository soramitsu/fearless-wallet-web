import * as runtime from './backgroundRuntime';
import { registerBackgroundListeners } from './backgroundBootstrap';

// A wallet page starting a replacement would otherwise keep the old worker
// active until that very page closes. Firefox runs this file in a document.
if ('skipWaiting' in globalThis) {
  const worker = globalThis as typeof globalThis & { skipWaiting(): Promise<void> };
  worker.addEventListener('install', (event: Event & { waitUntil(promise: Promise<void>): void }) => {
    event.waitUntil(worker.skipWaiting());
  });
}

// This entry is built separately, with the runtime import external. The runtime's
// transformed WASM readiness must not defer registration of MV3 wake listeners.
const ready = Promise.resolve((runtime as typeof runtime & { __tla?: Promise<void> }).__tla)
  .then(() => runtime.backgroundReady);

registerBackgroundListeners((globalThis.browser ?? globalThis.chrome) as typeof chrome, ready);
