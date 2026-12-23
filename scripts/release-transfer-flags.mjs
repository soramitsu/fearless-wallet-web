import { readFileSync } from 'node:fs';
import path from 'node:path';

// Production send flags are not configurable through the environment: a send is enabled exactly
// when its manifest permits it. Vite also verifies the current Taira sources and evidence before
// building. The local release audit additionally verifies settlement against the live ledger.
export const TRANSFER_EVIDENCE_MANIFESTS = Object.freeze({
  VUE_APP_ENABLE_BITCOIN_TRANSFERS: 'scripts/bitcoin-testnet-broadcast-evidence.json',
  VUE_APP_ENABLE_IROHA_TRANSFERS: 'config/iroha-production-send-readiness.json',
});

export function readReleaseTransferFlags(rootDir) {
  return Object.fromEntries(
    Object.entries(TRANSFER_EVIDENCE_MANIFESTS).map(([flag, manifestPath]) => {
      const manifest = JSON.parse(readFileSync(path.join(rootDir, manifestPath), 'utf8'));

      const networkEnabled = flag !== 'VUE_APP_ENABLE_IROHA_TRANSFERS' ||
        (manifest.networks?.taira?.releaseEnabled === true && manifest.networks?.nexus?.releaseEnabled === false &&
         Array.isArray(manifest.evidence) && manifest.evidence.length > 0);
      return [flag, networkEnabled && manifest.status === 'ready' && manifest.releaseEnabled === true ? 'true' : 'false'];
    })
  );
}
