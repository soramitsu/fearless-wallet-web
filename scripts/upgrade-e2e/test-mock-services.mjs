import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { root } from './config.mjs';
import { REGISTRY_HOST, startMockServices } from './mock-services.mjs';

test('the upgrade registry serves the pinned v13 fixture at legacy and current wallet URLs', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fearless-upgrade-registry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = await startMockServices({ dir });
  t.after(() => service.close());
  const ca = readFileSync(path.join(dir, 'cert.pem'));
  const fixture = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/legacy-305/chains-v13.snapshot.json'), 'utf8'));
  const read = (pathname) =>
    new Promise((resolve, reject) => {
      const request = get(
        {
          hostname: '127.0.0.1',
          servername: REGISTRY_HOST,
          headers: { Host: REGISTRY_HOST },
          port: service.port,
          path: pathname,
          agent: false,
          ca,
        },
        async (response) => {
          try {
            let body = '';
            for await (const chunk of response.setEncoding('utf8')) body += chunk;
            resolve({ status: response.statusCode, data: JSON.parse(body) });
          } catch (error) {
            reject(error);
          }
        }
      );
      request.on('error', reject);
    });

  for (const url of [
    '/soramitsu/shared-features-utils/master/chains/v13/chains.json',
    '/soramitsu/fearless-wallet-web/master/remote-config/production/chains/v13/chains.json',
    '/soramitsu/fearless-wallet-web/master/remote-config/development/chains/v13/chains_dev.json',
  ]) {
    await t.test(url, async () => {
      const response = await read(url);
      assert.equal(response.status, 200);
      assert.deepEqual(response.data, fixture);
      assert.ok(response.data.some((network) => network.ecosystem === 'ton' && String(network.chainId) === '-239'));
    });
  }
  const other = await read('/soramitsu/fearless-wallet-web/master/remote-config/production/chains/v13/unknown.json');
  assert.equal(other.status, 404);
  assert.deepEqual(service.sent, []);
});
