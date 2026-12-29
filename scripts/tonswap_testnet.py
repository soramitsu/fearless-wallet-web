"""Single-attempt TON Center reads shared by local TONSwap testnet QA processes."""

import fcntl
import json
import subprocess
import time
from pathlib import Path
from urllib.parse import urlencode

_API = "https://testnet.toncenter.com/api/"
_READS = {
    "v2/getWalletInformation": ("result", dict),
    "v3/transactions": ("transactions", list),
    "v3/jetton/wallets": ("jetton_wallets", list),
    "v3/jetton/transfers": ("jetton_transfers", list),
}
# Leave room for the test wallet and the grant sender, which use the same public IP.
_GAP_SECONDS = 4.0
# Connection setup alone can exceed 35 seconds on a loaded runner. Bound
# each individual read without allowing curl to replay the request.
_READ_TIMEOUT_SECONDS = 90


def _get(url):
    # Ignore user curl configuration, including any automatic retries or redirects.
    response = subprocess.run(
        ["curl", "--disable", "--silent", "--show-error", "--max-time", str(_READ_TIMEOUT_SECONDS),
         "--write-out", "\n%{http_code}", url],
        check=True, stdout=subprocess.PIPE,
    )
    body, status = response.stdout.rsplit(b"\n", 1)
    return int(status), body


def read_toncenter(run_dir, endpoint, **query):
    """Serialize read-only requests across processes sharing a run directory.

    Always check the response before proceeding. Never infer an empty account
    from a failed request or automatically resubmit a funding transaction.
    """
    if endpoint not in _READS:
        raise ValueError("Unsupported TON testnet read")
    url = _API + endpoint + "?" + urlencode(query)
    directory = Path(run_dir)
    # Hold the lock through the response. The next process waits a full gap
    # from completion, even on a transport error or an invalid response.
    with (directory / "toncenter.lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        lock.seek(0)
        previous = lock.read().strip()
        if previous:
            remaining = float(previous) + _GAP_SECONDS - time.monotonic()
            if remaining > 0:
                time.sleep(remaining)

        record = {"endpoint": endpoint, "started": time.monotonic(), "status": None, "ok": False}
        try:
            status, body = _get(url)
            record["status"] = status
            if status != 200:
                raise RuntimeError(f"TON Center {endpoint} returned HTTP {status}")
            data = json.loads(body)
            if not isinstance(data, dict) or data.get("error") or data.get("ok", True) is not True:
                raise ValueError(f"TON Center rejected {endpoint}")
            key, expected = _READS[endpoint]
            if not isinstance(data.get(key), expected):
                raise ValueError(f"Missing {key} in TON Center response")
            if key == "result" and not str(data[key].get("balance")).isdigit():
                raise ValueError("Missing or invalid testnet wallet balance")
            record["ok"] = True
            return data
        finally:
            record["finished"] = time.monotonic()
            lock.seek(0)
            lock.truncate()
            lock.write(str(record["finished"]))
            lock.flush()
            with (directory / "toncenter.jsonl").open("a") as log:
                print(json.dumps(record), file=log)
