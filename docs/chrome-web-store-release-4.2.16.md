# Chrome Web Store release 4.2.16

Solana tokens load again. When the usual Solana nodes refuse to list your
tokens, the wallet now asks two other public services, and then reads every
amount from its own nodes. If no service can list them, the tokens you already
hold are still read and can still be sent.

You can now send Token-2022 tokens that carry extra settings, such as PYUSD. If
a token charges a transfer fee, is paused or cannot be sent for another reason,
the wallet says why.

TON balances recover by themselves when the TON service is busy.

Bitcoin balances and history now move to a second public service when the first
one refuses to answer, and long histories stay complete there.

You can now add a memo when you send TON or TON tokens. Exchanges use it to
credit your deposit. The wallet shows the memo again before you confirm, and
asks for one when the address is known to need it. Payments without a memo no
longer carry the text "ton transfer".
