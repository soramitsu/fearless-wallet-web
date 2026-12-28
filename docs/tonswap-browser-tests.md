# TONSwap Testnet browser checks

Run `yarn test:tonswap-browser` for the offline regression tests. They cover the delayed wallet catalogue, the duplicate Firefox review, and missing or invalid PNGs. They do not open a funded wallet.

## Establish the original permission

Use separate disposable testnet profiles. During setup on the earlier wallet version, open the picker once and call the Playwright helper from `scripts/tonswap-browser.mjs`.

```js
const choice = await chooseTonSwapWallet(page, { standalone });
```

The sheet can be open before the injected provider appears. The helper waits for the exact wallet button, checks the available choices and clicks once. Set `standalone` to true only for the standalone web profile with extensions disabled.

Finish setup and record the approved origin, account, network, connection timestamp and next request ID. Close the setup visit without disconnecting. Keep the profile and storage through the upgrade.

## Open TONSwap first

Navigate to [TONSwap Testnet](https://test.tonswap.org/swap) before opening the updated wallet UI. For extensions, verify the existing account is already connected. For standalone web, use **Open Fearless Web** to unlock the original wallet. Do not select a wallet or approve a new connection in this visit.

Keep the same document through settlement. Compare its time origin and navigation count, the saved grant and the observed TON Connect calls. Expect one restore and one send per approval. A T3 claim and swap are separate requests.

## Capture the visible Firefox approval

The open wallet tab can render the pending transaction while a separate popup displays it. A DOM match alone can select the hidden copy. Use the existing Firefox DevTools connection and the extension's exact `popup.html` URL. The following example assumes `request` sends a DevTools packet, `getTarget` returns a tab's frame and `evaluate` returns the result of a browser expression in that frame.

```js
const review = await visibleFirefoxReview({ tabs, popupPrefix, getTarget, evaluate });
if (!review) return; // Observe the next tab update while this same request is pending.

const { page: target, inspect } = review;
const receipt = await captureFirefoxApproval({ request, target, inspect, expectedText, file });
```

Obtain `expectedText` from the independently checked, collapsed signing review on that frame. Save each capture to a new file before expanding the raw request. Keep the complete approval text alongside the image because the popup can scroll. Use one destination per approval. Before dispatch, the helper exclusively creates an adjacent `.attempt` record with the browsing context, document and timestamp. It keeps that record if Firefox fails to respond or returns an invalid image. Preserve the record and stop the run on failure. The capture checks document identity and review contents, decodes the PNG, checks its pixels and returns the dimensions, SHA-256 and capture time.

A missing or changed review, a blank image or an existing file fails the capture. Never report an approval screenshot without a file. Capture does not press Approve. Keep the checks for site identity, testnet, amounts, fees, request ID and expiry in the signing flow.
