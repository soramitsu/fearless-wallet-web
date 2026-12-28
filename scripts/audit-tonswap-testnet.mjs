import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { Address, Cell } from '@ton/core';

const clients = new Map([
  ['chrome', 'chrome'],
  ['ff', 'firefox'],
  ['web', 'site'],
]);
const hex = (base64) => Buffer.from(base64, 'base64').toString('hex');
const raw = (address) => Address.parse(address).toRawString();

// Check the jetton transfer and its referenced SWP3 payload against the test run's terms.
function decodeSwap(body, owner, pool, confirmed) {
  assert.equal(body.loadCoins(), 1_000_000_000n);
  assert.equal(body.loadAddress().toRawString(), pool);
  assert.equal(body.loadAddress().toRawString(), owner);
  assert.equal(body.loadBit(), false);
  assert.equal(body.loadCoins(), 70_804_120n);
  assert.equal(body.loadBit(), true);
  const payload = body.loadRef();
  body.endParse();
  assert(!payload.isExotic);
  const swap = payload.beginParse();
  assert.equal(swap.loadUint(32), 0x53575033);
  const minimum = swap.loadCoins();
  assert.equal(minimum, 992_014n);
  const expiry = swap.loadUint(32);
  assert(confirmed < expiry, 'Expired swap');
  assert.equal(swap.loadAddress().toRawString(), owner);
  assert.equal(swap.loadAddress().toRawString(), owner);
  assert.equal(swap.loadBit(), false);
  assert.equal(swap.loadCoins(), 0n);
  assert.equal(swap.loadCoins(), 0n);
  assert.equal(swap.loadBit(), false);
  swap.endParse();
  return { expiry, minimumUSDT: String(minimum), confirmed };
}

// All files come from one archived run. Derive both outputs from its input receipts.
export function auditTonSwapTestnet(directory) {
  const load = (file) => JSON.parse(readFileSync(join(directory, file + '.json'), 'utf8'));
  const release = load('live/after/release-manifest');
  const data = load('chain/verified');
  assert.equal(release.network, 'ton:testnet');
  assert.equal(release.globalId, -3);
  assert.equal(data.network, release.network);
  assert.match(release.manifestHash, /^[0-9a-f]{64}$/);
  assert.equal(data.manifest, release.manifestHash);
  assert.equal(data.T3, raw(release.contracts.T3Hub.address));
  assert.equal(data.pool, raw(release.spotMarkets.find((m) => m.symbol === 'USDT').pool));

  const decoded = [];
  const fees = [];
  const pending = new Map(clients);
  for (const { app, wallet, swap } of data.results) {
    const label = pending.get(app);
    assert(label, 'Unexpected or duplicate client');
    pending.delete(app);
    assert(Address.parseFriendly(wallet).isTestOnly, 'Expected a testnet wallet');
    const owner = raw(wallet);
    const { jetton_wallets } = load('chain/' + app + '-before');
    const sender = jetton_wallets.find((w) => raw(w.owner) === owner && raw(w.jetton) === data.T3);
    assert(sender, 'Missing T3 wallet for owner');
    const { transactions } = load('chain/' + app + '-ton');
    const external = transactions.filter((t) => !t.in_msg.source);
    assert.equal(external.length, 2);
    assert.equal(external.filter((t) => hex(t.hash) === swap).length, 1, 'Missing or duplicate swap');
    for (const t of external) {
      const hash = hex(t.hash);
      const kind = hash === swap ? 'swap' : 'claim';
      const prefix = 'web/' + label + '-' + kind;
      const request = load(prefix + '-request');
      const ui = load(prefix + '-approval');
      assert.equal(request.network, '-3');
      assert.equal(request.origin, 'https://test.tonswap.org');
      assert.equal(request.account, wallet);
      assert.equal(raw(request.owner), owner, 'Unexpected request owner');
      assert.equal(request.tonSwap.kind, kind);
      assert.equal(raw(t.account), owner);
      assert.equal(t.out_msgs.length, 1);
      assert.equal(t.description.compute_ph.success, true);
      assert.equal(t.description.action.success, true);
      const [out] = t.out_msgs;
      assert.equal(raw(out.source), owner);
      assert.equal(out.value, request.message.amount);
      assert.equal(raw(out.destination), raw(request.message.to));
      const cell = Cell.fromBase64(out.message_content.body);
      const bodyHash = hex(out.message_content.hash);
      assert.equal(cell.hash().toString('hex'), bodyHash);
      assert(!cell.isExotic);
      const body = cell.beginParse();
      assert.equal(body.loadUint(32), kind === 'swap' ? 0x0f8a7ea5 : 0x46434c4d);
      const id = body.loadUintBig(64);
      const queryId = String(id);
      assert.equal(queryId, request.tonSwap.queryId);
      if (kind === 'claim') {
        assert.equal(body.loadUint(8), 0);
        body.endParse();
      } else {
        assert.equal(out.value, '150080871');
        assert.equal(raw(sender.address), raw(out.destination));
        assert.equal(id >> 32n, 0xd2000083n);
        const terms = decodeSwap(body, owner, data.pool, t.now);
        assert.equal(terms.expiry, request.validUntil);
        assert.equal(terms.minimumUSDT, request.tonSwap.minimum);
        decoded.push({ app, transaction: hash, bodyHash, owner, queryId, ...terms });
      }
      const estimatedNano = Number(request.tonSwap.fee);
      const chargedNano = Number(t.total_fees) + Number(out.fwd_fee);
      assert(chargedNano > 0 && Math.abs(estimatedNano - chargedNano) < 10_000, 'Fee outside tolerance');
      fees.push({
        app,
        kind,
        hash,
        queryId,
        displayed: ui.fees[0],
        estimatedNano,
        chargedNano,
        attachedNano: out.value,
        warnings: ui.warnings,
        acknowledgements: ui.acknowledgements,
      });
    }
  }
  assert.equal(pending.size, 0, 'Missing client');
  assert.equal(new Set(decoded.map((x) => x.queryId)).size, decoded.length);
  assert.equal(fees.length, 6);
  assert.equal(new Set(fees.map((t) => t.hash)).size, 6);
  return { decoded, fees };
}

if (import.meta.main) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/audit-tonswap-testnet.mjs <run-receipt-dir>');
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(auditTonSwapTestnet(process.argv[2]), null, 2));
  }
}
