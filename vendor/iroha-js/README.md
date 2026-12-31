# Vendored Iroha JavaScript SDK 0.0.3

The wallet bundles one SDK release for each data model it supports, and
`src/util/irohaSdk.ts` picks one from the network's pinned profile:

| Package | Data model | Network | Archive |
| --- | ---: | --- | --- |
| `@iroha/iroha-js` | 4 | Taira and SORA Minamoto | `iroha-iroha-js-0.0.3.tgz` |
| `@iroha/iroha-js-dm5` | 5 | none yet; Taira is expected to move first | `iroha-iroha-js-0.0.3-cf0ee26667.tgz` |

A third archive is a test peer only. Remove the data model 4 SDK once no pinned
network runs data model 4.

## Data model 4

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
`7ab5ff9c572efb316deac478f19209c5`, the format both networks report
(`/v1/node/capabilities`). Transfers check that pair on the node before signing.

## Data model 5

`iroha-iroha-js-0.0.3-cf0ee26667.tgz` is packed from the same repository at
`cf0ee26667fbf9a2fd8214e4104f4fee0846b923` (`optimizations`), path
`javascript/iroha_js`:

- bytes: `1,373,284`
- files/archive entries: `304`
- SHA-256: `7fb8d3064823860f513ca9be4433aee9ce733c81919342e370c79d7a1401b1b7`

It is installed under the alias `@iroha/iroha-js-dm5`. The wallet uses its
transaction codec and `NetworkId`; ML-DSA keys come from the data model 4 SDK,
because key derivation is the same. Its native import resolves to
`src/util/irohaSdkBrowserBindingV5.ts`. Data model 5 has the same schema hash as
data model 4, so only the reported data model number tells them apart.

## Reproduce

After an immutable wallet install, run these commands from the wallet root.
Supply the local Iroha repository containing the three pinned commits.

```sh
bash scripts/verify-vendored-iroha-source.sh /path/to/iroha
node scripts/test-vendored-iroha-js-sdk-audit.mjs
```

The first command checks the installed files and rebuilds all three archives from
Git objects in a temporary directory with npm offline. It compares every byte.
The second links the nine runtime imports of each wallet SDK in browser mode
without executing the bundle. These checks cover both wallet SDKs and the
development peer.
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
the dApp side of X25519 Connect sessions, which data model 4 networks use. The
newer SDKs' Connect peers use ML-KEM; the data model 5 SDK is the test peer for
that key agreement. The wallet never imports this archive.

All archives report version `0.0.3`. Run `yarn audit:vendored-iroha-sdk`
after an immutable install to compare each archive and installed file against
its own pinned version of the SDK. The older archive belongs in
`devDependencies` only. The send readiness audit rejects references to its
package name in wallet source.
