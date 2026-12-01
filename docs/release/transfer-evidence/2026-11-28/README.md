# Chrome 4.2.10 testnet transfer receipts

These files preserve the Bitcoin Testnet4 and SORA Taira observations made on 28 November 2026 during Chrome 4.2.10 qualification. The Bitcoin transaction was observed in two different blocks after a testnet reorganization. The later observation is in `bitcoin-chain-check-163850.json`. The Taira transaction and the state used to verify it are in `taira-transfer.json` and `taira-transfer-state.json`.

Run `shasum -a 256 -c SHA256SUMS` from this directory to verify the five original evidence files. Their bytes match commit `0fcf4ece646e`.
