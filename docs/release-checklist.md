# Release Checklist

Use this checklist for every browser-extension release PR to `master`.

For Chrome `3.0.10` Solana, use `docs/chrome-web-store-release-3.0.10.md` and `docs/send-kill-switch.md`.
For Chrome `3.0.9` Bitcoin and Taira sends, use `docs/chrome-web-store-release-3.0.9.md`.
For signed uploads after Verified CRX enrollment, follow `docs/verified-crx-uploads.md` using the unchanged, fully verified release ZIP.
For the first Chrome release with the side panel (new `sidePanel` permission and its dashboard justification), use `docs/chrome-side-panel.md`.
For the Chrome `3.0.8` metadata correction, use `docs/chrome-web-store-release-3.0.8.md`.
For the underlying `3.0.7` recovery changes, also use the recovery-mode release notes and approved privacy notice in
`docs/chrome-web-store-release-3.0.7.md`. Earlier configuration, permission and credentialed artifact guidance remains in `docs/chrome-web-store-release-3.0.6.md`.

## Before The Release PR

- Confirm all release work has landed on `master` through reviewed PRs with
  recorded local validation. Hosted CI is not used and is not a release
  prerequisite. Run the full local release gate and preserve its receipts.
- Confirm extension version, changelog, and release notes are final. The
  version in `package.json` feeds both the Chrome and Firefox manifests and
  must be above the published Chrome Web Store `3.0.9` (confirmed 24 October 2026).
- Run `yarn test:package-manager-audit && yarn audit:package-manager` and
  `yarn test:github-actions-audit && yarn audit:github-actions`; confirm
  `yarn.lock` is the only lockfile, Node `24.19.0` / Yarn `4.17.0` pins agree,
  and every workflow action is a SHA-pinned GitHub-owned action or allowlisted
  under the repository Actions policy.
- From the workspace root, run
  `node scripts/sync-canonical-asset-groups.mjs --check --require-pins --apps web --target web=<this checkout>`
  and confirm it prints "app copies match the root files". The shared portfolio
  files in `src/portfolio/data` (token groups with `untrustedAssets`, testnet
  ids, zero defaults) must be byte-identical to the root copies; the pin test
  in `tests/unit/shared-portfolio-config.spec.ts` only hashes the bundled
  bytes, so it cannot see a copy that is behind the root.
- Confirm no private extension keys, OAuth client IDs, analytics tokens, store
  credentials, or local environment files are committed.
- Run `bash ./scripts/test-branch-flow-audit.sh && bash ./scripts/audit-branch-flow.sh`
  and confirm the release branch flow rules still pass.
- Run `bash ./scripts/test-public-artifacts-audit.sh && ./scripts/audit-public-artifacts.sh`
  and confirm public artifact boundaries still pass.
- Run `bash ./scripts/test-todo-debt-audit.sh && bash ./scripts/audit-todo-debt.sh`
  and confirm no new TODO/FIXME/STOPSHIP debt was introduced.
- Run `yarn audit:dependencies`, `yarn audit:dependencies:production`, and
  `yarn test:crypto-dependency-shims`; confirm both audits have no findings or
  advisory ignores. The full audit also checks the installed development-tool
  guards documented in `docs/dependency-audit-exceptions.md`. Confirm the unused
  generic/BIP-322 crypto paths still fail closed.
- Confirm public extension builds work without private manifest credentials.
- Run `yarn test:extension-package`, `yarn test:extension-build-environment`,
  `yarn test:import-chrome-release-config`,
  `yarn test:prepare-chrome-release`, `yarn test:release-source-audit`,
  `yarn test:vendored-iroha-sdk-audit`, `yarn audit:vendored-iroha-sdk`,
  `yarn test:chrome-release-audit`,
  `yarn build:extension:zip`, and
  `yarn test:smoke:chrome:production`. From a clean reviewed release checkout,
  rerun both `yarn test:smoke:chrome:production` and
  `yarn audit:chrome-release:release` using the ignored
  `.env.chrome-release.local` file through `env-cmd` (or an equivalent
  credential manager) so the production extension public key, OAuth client ID,
  and public service configuration are available without being committed.
