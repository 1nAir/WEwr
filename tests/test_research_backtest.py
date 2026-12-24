import hashlib
from datetime import date, datetime, timedelta, timezone
from src.analyzers.trades import MarketTradesAnalyzer
from src.analyzers.leaderboards import MarketLeaderboardAnalyzer
from unittest.mock import patch
from pathlib import Path
import tempfile
import unittest

from src.data_pipeline import rotate, stage, restore, HISTORY, SCHEMAS
try:
    from scripts.research_backtest import (
        segments,
        peak,
        path_after_neutral,
        execution,
        candidate_report,
    )
    HAS_BACKTEST = True
except ModuleNotFoundError:
    HAS_BACKTEST = False
from src.forecast_results import roll_open, build
from src.research_archive import append_day, read, dump, observe_published, book_side
from src.storage import Storage


class ResearchReplayTests(unittest.TestCase):
    @unittest.skipUnless(HAS_BACKTEST, "local scripts/research_backtest.py not present")
    def test_strict_peak_and_neutral(self):
        t = [0, 600, 1200, 1800, 2400, 3000, 3600, 4020]
        m = [2000] * 7 + [2001]
        self.assertFalse(peak(t, m, 0, 3600, 1)["reached"])
        self.assertTrue(peak(t, m, 0, 4020, 1)["reached"])
        self.assertTrue(peak([0, 1900], [2000, 2001], 0, 1900, 1)["incomplete"])
        self.assertEqual(
            path_after_neutral(t, m, [2, 1, 0, 0, 0, 0, 0, 0], 0, 1)["neutral_ts"], 1200
        )
        self.assertEqual(
            path_after_neutral(t, m, [2, -1, 0, 0, 0, 0, 0, 0], 0, 1)["reason"],
            "reversal",
        )

    @unittest.skipUnless(HAS_BACKTEST, "local scripts/research_backtest.py not present")
    def test_book_and_fifo(self):
        t = [0, 600, 1200]
        books = {
            ts: dict(b=[[b, 10]], s=[[a, 10]], truncated=False, partial=False)
            for ts, b, a in [(0, 990, 1000), (600, 995, 1000), (1200, 1005, 1010)]
        }
        tape = [(600, 120, [[300, 990, "sell", 1, 12, 11.88, 12, 12, 320, 320]])]
        r = execution(t, [1, 1, 0], 0, 1, 1200, 5, t, books, tape)
        self.assertTrue(r["full"])
        self.assertEqual(r["fifo"]["conservative_qty"], 2)
        self.assertEqual(r["fifo"]["optimistic_qty"], 5)
        self.assertEqual(r["first_profit"]["ts"], 1200)
        self.assertEqual(r["favorable"]["ts"], 600)
        self.assertLess(r["favorable"]["pnl_btc"], 0)
        r = execution(t, [-1, -1, 1], 0, -1, 1200, 5, t, books, tape)
        self.assertEqual(r["exit"]["filled_qty"], 5)
        self.assertLess(r["reversal_exit"]["pnl_btc"], 0)
        self.assertEqual(r["adverse"]["ts"], 1200)

    @unittest.skipUnless(HAS_BACKTEST, "local scripts/research_backtest.py not present")
    def test_common_windows(self):
        rows = [({"a": i, "b": -i}, i) for i in range(3)]
        r = candidate_report(
            {"all": {0: (10, rows), 5: (15, rows), 10: (20, rows), 11: (21, rows)}}
        )["all"]
        self.assertEqual(r["non_overlapping_windows"], 2)
        self.assertEqual(r["pairs"], 12)
        self.assertAlmostEqual(r["spaced_cross_section_ic"]["b"], -1)

    @unittest.skipUnless(HAS_BACKTEST, "local scripts/research_backtest.py not present")
    def test_hot_cold_roundtrip(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "research_daily"
            ts = 1700000000
            append_day(root, {"traces": dict(ts=ts, publish_observed_ts=None)}, "v", {})
            observe_published(Path(d), ts, ts - 90, ts + 60)
            rows = list(segments(root, Path(d), False, ts, ts))
            self.assertEqual(rows[0][1][0]["publish_observed_ts"], ts + 60)

            def local(tag, path):
                body = path.read_bytes()
                (Path(d) / path.name).write_bytes(body)
                return hashlib.sha256(body).hexdigest()

            rotate(root, date(2026, 1, 1), 30, local)
            self.assertEqual(rows, list(segments(root, Path(d), False, ts, ts)))
            next(Path(d).glob("*.tar.gz")).write_bytes(b"incomplete")
            with self.assertRaises(ValueError):
                list(segments(root, Path(d), False, ts, ts))

    def test_sparse_publication_and_rollback(self):
        with tempfile.TemporaryDirectory() as d:
            source = Path(d) / "staging"
            dest = Path(d) / "mirror"
            data = dict(
                timestamp=1234,
                data={"lead": {}},
                items={"lead": {}},
                periods={"24h": {}},
                summary={"total_market_tx": 0, "total_companies": 1, "total_pp_hr": 1},
                by_items={"lead": {}},
                by_countries={"uk": {}},
                raw_trades=[],
            )
            for name in SCHEMAS:
                dump(dest / name, data)
            for name in HISTORY:
                dump(dest / name, dict(labels=[1234], items={"lead": {"x": [1]}}))
            daily = Path("daily_trader_stats")
            old = daily / "2026-10-30.json.gz"
            new = daily / "2026-12-20.json.gz"
            dump(dest / old, {"tx_count": 1})
            dump(dest / new, {"tx_count": 2})
            unrelated = dest / "research_daily/l2/2026-09-01.json.gz"
            dump(unrelated, [{"ts": 1}])
            restore(dest, source, "market")
            for n in [1, 2]:
                dump(source / new, {"tx_count": 2 + n})
                dump(source / daily / "2026-12-21.json.gz", {"tx_count": n})
                dump(source / daily / "meta.json", {"last_updated": n})
                dump(source / "daily_trade_totals.json", {"day": n})
                dump(source / "trade_rolling_48h.json.gz", {"end": n})
                if n == 1:
                    (source / old).unlink()
                    with self.assertRaises(ValueError):
                        stage(source, dest, "market")
                    self.assertTrue((dest / old).exists())
                    dump(
                        source / daily / "archive.json.gz",
                        {
                            "days_count": 1,
                            "archived_days": ["2026-10-30"],
                            "tx_count": 1,
                        },
                    )
                stage(source, dest, "market")
                stage(source, dest, "market")
                stage(source, dest, "companies")
                self.assertTrue(unrelated.exists())
                self.assertEqual(read(dest / new)["tx_count"], 2 + n)
                self.assertEqual(read(dest / daily / "archive.json.gz")["tx_count"], 1)
                self.assertEqual(read(dest / daily / "meta.json")["last_updated"], n)
                self.assertEqual(read(dest / "trade_rolling_48h.json.gz")["end"], n)
                self.assertEqual(read(dest / "daily_trade_totals.json")["day"], n)
                self.assertFalse((dest / old).exists())
                source = Path(d) / str(n)
                restore(dest, source, "market")
            (source / "latest_orderbook.json").write_bytes(b"{")
            with self.assertRaises(ValueError):
                stage(source, dest, "market")
            self.assertEqual(read(dest / "latest_orderbook.json"), data)

    def test_extreme_ticks(self):
        def side(buy, ticks):
            return book_side(
                [
                    dict(price=p / 1000, quantity=1, owner_type="user", owner_id="u")
                    for p in ticks
                ],
                buy,
                1,
            )

        self.assertEqual([r[0] for r in side(True, [1000, 500, 499])[0]], [1000, 500])
        self.assertEqual(
            [r[0] for r in side(False, [1000, 1999, 2000])[0]], [1000, 1999]
        )
        self.assertEqual(
            Storage._average_metric_bucket([None, 0, 0.01], [0, 1, 2], "spread_pct"),
            0.005,
        )

    def test_carry_after_trimming(self):
        v = dict(
            tier_6h=[0, 1, 0, 1, 0, 0],
            tier_24h=[0] * 6,
            best_bid=[1] * 6,
            best_ask=[1] * 5 + [1.001],
            score_6h=[0] * 6,
        )
        log = dict(labels=[60, 120, 180, 240, 300, 360], items={"lead": v})
        roll_open(log, 3)
        log["labels"] = log["labels"][3:]
        for key, a in v.items():
            v[key] = a[3:]
        result = build(log, dict(labels=log["labels"], items={"lead": {}}), {})
        self.assertEqual(
            result["periods"]["all"]["items"]["lead"]["6h"]["after_fade"][
                "with_signal"
            ],
            0,
        )
        self.assertEqual(result["events"][0]["ts"], 300)

    def test_utc_periods_across_trades_and_ranking(self):
        t = datetime(2026, 12, 21, 13, tzinfo=timezone.utc)
        tx = []
        for i in range(9):
            created = (t.replace(hour=23) - timedelta(days=i)).astimezone(
                timezone(timedelta(hours=2))
            )
            if i == 0:
                created = t
            tx.append(
                dict(
                    _id=str(i),
                    itemCode="lead",
                    buyerId="user",
                    sellerId="other",
                    money=10,
                    quantity=2,
                    createdAt=created.isoformat(),
                )
            )
        with (
            patch("src.analyzers.trades.collect_trades", return_value=(tx, {})),
            patch("src.analyzers.trades.datetime", wraps=datetime) as clock,
            patch("src.analyzers.trades.EntityResolver") as traders,
            patch("src.analyzers.leaderboards.EntityResolver") as leaders,
            patch.object(Storage, "load_known_players", return_value={}),
        ):
            clock.now.return_value = t
            traders.return_value.get_info.return_value = {}
            leaders.return_value.get_info.side_effect = lambda person: {"id": person}
            snap, daily = MarketTradesAnalyzer(None).sync_trades()
            with patch.object(Storage, "load_latest_trades", return_value=(snap, None)):
                ranking = MarketLeaderboardAnalyzer(None).build_leaderboards({}, daily)
        self.assertEqual(len(snap["raw_trades"]), 2)
        for key, total in (("24h", 20), ("7d", 70), ("30d", 80), ("all", 90)):
            item = snap["periods"][key]["items"]["lead"]
            self.assertEqual(item["total_money"], total)
            self.assertEqual(item["top3_buyers_money_share_pct"], 100)
            self.assertEqual(
                ranking["by_item"]["lead"]["trades"][key]["top_buyers"][0]["value"],
                total,
            )
        self.assertEqual(ranking["periods_info"]["7d"]["end_date"], "2026-12-20")
        # Trade prices exist for 24 hours only. A longer period gets its days, not a made-up price
        boards = ranking["by_item"]["lead"]["trades"]
        self.assertEqual(
            boards["24h"]["top_buyers"][0]["by_item"][0]["orders"],
            [{"price": 5.0, "quantity": 4}],
        )
        for key in ("7d", "30d", "all"):
            for name, entries in boards[key].items():
                self.assertEqual(entries[0]["by_item"][0]["orders"], [], (key, name))
        daily = ranking["daily"]
        self.assertEqual(daily["days"][-1], "2026-12-21")
        self.assertEqual(set(daily["participants"]), {"user", "other"})
        for person, side in (("user", "buy"), ("other", "sell")):
            rows = daily["participants"][person][side]["lead"]
            self.assertEqual(rows, [[i, 2, 10.0] for i in range(9)])
            self.assertEqual(list(daily["participants"][person]), [side])
