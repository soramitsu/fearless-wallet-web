// A site reads only the wallet texts listed in siteErrorTexts.ts. This keeps the list and the code that answers sites in
// step: a new refusal is either listed, so a site can read it, or named here as withheld.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { siteError } from '@extension-base/utils/siteErrors';
import { SITE_ERROR_TEXTS } from '@extension-base/utils/siteErrorTexts';
import { WALLET_RECOVERY_ONLY_ERROR } from '@/util/walletRecoveryPolicy';

const BASE = 'src/extension/background/extension-base/src';
// The code that queues, checks and answers a site's request.
const SITE_FACING = [
  `${BASE}/api/ton/pendingSends.ts`,
  `${BASE}/background/handlers/Tabs.ts`,
  `${BASE}/background/helpers/index.ts`,
  `${BASE}/services/eip-service/index.ts`,
  `${BASE}/services/request-service/**/*.ts`,
  `${BASE}/services/ton-connect-service/signer.ts`,
  `${BASE}/services/wallet-connect-service/{mobileTransaction,polkadotSigningContext,requestValidity,sessionSigningContext,signingContext}.ts`,
  `${BASE}/services/wallet-connect-service/requestHandlers/*.ts`,
  'src/sora/cosigner.ts',
  'src/util/{evmMessageBytes,evmTransaction,evmTypedData}.ts',
];

const WITHHELD = new Set([
  // A site reads the end of its request as a rejection, and learns nothing of a lock or a reset.
  'Cancelled',
  'USER_REJECTED',
  'Reset wallet',
  'Wallet locked. Request approval again after unlocking.',
  'Wallet reset is in progress',
  // The wallet's own records and window.
  'ton_send_record_invalid',
  'ton_send_records_invalid',
  'ton_send_record_unavailable',
  'The request popup has no navigable tab.',
]);

const sources = globSync(SITE_FACING).map((file) => readFileSync(file, 'utf8'));
const thrown = new Set(
  sources.flatMap((source) =>
    [...source.matchAll(/(?:\bError\(|\bassert\([^;]*?,)\s*'((?:[^'\\]|\\.)*)'\s*\)/g)].map((match) => match[1])
  )
);

describe('the wallet texts a site can read', () => {
  it('lists every fixed text the site-facing code throws, or withholds it on purpose', () => {
    // A guard against a pattern or a path that stops matching.
    expect(sources.length).toBeGreaterThan(20);
    expect(thrown.size).toBeGreaterThan(150);
    expect([...thrown].filter((text) => !SITE_ERROR_TEXTS.has(text) && !WITHHELD.has(text))).toEqual([]);
    expect([...WITHHELD].filter((text) => SITE_ERROR_TEXTS.has(text))).toEqual([]);
  });

  it('lists no text the wallet’s code no longer holds', () => {
    const code = globSync(['src/**/*.ts'], { exclude: ['**/siteErrorTexts.ts'] })
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');

    expect([...SITE_ERROR_TEXTS.keys()].filter((text) => !code.includes(`'${text}'`))).toEqual([]);
  });

  it('holds fixed words only: no URL, address, number or placeholder', () => {
    for (const text of SITE_ERROR_TEXTS.keys()) {
      if (text === WALLET_RECOVERY_ONLY_ERROR) continue;
      expect(text).toMatch(/^[A-Za-z][A-Za-z0-9_ ,;'().!-]*$/);
      expect(text.replace(/pub\(rpc\.\w+\)/, 'the call')).not.toMatch(/:\/\/|\$\{|0x|\d{3}|\w\.\w/);
    }
  });

  it.each([...SITE_ERROR_TEXTS])('gives a site the text and the code of: %s', (text, code) => {
    expect(siteError(new Error(text))).toEqual({ code, message: text });
  });

  // Told a payment failed, a site can ask for it again with a fresh nonce.
  it.each(['solana_broadcast_ambiguous', 'ton_broadcast_ambiguous', 'ton_previous_send_pending', 'ton_previous_send_processed', 'ton_previous_send_unverified'])(
    'tells a site that a payment may already have gone out: %s',
    (text) => expect(SITE_ERROR_TEXTS.has(text)).toBe(true)
  );

  it.each([
    ['EVM account is not authorized for this site', 4100],
    ['Unsupported EVM signing method', 4200],
    ['Failed to sign message', -32000],
  ])('codes "%s" as %i', (text, code) => {
    expect(SITE_ERROR_TEXTS.get(text)).toBe(code);
  });
});
