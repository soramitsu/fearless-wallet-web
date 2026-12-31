# Chrome 4.2.10 testnet transfer receipts

These files preserve the Bitcoin Testnet4 and SORA Taira observations made on 28 November 2026 during Chrome 4.2.10 qualification. The first five files capture observations through block 163,850. At 23:01 UTC on 28 November, Blockstream and mempool.space observed the same Bitcoin transaction at block 163,859 after another testnet reorganization. That observation is in `bitcoin-chain-check-163859.json`. The Taira transaction and the state used to verify it are in `taira-transfer.json` and `taira-transfer-state.json`.

Run `shasum -a 256 -c SHA256SUMS` from this directory to verify the five original evidence files. Their bytes match commit `0fcf4ece646e`.

Run `shasum -a 256 -c bitcoin-chain-check-163859.json.sha256` to verify the subsequent Bitcoin observation.
