import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { InMemoryPasskeyChallengeStore } from '../src/store.js';

const storageKey = 'storage:lifecycle-boundaries';
const owner = Buffer.alloc(32, 1).toString('base64url');
const otherOwner = Buffer.alloc(32, 2).toString('base64url');
const authorization = { subjectHash: owner, platform: 'android' };
const ceremony = (id) => ({ registrationId: id, assertionId: id, storageKey,
  authorizationSubjectHash: owner, authorizationPlatform: 'android', challenge: 'fixture' });
const credential = () => ({ id: Buffer.alloc(32, 3).toString('base64url'), publicKey: new Uint8Array([1, 2, 3]),
  userId: createHash('sha256').update(`user\0${storageKey}`).digest('base64url'), counter: 0,
  deviceType: 'multiDevice', backedUp: true, aaguid: '00000000-0000-0000-0000-000000000000',
  registrationPlatform: 'android', transports: ['internal'], ownerSubjectHash: owner });
const denies = (action, code) => assert.throws(action, error => error.code === code);

for (const kind of ['Registration', 'Assertion']) {
  for (const wrong of [{ subjectHash: otherOwner, platform: 'android' }, { subjectHash: owner, platform: 'ios' }]) {
    test(`${kind} authorization mismatch (${wrong.platform}/${wrong.subjectHash === owner ? 'owner' : 'other'}) does not consume the ceremony`, () => {
      const store = new InMemoryPasskeyChallengeStore();
      store[`create${kind}`](ceremony('one'));
      denies(() => store[`consume${kind}`]('one', wrong), 'request_authorization_failed');
      assert.equal(store[`consume${kind}`]('one', authorization).challenge, 'fixture');
      denies(() => store[`consume${kind}`]('one', authorization), `unknown_or_expired_${kind.toLowerCase()}`);
      if (kind === 'Registration') store.releaseRegistration(storageKey, owner);
    });
  }

  test(`${kind} expires at the exact deadline and frees shared ceremony capacity`, () => {
    let now = 100;
    const store = new InMemoryPasskeyChallengeStore({ now: () => now, ttlMillis: 10, maxCeremonies: 1 });
    store[`create${kind}`](ceremony('one'));
    now = 109;
    assert.equal(store[`get${kind}`]('one').expiresAt, 110);
    denies(() => store.createAssertion(ceremony('two')), 'ceremony_store_full');
    now = 110;
    denies(() => store[`get${kind}`]('one'), `unknown_or_expired_${kind.toLowerCase()}`);
    store.createAssertion(ceremony('two'));
    assert.equal(store.getAssertion('two').expiresAt, 120);
  });
}

test('claimed registrations keep their capacity until verification releases them', () => {
  const store = new InMemoryPasskeyChallengeStore({ maxCeremonies: 2 });
  store.createRegistration(ceremony('one'));
  store.createRegistration(ceremony('two'));
  store.consumeRegistration('one', authorization);
  store.consumeRegistration('two', authorization);
  denies(() => store.createAssertion(ceremony('three')), 'ceremony_store_full');
  store.releaseRegistration(storageKey, owner);
  store.createAssertion(ceremony('three'));
  denies(() => store.createAssertion(ceremony('four')), 'ceremony_store_full');
  store.releaseRegistration(storageKey, owner);
  store.createAssertion(ceremony('four'));
});

test('registration snapshots mutable credential key and transport inputs', () => {
  const store = new InMemoryPasskeyChallengeStore();
  const input = credential();
  store.registerCredential(storageKey, input);
  input.publicKey.fill(9);
  input.transports.push('usb');
  const stored = store.getCredential(storageKey, input.id);
  assert.deepEqual(stored.publicKey, new Uint8Array([1, 2, 3]));
  assert.deepEqual(stored.transports, ['internal']);
});

for (const read of ['direct', 'list', 'discovery']) {
  test(`${read} credential reads cannot mutate stored key or metadata`, () => {
    const store = new InMemoryPasskeyChallengeStore();
    const input = credential();
    store.registerCredential(storageKey, input);
    const record = read === 'direct' ? store.getCredential(storageKey, input.id)
      : read === 'list' ? store.listCredentials(storageKey, owner)[0] : store.findCredentialOwner(input.id).credential;
    record.publicKey?.fill(9);
    record.transports.push('usb');
    record.backedUp = false;
    const stored = store.getCredential(storageKey, input.id);
    assert.deepEqual(stored.publicKey, new Uint8Array([1, 2, 3]));
    assert.deepEqual(stored.transports, ['internal']);
    assert.equal(stored.backedUp, true);
  });
}

test('failed metadata and replay updates leave the counter usable for a valid assertion', () => {
  const store = new InMemoryPasskeyChallengeStore();
  const input = credential();
  store.registerCredential(storageKey, input);
  const version = store.storageMutationVersion(storageKey, owner);
  const update = (newCounter, deviceType = 'multiDevice') => store.updateCredentialAfterAuthentication(
    storageKey, input.id, { newCounter, deviceType, backedUp: false }, version);
  denies(() => update(1, 'singleDevice'), 'credential_backup_eligibility_changed');
  assert.equal(store.getCredential(storageKey, input.id).counter, 0);
  update(1);
  denies(() => update(1), 'credential_counter_replay');
  update(2);
  assert.equal(store.getCredential(storageKey, input.id).counter, 2);
});

test('revoked credentials cannot be rediscovered and their owner tombstone prevents takeover', () => {
  const store = new InMemoryPasskeyChallengeStore();
  const input = credential();
  store.registerCredential(storageKey, input);
  store.revokeCredential(storageKey, input.id, owner, true);
  denies(() => store.findCredentialOwner(input.id), 'credential_not_registered');
  assert.deepEqual(store.listCredentials(storageKey, owner), []);
  denies(() => store.registerCredential(storageKey, { ...input, ownerSubjectHash: otherOwner }), 'request_authorization_failed');
});
