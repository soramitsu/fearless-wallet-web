import json
import subprocess
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import tonswap_testnet as qa


class TestReads(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.run_dir = Path(temp.name)

    def read(self, endpoint="v2/getWalletInformation"):
        return qa.read_toncenter(self.run_dir, endpoint, address="test-address")

    def log(self):
        return [json.loads(line) for line in (self.run_dir / "toncenter.jsonl").read_text().splitlines()]

    @patch.object(qa, "_GAP_SECONDS", 0.02)
    @patch.object(qa, "_get", return_value=(200, b'{"result":{"balance":"0"},"transactions":[]}'))
    def test_concurrent_funding_and_receipt_reads_share_one_schedule(self, get):
        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(self.read, ["v2/getWalletInformation", "v3/transactions", "v2/getWalletInformation"]))
        self.assertEqual(get.call_count, 3)
        log = self.log()
        self.assertEqual(len(log), 3)
        for earlier, later in zip(log, log[1:]):
            self.assertGreaterEqual(later["started"] - earlier["finished"], qa._GAP_SECONDS)

    @patch.object(qa, "_get", side_effect=[(429, b"busy"), (200, b'{"result":{"balance":"0"}}')])
    def test_rate_limit_stops_the_call_and_preserves_the_gap(self, get):
        with patch.object(qa.time, "monotonic", return_value=123.0):
            with self.assertRaisesRegex(RuntimeError, "429"):
                self.read()
        self.assertEqual(get.call_count, 1)
        self.assertEqual(self.log()[0]["status"], 429)
        self.assertFalse(self.log()[0]["ok"])
        with patch.object(qa.time, "monotonic", return_value=124.0), patch.object(qa.time, "sleep") as sleep:
            self.read()
            sleep.assert_called_once_with(3.0)

    @patch.object(qa, "_get")
    def test_no_writes_or_custom_hosts(self, get):
        for endpoint in ["v2/sendBoc", "https://example.com/", "v3/transactions?other=1"]:
            with self.assertRaises(ValueError):
                self.read(endpoint)
        get.assert_not_called()

    @patch.object(qa, "_GAP_SECONDS", 0)
    @patch.object(qa, "_get")
    def test_missing_data_never_means_empty_wallet(self, get):
        for body in [b"invalid", b'{"result":{}}', b'{"ok":false,"result":{"balance":"0"}}', b'{"result":[]}', b"{}"]:
            get.return_value = (200, body)
            with self.assertRaises(ValueError):
                self.read()
        self.assertFalse(any(row["ok"] for row in self.log()))

    @patch.object(qa.subprocess, "run", side_effect=subprocess.TimeoutExpired("curl", qa._READ_TIMEOUT_SECONDS))
    def test_transport_failure_is_not_replayed(self, run):
        with self.assertRaises(subprocess.TimeoutExpired):
            self.read()
        run.assert_called_once()
        command = run.call_args.args[0]
        self.assertEqual(command[:2], ["curl", "--disable"])
        self.assertEqual(command[command.index("--max-time") + 1], "90")
        self.assertNotIn("--retry", command)
        self.assertIsNone(self.log()[0]["status"])


if __name__ == "__main__":
    unittest.main()
