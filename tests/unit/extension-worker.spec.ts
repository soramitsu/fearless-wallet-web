import { afterEach, expect, it, vi } from 'vitest';
import { prepareExtensionWorker } from '@/bootstrap/extensionWorker';

const script = 'background.js?build=' + 'a'.repeat(64);
const url = new URL(script, location.href).href;
const worker = (scriptURL = url, state = 'activated') => Object.assign(new EventTarget(), { scriptURL, state });

function registration(active, installing = null) {
  const register = vi.fn();
  const getRegistration = vi.fn(async () => ({ active, installing }));
  vi.stubGlobal('navigator', { serviceWorker: { register, getRegistration } });
  return { register, getRegistration };
}

afterEach(() => vi.unstubAllGlobals());

it('leaves Firefox background documents and unversioned watch builds alone', async () => {
  const { getRegistration } = registration(null);
  await prepareExtensionWorker();
  await prepareExtensionWorker('background.js');
  expect(getRegistration).not.toHaveBeenCalled();
});

it('does not start another installation for an already current worker', async () => {
  const { register } = registration(worker());
  await prepareExtensionWorker(script);
  expect(register).not.toHaveBeenCalled();
});

it('replaces a cached worker once and waits for activation before continuing startup', async () => {
  const active = worker('chrome-extension://wallet/background.js');
  const installing = worker(url, 'installing');
  const { register } = registration(active);
  register.mockResolvedValue({ active, installing });
  const connect = vi.fn();
  const startup = prepareExtensionWorker(script).then(connect);
  await vi.waitFor(() => expect(register).toHaveBeenCalledExactlyOnceWith(url, { type: 'module' }));
  installing.state = 'installed';
  installing.dispatchEvent(new Event('statechange'));
  await Promise.resolve();
  expect(connect).not.toHaveBeenCalled();
  installing.state = 'activated';
  installing.dispatchEvent(new Event('statechange'));
  await startup;
  expect(connect).toHaveBeenCalledOnce();
});

it('joins an in-flight replacement and fails closed if Chrome discards it', async () => {
  const installing = worker(url, 'installing');
  const { register } = registration(worker('background.js'), installing);
  const startup = prepareExtensionWorker(script);
  await Promise.resolve();
  installing.state = 'redundant';
  installing.dispatchEvent(new Event('statechange'));
  await expect(startup).rejects.toThrow('installation failed');
  expect(register).not.toHaveBeenCalled();
});

it('rejects the wrong registration even when it is active', async () => {
  const active = worker('background.js');
  const { register } = registration(active);
  register.mockResolvedValue({ active });
  await expect(prepareExtensionWorker(script)).rejects.toThrow('Unexpected wallet worker');
});