- Run `yarn test:smoke:polkaswap` against the production Chrome build (also required by
  `prepare:chrome-release`). It uses Chrome for Testing (`CHROME_BIN` or the local
  Playwright cache), a disposable wallet/profile, and a local dapp to verify fresh
  approval, concurrent connects, saved-permission reconnect after a measured
  4.5-second startup delay, and revocation. Before publishing 4.2.0, also run
  `yarn test:smoke:polkaswap --live` to check the current `polkaswap.io` integration.
  Reports are in `output/polkaswap-connection/`; the smoke never signs or transfers.
- From a fresh, clean reviewed checkout, run
  `yarn env-cmd -f .env.chrome-release.local -- yarn prepare:chrome-release` to
  produce the untagged candidate provenance. The release audit rejects any ZIP
  whose `extension-build-metadata.json` does not name the checked-out commit,
  a clean source tree, and the checked-out `yarn.lock` digest; never upload a
  ZIP from an older checkout or another branch. After the reviewed merge commit is
  tagged, rerun with `--require-tag`; diagnostic `--skip-automated-gates` runs
  are not release evidence and never write provenance.
- Run `IROHA_JS_SDK_RELEASE_REPO=<repo> IROHA_JS_SDK_RELEASE_TAG=<tag>
IROHA_JS_SDK_RELEASE_ASSET=<asset> IROHA_JS_SDK_RELEASE_SHA256=<sha256>
./scripts/audit-public-artifacts.sh` before enabling an Iroha browser SDK
  package in release builds. Use `IROHA_JS_SDK_VERSION=<version>` for a
  published npm package, or `IROHA_JS_SDK_TARBALL=<path>` for local
  release-candidate tarballs.
- Run
  `bash ./scripts/test-iroha-js-candidate-verifier.sh && bash ./scripts/verify-iroha-js-candidate.sh --replay-source &&
bash ./scripts/test-iroha-production-send-readiness-audit.sh && bash ./scripts/audit-iroha-production-send-readiness.sh`.
  Production builds enable Iroha (Taira) sends exactly when
  `config/iroha-production-send-readiness.json` is ready and release-enabled;
  the environment cannot override it. The gate requires the vendored
  `@iroha/iroha-js-dm5` 0.0.3 archive (1,373,284 bytes, 304 files, SHA-256
  `7fb8d3064823860f513ca9be4433aee9ce733c81919342e370c79d7a1401b1b7`, packed
  from Hyperledger Iroha `cf0ee26667fbf9a2fd8214e4104f4fee0846b923`), the
  pinned Taira network ID and wire constants, direct Torii REST transport, and
  live `yarn test:smoke:taira` evidence from an ancestor commit with unchanged
  transfer-path files. `prepare:chrome-release` reruns it with
  `--require-ready --live`. After a Taira reset, follow
  `docs/iroha-production-send-readiness.md` before releasing.
