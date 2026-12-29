import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { Address, beginCell } from '@ton/core';
import { auditTonSwapRun } from './audit-tonswap-run.mjs';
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

function headedFixture(t) {
  const { root, files, write } = fixture(t);
  const commit = 'b'.repeat(40);
  const at = (offset) => new Date((expiry - 5 + offset) * 1000).toISOString();
  const text = (file, data) => writeFileSync(join(root, file), data);
  text('run.start', at(-20));
  text('run.end', at(5));
  text('run.rc', '0');
  text('web/source-commit.txt', commit);
  const visits = {};
  for (const [index, app] of ['chrome', 'firefox', 'site'].entries()) {
    const { wallet } = files['chain/verified'].results[index];
    const owner = Address.parse(wallet);
    const current = {
      origin: 'https://test.tonswap.org',
      address: owner.toString(),
      network: '-3',
      connectedAt: 1234,
      manifest: {},
    };
    const prefix = 'web/' + app + '-';
    text(app + '.rc', '0');
    text(prefix + 'live.rc', '0');
    const marker = app + '-document';
    const rpc = [{ method: 'restoreConnection', id: null }];
    const proof = {
      marker,
      installedAt: at(-18),
      dappRequestedAt: at(-15),
      walletRequestedAt: at(-12),
      restoredAt: at(app === 'site' ? -11 : -13),
      dappDocument: 1,
      walletDocument: 2,
      connected: true,
      walletNavigations: 1,
      beforeWallet: ['https://test.tonswap.org/swap'],
      rpc,
    };
    const final = {
      ...current,
      lastRequestId: '1',
      manifest: { verifiedSource: 'https://test.tonswap.org/tonconnect-manifest.json' },
    };
    const address = { kind: app, addr: wallet, raw: owner.toRawString(), release: commit };
    const settled = {
      at: at(2),
      current: final,
      document: marker,
      walletDocument: 2,
      rpc: [...rpc, { method: 'sendTransaction', id: '0' }, { method: 'sendTransaction', id: '1' }],
    };
    write(prefix + 'address', address);
    write(prefix + 'grant-legacy', { at: at(-19), document: 'setup', rpc: [{ method: 'connect', id: null }], current });
    write(prefix + 'grant-settled', settled);
    write(prefix + 'dapp-first', proof);
    const pid = index + 1;
    const native = { pid, active: true, windows: [{ id: 1, pid, bounds: { Width: 640, Height: 480 } }] };
    for (const [stage, seconds, doc] of [
      ['dapp', -14, 1],
      ['claim', -10, 2],
      ['swap', -3, 2],
      ['settled', 1, 1],
    ]) {
      const view = { visible: true, focused: true, document: doc };
      write(prefix + stage + '-window', { stage, at: at(seconds), session: { app, pid }, native, view });
      if (doc === 2) write(prefix + stage + '-capture', { document: doc, capturedAt: at(seconds + 1) });
    }
    const initial = {
      app,
      stage: 'initial',
      marker,
      timing: 1,
      type: 'navigate',
      count: 1,
      beforeunload: 0,
      origin: current.origin,
    };
    const steps = [
      ['initial', 0],
      ['restored', 0],
      ['claim-review', 1],
      ['claim-wallet', 2],
      ['claim-approved', 2],
    ];
    if (app === 'firefox') steps.push(['idle-complete', 2]);
    steps.push(['swap-review', 3], ['swap-wallet', 4], ['approved', 4], ['settled', 4]);
    const events = steps.map(([stage, n]) => ({
      ...initial,
      stage,
      connected: stage !== 'initial',
      events: ['claim', 'confirm', 'swap', 'confirm'].slice(0, n),
    }));
    const saveJournal = () => text(prefix + 'document.jsonl', events.map((e) => JSON.stringify(e)).join('\n'));
    saveJournal();
    visits[app] = { prefix, address, proof, events, settled, saveJournal };
  }
  return { root, write, visits };
}

test('headed audit binds all three decoded swaps to one run', (t) => {
  const { root } = headedFixture(t);
  const { visits } = auditTonSwapRun(root);
  assert.deepEqual(
    visits.map((v) => v.app),
    ['chrome', 'firefox', 'site']
  );
});

test('a valid chain receipt from a different browser run fails the headed audit', (t) => {
  const { root } = headedFixture(t);
  writeFileSync(join(root, 'run.start'), new Date((expiry + 10) * 1000).toISOString());
  writeFileSync(join(root, 'run.end'), new Date((expiry + 90) * 1000).toISOString());
  assert.equal(auditTonSwapTestnet(root).decoded.length, 3);
  assert.throws(() => auditTonSwapRun(root), /Visit outside run/);
});

test('headed audit rejects mixed wallet sources', (t) => {
  const { root, visits, write } = headedFixture(t);
  const { prefix, address } = visits.site;
  write(prefix + 'address', { ...address, release: 'c'.repeat(40) });
  assert.throws(() => auditTonSwapRun(root), /Mixed wallet builds/);
});

test('headed audit rejects a repeat request or a changed connection', (t) => {
  const { root, visits, write } = headedFixture(t);
  const { prefix, settled } = visits.chrome;
  write(prefix + 'grant-settled', { ...settled, rpc: [...settled.rpc, settled.rpc.at(-1)] });
  assert.throws(() => auditTonSwapRun(root), assert.AssertionError);
  write(prefix + 'grant-settled', { ...settled, current: { ...settled.current, connectedAt: 4321 } });
  assert.throws(() => auditTonSwapRun(root), /Connection changed/);
});

test('headed audit rejects a reload in a retained tab', (t) => {
  const { root, visits } = headedFixture(t);
  visits.firefox.events[1].type = 'reload';
  visits.firefox.saveJournal();
  assert.throws(() => auditTonSwapRun(root), assert.AssertionError);
});

test('headed audit requires the original restore observation', (t) => {
  const { root, visits } = headedFixture(t);
  visits.site.events.splice(1, 1);
  visits.site.saveJournal();
  assert.throws(() => auditTonSwapRun(root), /Incomplete visit/);
});

test('an extension must restore before its wallet tab opens', (t) => {
  const { root, visits, write } = headedFixture(t);
  const { prefix, proof } = visits.chrome;
  write(prefix + 'dapp-first', { ...proof, restoredAt: proof.walletRequestedAt });
  assert.throws(() => auditTonSwapRun(root), /Unexpected restore order/);
});

test('a successful supervisor exit cannot hide a failed browser', (t) => {
  const { root } = headedFixture(t);
  writeFileSync(join(root, 'firefox.rc'), '1');
  assert.throws(() => auditTonSwapRun(root), /Incomplete client run/);
});

test('report the failed setup even when the run produced no chain receipts', (t) => {
  const { root } = headedFixture(t);
  rmSync(join(root, 'chain', 'verified.json'));
  writeFileSync(join(root, 'chrome.rc'), '1');
  assert.throws(() => auditTonSwapRun(root), /Incomplete client run: chrome/);
});
