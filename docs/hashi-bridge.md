# HASHI bridge (SORA ↔ Ethereum)

HASHI is SORA's bridge to Ethereum: the `ethBridge` pallet on SORA mainnet and the bridge contracts on Ethereum
mainnet. The wallet runs it itself, ported from Polkaswap (`polkaswap-exchange-web` `src/utils/bridge/eth`,
`src/store/bridge`), with the wallet's own keys. When enabled, open it from Cross-chain → "Open the HASHI bridge".

## What happens

**SORA → Ethereum** (two transactions)

1. The wallet signs `ethBridge.transferToSidechain(asset, ethereumAddress, amount, 0)` with the wallet's SORA key and
   reads the request hash from the extrinsic's `ethBridge.RequestRegistered` event.
2. The bridge peers sign the request (`requestStatuses` becomes `ApprovalsReady`, usually 10–60 minutes).
3. The user claims on Ethereum with the same wallet's Ethereum key, paying ETH gas. The claim is built only from what
   the peers signed (`ethBridge_getApprovedRequests`):
   - an asset made on SORA (Thischain: XOR, PSWAP, …): `receiveBySidechainAssetId` on the bridge contract;
   - an Ethereum token (Sidechain: ETH, DAI, …): `receiveByEthereumAssetAddress` on the bridge contract;
   - VAL (the only SidechainOwned asset): `mintTokensByPeers` on the VAL master contract.
   SORA keeps an outgoing request `ApprovalsReady` after it is claimed; the contract's `used(requestHash)` says whether
   it was claimed.

**Ethereum → SORA** (one or two transactions on Ethereum, none on SORA)

1. For an ERC-20, the wallet approves exactly the amount for the bridge contract (resetting a smaller leftover
   allowance to zero first, which USDT-style tokens require). It never grants an unlimited allowance.
2. It sends `sendERC20ToSidechain(soraAccountId, amount, token)` or `sendEthToSidechain(soraAccountId)`.
3. The peers import the deposit on SORA by themselves; `ethBridge_getRequests([ethTxHash], 0, true)` reaches `Done`.

The recipient is always the same wallet's other account; the user cannot type an address.

## Differences from Polkaswap

- **XOR** is decommissioned on the legacy Ethereum XOR master (`ethBridge.legacyEthereumXorDecommissioned`, block
  26,329,670) and registered as Thischain. Polkaswap's code still sends XOR claims to `mintTokensByPeers`; the wallet
  claims XOR through the bridge contract, as the XOR claims that succeeded on mainnet on 2026-11-24 did.
- **No SubQuery.** The SORA indexer did not answer on 2026-11-25 (both gateways: "failure to get a peer"). The request
  hash comes from the block's events, and a SORA
  transfer whose confirmation was lost is located by scanning finalized blocks in batches of up to 80. The wallet resumes from its saved position.
- **TBCD** is left out: SORA multiplies and divides its bridge amounts by `denomination.denominator` (1e38).
- **Pinned contracts.** The bridge contract `0x313416870A4da6F12505a550B67bB73c8E21D5d3` and the VAL master
  `0xd1eEB2f30016FFfd746233Ee12c486E7Ca8eFeF1` are compiled in. SORA's `bridgeContractAddress(0)` and
  `valMasterContractAddress()` must match, or nothing is quoted or signed.
- **Run before signing.** Every claim and deposit is estimated by the node first; one that would revert is not sent.
- **Fee ceilings.** The SORA fee and the Ethereum fee the confirmation showed are ceilings; a higher fee at signing is
  refused and the screen asks for a new review.

## Records and recovery

The wallet saves each transaction hash in `fw:hashiTransfers` before broadcast. It checks open transfers every 20 seconds while the enabled bridge screen is open on mainnet. When transfers are paused, Cross-chain offers “View HASHI transfer history” only for the selected wallet with saved records. Opening history reads local records. Select “Refresh” to check their status without enabling approvals, deposits or claims. A wallet reset clears the ledger with the account records.

| Status | Next step |
|---|---|
| `sora-pending` | A finalized registration advances to `awaiting-approvals`. Expiry ends the transfer only after an uninterrupted search and a finalized nonce check. |
| `awaiting-approvals` | `ApprovalsReady` → `ready-to-claim` (or `complete` if `used`) |
| `ready-to-claim` | User claims → `claim-pending` |
| `claim-pending` | Finalized success or confirmed contract use completes the claim. A finalized revert allows another claim. |
| `approve-pending` | Finalized approval enables the deposit. A finalized revert or explicit refusal ends the attempt. |
| `ready-to-deposit` | User sends the deposit → `deposit-pending` |
| `deposit-pending` | Finalized success advances to `awaiting-sora`. A finalized revert ends the deposit. If Ethereum cannot supply a receipt, only a matching finalized credit on SORA can complete it. |
| `awaiting-sora` | A finalized credit with matching deposit and request hashes, network, sender, recipient, asset and amount completes the transfer. |

A pending transaction reserves the wallet against another send. The wallet checks the active account, authentication and release policy before signing and again before broadcast. An older deposit whose original hash was lost requires independent reconciliation.

## Policy

`hashiBridge` is a release capability (`action-capability-service`) and is **off**. The release policy turns a
fund-moving capability on only with funded route evidence, and none exists. Remote configuration can only veto it.

## Open before it can be turned on

- VAL: no claim under signature version V3 and no VAL deposit was checked.
- A full round trip signed by this wallet with real funds.

## Verification

- `tests/unit/hashi-bridge-protocol.spec.ts` rebuilds three claims and two deposits that succeeded on Ethereum mainnet
  on 2026-11-24 byte for byte from SORA's RPC answers, and encodes `transferToSidechain` against SORA's spec-142
  metadata (`tests/fixtures/metadata/sora-142.scale.gz`) identically to the extrinsics SORA registered.
- `tests/unit/hashi-bridge-service.spec.ts` runs every step against fake SORA and Ethereum nodes and checks the signed
  Ethereum transactions themselves.
- `tests/unit/hashi-bridge-screen.spec.ts` covers the screen.
- `FEARLESS_E2E_HASHI_MAINNET=1 vitest run tests/e2e-chains/hashi-mainnet-readonly.spec.ts` runs the service read-only
  against SORA mainnet and Ethereum mainnet (registry, balances, quotes, pinned contracts, claim rebuilds).
- `node scripts/solana-extension-smoke.mjs --hashi-screenshots [dir]` (on a `NODE_ENV=production` test build) walks
  the screen in the real popup at 561 x 600 with fixture answers and fails on any horizontal overflow.

Not covered without a funded wallet: a full round trip signed by the wallet itself.
