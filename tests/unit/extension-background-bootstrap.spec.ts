import { describe, expect, it, vi } from 'vitest';
import { PORT_CONTENT, PORT_EXTENSION } from '@extension-base/defaults';
import {
  registerBackgroundListeners,
  WALLET_STORAGE_UNAVAILABLE,
  type BackgroundRuntime,
} from '@/extension/entry/backgroundBootstrap';

function event() {
  const listeners: ((...args: unknown[]) => void)[] = [];
  return { addListener: vi.fn((listener) => listeners.push(listener)), emit: (...args: unknown[]) => listeners.forEach((listener) => listener(...args)) };
}

function fixture() {
  const api = {
    runtime: { onConnect: event(), onInstalled: event(), onUpdateAvailable: event(), reload: vi.fn() },
    alarms: { get: vi.fn().mockResolvedValue(undefined), create: vi.fn(), onAlarm: event() },
  };
  const runtime = { handleMessage: vi.fn().mockResolvedValue(undefined), onConnect: vi.fn(), onInstalled: vi.fn().mockResolvedValue(undefined), onAlarm: vi.fn() };
  const port = { name: PORT_EXTENSION, onMessage: event(), onDisconnect: event(), postMessage: vi.fn() };
  let resolve!: (value: BackgroundRuntime) => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<BackgroundRuntime>((yes, no) => { resolve = yes; reject = no; });
  registerBackgroundListeners(api as unknown as typeof chrome, ready);
  return { api, runtime, port, resolve, reject };
}

describe('synchronous extension background wake listeners', () => {
  it('captures a cold port and every early message before runtime initialization finishes', async () => {
    const f = fixture();
    expect(f.api.runtime.onConnect.addListener).toHaveBeenCalledOnce();
    f.api.runtime.onConnect.emit(f.port);
    const first = { id: 'first', message: 'pri(onboarding.isRequired)', request: {} };
    const second = { id: 'second', message: 'pri(keyring.hasMasterPassword)', request: {} };
    f.port.onMessage.emit(first);
    f.port.onMessage.emit(second);
    expect(f.runtime.handleMessage).not.toHaveBeenCalled();
    f.resolve(f.runtime);
    await vi.waitFor(() => expect(f.runtime.handleMessage).toHaveBeenCalledTimes(2));
    expect(f.runtime.handleMessage).toHaveBeenNthCalledWith(1, first, f.port);
    expect(f.runtime.handleMessage).toHaveBeenNthCalledWith(2, second, f.port);
  });

  it('captures install and alarm events during cold startup', async () => {
    const f = fixture();
    const details = { reason: 'install' };
    const alarm = { name: 'fearless-asset-discovery-sweep' };
    f.api.runtime.onInstalled.emit(details);
    f.api.alarms.onAlarm.emit(alarm);
    expect(f.runtime.onInstalled).not.toHaveBeenCalled();
    f.resolve(f.runtime);
    await vi.waitFor(() => expect(f.runtime.onInstalled).toHaveBeenCalledExactlyOnceWith(details));
    expect(f.runtime.onAlarm).toHaveBeenCalledExactlyOnceWith(alarm);
    expect(f.api.alarms.create).toHaveBeenCalledWith('fearless-asset-discovery-sweep', { periodInMinutes: 60 });
  });

  // The runtime keeps the wallet's connections open while a wallet page is open (WorkerSleepService).
  it('tells the runtime about each port before its messages, and when the port closes', async () => {
    const f = fixture();
    f.api.runtime.onConnect.emit(f.port);
    f.port.onMessage.emit({ id: 'first' });
    f.resolve(f.runtime);
    await vi.waitFor(() => expect(f.runtime.handleMessage).toHaveBeenCalledOnce());
    expect(f.runtime.onConnect).toHaveBeenCalledExactlyOnceWith(f.port, expect.any(Promise));
    expect(f.runtime.onConnect.mock.invocationCallOrder[0]).toBeLessThan(f.runtime.handleMessage.mock.invocationCallOrder[0]);
    const closed = vi.fn();
    void f.runtime.onConnect.mock.calls[0][1].then(closed);
    await Promise.resolve();
    expect(closed).not.toHaveBeenCalled();
    f.port.onDisconnect.emit();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it('reports a port that closed before the runtime loaded as already closed', async () => {
    const f = fixture();
    f.api.runtime.onConnect.emit(f.port);
    f.port.onDisconnect.emit();
    f.resolve(f.runtime);
    await vi.waitFor(() => expect(f.runtime.onConnect).toHaveBeenCalledOnce());
    await expect(f.runtime.onConnect.mock.calls[0][1]).resolves.toBeUndefined();
  });

  it('does not execute queued requests from a window that closed during initialization', async () => {
    const f = fixture();
    f.api.runtime.onConnect.emit(f.port);
    f.port.onMessage.emit({ id: 'closed' });
    f.port.onDisconnect.emit();
    f.resolve(f.runtime);
    await Promise.resolve();
    expect(f.runtime.handleMessage).not.toHaveBeenCalled();
  });

  it('reports initialization failure to an early request instead of leaving it unresolved', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const f = fixture();
      f.api.runtime.onConnect.emit(f.port);
      f.port.onMessage.emit({ id: 'failed' });
      f.reject(new Error('Initialization failed'));
      await vi.waitFor(() => expect(f.port.postMessage).toHaveBeenCalledWith({ id: 'failed', error: 'Initialization failed' }));
      expect(f.runtime.handleMessage).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('does not tell a site why the wallet could not start', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const f = fixture();
      f.port.name = PORT_CONTENT;
      f.api.runtime.onConnect.emit(f.port);
      f.port.onMessage.emit({ id: 'failed' });
      f.reject(new Error('disconnected from wss://node.example/fixture-key'));
      await vi.waitFor(() => expect(f.port.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 'failed', error: 'Wallet could not initialize.' }));
    } finally {
      log.mockRestore();
    }
  });

  it('answers a request with the storage error when the runtime cannot read the wallet', async () => {
    const f = fixture();
    f.runtime.handleMessage.mockRejectedValue(new Error(WALLET_STORAGE_UNAVAILABLE));
    f.api.runtime.onConnect.emit(f.port);
    f.port.onMessage.emit({ id: 'storage' });
    f.resolve(f.runtime);
    await vi.waitFor(() => expect(f.port.postMessage).toHaveBeenCalledWith({ id: 'storage', error: WALLET_STORAGE_UNAVAILABLE }));
  });

  it('handles an update notification synchronously while the runtime is loading', () => {
    const f = fixture();
    f.api.runtime.onUpdateAvailable.emit();
    expect(f.api.runtime.reload).toHaveBeenCalledOnce();
    f.resolve(f.runtime);
  });
});
