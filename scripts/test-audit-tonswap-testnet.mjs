import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { Address, beginCell } from '@ton/core';
import { auditTonSwapTestnet } from './audit-tonswap-testnet.mjs';

const address = (byte) => new Address(0, Buffer.alloc(32, byte));
const pool = address(10);
const t3 = address(11);
const manifest = 'a'.repeat(64);
const expiry = 1_900_000_000;

function transfer(owner, id) {
  const payload = beginCell()
    .storeUint(0x53575033, 32)
    .storeCoins(992014n)
    .storeUint(expiry, 32)
    .storeAddress(owner)
    .storeAddress(owner)
    .storeBit(false)
    .storeCoins(0n)
    .storeCoins(0n)
    .storeBit(false)
    .endCell();
  return beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(id, 64)
    .storeCoins(1_000_000_000n)
    .storeAddress(pool)
    .storeAddress(owner)
    .storeBit(false)
    .storeCoins(70804120n)
    .storeBit(true)
    .storeRef(payload)
    .endCell();
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tonswap-audit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'run');
  for (const part of ['live/after', 'chain', 'web']) mkdirSync(join(root, part), { recursive: true });
  const write = (file, value) => writeFileSync(join(root, file + '.json'), JSON.stringify(value));
  const network = 'ton:testnet';
  write('live/after/release-manifest', {
    network,
    globalId: -3,
    manifestHash: manifest,
    contracts: { T3Hub: { address: t3.toRawString() } },
    spotMarkets: [{ symbol: 'USDT', pool: pool.toRawString() }],
  });
  const results = [];
  const files = {};
  for (const [i, [app, label]] of [
    ['chrome', 'chrome'],
    ['ff', 'firefox'],
    ['web', 'site'],
  ].entries()) {
    const owner = address(i + 1);
    const wallet = owner.toString({ testOnly: true, bounceable: false });
    const account = owner.toRawString();
    const destination = address(i + 20).toRawString();
    write('chain/' + app + '-before', {
      jetton_wallets: [{ owner: account, jetton: t3.toRawString(), address: destination }],
    });
    const transactions = [];
    for (const kind of ['claim', 'swap']) {
      const isSwap = kind === 'swap';
      const id = isSwap ? (0xd2000083n << 32n) + BigInt(i) : BigInt(i + 1);
      const cell = isSwap
        ? transfer(owner, id)
        : beginCell().storeUint(0x46434c4d, 32).storeUint(id, 64).storeUint(0, 8).endCell();
      const hash = cell.hash();
      if (isSwap) results.push({ app, wallet, swap: hash.toString('hex') });
      const value = isSwap ? '150080871' : '97713252';
      transactions.push({
        hash: hash.toString('base64'),
        account,
        now: expiry - 5,
        in_msg: { source: null },
        out_msgs: [
          {
            source: account,
            destination,
            value,
            fwd_fee: '100',
            message_content: { body: cell.toBoc().toString('base64'), hash: hash.toString('base64') },
          },
        ],
        description: { compute_ph: { success: true }, action: { success: true } },
        total_fees: '599900',
      });
      const key = 'web/' + label + '-' + kind;
      files[key + '-request'] = {
        network: '-3',
        origin: 'https://test.tonswap.org',
        account: wallet,
        owner: owner.toString(),
        validUntil: expiry,
        message: { amount: value, to: destination },
        tonSwap: { kind, queryId: String(id), minimum: '992014', fee: '600000' },
      };
      write(key + '-approval', { fees: ['0.0006 TON'], warnings: 0, acknowledgements: 0 });
    }
    files['chain/' + app + '-ton'] = { transactions };
  }
  files['chain/verified'] = { network, manifest, pool: pool.toRawString(), T3: t3.toRawString(), results };
  for (const [file, value] of Object.entries(files)) write(file, value);
  return { cwd, root, files, write };
}

test('CLI resolves dependencies from the script and receipts from the argument', (t) => {
  const { cwd, root } = fixture(t);
  const cli = join(import.meta.dirname, 'audit-tonswap-testnet.mjs');
  const run = (dir) => JSON.parse(execFileSync(process.execPath, [cli, dir], { cwd, env: {}, encoding: 'utf8' }));
  const output = run('run');
  assert.deepEqual(run(root), output);
  assert.deepEqual(
    output.decoded.map((x) => x.app),
    ['chrome', 'ff', 'web']
  );
  assert.equal(output.decoded[0].minimumUSDT, '992014');
  assert.equal(output.fees.length, 6);
  assert.equal(output.fees[0].chargedNano, 600000);
});

for (const [reason, file, alter] of [
  [
    'mainnet run',
    'chain/verified',
    (d) => {
      d.network = 'ton:mainnet';
    },
  ],
  [
    'unknown client',
    'chain/verified',
    (d) => {
      d.results[0].app = '../other';
    },
  ],
  [
    'mainnet request',
    'web/firefox-claim-request',
    (d) => {
      d.network = '-239';
    },
  ],
  [
    'wrong owner',
    'web/site-swap-request',
    (d) => {
      d.owner = address(50).toString();
    },
  ],
  [
    'different minimum',
    'web/chrome-swap-request',
    (d) => {
      d.tonSwap.minimum = '1';
    },
  ],
  [
    'expired swap',
    'chain/ff-ton',
    (d) => {
      d.transactions[1].now = expiry;
    },
  ],
  [
    'wrong body hash',
    'chain/web-ton',
    (d) => {
      d.transactions[0].out_msgs[0].message_content.hash = 'AAAA';
    },
  ],
  [
    'excess fee',
    'chain/chrome-ton',
    (d) => {
      d.transactions[1].total_fees = '609900';
    },
  ],
]) {
  test('rejects ' + reason, (t) => {
    const { root, files, write } = fixture(t);
    alter(files[file]);
    write(file, files[file]);
    assert.throws(() => auditTonSwapTestnet(root), assert.AssertionError);
  });
}
