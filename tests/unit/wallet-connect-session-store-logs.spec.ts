import { describe, expect, it, vi } from 'vitest';
import { captureConsole } from '../helpers/consoleOutput';
import type { WalletConnectSessions } from '@extension-base/services/wallet-connect-service/types';

const mocks = vi.hoisted(() => ({ subscribe: vi.fn(async (_callback: (sessions: unknown) => void) => true) }));

vi.mock('@/router', () => ({ default: { push: vi.fn() } }));
vi.mock('@/router/routes', () => ({ Components: {} }));
vi.mock('@/extension/messaging', () => ({ walletConnectSessionsSubscribe: mocks.subscribe }));

import { actions } from '@/stores/extension/actions';

// Public test values, standing for a session's topic, keys and accounts.
const SESSIONS = [{
  topic: 'aa'.repeat(32),
  peer: { publicKey: 'bb'.repeat(32), metadata: { name: 'Public dapp', url: 'https://dapp.example' } },
  namespaces: { eip155: { accounts: ['eip155:1:0x1111111111111111111111111111111111111111'], methods: [], events: [] } },
}] as unknown as WalletConnectSessions;

describe('WalletConnect sessions in the wallet store', () => {
  it('stores each session update without printing it', async () => {
    const lines = captureConsole();
    const store = { setRequest: vi.fn() };

    await actions.subscribeWcSessions.call(store as never);
    mocks.subscribe.mock.calls[0][0](SESSIONS);

    expect(store.setRequest).toHaveBeenCalledWith({ type: 'wcSessions', requests: SESSIONS });
    expect(lines).toEqual([]);
  });
});
