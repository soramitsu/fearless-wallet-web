# Chrome Web Store release 4.2.12

Choose TON Mainnet or TON Testnet in the wallet. Check the network before
sharing a receiving address or approving a TON Connect request. The two
networks keep balances and transaction histories separate.

A Solana token held in several token accounts can now be sent in one payment.
Send and Max use up to 16 accounts for one token, and the review lists each
account and amount. If the accounts or amounts change, review the payment again.

Bitcoin wallets can find coins on older wrapped SegWit (BIP49) addresses. Open
Bitcoin history, expand **Older Bitcoin addresses** and turn on the scan. It is
off by default. New addresses stay native SegWit.

When you add a wallet, you can choose its SORA Nexus signing key. Earlier
Fearless wallets used Ed25519. Choose the original algorithm to restore a wallet.

A Bitcoin payment that never reached the network no longer blocks later Bitcoin
payments from the same account.

Staking lists pending rewards by era and page. Where a network pays one reward
at a time, choose a reward to review its fee before claiming.

The amount field now rejects pasted or dropped amounts with invalid grouping.
For example, pasting `1,25` in a field that uses a decimal point leaves your
previous amount unchanged. Enter `1.25` to send one and a quarter tokens.
