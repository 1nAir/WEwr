import time
import unittest
from unittest.mock import Mock, patch

from src.api_client import TRPCClient


class APIClientPostTransportTests(unittest.TestCase):
    def test_single_call_uses_post_batch_and_unwraps_first_item(self):
        client = TRPCClient(api_keys=["k1"])
        self.addCleanup(client.session.close)

        resp = Mock(status_code=200, text="ok", headers={})
        resp.json.return_value = [{"result": {"data": {"iron": 0.1}}}]
        client.session.post = Mock(return_value=resp)
        client.session.get = Mock(side_effect=AssertionError("GET must not be called"))

        out = client.call("itemTrading.getPrices", {})
        self.assertEqual(out, {"result": {"data": {"iron": 0.1}}})
        url = client.session.post.call_args.args[0]
        self.assertTrue(url.endswith("/itemTrading.getPrices?batch=1"))
        self.assertEqual(client.session.post.call_args.kwargs["json"], {"0": {}})

    def test_concurrent_batch_call_preserves_exact_order(self):
        client = TRPCClient(api_keys=["k1", "k2"], max_workers=4)
        self.addCleanup(client.session.close)

        def fake_post(url, *, json, headers, timeout):
            # Vary sleep inversely with index so chunks finish out of order
            first_idx = json["0"]["i"]
            time.sleep(0.02 if first_idx == 0 else 0.002)
            r = Mock(status_code=200, text="ok", headers={"ratelimit-remaining": "400"})
            r.json.return_value = [{"result": {"data": v["i"]}} for v in json.values()]
            return r

        client.session.post = Mock(side_effect=fake_post)
        client.session.get = Mock(side_effect=AssertionError("GET must not be called"))

        calls = [("company.getById", {"i": i}) for i in range(175)]
        res = client.batch_call(calls)
        self.assertEqual([r["result"]["data"] for r in res], list(range(175)))
        self.assertEqual(client.session.post.call_count, 4)  # 50 + 50 + 50 + 25

    def test_rate_limit_header_429_and_low_remaining_pause(self):
        client = TRPCClient(api_keys=["k1"], max_workers=1)
        self.addCleanup(client.session.close)

        resp_429 = Mock(
            status_code=429,
            text="rate limited",
            headers={"retry-after": "1"},
        )
        resp_ok = Mock(
            status_code=200,
            text="ok",
            headers={"ratelimit-remaining": "3", "ratelimit-reset": "1"},
        )
        resp_ok.json.return_value = [{"result": {"data": "done"}}]
        client.session.post = Mock(side_effect=[resp_429, resp_ok])

        clock = [100.0]
        def sleep(seconds):
            clock[0] += seconds
        with patch("src.api_client.time.monotonic", side_effect=lambda: clock[0]), \
             patch("src.api_client.time.sleep", side_effect=sleep) as mock_sleep:
            out = client.call("itemTrading.getPrices", {})
        self.assertEqual(out, {"result": {"data": "done"}})
        self.assertTrue(mock_sleep.called)
        self.assertGreaterEqual(clock[0], 101.25)
        self.assertGreater(client._key_pause_until["k1"], clock[0])

    def test_default_per_key_rate_and_global_ceiling(self):
        client = TRPCClient(["k1", "k2", "k3", "k1"])
        self.addCleanup(client.session.close)
        clock = [100.0]
        timestamps = {k: [] for k in client.api_keys}
        def sleep(seconds):
            clock[0] += seconds
        with patch("src.api_client.time.monotonic", side_effect=lambda: clock[0]), \
             patch("src.api_client.time.sleep", side_effect=sleep):
            for _ in range(451):
                key = client._get_valid_key()
                timestamps[key].append(clock[0])
        self.assertEqual(len(client.api_keys), 3)
        for times in timestamps.values():
            self.assertEqual(len([t for t in times if t < 160]), 150)
            self.assertTrue(all(b - a >= 0.4 - 1e-8 for a, b in zip(times, times[1:])))
        self.assertGreaterEqual(clock[0], 160.0)

    def test_global_ceiling_still_applies_with_extra_keys(self):
        client = TRPCClient(["k1", "k2", "k3", "k4"], rate_limit=3)
        self.addCleanup(client.session.close)
        clock = [100.0]
        def sleep(seconds):
            clock[0] += seconds
        with patch("src.api_client.time.monotonic", side_effect=lambda: clock[0]), \
             patch("src.api_client.time.sleep", side_effect=sleep):
            for _ in range(3):
                client._get_valid_key()
            self.assertEqual(clock[0], 100.0)
            client._get_valid_key()
            self.assertGreaterEqual(clock[0], 160.0)

    def test_429_retries_on_another_key_without_blocking_it(self):
        client = TRPCClient(["k1", "k2"])
        self.addCleanup(client.session.close)
        rejected = Mock(status_code=429, text="limited", headers={"retry-after": "120"})
        success = Mock(status_code=200, text="ok", headers={})
        success.json.return_value = [{"result": {"data": "done"}}]
        client.session.post = Mock(side_effect=[rejected, success])
        with patch("src.api_client.time.monotonic", return_value=100.0), \
             patch("src.api_client.time.sleep") as sleep:
            client.call("itemTrading.getPrices", {})
        self.assertEqual(
            [c.kwargs["headers"]["X-API-Key"] for c in client.session.post.call_args_list],
            ["k1", "k2"],
        )
        self.assertEqual(client._key_pause_until["k1"], 220.25)
        self.assertEqual(client._key_pause_until["k2"], 0.0)
        sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
