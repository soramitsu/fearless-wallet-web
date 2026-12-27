# WalletConnect in Fearless

Fearless speaks WalletConnect v2 with its own client, in
`src/extension/background/extension-base/src/services/wallet-connect-service/protocol/`. It replaced the WalletConnect
SDK (`@walletconnect/sign-client`, `core`, `utils`, `types` and `universal-provider`), which is under the WalletConnect
Community License and is not open source, together with the small `@walletconnect` JSON-RPC and encoding helpers. No
`@walletconnect` package is a dependency of this repository.

The client plays both of Fearless's roles with one relay connection and one stored record:

- the wallet that dApps pair with: proposals, approval and refusal, signing requests, ping and disconnection;
- the dApp that pairs with a phone wallet for mobile accounts: proposal, settlement, requests, and the phone's updates,
  extensions and disconnection.

A session in which Fearless is the controller is a wallet session. The client refuses signing requests in any other
session, and namespace updates or extensions from a peer that is not the controller.

A wallet session grants only supported signing methods the dApp requested on each network. Two required
network commands, `wallet_switchEthereumChain` and `wallet_addEthereumChain`, can also appear in a grant.
Neither authorizes a signature.

## When a session needs reconnection

The wallet and mobile-account roles check the whole session before signing. A missing required or optional
proposal record, overlapping grants, or a method without an original request blocks signing on every network.
Older clients could merge networks or method lists. Each legacy proposal entry and grant must refer to one
chain, and one original entry must account for all the methods in that grant. Explicitly empty proposal maps
are valid when the other map supplies the evidence.

New proposals carry a local `scopedPermissions` flag into settlement. The client ignores flags supplied by peers
or imported SDK sessions. New sessions may group equivalent networks after checking the requested methods on
each one. The stored grant remains intact across restarts, including for a blocked session. Session updates
cannot clear the block. Disconnect and pair again to review permissions on a new topic.

## Files

| File | What it does |
| --- | --- |
| `crypto.ts` | X25519 key agreement, HKDF-SHA256 session keys, SHA-256 topics, ChaCha20-Poly1305 envelopes (type 0; type 1 is read, never opened), the relay's EdDSA sign-in token |
| `relay.ts` | The relay over a WebSocket: subscribe, publish, acknowledge deliveries, fetch held messages, reconnect |
| `client.ts` | Pairing, proposals, sessions and requests for both roles, expiry, events |
| `validation.ts` | Reads what peers send; anything malformed or oversized is refused |
| `verify.ts` | The Verify service: a signed (ES256) attestation of the dApp's origin, or the service's answer by message hash |
| `store.ts` | The one stored record, and the import of SDK 2.x records |
| `uri.ts`, `errors.ts`, `types.ts` | Pairing links, the protocol's error codes, and its message shapes |

The cryptography uses `@noble/curves`, `@noble/hashes`, `@noble/ciphers` and `@scure/base` (MIT), which the wallet
already uses for keys.

## On the wire

The client follows the published protocol: relay methods `irn_subscribe`, `irn_batchSubscribe`, `irn_publish`,
`irn_unsubscribe`, `irn_batchFetchMessages` and `irn_subscription`, each Sign method's relay tag and lifetime, padded
base64 envelopes, and the pairing link format. A test checks the relay sign-in token against the bytes WalletConnect's
own relay-auth produces for the same inputs. The session-key test uses the RFC 7748 X25519 keys.

The relay holds a message published to a topic nobody listens to, and gives it to the first client that subscribes.
That is how a proposal published before the wallet scans the link still reaches it. Each held message is delivered
once.

Not offered: one-click authentication (`wc_sessionAuthenticate`; dApps fall back to their proposal), link mode, and
push notifications.

## Storage and upgrades

