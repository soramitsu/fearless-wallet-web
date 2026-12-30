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
   model and signed-transaction schema pinned for that network. A Taira reset
   or upgrade therefore stops sends with `iroha_network_reset` or
   `iroha_node_protocol_unsupported` until the wallet is updated. Data models 4
   and 5 report the same schema hash, so the data model number decides.
   Balances and history need the same genesis and data model. An unknown
   transaction schema stops payments only: a read sends no transaction.
3. **Price.** The fee is computed exactly from `root_fees_v1` in
   `/v1/parameters`: `base_fee + per_byte_fee × frame bytes + per_instruction_fee
   + per_gas_unit_fee × 180` (Iroha's fixed native transfer gas). Data model 5
   also counts the bytes of the authority witness. On Taira that
   is 0.01 XOR. The first transaction an account signs on data model 5 also
   writes its key to the ledger, for `64 + the bytes of its controller` more gas:
   143 for an Ed25519 key, so a first Taira payment would cost 0.01715 XOR there. The wallet
   reads `controller.status` at `/v1/accounts/{account_id}` and adds that gas
   unless the key is `recorded`. The signed fee cap equals this fee, so the user
   authorizes exactly what they are shown. The amount must not exceed the asset's scale,
   and the account must hold the amount plus the fee.
4. **Encode and sign.** The network's pinned profile picks the vendored SDK of
   its data model (`src/util/irohaSdk.ts`): `@iroha/iroha-js` for data model 4,
   which both networks run today, and `@iroha/iroha-js-dm5` for data model 5. Its transaction codec builds the canonical
   payload. The key is derived locally from the mnemonic (`m/44'/617'/0'/0'`),
   signs the payload hash with Ed25519, and the SDK verifies the signature and
   authority before producing versioned bytes. On data model 5 those bytes end
   with the authority witness, which holds the public key: the account ID is only
   a commitment to it. Each SDK's native import resolves to a binding of its own
   data model (`src/util/irohaSdkBrowserBinding.ts` or
   `irohaSdkBrowserBindingV5.ts`), which supplies only I105 parsing and rendering
   from the wallet's address codec and refuses accounts of the other data model;
   all other native operations fail closed.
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
- that Taira's profile names the manifest's data model, the production codec
  picks the vendored SDK of that data model and the build routes the SDK's native
  import to the wallet binding;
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

## Account IDs and the two data models

Taira and SORA Minamoto both run data model 4 today. `taira.sora.org` served a
new ledger on data model 5 from 22 December 2026, and by 25 December it served
its earlier ledger again. Data model 5 is expected to return, to Taira first. The
wallet supports both models at once and keeps the choice in one place:
`transactionWire` in `src/consts/universalWallet.ts`.

| | Data model 4 (Taira and Minamoto today) | Data model 5 |
| --- | --- | --- |
| Account ID | the key itself | 50 bytes: header, curve ID, BLAKE2b-384 commitment to the key |
| Ed25519 address | `testu…` on Taira, `sorau…` on Minamoto | `testQ…` on Taira |
| Signed transaction | signature, payload, multisig field | the same, then the authority witness with the key |
| Iroha Connect | X25519 | ML-KEM-768, and the approval carries the key |

The I105 text codec is the same for both. Nothing may recover a key from an
address of data model 5, so the wallet always derives an address from the stored
key. A stored address in either format is shown in the network's present one: a
data model 4 address still holds its key, and a data model 5 address, as Fearless
4.2.13 saved them for Taira, needs the key stored with it. The format is described in Iroha's `specs/account_id_commitment.md`; its
vectors are in `tests/fixtures/iroha/`.

An address in the other format of the same network is recognized and refused as
a recipient: `iroha_recipient_address_retired` asks for the recipient's new
address, and `iroha_recipient_address_newer` asks for the recipient's current
address or a wallet update. The
wallet never converts a recipient. Saved contacts stay listed as they were
saved. A payment recorded under an account's earlier address still holds the
next one, and a site that was given an earlier address must connect again.

## When SORA Minamoto migrates

The migration keeps every key and changes every account ID (spec section 9.3).
Until the wallet is updated, the node's data model stops matching the pinned
profile and every Minamoto read and send is refused.

1. Set `nexus.transactionWire` to `IROHA_TRANSACTION_WIRES[5]` and `networkId` to
   the new genesis hash in one change. Either alone is refused by the node check.
2. Set `networks.nexus.networkId` in the manifest.
3. Regenerate the shared vectors with
   `scripts/generate-universal-wallet-passphrase-vectors.py` after adding Nexus
   to its data model 5 networks, and copy them to the iOS and Android wallets.

Old `sorau…` recipients, contacts, stored addresses and pending payments are then
recognized as retired. The unit tests run these rules for both networks on data
model 5 (`tests/helpers/irohaDataModel5.ts`).

Taira moves the same way with `taira.transactionWire`, and then the manifest also
names the data model 5 SDK under `artifact` and `wire`.

## After a Taira reset

Current state (25 December 2026): `taira.sora.org` answers for the ledger of
October, genesis `hash:4978D0BD…6D91#6774`, on data model 4, and the wallet is
pinned to it. The ledger of 22 December (`hash:2536F596…EE5B#21F5`, data model 5)
is a separate deployment. Fearless 4.2.13 is pinned to that one and refuses
`taira.sora.org`. Sends stay blocked until step 3 records a live transfer.

1. Read the new genesis hash from `/v1/explorer/blocks/1` and update
   `networkId` in `src/consts/universalWallet.ts` and the manifest.
2. Confirm `/v1/node/capabilities` still matches the manifest `wire` section. If
   the data model changed to the other one the wallet supports, change
   `transactionWire` and the manifest's `wire` and `artifact` with the genesis; for
   any other format, vendor an SDK release that encodes it.
3. Fund a test account from the faucet, run the live smoke, and replace the
   manifest evidence.