- Preserve the 2026-07-12 final-candidate evidence exactly. The exact tar and
  frozen patch are durably stored only as non-production evidence under
  `artifacts/iroha-js-candidate/b423c0f8bcd317fd945d6f66ce3fa679401dba7f`;
  the evidence manifest SHA-256 is
  `723c46192d369dac939f75d1ef1fb2f82456b3cd6afbd0ac51c0071383871a4d`
  and the patch SHA-256 is
  `b50de5592570e96f9d48374ed39d55cb4a4cc8298e99fc0657e698d3e4c81049`.
  This path is not a `package.json` dependency or production-loader import.
  Candidate source replay is entirely offline from the stored bounded archive:
  2,412,361 compressed bytes, 15,319,040 expanded bytes, 305 entries, archive
  SHA-256 `cb2931de7df8fd62e5580f4734f10f47ca33fa47d03f9264cc2c4cd9ea58484c`,
  inventory SHA-256 `949e4b1f101cc47ebcd37f933784bffa183224262c94200708c1fcf237bf61d4`,
  and reconstructed subset tree `04fbf3b60512c7daf734d3f72c6a60ceb79316af`.
  It requires no live checkout or Git/network access; because it deliberately
  excludes tracked `node_modules`, it does not claim the full repository is
  bundled. The exact repack restores only the stored generated checksum
  sidecar, and the adversarial verifier passes 40 checks. None of this
  constitutes publication, independent review, or production dependency
  pinning/integration.
  Focused: browser/package 23/23, package/type 5/5, affected regression 220/220, package-dist 132/132, local crypto-adapter guard 8/8, Kagemusha static parity 76/76, changed runtime source/dist 6/6 exact, and broader packed runtime composition 14/14 exact.
  Full: final `node --test` has 2,317 total / 2,244 passed / 73 intentional skips / 0 failed / 0 cancelled / 0 todo.
  Quality: green ESLint, changelog, `build:dist`, bundle gate, and `git diff --check`; npm full/production audits report 0 vulnerabilities. The exact `0.0.3` tar contains 154 files and 154 archive entries, 1,281,259 packed bytes, 7,914,958 unpacked bytes, npm SHA-1 `8ee3a23653fc4e2648f81dc12ce5cf00d36b4439`, tar SHA-256 `15c3eabb845b5fbde419035df9085d3db6ea8fea452d77aa328d73a334ccdea8`, and integrity `sha512-D/B55Y6GWQGsiBjy07PUbUOzSb8+zBRYgutNew8Wb3kJxMjahxHYOvcHbTBln1kOcgKogn/eCnQ/CC6iYrwStA==`.
  Historical frozen-candidate bundle (recorded 2026-07-12): exact esbuild `0.28.1`; Torii 854,715 bytes / 57 modules / cap 840 KiB; browser transaction codec 125,424 bytes / 36 modules / cap 132 KiB; browser Nexus 206,556 bytes / 45 modules / cap 205 KiB; canonical request 69,529 bytes / 31 modules / cap 75 KiB; browser IVM 9,644 bytes / 7 modules / cap 12 KiB; browser Kotodama 51,000 bytes / 6 modules / cap 51 KiB; and public aggregate 304,385 bytes / 51 modules / cap 300 KiB. All ten unique explicit browser export graphs passed Node-edge, static-Buffer, and runtime-Buffer guards with zero forbidden inputs and zero global-Buffer assignments. Preserve these as historical evidence; they are not the current upstream cap contract.
  Current upstream reviewed bundle contract (not immutable release-artifact evidence): at contract source commit `f6f8706977f5b3589ddbaea4d92f0e871b1cbe82`, exact esbuild `0.28.1` pins browser Nexus to a 215,950-byte / 46-module baseline under an exact 216 KiB cap and the public aggregate to a 314,580-byte / 52-module baseline under an exact 328 KiB cap. Both require zero forbidden Node inputs and zero global-Buffer assignments.
  Dirty-tree observation (not reviewed-baseline or release-artifact evidence): working tree `0fcb6a6961b8a15913c73a265a92877f69ceed4b` measured browser Nexus at 216,052 bytes / 46 modules and the public aggregate at 314,735 bytes / 52 modules, respectively 102 and 155 bytes above the reviewed baselines while still below their caps. The full check stopped on unrelated Torii at 933,497 bytes against 896 KiB. Production status remains blocked.
  Safari: **6 real Safari scenarios / 91 real Safari assertions / 0 failures** on native Safari 26.5.2. The replayable self-running loopback harness required neither WebDriver remote automation nor Apple-event JavaScript; both settings remained disabled. It bound the exact final tar, a random 32-byte nonce, exact IPv4 loopback origin, 91-assertion inventory digest `31b68d1c57fa6c652ceea255c43952bab43ef294358db31d31a4e03573543572`, and exact 1,127,726-byte / 79-input / 39-candidate-input bundle SHA-256 `f7781764f541f2c27b70b36f92bda81cddcad128918de73d67404746474a04ab`, then read a structured report through Safari's read-only document text property and closed only its owned window. Stored evidence SHA-256 is `02184886d34343924cfe9de378249759fb41b3430d2cd36ec83337955401368a`; contract/evidence/launcher negative checks pass 46/18/11. The older 1,648,973-byte static harness remains non-Safari compatibility evidence and is not counted. This closes only local Safari runtime QA, not publication, review, production integration, or live network gates.
  Nexus: payload hashes are recomputed at draft and finalize, canonical signed bytes/hashes are independently verified before submit, final hashes are mandatory, aliases must agree, caps precede copies, and no custom hasher bypass is accepted. The browser graph uses explicit Buffer and browser crypto/codec imports, bounded credentialless Fetch, descriptor snapshots with exact allowlists at every external-object boundary, and packed declarations without ambient Node types.
  Cross-language: four exact 27-entry families with fingerprint `f4f93f7ca4c6c244130e7bbd5b518df8`; Rust 1/1 data-model, 1/1 N-API, 20/20 exporter, and 17/17 xtask; JavaScript fixtures 22/22; Java 111/111; Kotlin 14/14; Python 47/47; Swift parity 11 executed / 5 expected ABI skips / 0 failures and broader changed-callsite 123 / 34 expected ABI skips / 0 failures. Frozen-candidate ABI-17 parity proves exact 6-proof/15-protocol inventories across Rust/C/Swift, exact Rust/C signatures for all 21 symbols plus `connect_norito_free`, header positive 1/1 and negative 15/15, JavaScript 76/76, and Swift V2 3/3. Keep the ABI 8 artifact versus minimum 14/frozen-candidate source 17 blocker explicit, and separately require a reviewed artifact and equivalent evidence for the current ABI-20 working source.
  Kagemusha V2 policy/Torii: 12/12 durable Torii-focused tests, 3/3 Core global-operation-ID tests, and 76/76 JavaScript static parity passed. `cargo check -p iroha_torii` has zero errors and 28 existing Core warnings; test builds expose 31 warnings from three additional test-only items. The main policy passed. Root/current OpenAPI specs are byte-identical at 663,006 bytes, SHA-256 `d773d734b5baddc20725982874ed7ef76320ab74e4b99402b2a36d4892764ae3`, and BLAKE3 `e771c3beac43c73b9628c7798b7401631b84508f8cd2fb3edc547124c157f960`. The manifest remains dirty (`665e6c059696facaadbd84e2f8203dc6aaf2a0bd8d24329e7774e4f0fe6ce36c`), unsigned, and has `generator_commit=null`; default/release verification rejects it and only explicit development `--allow-unsigned` passes. The redeem route advertises current 503 fail-closed behavior; 200 is conditional unreachable future behavior. OpenAPI xtask 20/20, portal 54/54, Torii 1/1, and CI checker pass. Keep V2 redeem fail closed until the canonical atomic operation-receipt backend exists.
  Confirm the strict Ed25519,
  canonical-metadata, bounds-first, defensive-byte-snapshot, shared compact
  vector, and cross-language raw-hasher checks remain green. This evidence does
  not replace publication, pinning, bundle integration, live preflight, or
  funded broadcast gates.
