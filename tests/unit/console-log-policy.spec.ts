import { describe, expect, it, vi } from 'vitest';
import { handleResponse } from '@extension-base/page';
import { reformatAddress } from '@extension-base/utils/utils';
import { captureConsole } from '../helpers/consoleOutput';
import { registerBackgroundListeners, type BackgroundRuntime } from '@/extension/entry/backgroundBootstrap';

vi.mock('@extension-base/defaults', () => ({ EXTENSION_PREFIX: 'test' }));

// Public test values. Each stands for a private one: an address, a balance, a site's reply.
const ADDRESS = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQX';
const REPLY = { id: 'unknown-1', response: { address: ADDRESS, total: '125.5 DOT' } };

describe('console output of the wallet', () => {
  it('names no address it could not reformat', () => {
    const lines = captureConsole();

    expect(reformatAddress(ADDRESS)).toBe(ADDRESS);
    expect(lines).toEqual([['warn', 'Get error while reformat address']]);
  });

  it('does not print a reply no request is waiting for, in the console of the page', () => {
    const lines = captureConsole();

    handleResponse(REPLY as never);

    expect(lines).toEqual([['error', 'Unknown response']]);
  });

  it('does not print what a background event failed with', async () => {
    const lines = captureConsole();
    const listeners: ((...args: unknown[]) => void)[] = [];
    const event = { addListener: (listener: (...args: unknown[]) => void) => listeners.push(listener) };
    const idle = { addListener: () => undefined };
    const api = {
      runtime: { onConnect: idle, onInstalled: event, onUpdateAvailable: idle, reload: vi.fn() },
      alarms: { get: vi.fn().mockResolvedValue({}), create: vi.fn(), onAlarm: idle },
      action: { setPopup: vi.fn().mockResolvedValue(undefined), onClicked: idle },
      sidePanel: { setPanelBehavior: vi.fn().mockResolvedValue(undefined) },
      storage: { onChanged: idle, local: { get: vi.fn().mockResolvedValue({}) } },
    };
    const failure = new Error(`Account ${ADDRESS} could not be migrated`);
    const runtime = { onInstalled: vi.fn().mockRejectedValue(failure) } as unknown as BackgroundRuntime;

    registerBackgroundListeners(api as unknown as typeof chrome, Promise.resolve(runtime));
    listeners.forEach((listener) => listener({ reason: 'install' }));

    await vi.waitFor(() => expect(runtime.onInstalled).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(lines).toEqual([['error', 'Background event failed']]));
  });
});
