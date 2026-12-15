import copy
from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch, Mock

from src.analyzers.trades import MarketTradesAnalyzer
from src.api_client import TRPCClient
from src.transaction_collector import build_checkpoints, collect_trades

NOW = datetime.now(timezone.utc).replace(microsecond=0)
BOUNDARY = NOW - timedelta(minutes=10)


def trade(item, tid, when, money=10):
    return {
        "itemCode": item, "_id": tid, "createdAt": when.isoformat(),
        "transactionType": "trading", "quantity": 2, "money": money,
        "buyerId": "buyer", "sellerId": "seller",
    }


class CheckpointTests(unittest.TestCase):
    def test_migrate_legacy_global_checkpoint_and_account_for_ties(self):
        raw = [
            trade("iron", "head", BOUNDARY),
            trade("steel", "tie", BOUNDARY),
            trade("iron", "older", BOUNDARY - timedelta(seconds=1)),
        ]
        checkpoints = build_checkpoints({"last_tx_id": "head", "raw_trades": raw}, NOW - timedelta(days=1))
        self.assertEqual(len(checkpoints), 23)
        self.assertEqual(checkpoints["iron"], {"createdAt": BOUNDARY.isoformat(), "ids": ["head"]})
        self.assertEqual(checkpoints["steel"]["ids"], ["tie"])
        self.assertEqual(checkpoints["bread"]["ids"], [])

    def test_missing_legacy_anchor_is_not_a_cold_start(self):
        with self.assertRaises(ValueError):
            build_checkpoints({"last_tx_id": "missing", "raw_trades": []}, NOW - timedelta(days=1))

    def test_resume_preserves_checkpoint_beyond_24h(self):
        old = {"createdAt": (NOW - timedelta(days=3)).isoformat(), "ids": ["old"]}
        result = build_checkpoints(
            {"trade_checkpoints": {"iron": old}, "trade_scan_started_at": BOUNDARY.isoformat()},
            NOW - timedelta(days=1),
        )
        self.assertEqual(result["iron"], old)
        self.assertEqual(result["steel"]["createdAt"], BOUNDARY.isoformat())

    def test_cold_start(self):
        cutoff = NOW - timedelta(days=1)
        result = build_checkpoints({}, cutoff)
        self.assertEqual(len(result), 23)
        self.assertTrue(all(c == {"createdAt": cutoff.isoformat(), "ids": []} for c in result.values()))


