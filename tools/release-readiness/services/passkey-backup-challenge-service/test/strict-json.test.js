import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStrictJson } from '../src/strict-json.js';

for (const raw of [
  '{"a":1,"a":2}',
  '{"a":1,"\\u0061":2}',
  '{"outer":[{"nested":1,"nested":2}]}',
  '{"__proto__":1,"__proto__":2}',
]) {
  test(`rejects ambiguous members in ${raw}`, () => {
    assert.throws(() => parseStrictJson(raw), /duplicate_json_member/);
  });
}

test('keeps independent object scopes and escaped string content intact', () => {
  const data = { first: { key: '"key":1,"key":2' }, second: { key: '\\"' } };
  assert.deepEqual(parseStrictJson(JSON.stringify(data)), data);
});

test('accepts the nesting boundary and rejects the next level', () => {
  assert.deepEqual(parseStrictJson('['.repeat(32) + '0' + ']'.repeat(32)),
    JSON.parse('['.repeat(32) + '0' + ']'.repeat(32)));
  assert.throws(() => parseStrictJson('['.repeat(33) + '0' + ']'.repeat(33)), /invalid_json/);
});

for (const raw of ['', '{"a":}', '{"a":1,}', '[0,]', '{"a":01}', 'true false',
  '{"a":"\\x"}', '{"a":"unterminated}', 'NaN', undefined, null]) {
  test(`rejects malformed JSON ${JSON.stringify(raw)}`, () => {
    assert.throws(() => parseStrictJson(raw));
  });
}

test('preserves valid primitive values and whitespace', () => {
  for (const raw of [' null ', '\ntrue\t', 'false', '-1.25e+3', '"value"', '[]', '{}']) {
    assert.deepEqual(parseStrictJson(raw), JSON.parse(raw));
  }
});
