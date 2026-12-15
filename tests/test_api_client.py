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

        with patch("src.api_client.time.sleep") as mock_sleep:
            out = client.call("itemTrading.getPrices", {})
        self.assertEqual(out, {"result": {"data": "done"}})
        self.assertTrue(mock_sleep.called)
        self.assertGreater(client._server_pause_until, 0.0)


if __name__ == "__main__":
    unittest.main()