class NativeBatchTests(unittest.TestCase):
    def mock_client(self, page_for):
        client = TRPCClient(api_keys=["mock-key-1", "mock-key-2"])
        self.addCleanup(client.session.close)
        batches = []

        def post(url, *, json, headers, timeout):
            self.assertEqual(url.split("?")[1], "batch=1")
            self.assertEqual(len(url.split("?")[0].split("/")[-1].split(",")), len(json))
            calls = list(json.values())
            self.assertLessEqual(len(calls), 50)
            batches.append(calls)
            response = Mock(status_code=207, text="mock batch")
            response.json.return_value = [page_for(call) for call in calls]
            return response

        client.session.post = Mock(side_effect=post)
        client.session.get = Mock(side_effect=AssertionError("Unexpected GET"))
        return client, batches

    @staticmethod
    def checkpoint(ids=None):
        return {"createdAt": BOUNDARY.isoformat(), "ids": ids or []}

    @staticmethod
    def page(items, cursor=None):
        return {"result": {"data": {"items": items, "nextCursor": cursor}}}

    def test_23_lanes_share_one_http_request_then_continue_only_unfinished(self):
        newer = BOUNDARY + timedelta(seconds=1)
        older = BOUNDARY - timedelta(seconds=1)

        def page_for(call):
            code = call["itemCode"]
            self.assertEqual(call["limit"], 100)
            self.assertEqual(call["transactionType"], "trading")
            if code == "item0" and "cursor" not in call:
                return self.page([trade(code, "new0", newer), trade(code, "tie0", BOUNDARY)], "second")
            if code == "item0":
                self.assertEqual(call["cursor"], "second")
                return self.page([trade(code, "known0", BOUNDARY), trade(code, "old0", older)], "unused")
            return self.page([trade(code, f"new-{code}", newer), trade(code, f"old-{code}", older)])

        client, batches = self.mock_client(page_for)
        checkpoints = {f"item{i}": self.checkpoint(["known0"] if i == 0 else []) for i in range(23)}
        rows, updated = collect_trades(client, checkpoints)
        self.assertEqual([len(batch) for batch in batches], [23, 1])
        self.assertEqual(len(rows), 24)
        self.assertEqual(updated["item0"], {"createdAt": newer.isoformat(), "ids": ["new0"]})
        self.assertTrue(all(not row["_id"].startswith("old") and row["_id"] != "known0" for row in rows))
        keys = [call.kwargs["headers"]["X-API-Key"] for call in client.session.post.call_args_list]
        self.assertEqual(keys, ["mock-key-1", "mock-key-2"])

    def test_refill_slots_and_cap_batches(self):
        client, batches = self.mock_client(
            lambda call: self.page([trade(call["itemCode"], call["itemCode"], NOW)])
        )
        rows, checkpoints = collect_trades(client, {f"item{i}": self.checkpoint() for i in range(60)})
        self.assertEqual([len(batch) for batch in batches], [50, 10])
        self.assertEqual(len(rows), 60)
        self.assertEqual(len(checkpoints), 60)

    def test_post_transport_clamps_explicit_batch_size_and_preserves_order(self):
        client, batches = self.mock_client(lambda call: {"result": {"data": call["index"]}})
        response = client.batch_call(
            [("test.procedure", {"index": i}) for i in range(120)],
            batch_size=100, use_post=True,
        )
        self.assertCountEqual([len(batch) for batch in batches], [50, 50, 20])
        self.assertEqual([r["result"]["data"] for r in response], list(range(120)))

    def test_default_batch_uses_post_and_explicit_get_still_works(self):
        client = TRPCClient(api_keys=["mock-key"])
        self.addCleanup(client.session.close)
        response = Mock(status_code=200, text="mock", headers={})
        response.json.return_value = [{"result": {"data": "ok"}}]
        client.session.post = Mock(return_value=response)
        client.session.get = Mock(return_value=response)

        self.assertEqual(client.batch_call([("test.procedure", {"value": 1})]), response.json.return_value)
        client.session.post.assert_called_once()
        client.session.get.assert_not_called()

        self.assertEqual(
            client.batch_call([("test.procedure", {"value": 1})], use_post=False),
            response.json.return_value,
        )
        self.assertIn("?batch=1&input=", client.session.get.call_args.args[0])

    def test_checkpoint_ties_across_pages(self):
        def page_for(call):
            code = call["itemCode"]
            if "cursor" not in call:
                return self.page([trade(code, "new-a", BOUNDARY)], "tie2")
            return self.page([
                trade(code, "new-b", BOUNDARY), trade(code, "known", BOUNDARY),
                trade(code, "old", BOUNDARY - timedelta(seconds=1)),
            ])
        client, _ = self.mock_client(page_for)
        rows, updated = collect_trades(client, {"iron": self.checkpoint(["known"])})
        self.assertEqual([t["_id"] for t in rows], ["new-a", "new-b"])
        self.assertEqual(updated["iron"]["ids"], ["known", "new-a", "new-b"])

    def test_mixed_success_error_aborts_collection(self):
        client, _ = self.mock_client(lambda call: {"error": {"message": "failed"}}
            if call["itemCode"] == "steel" else self.page([trade("iron", "new", NOW)]))
        with self.assertRaisesRegex(RuntimeError, "steel"):
            collect_trades(client, {"iron": self.checkpoint(), "steel": self.checkpoint()})

    def test_repeated_cursor_wrong_item_and_premature_end_fail_closed(self):
        for response in [
            self.page([trade("iron", "new", NOW)], "repeat"),
            self.page([trade("steel", "wrong", NOW)]),
            self.page([trade("iron", "new", NOW)]),
        ]:
            with self.subTest(response=response):
                client, _ = self.mock_client(lambda call: response)
                with self.assertRaises(RuntimeError):
                    collect_trades(client, {"iron": self.checkpoint(["known"])})

    def test_no_new_transaction_preserves_checkpoint(self):
        client, _ = self.mock_client(lambda call: self.page([
            trade("iron", "known", BOUNDARY), trade("iron", "old", BOUNDARY - timedelta(seconds=1)),
        ]))
        rows, updated = collect_trades(client, {"iron": self.checkpoint(["known"])})
        self.assertEqual(rows, [])
        self.assertEqual(updated["iron"], self.checkpoint(["known"]))


class AnalyticsIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock(api_keys=["mock-key"])
        self.resolver = patch("src.analyzers.trades.EntityResolver").start()
        self.addCleanup(patch.stopall)
        self.resolver.return_value.get_info.side_effect = lambda uid: {"id": uid, "name": uid}

    def test_dedup_before_aggregation_and_no_replay(self):
        initial = trade("iron", "old", BOUNDARY)
        next_trade = trade("iron", "new", NOW - timedelta(minutes=1))
        cache = {"last_tx_id": "old", "raw_trades": [initial]}
        cp = build_checkpoints(cache, NOW - timedelta(days=1))
        cp["iron"] = {"createdAt": next_trade["createdAt"], "ids": ["new"]}
        daily = {"days": {}, "day_item_profiles": {}, "day_tx_counts": {}}
        with patch("src.analyzers.trades.collect_trades", return_value=([initial, next_trade, next_trade], cp)):
            snapshot, daily = MarketTradesAnalyzer(self.client).sync_trades(cache, daily)
        self.assertEqual(snapshot["summary"]["total_market_tx"], 2)
        self.assertEqual([t["_id"] for t in snapshot["raw_trades"]], ["new", "old"])
        self.assertEqual(snapshot["trade_checkpoints"], cp)
        day = next_trade["createdAt"][:10]
        self.assertEqual(daily["day_item_profiles"][day]["iron"]["5.000"]["count"], 1)

    def test_failure_preserves_existing_daily_aggregates(self):
        cache = {"last_tx_id": "old", "raw_trades": [trade("iron", "old", BOUNDARY)]}
        daily = {"days": {"example": {}}, "day_item_profiles": {}}
        before = copy.deepcopy(daily)
        with patch("src.analyzers.trades.collect_trades", side_effect=RuntimeError("failed")):
            with self.assertRaises(RuntimeError):
                MarketTradesAnalyzer(self.client).sync_trades(cache, daily)
        self.assertEqual(daily, before)

    def test_stale_checkpoint_beyond_7d_recovers_instead_of_deadlocking(self):
        stale_boundary = NOW - timedelta(days=10)
        stale_cp = {"iron": {"createdAt": stale_boundary.isoformat(), "ids": ["ancient"]}}
        client = TRPCClient(api_keys=["mock-key"])
        self.addCleanup(client.session.close)
        response = Mock(status_code=200, text="mock")
        response.json.return_value = [
            {"result": {"data": {"items": [trade("iron", "fresh", NOW)], "nextCursor": None}}}
        ]
        client.session.post = Mock(return_value=response)
        with self.assertLogs("src.transaction_collector", level="WARNING"):
            rows, updated = collect_trades(client, stale_cp)
        self.assertEqual([r["_id"] for r in rows], ["fresh"])
        self.assertEqual(updated["iron"], {"createdAt": NOW.isoformat(), "ids": ["fresh"]})

    def test_main_all_isolates_trades_failure(self):
        import main as app_main

        called = []
        with (
            patch.object(app_main, "init_client", return_value=Mock()),
            patch.object(app_main, "run_orderbook", side_effect=lambda c: called.append("orderbook")),
            patch.object(app_main, "run_trades", side_effect=RuntimeError("transient trades error")),
            patch.object(app_main, "run_signals", side_effect=lambda c: called.append("signals")),
            patch.object(app_main, "run_leaderboards", side_effect=lambda c: called.append("leaderboards")),
            patch.object(app_main, "run_profitability", side_effect=lambda c: called.append("profitability")),
            patch.object(app_main, "run_build", side_effect=lambda: called.append("build")),
            patch("sys.argv", ["main.py", "--task", "all", "--skip-companies"]),
        ):
            app_main.main()
        self.assertEqual(called, ["orderbook", "signals", "leaderboards", "profitability", "build"])


if __name__ == "__main__":
    unittest.main()