The client opens after master-password unlock. The accounts store holds one `walletconnect:v2` envelope in extension
local storage or web IndexedDB. A random salt and scrypt (N=32768, r=8, p=1) derive its key. Each whole-record write
uses XChaCha20-Poly1305 with a new nonce and a format-specific authentication context. Password changes re-encrypt
the envelope in the same commit as the verifier. Lock leaves both relay roles listening: a request can prompt for
unlock and approval, but the relay key cannot unlock the wallet or authorize a signature. A wallet without a master
password cannot pair. Chrome keeps only the derived record key in trusted-context `chrome.storage.session` so an
MV3 worker can resume while locked. A browser restart (or extension reload/update) clears it; the first unlock
resumes WalletConnect. On web the key lives only in page memory, so a reload also requires unlock. Reset drops the
key; a successful password change drops the old key and resumes with the rotated envelope.

On first unlocked use the client preserves the v1 record, or imports the SDK 2.x sessions, pairings, keys and relay
identity. It decrypts and checks the persisted envelope before removing legacy records. Interrupted cleanup resumes
after authenticated readback. Downgrades do not restore old sessions; leaving a plaintext rollback copy would defeat
the protection. Removing database records is not secure disk erasure. Copies made before migration are not protected
retroactively. Re-pair if one may have been exposed.
SDK proposals and requests in flight are not imported. Expiries are reported on restart as before.

After a worker starts, the client waits two seconds before it reconnects to the relay and reports expiries. The
services attach their listeners after a storage read of their own, and must not miss a request the relay held while the
worker was stopped.

## Validation

- `tests/unit/wallet-connect-protocol.spec.ts` runs both roles against an in-memory relay that follows the live relay's
  delivery rules. It covers pairing before subscription, approval, refusal, requests, redelivery, role refusals,
  forged settlements, expiry, restarts, the SDK 2.x import, Verify and reconnection.
- `scripts/walletconnect-pairing-smoke.mjs` and `scripts/walletconnect-dual-role-smoke.mjs` drive the built extension in
  Chrome against the live relay. The peer is the in-repo client (`scripts/walletconnect-peer.mjs`). With
  `WALLETCONNECT_REFERENCE_SDK` set to a directory outside this repository where `@walletconnect/sign-client` and
  `@walletconnect/utils` are installed, the peer is the SDK most dApps ship instead. That checks Fearless against what
  real dApps and phone wallets run, without making the SDK part of this repository.
- For simulated missing and merged history, run `node scripts/walletconnect-dual-role-smoke.mjs --reconnect --extension <directory>`
  with `CHROME_BIN` pointing to Chrome for Testing. The test creates an isolated profile, pairs over the public relay
  and restarts the wallet with missing and merged history in its own test record. It checks for a refusal before
  signing review, the warning in the connection list and details, and the dApp’s receipt of each disconnect.
  It then pairs again, restarts, and verifies a signature from a session granted only `personal_sign`.

### Upgrade a real session over the live relay

With Chrome for Testing and the external reference SDK configured as above, run this against an unpacked
release and a newer build.

```sh
node scripts/walletconnect-dual-role-smoke.mjs --upgrade-from <old-directory> --extension <new-directory>
```

The old manifest must carry its public extension key. When the new build has no key, the test copies the
old key into a disposable copy of the new manifest to preserve the extension ID. Both builds run in the
same temporary Chrome profile. The test pairs the old wallet on Ethereum and Polygon and verifies a message
signature. It then closes Chrome, replaces the extension files and starts Chrome again. The test checks
the SHA-256 of the running background script on both versions. If Chrome started from its cached old
worker, the test reloads the unpacked extension and verifies the new script before unlocking the wallet.
The original session must refuse signing before review. It checks the list and details warnings and clicks Disconnect. The dApp
must observe deletion, a fresh topic, a grant limited to `personal_sign` and a valid signature after restart.
The test never edits the saved session.

For 4.2.2 add `--legacy-expiry` to include a five-minute expiry on the historical SDK proposal.
The fresh proposal uses the reference peer's default format. To upgrade just after both peers acknowledge
the old session, use `--upgrade-after-pairing`. This omits the pre-upgrade signature. All post-upgrade
checks, including the independently verified signature on a fresh topic, still run.