- Run `yarn test:e2e:local-chains` (needs `bitcoind` and
  `solana-test-validator` on `PATH`, or `FEARLESS_BITCOIND` /
  `FEARLESS_SOLANA_TEST_VALIDATOR`). It drives the real Bitcoin and Solana send
  code against `bitcoind -regtest` (through the Esplora-compatible shim in
  `scripts/local-chains/`) and `solana-test-validator`, and checks amounts,
  change, fees, confirmations, maximum sends, recipient checks, account
  deposits, and that an ambiguous or lost broadcast can never pay twice. These
  local chains hold no value; nothing contacts mainnet or testnet.
- Run `yarn test:smoke:bitcoin`,
  `yarn test:bitcoin-broadcast-evidence-template`,
  `yarn generate:bitcoin-broadcast-evidence-template -- --output
build/reports/bitcoin-broadcast-evidence-template.json`,
  `yarn test:bitcoin-broadcast-evidence-audit`, and
  `yarn audit:bitcoin-broadcast-evidence`. Before treating Bitcoin send as
  release-ready, use the generated template to prepare the manifest, run a
  funded live testnet broadcast with
  `FEARLESS_BITCOIN_TESTNET_LIVE=1 yarn test:smoke:bitcoin`, record the txid,
  outpoint, amount, source/recipient testnet addresses, canonical
  `https://blockstream.info/testnet/api` indexer URL, operator, timestamp, and
  commit in `scripts/bitcoin-testnet-broadcast-evidence.json`,
  set `status: ready` and `releaseEnabled: true`, then rerun
  `yarn audit:bitcoin-broadcast-evidence --require-ready`. Production builds
  enable Bitcoin sends exactly when that manifest is ready and release-enabled,
  and `prepare:chrome-release` then requires the ready audit to pass.
- Bitcoin and Solana sends ship enabled; the remote kill switch is veto-only
  (see `docs/send-kill-switch.md`). Do not publish the emergency veto template
  as part of the release.
