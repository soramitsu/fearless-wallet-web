# Vendored Iroha JavaScript SDK 0.0.3

`iroha-iroha-js-0.0.3.tgz` is `@iroha/iroha-js` 0.0.3 packed from the public
Hyperledger Iroha source:

- repository: <https://github.com/hyperledger-iroha/iroha>
- commit: `0326eeb00625586512592b3970803255a96f2e4d` (`optimizations`, 2026-12-12),
  path `javascript/iroha_js`
- bytes: `1,227,729`
- files/archive entries: `285`
- SHA-256: `6f62067af914ca5ed8b450ac7928daae4080972854e30a419f76b14ca4f822ba`

The wallet uses three browser entry points: `@iroha/iroha-js/transaction-codec`
(canonical transfer payloads, payload hashing and signed-transaction
finalization, and for IrohaConnect the rebuild and validation of dApp transfer
and contract-call payloads before they are reviewed), `@iroha/iroha-js/crypto`
(ML-DSA-65 and ML-DSA-87 seed expansion and signing), and `NetworkId` from
`@iroha/iroha-js/browser`. The SDK reaches
its Rust binding only to parse and render I105 account literals; the extension
build redirects that import to `src/util/irohaSdkBrowserBinding.ts`, which uses
the wallet's I105 codec. Every other native operation still fails closed.

This SDK encodes data model 4 with signed-transaction schema hash
`7ab5ff9c572efb316deac478f19209c5`, the format Taira reported on 2026-10-22
(`/v1/node/capabilities`). Transfers check that pair on the node before signing.

## Reproduce

After an immutable wallet install, run these commands from the wallet root.
Supply the local Iroha repository containing the two pinned commits.

```sh
bash scripts/verify-vendored-iroha-source.sh /path/to/iroha
node scripts/test-vendored-iroha-js-sdk-audit.mjs
```

The first command checks the installed files and rebuilds both archives from
Git objects in a temporary directory with npm offline. It compares every byte.
The second links the nine runtime imports in browser mode without executing
the bundle. These checks cover the vendored wallet and its development peer.
The cross-platform release also needs its own published archive and approved
digest. The published-package validator checks a separate distribution layout.

### Manual wallet rebuild

With Node 24.19.0 and npm 11.21.3:

```sh
git -C <iroha checkout> archive 0326eeb00625586512592b3970803255a96f2e4d javascript/iroha_js | tar -x -C <empty dir>
cd <empty dir>/javascript/iroha_js
npm run build:dist
npm pack --ignore-scripts
```

`yarn audit:vendored-iroha-sdk` pins the archive bytes and digest, the export
surface the wallet imports, the SDK's fail-closed browser native shim, and that
the installed package matches the archive byte for byte.

## Connect v1 test peer

`iroha-iroha-js-0.0.3-581c49d959.tgz` is the previous archive from the same
repository at `581c49d95995b57b2b0ef3245a6f11b01248ad08` (1,082,778 bytes,
259 entries, SHA-256 `1fefeae587873fed45821f4a59f7b5722eab72dcc161561ffa7ecdb97049dd41`).
It is installed as the dev dependency `@iroha/iroha-js-legacy` solely to test
the dApp side of deployed X25519 Connect sessions. The current SDK's Connect
peer uses ML-KEM. The wallet imports only the current SDK.

Both archives report version `0.0.3`. Run `yarn audit:vendored-iroha-sdk`
after an immutable install to compare each archive and installed file against
its own pinned version of the SDK. The older archive belongs in
`devDependencies` only. The send readiness audit rejects references to its
package name in wallet source.
