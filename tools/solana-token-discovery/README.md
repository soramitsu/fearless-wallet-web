# Solana token discovery

This Node 24 handler serves one route, `https://si.soramitsu.io/api/discovery`.
Run `node --test test/*.test.mjs` from this directory. The tests use mock
responses and require no RPC credentials. Passing them does not verify a deployment.

## Operator setup

After deployment approval, mount `api/discovery.js` at that path or proxy only
that path to the serverless handler. Preserve the request method, origin, body,
response status and bytes. Disable caching, redirects, compression transforms
that alter the decoded JSON, and range responses. Keep the function timeout
above the handler's eight-second deadline.

Set `SOLANA_DISCOVERY_RPC_URL` in the server's secret store to a dedicated
HTTPS mainnet endpoint with a read-only quota for `getGenesisHash`, `getSlot`
and `getTokenAccountsByOwner`. The provider must support confirmed reads,
minimum context slots and base64 data slices for SPL Token and Token-2022.
The URL can contain a provider key in its path or query. User information and
fragments are rejected. The handler reads the URL at startup. Invalid settings
stop initialization. Leaving the variable unset uses the shared public Solana
endpoint for local diagnostics.

## Privacy and verification

GET checks mainnet identity and returns a freshly measured confirmed slot
without a wallet address. POST accepts compact JSON in the exact order
`{"owner":"…","minContextSlot":12345}`. The owner-only form remains valid.
The optional slot must be a positive safe integer within 64 slots of the
provider's fresh POST measurement. Both token programs must reach the higher
of these two slots, even if a list is empty. POST reports that minimum only
after verifying both results. The request cannot change a later GET.

The service and RPC provider see the public address and its token account associations.
The handler returns only the identity, owner, program IDs, slots and account
keys. The extension reads token amounts separately. No signing takes place.

Keep bodies, full upstream URLs and identifying headers out of proxy logs,
traces and error reports. Strip untrusted `x-vercel-forwarded-for` values and
set the client IP only at a trusted edge. The handler uses a salted digest for
per-instance throttling. Apply a shared edge limit across replicas.

Check GET on the SI origin before running a test with a public fixture. Verify
both programs against an independent RPC. A 429, 503, partial reply or failed
identity check means discovery is unavailable. Only a successful response
containing both complete groups can describe an empty inventory.
