# Bitcoin restore and discovery

The browser wallet uses account `0` and native SegWit (BIP84) by default.
It scans both the receive branch `0` and the change branch `1`. New receive
and change addresses always come from BIP84.

| Network | Default account | Optional wrapped SegWit account |
| --- | --- | --- |
| Mainnet | `m/84'/0'/0'` | `m/49'/0'/0'` |
| Testnet | `m/84'/1'/0'` | `m/49'/1'/0'` |

## Recover older addresses

Open Bitcoin history, expand **Older Bitcoin addresses** and enable
**Scan wrapped SegWit addresses (BIP49)**. Unlock the wallet for initial
discovery. This setting applies only to the selected wallet and network.
The provider can associate the extra addresses with the wallet. Spending
native and wrapped coins together can also link the addresses on chain.

The wallet checks the [BIP49](https://bips.dev/49/) receive and change
branches independently. Only single-key P2SH-P2WPKH outputs at matching
paths can fund a payment. The fee estimate includes the 23 extra
non-witness bytes per wrapped input. Changing the setting invalidates a
previous review. It never moves coins on its own.

Disabling recovery stops additional wrapped address lookups and excludes
wrapped coins from the spendable balance. The wallet retains previously
discovered public descriptors locally so it can recognize change on mixed
payments in native address history. Disabling the scan cannot undo earlier
provider requests or public transactions.

## Scan behavior

For each branch, begin at index `0` and query the configured Esplora-compatible
Bitcoin indexer. A confirmed or mempool transaction marks an address used.
Stop after the configured number of consecutive unused addresses. The default
comes from `UNIVERSAL_WALLET_BITCOIN_NETWORKS[network].defaultGapLimit`
and is `20` on both networks. The next index is one after the last used
address on the corresponding native branch, or zero for an unused branch.

## Safety Limits

Runtime callers should keep `maxLookahead` at the default `1,000` unless a user
is in an explicit recovery flow. The discovery helper rejects the following inputs.

- blank mnemonics
- gap limits below `1` or above `100`
- lookahead values below the gap limit
- lookahead values above `10,000`
- impossible transaction counts from malformed indexer responses.

If the helper raises `bitcoin_discovery_lookahead_exhausted`, clients must not
commit partial discovery state as final. The recovery UI can offer an advanced
rescan with a larger lookahead or ask the user to verify that the selected
network and mnemonic are correct.

## Privacy And Reliability

Discovery is address-by-address and read-only. Public wallet builds must use the
registry-configured public Bitcoin indexer defaults unless the user explicitly
selects a local or custom indexer. Restore and rescan flows should run in the
background, surface indexer failures without hiding previously discovered
balances, and never log mnemonics, seeds, private keys, or full discovery state.
