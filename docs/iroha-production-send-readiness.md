# Iroha send readiness (browser extension)

Taira testnet sends are built in the extension background and submitted
directly to Torii's REST API. The wallet does not use Torii's MCP endpoint.
SORA Minamoto uses its pinned Torii origin for account reads. The release
manifest's `nexus` entry covers sends only. The wallet refuses estimates and
direct sends on Minamoto until there is independent transfer evidence.

The machine-readable state is `config/iroha-production-send-readiness.json`.
Production builds require a ready manifest, a Taira-specific enablement and
current evidence. Vite runs the offline audit before each enabled production
bundle. Changes in HEAD, the Git index or the working tree invalidate older
evidence. The `historicalEvidence` archive is excluded from release decisions.
Release preparation also verifies settlement on the live network.

## Routed list responses

Every account asset, account history and asset catalogue page needs evidence
that the reply covers the requested data. Public responses identify lane 0,
dataspace 0 and a local, proxy or external route. When any fanout counter is
present, all six counters are mandatory. The number of attempted routes must
be a positive safe integer, every attempt must succeed and all four failure
counters must be zero. Each page needs HTTP 200 without a Content-Range header.
The terminal page must supply an explicit null cursor. A malformed or repeated
continuation invalidates the page even if it contains the expected receipt.

The release audit applies the same rule to both accounts' settlement history.
Direct transaction and node metadata endpoints need no public route headers.
If they supply fanout counters, the full set is checked.

## Transfer path

1. **Prepare.** The stored Iroha account, recipient, amount and asset are
   normalized; I105 literals must belong to the selected network and amounts
   must be canonical decimals.
2. **Check the node.** Before anything is signed, the wallet reads the genesis
   block (`/v1/explorer/blocks/1`) and `/v1/node/capabilities`. The genesis hash
   must equal the pinned Taira network ID, and the node must report the data
   model and signed-transaction schema the bundled codec encodes. A Taira reset
   or upgrade therefore stops sends with `iroha_network_reset` or
   `iroha_node_protocol_unsupported` until the wallet is updated.
3. **Price.** The fee is computed exactly from `root_fees_v1` in
   `/v1/parameters`: `base_fee + per_byte_fee × frame bytes + per_instruction_fee
   + per_gas_unit_fee × 180` (Iroha's fixed native transfer gas). On Taira that
   is 0.01 XOR. The signed fee cap equals this fee, so the user authorizes
   exactly what they are shown. The amount must not exceed the asset's scale,
   and the account must hold the amount plus the fee.
4. **Encode and sign.** `@iroha/iroha-js/transaction-codec` (vendored 0.0.3)
   builds the canonical payload. The key is derived locally from the mnemonic
   (`m/44'/617'/0'/0'`), signs the payload hash with Ed25519, and the SDK
   verifies the signature and authority before producing versioned bytes. The
   SDK's native import resolves to `src/util/irohaSdkBrowserBinding.ts`, which
   supplies only I105 parsing and rendering from the wallet's address codec; all
   other native operations fail closed.
5. **Submit.** `POST /v1/pipeline/transactions` sends the exact signed bytes
   once. The receipt hash must match. The wallet then polls
   `/v1/pipeline/transactions/status` until the transaction is state-resolved
   `Applied`, reporting `Rejected` and `Expired` outcomes. A timeout or dropped
   connection after submission is reconciled by status only; it is never
   resubmitted or re-signed. Transactions live for 60 seconds and the wallet
   waits up to 90; if no final status arrives, it reports the outcome as
   unknown with the transaction hash instead of a failure.

## Evidence and release gate

Live evidence comes from the extension's own transfer path:

```sh
FEARLESS_TAIRA_LIVE=1 FEARLESS_TAIRA_MNEMONIC="..." FEARLESS_TAIRA_RECIPIENT="testu..." \
FEARLESS_TAIRA_EVIDENCE_OUT=build/reports/taira-transfer-evidence.json yarn test:smoke:taira
```

Use two disposable Taira accounts and fund the sender through the faucet.
Commit the transfer code before running the release smoke. Every file in
`transferPathFiles` must be a tracked file in that commit, including new
modules. Record the output, the producing commit and the operator under
`evidence` in the manifest.

`bash scripts/audit-iroha-production-send-readiness.sh` (offline) checks:

- the vendored SDK archive's size and SHA-256 and the `package.json` pin;
- the pinned Taira network ID, Torii URL and wire constants in
  `src/consts/universalWallet.ts`;
- that the production codec imports the vendored transaction codec and the
  build routes its native import to the wallet binding;
- that no wallet source calls Torii MCP or reintroduces a global native seam;
- that Minamoto’s deployment is pinned and only Taira may use this send gate; and
- that every evidence entry was recorded on the pinned genesis within the last
  30 days, by a commit that is an ancestor of the audited one, with no changes
  since then to the transfer-path files listed in the manifest. Changing any of
  them requires fresh evidence.

`--require-ready --live` (run by `yarn prepare:chrome-release` when Iroha sends
are enabled) also confirms on Taira that the genesis and wire format still
match. It verifies the global, state-resolved `Applied` hash and block, then
matches the successful outgoing and incoming XOR transfers on both accounts.
The ledger time must agree on both sides and be within five minutes of the
recorded smoke time. The check reads up to five pages per account and rejects
incomplete gateway responses. With no receipts, `--live` reports
`live=network-only` and `--require-ready` still fails.

`bash scripts/test-iroha-production-send-readiness-audit.sh` exercises the gate
against tampered and stale fixtures.

## After a Taira reset

Current state (23 December 2026): sends are blocked. Taira restarted on
22 December with genesis `hash:2536F596…EE5B#21F5` and data model 5. Account
IDs are now 50-byte commitments to the controller, so the node refuses the
earlier `testu…` addresses with `ERR_INVALID_NORM_VERSION`, and a transaction
carries its controller as a witness. The bundled SDK encodes data model 4.
SORA Minamoto still runs data model 4. Step 2 below applies: sends stay off
until an SDK release with the new format is vendored.

1. Read the new genesis hash from `/v1/explorer/blocks/1` and update
   `networkId` in `src/consts/universalWallet.ts` and the manifest.
2. Confirm `/v1/node/capabilities` still matches the manifest `wire` section;
   if not, vendor an SDK release that encodes the new format.
3. Fund a test account from the faucet, run the live smoke, and replace the
   manifest evidence.