- TON provider: with the candidate open on a funded TON wallet, the service
  worker console shows either `[TON] TON Mainnet: using https://ti.soramitsu.io
  (verified ton:mainnet)` or the explicit `using the registry node ... instead
  of TI (...)` line, and the TON row shows the real balance in the wallet's
  list, under the TON network chip and on the TON asset page (never 0, never "Balance
  update failed" while either provider answers). Keep
  `UNIVERSAL_WALLET_TON_PROVIDER.registryNodeFallback` on until
  `https://ti.soramitsu.io/api/indexer/v1/service-info` reports
  `"chainId": "ton:mainnet"` and its balance/state/txs routes answer
  `"network": "mainnet"`; TON sends need TI `readOnly: false` or the fallback.
  The `ton` key of the remote web config must stay absent.
- Team task during the staged rollout: from a team-owned wallet holding a small
  amount, make one mainnet canary send per platform with the release candidate
  (BTC to a Taproot or SegWit address with change; SOL to a new account; one
  SPL token to a recipient without a token account). Record the txids and
  signatures in the release notes before widening the rollout.
- Record local results for the branch-flow audit, public artifact audit,
  TODO-debt audit, production dependency audit, typecheck, lint, unit tests,
  extension build, Solana extension e2e smoke, and Bitcoin broadcast smoke.
- Confirm Universal Wallet migrations, preserved legacy signing/export access, and supported
  network registry changes are documented in the PR.
- Run `yarn test:upgrade:e2e` (Node 20 for the released builds, Chrome for Testing; see
  `tests/upgrade/README.md`) on the release commit and confirm every scenario passes: S1-S8, the
  ECDSA cohorts and the rollback rehearsal R1 to the clean `3.0.6` (never a `3.0.5` build).
  `yarn prepare:chrome-release` runs it as a gate; `--skip-upgrade-e2e` is recorded in the
  provenance and is refused with `--require-tag`. Attach `output/upgrade-e2e/<run>/report.json`
  to the PR.
- Run `yarn lint:webext:firefox:keyless` on a Firefox build without provider
  keys and `yarn lint:webext:firefox` on the provider-configured build.
  Both run locally. Compare changed warning sites with the reviewed
  expressions before updating the corresponding hashes.
- For a local Firefox recovery rehearsal, follow the [temporary add-on instructions](../tests/upgrade/README.md#firefox-recovery).
  The script covers the profile migration, unlock, recovery exports and popup CSP. Keep signed delivery and dApp
  checks separate.
- For the signed Firefox upgrade, in a new Firefox profile, install the AMO 3.0.x listing
  with the phrase-collection host blocked (a published 3.0.x may contain the unlock-time upload),
  create wallets with public test phrases only (never a funded wallet), update to the signed candidate
  XPI and confirm unlock, phrase/JSON export and a dApp signature; or attach the owner's written
  risk acceptance for skipping it.
- Confirm rollback owner, monitoring owner, and release communication channel.

## Release PR To `master`

- Open the PR from `release/<version>` to `master`.
- Include test evidence, migration notes, release notes, and rollback notes.
- Verify the release branch and merge target locally.
- Require review and passing local checks before merge. Include the tested commit
  and SHA-256 digests of the release artifacts.
- Merge with a merge commit so the release boundary is visible.
- Create the release tag only after the merge commit is on `master`.
- Check the Chrome Web Store developer dashboard for a pending draft built from
  an unreviewed candidate (for example the unpublished `3.0.6`) and cancel it
  before submitting.

## After Release

- Verify the packed Chrome artifact matches the tagged commit: its
  `extension-build-metadata.json` `sourceCommit` is the tagged commit and
  `sourceDirty` is `false`.
- Set `FIREFOX_LISTING=fearless-wallet` for the original Mozilla listing when building the ZIP, reproducing it from source and running the Firefox smoke test. The default targets `fearless-wallet-extension`. Check the add-on ID against the intended listing before uploading.
- Firefox packages carry no Git provenance, so AMO reviewers can rebuild them
  from a source archive. Verify the uploaded Firefox ZIP by rebuilding
  `yarn build:extension:firefox:zip` from `git archive <tag>` (the AMO source
  upload) and confirming the ZIP is byte-identical.
- Monitor install/update failures, wallet creation/import, dApp provider
  requests, signing errors, and indexer error rates.
- Keep the hotfix path ready from `master` until rollout completes.
