import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTonConnectProfile, unlockTonConnectProfile } from './ton-connect-smoke-profile.mjs';

function profile({ onboarding = false, locked = false, unlock = true } = {}) {
  const calls = [];
  const send = async (method, request) => {
    calls.push(method);
    switch (method) {
      case 'pri(keyring.changePassword)':
        assert.deepEqual(request, { newPassword: 'fixture', oldPassword: '' });
        return true;
      case 'pri(onboarding.setComplete)':
        return;
      case 'pri(onboarding.isRequired)':
        return onboarding;
      case 'pri(keyring.keyringIsLocked)':
        return locked;
      case 'pri(keyring.unlock)':
        assert.deepEqual(request, { password: 'fixture' });
        if (unlock === true) locked = false;
        return unlock;
      default:
        assert.fail('Unexpected wallet call ' + method);
    }
  };
  return { calls, send };
}

test('finishes first-run setup and checks it before requesting a connection', async () => {
  const { calls, send } = profile();
  await prepareTonConnectProfile(send, 'fixture');
  assert.deepEqual(calls, ['pri(keyring.changePassword)', 'pri(onboarding.setComplete)', 'pri(onboarding.isRequired)']);
});

test('stops when onboarding is still required', async () => {
  const { send } = profile({ onboarding: true });
  await assert.rejects(prepareTonConnectProfile(send, 'fixture'), /onboarding/);
  await assert.rejects(unlockTonConnectProfile(send, 'fixture'), /not ready/);
});

test('does not renew an unlocked session', async () => {
  const { calls, send } = profile();
  await unlockTonConnectProfile(send, 'fixture');
  assert(!calls.includes('pri(keyring.unlock)'));
});

test('unlocks a locked disposable wallet once and checks its state', async () => {
  const { calls, send } = profile({ locked: true });
  await unlockTonConnectProfile(send, 'fixture');
  assert.deepEqual(calls, [
    'pri(keyring.keyringIsLocked)', 'pri(keyring.unlock)', 'pri(keyring.keyringIsLocked)', 'pri(onboarding.isRequired)',
  ]);
});

test('recovery and failed unlock responses stop the test before approval', async () => {
  for (const unlock of [false, 'ton-recovery-required', 'ton-storage-unavailable']) {
    const { calls, send } = profile({ locked: true, unlock });
    await assert.rejects(unlockTonConnectProfile(send, 'fixture'), /unlock failed/);
    assert.equal(calls.filter(method => method === 'pri(keyring.unlock)').length, 1);
  }
});
