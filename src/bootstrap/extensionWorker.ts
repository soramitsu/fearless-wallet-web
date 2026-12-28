function waitForActivation(worker: ServiceWorker): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state !== 'activated' && worker.state !== 'redundant') return;
      worker.removeEventListener('statechange', check);
      if (worker.state === 'activated') resolve();
      else reject(new Error('Wallet worker installation failed'));
    };

    worker.addEventListener('statechange', check);
    check();
  });
}

// Chrome can preserve the previous registration across a cold start with a
// replaced unpacked build. "ready" alone would resolve with that old worker.
export async function prepareExtensionWorker(script?: string): Promise<void> {
  // Firefox uses a background document. Watch builds have no bundle digest.
  if (!script || !/^background\.js\?build=[a-f0-9]{64}$/.test(script)) return;

  const url = new URL(script, location.href).href;
  const workers = navigator.serviceWorker;
  let registration = await workers.getRegistration();
  const current = registration?.installing ?? registration?.waiting ?? registration?.active;

  if (current?.scriptURL !== url) {
    registration = await workers.register(url, { type: 'module' });
  }

  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (worker?.scriptURL !== url) throw new Error('Unexpected wallet worker');
  await waitForActivation(worker);
}
