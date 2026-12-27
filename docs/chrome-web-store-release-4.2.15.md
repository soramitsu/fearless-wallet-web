# Chrome Web Store release 4.2.15

WalletConnect now shows the signing permissions each app requests on each
network. A connection that requests only message signing cannot also request
a transaction signature.

If Fearless cannot verify an older connection’s permissions, it stops signing
requests before review. Open Connections, select the app, disconnect and
connect again from the app. Review the permissions before approving.
