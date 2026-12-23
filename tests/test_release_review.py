"""Regression coverage for staged publication and My Market."""

import hashlib
import os
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from scripts.data_pipeline import restore, rotate, sync_revisions, validate
from src.market_exports import forecast_wall, overview, split_scan
from src.research_archive import append_day


def history(steps, counts):
    return {
        "labels": [1797800000 + step * 3600 for step in steps],
        "global": {"companies": counts},
        "items": {"steel": {"companies": counts.copy()}},
    }


class PublicationTests(unittest.TestCase):
    def test_new_neighbor_confirms_previous_company_dip(self):
        for series in ("companies", "pp_hr"):
            with self.subTest(series=series):
                before = history([0, 1], [100000, 100000])
                before["global"][series] = [100000, 90000]
                after = history([0, 2], [100000, 100000])
                after["global"][series] = [100000, 100000]
                validate("history_companies.json", after, before)
                self.assertEqual(before["global"][series], [100000, 90000])

    def test_cleaning_does_not_excuse_other_missing_samples(self):
        before = history([0, 1, 2, 3], [100000, 90000, 100000, 100000])
        validate("history_companies.json", history([0, 2, 3, 4], [100000] * 4), before)
        with self.assertRaisesRegex(ValueError, "lost history"):
            validate("history_companies.json", history([0, 3, 4], [100000] * 3), before)
        with self.assertRaisesRegex(ValueError, "lost history"):
            validate(
                "history_profitability.json",
                history([0, 2, 3, 4], [100000] * 4),
                before,
            )

    def test_rewritten_neighbor_cannot_justify_deletion(self):
        before = history([0, 1], [90000, 90000])
        with self.assertRaisesRegex(ValueError, "lost history"):
            validate(
                "history_companies.json", history([0, 2], [100000, 100000]), before
            )

    @patch.dict(os.environ, GITHUB_ACTIONS="false")
    def test_restore_uses_utc_across_year_boundary(self):
        now = datetime(2027, 1, 1, 0, 5, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as d:
            source, target = Path(d) / "src", Path(d) / "dst"
            for days in (2, 1, 0):
                ts = int((now - timedelta(days=days)).timestamp())
                append_day(source / "research_daily", {"l2": {"ts": ts}}, "v", {})
            with patch("scripts.data_pipeline.datetime") as clock:
                clock.now.return_value = now
                restore(source, target, "market")
                clock.now.assert_called_once_with(timezone.utc)
            self.assertEqual(
                sorted(p.name for p in target.rglob("*.gz")),
                ["2026-12-31.json.gz", "2027-01-01.json.gz"],
            )

    def test_trace_window_is_independent_of_book_and_trade_window(self):
        def upload(tag, path):
            return hashlib.sha256(path.read_bytes()).hexdigest()

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            ts = int(datetime(2026, 1, 2, tzinfo=timezone.utc).timestamp())
            append_day(
                root, {kind: {"ts": ts} for kind in ("traces", "l2", "trades")}, "v", {}
            )
            today = date(2026, 5, 1)
            rotate(root, today, 30, upload)
            self.assertEqual([p.parent.name for p in root.glob("*/*.gz")], ["traces"])
            with self.assertRaises(ValueError):
                rotate(root, today, 30, upload, traces_hot_days=0)
            rotate(root, today, 30, upload, traces_hot_days=60)
            self.assertFalse(list(root.glob("*/*.gz")))

    def test_sync_revisions_writes_and_prunes_old_snapshots(self):
        import json

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            for ts in (100, 200, 300, 400, 500):
                (root / "summary.json").write_text(json.dumps({"snapshot_ts": ts}))
                for name in ("signal_performance", "watchlist_history"):
                    (root / f"{name}.json").write_text(
                        json.dumps({"snapshot_ts": ts, "name": name})
                    )
                sync_revisions(root, keep=4)
            rev = root / "rev"
            for name in ("signal_performance", "watchlist_history"):
                names = sorted(p.name for p in rev.glob(f"{name}_*.json"))
                self.assertEqual(
                    names,
                    [f"{name}_{ts}.json" for ts in (200, 300, 400, 500)],
                )
                self.assertEqual(
                    json.loads((rev / f"{name}_500.json").read_text())["snapshot_ts"],
                    500,
                )


class MarketTests(unittest.TestCase):
    def test_wall_opposes_direction_or_takes_longer_at_neutral(self):
        item = dict(
            buy_w2_btc=81482, sell_w2_btc=202742, clear_buy_hrs=1, clear_sell_hrs=2.8
        )
        for tier, side in ((2, "ask"), (-2, "bid"), (0, "ask"), (None, "ask")):
            item["forecast_24h"] = {"tier": tier}
            wall = forecast_wall(item)
            self.assertEqual(wall["side"], side)
            self.assertEqual(wall["btc"], 81482 if side == "bid" else 202742)
        item["clear_buy_hrs"] = 3
        self.assertEqual(forecast_wall(item)["side"], "bid")
        item["clear_sell_hrs"] = None
        item["forecast_24h"] = {"tier": 1}
        self.assertIsNone(forecast_wall(item))
        self.assertIsNone(forecast_wall({}))

    def test_summary_without_forecast_uses_slower_side(self):
        item = dict(forecast_24h=None, buy_w2_btc=90, clear_buy_hrs=4, clear_sell_hrs=2)
        summary = overview(
            {"generated_at": 1, "timestamps": {}},
            {"items": {"steel": item}},
            {},
            {},
            {},
            {},
        )
        steel = summary["items"]["steel"]
        self.assertIsNone(steel["f24"]["tier"])
        self.assertEqual(steel["wall"], dict(side="bid", btc=90, clear_hrs=4))

    def test_split_scan_keeps_tied_ids_and_excludes_future_microsecond(self):
        t = datetime(2026, 12, 20, 23, 59, 59, 999999, tzinfo=timezone.utc)
        old = {"steel": {"createdAt": t.isoformat(), "ids": ["known"]}}
        tied = dict(
            itemCode="steel", _id="new", createdAt="2026-12-21T01:59:59.999999+02:00"
        )
        later = dict(itemCode="steel", _id="later", createdAt="2026-12-21T00:00:00Z")
        updated = {}
        self.assertEqual(split_scan([later, tied], old, updated, t), [tied])
        self.assertEqual(
            updated["steel"], {"createdAt": t.isoformat(), "ids": ["known", "new"]}
        )
        with self.assertRaises(ValueError):
            split_scan([dict(tied, createdAt="2026-12-20T23:59:59")], old, updated, t)
