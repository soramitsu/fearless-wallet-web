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

## Verify the Firefox visit order

Run `node --test scripts/test-tonswap-firefox-order.mjs` for the clock and ordering tests. Record `runnerAt` with `new Date().toISOString()` when the runner receives each Firefox observation. Store the restoration observation's `runnerAt` as `restoredAt` in the visit proof. Keep Firefox's original `at` and `performance.timeOrigin` values intact.

Run `node scripts/tonswap-firefox-order.mjs /path/to/run` against the saved Firefox journal, wallet navigation marker and upgrade records. The runner must observe restoration before requesting the wallet. The tab snapshot must still contain only TONSwap and a blank tab. Separately, the browser must place the TONSwap document before the upgraded wallet document. Each clock can have its own offset. The verifier never subtracts a Firefox document timestamp from the runner's wall clock.

## Capture a Chrome or standalone approval

The parent form can still be fading in when its text becomes visible. Use a pinned review and the independently verified collapsed text. Capture the approval before opening the raw data.

```js
const proof = await captureBrowserApproval({ page, expectedText: review.text, file });
```

The helper waits for fonts, a visible document, full opacity and no active animation on the review or its ancestors for two consecutive frames. It reserves the destination, checks the same review immediately before and after one screenshot, and validates the original PNG. Preserve the proof, the adjacent `.attempt` record and the original image. Stop if the view changes, the image is blank or the deadline expires. Expanding the request and signing remain separate steps.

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

## Pace funding and settlement reads

On macOS or Linux, run `python3 scripts/test_tonswap_testnet.py` to check the rate limiter offline. Import `read_toncenter` from `scripts/tonswap_testnet.py` in each Python process that checks balances or credit history. Use the same private, local run directory for the funding and browser workers.

```python
from tonswap_testnet import read_toncenter

wallet = read_toncenter(run_dir, "v2/getWalletInformation", address=recipient)["result"]
history = read_toncenter(run_dir, "v3/transactions", account=recipient, limit=5, sort="desc")
```

A file lock serializes testnet reads and keeps four seconds between the end of a request and the start of the next. This leaves room for the wallet's own traffic. Each call issues a single GET with a 90-second timeout. The helper records endpoint, monotonic times and status in `toncenter.jsonl`. Keep the lock file with the run. Stop on HTTP, transport or decoding errors. Check the original transfer receipt before taking further action. A missing response is never proof of an empty wallet.

## Audit saved swaps offline

Use the checkout's pinned Node version and installed dependencies. Run `node --test scripts/test-audit-tonswap-testnet.mjs` for synthetic receipt tests. Pass the receipt directory explicitly to the audit. The command works from any working directory and resolves `@ton/core` from the script's installation.

```sh
node /path/to/fearless-wallet-web/scripts/audit-tonswap-testnet.mjs /path/to/run
```

The audit reads the saved testnet release under `live/after`, the three verified wallet results and transaction snapshots under `chain`, and the matching approval and request records under `web`. It checks the 1 T3 swap terms, claim and swap identifiers, and displayed fees against the signed messages and emits JSON with `decoded` and `fees` arrays. Keep the original chain traces and navigation logs for separate settlement and connection checks.

## Confirm a headed TONSwap visit

Use visible windows for one client at a time. In Chrome for Testing launch Playwright with `headless: false`, then call `chromiumSession(context.browser(), standalone)` from `scripts/tonswap-headed.mjs`. Standalone must disable extensions. For Firefox unset `MOZ_HEADLESS`, omit the headless launch argument and call `firefoxSession(capabilities)` with the WebDriver session attached to the running browser. Persist the returned app and PID only. Keep command lines and profile paths private.

Record the TONSwap window before opening Fearless, each visible signing review before capture, and TONSwap again at settlement. At each stage call `assertHeadedWindow(session, native, view)` and store `{ stage, session, native, view }`. Use stages `dapp`, `claim`, `swap` and `settled`.

- Collect `native` independently from the operating system. Record the browser PID, whether it is frontmost as `active`, and the on-screen normal windows for that PID in front-to-back order. Include each window's PID, ID and bounds as `{ pid, id, bounds: { Width, Height } }`. On macOS use the layer-zero windows from Core Graphics and the active application from NSWorkspace.
- In the selected document record `{ visible: document.visibilityState === 'visible', focused: document.hasFocus(), document: performance.timeOrigin }`. Use the actual approval popup when the extension has a second copy of the request.
- Attached panels such as Chrome’s translation bubble can precede the browser in the window list. The helper selects the first window at least 240 × 300 points, preserving the foreground approval popup. Use the returned native window ID for a window-only screenshot of TONSwap. Keep the original one-shot approval captures. Never capture the entire desktop or the profile setup.
- Run `assertHeadedVisit(records, proof, { claim, swap })` with the visit proof and two capture records alongside the navigation, grant and chain checks. Run `node --test scripts/test-tonswap-headed.mjs` for the browser and window checks.

### Enter a Firefox quote once

Take the pre-swap balance snapshot before navigating from the wallet to the T3/USDT market. After that single route change, check readiness in the original WebDriver document. Use the document time origin and account label recorded at restoration.

```python
field = wait.until(lambda d: ready_t3_field(d, document, account))
enter_one_t3(driver, field=field)
```

`ready_t3_field` reads the account, connected state, 20 T3 balance and editable amount field together. It only observes the page. An optional `observe` callback receives the state without the element handle. Save state changes locally to diagnose a missing market or field.

Use `enter_one_t3` from `scripts/tonswap_firefox.py` in the headed WebDriver session after verifying the connected testnet market, the available T3 balance and the original document. The field must be empty. Send the digit without a select-all chord. The helper checks focus, the value immediately after input, the field identity and the value after Tab. A completed WebDriver command alone does not establish that the browser accepted the input.

Stop on an error. Never repeat the input, submit an unverified quote or change the session to recover. Wait for the expected USDT output, then check the review, origin, testnet and fee as usual. Preserve the original failure if the visit ends early and report only the requests that reached the wallet. Run `python3 scripts/test_tonswap_firefox.py` for the input tests.

## Verify a single live run

Keep a new receipt directory for each sequence of Chrome, Firefox and standalone visits. Record the tested wallet commit in `web/source-commit.txt`. Save the runner's UTC time in `run.start` before the first visit and in `run.end` after the last one. Save the exit status in `run.rc`. Also keep each client’s exit status in `<client>.rc` and the measured visit status in `web/<client>-live.rc`. The client names are `chrome`, `firefox` and `site`. Use ISO timestamps or the output of `date -u`. Keep the original markers with the receipts.

After the transaction and fee checks, run `node scripts/audit-tonswap-run.mjs <run-directory>`. This offline check decodes the three swaps and matches them to the recorded run interval, account, wallet build, original connection, page journal and visible windows. A connection can predate the run. Each measured visit must open TONSwap before the wallet and retain its document through settlement. Preserve a failed run separately, including its original timestamps.

Run `node --test scripts/test-audit-tonswap-testnet.mjs` to exercise the receipt checks.
