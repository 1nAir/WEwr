import json
import os
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

from src.data_pipeline import rotate, sync_site, validate
from src.research_archive import (
    aggregate,
    append_day,
    capture_orders,
    execute,
    participants,
    read,
    book_side,
)


class SiteTests(unittest.TestCase):
    def test_data_branch_gets_the_whole_site(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            files = {
                "main/vercel.json": "new",
                "main/public/index.html": "new",
                "main/public/js/app.js": "new",
                "main/public/data/meta.json": "new",
                "data/vercel.json": "old",
                "data/public/index.html": "old",
                "data/public/gone.html": "old",
                "data/public/js/gone.js": "old",
                "data/public/data/meta.json": "old",
                "data/public/data/other_job.json": "old",
            }
            for name, text in files.items():
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_text(text)
            sync_site(root / "main/public", root / "data/public")
            left = {
                f.relative_to(root / "data").as_posix(): f.read_text()
                for f in (root / "data").rglob("*")
                if f.is_file()
            }
            self.assertEqual(
                left,
                {
                    "vercel.json": "new",
                    "public/index.html": "new",
                    "public/js/app.js": "new",
                    "public/data/meta.json": "new",
                    "public/data/other_job.json": "old",
                },
            )


class ResearchTests(unittest.TestCase):
    def test_quantity_and_budget(self):
        book = [[1000, 2], [1010, 3]]
        fill = execute(book, mode="qty_pcs", qty_pcs=4)
        self.assertEqual(
            (fill["filled_btc"], fill["vwap"], fill["last_price"]), (4.02, 1.005, 1.01)
        )
        self.assertEqual(execute(book, budget_btc=4.03)["reason"], "dust_remainder")
        self.assertEqual(
            execute(book, budget_btc=10, truncated=True)["reason"], "truncated_archive"
        )
        self.assertEqual(execute(book, mode="qty_pcs", qty_pcs=6)["filled_qty"], 5)
        sale = execute(book[::-1], budget_btc=4.05, is_buy=False)
        self.assertEqual(
            execute(book, mode="qty_pcs", qty_pcs=sale["filled_qty"]), fill
        )

    def test_five_bands_and_storage(self):
        rows = [
            dict(price=p, quantity=q, owner_type="user", owner_id=i)
            for i, p, q in [("X", 1, 80), ("Y", 1, 20), ("Z", 2, 1)]
            + [(str(n), 1.9, 999) for n in range(30)]
        ]
        _, ext, zones, _ = book_side(rows, False, 500)
        self.assertEqual(ext["qty"], 1)
        self.assertEqual(len(zones), 5)
        self.assertEqual(zones["band_2pct"]["top1_share"], 80)
        rows[-1].update(price=0.5)
        self.assertEqual(book_side(rows[:-2][:2] + [rows[-1]], True, 500)[1]["qty"], 0)

    def test_disposable_state(self):
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "ages.gz"
            owner = ("user", "PRIVATE_OWNER")
            row = dict(
                owner_type="user",
                owner_id=owner[1],
                id="PRIVATE_ORDER",
                quantity=10,
                price=1,
            )
            with (
                patch.dict(os.environ, ORDER_AGE_CACHE=str(file)),
                patch("time.time", side_effect=[1, 11, 21, 31]),
            ):

                def run(now, ok):
                    data = capture_orders(
                        ["a"], {"a": [dict(row)] if now else []}, {}, ok, 1
                    )
                    self.assertNotIn("PRIVATE", json.dumps([read(file), data]))
                    return data["items"]["a"]["ages"]["b"]["top1_tick"]

                self.assertIsNone(run(True, {owner})["new_orders_cnt"])
                self.assertEqual(run(True, {owner})["median_age_sec"], 10)
                self.assertIsNone(run(False, set())["gone_orders_cnt"])
                file.write_bytes(b"bad")
                self.assertIsNone(run(True, {owner})["median_age_sec"])

    def test_minute_and_offer_age(self):
        row = dict(
            buyerId="a",
            sellerId="b",
            createdAt="2026-01-01T00:01:00Z",
            quantity=10,
            money=10,
        )
        txs = [
            row,
            dict(row, offerCreatedAt="2026-01-01T00:00:00Z"),
            dict(row, offerCreatedAt="2026-01-01T00:02:00Z", buyerMuId="a"),
        ]
        self.assertEqual(participants(txs)["unique"], 3)
        v = aggregate(txs, 0, 60, {}, [], False)
        self.assertEqual(v["offer_age_p50_sec"], 60)
        self.assertEqual(v["offer_age_missing_n"], 1)
        self.assertEqual(v["offer_age_anomalies_n"], 1)
        self.assertEqual(len(v["minutes"]), 1)

    def test_rotation(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            row = {"l2": {"ts": 1700000000}}
            append_day(root, row, "v", {})
            append_day(root, row, "v", {})
            path = next(root.glob("l2/*.gz"))
            self.assertEqual(len(read(path)), 1)
            with self.assertRaises(ValueError):
                rotate(root, date(2026, 1, 1), 30, lambda *_: "mismatch")
            self.assertTrue(path.exists())
            import hashlib

            rotate(
                root,
                date(2026, 1, 1),
                30,
                lambda tag, p: hashlib.sha256(p.read_bytes()).hexdigest(),
            )
            rotate(root, date(2026, 1, 1), 30, lambda *_: self.fail("second upload"))
            self.assertFalse(path.exists())

    def test_validate(self):
        good = dict(timestamp=1, data={"a": 1})
        for f in ("latest_orderbook.json", "latest_profitability.json"):
            validate(f, good)
            with self.assertRaises(ValueError):
                validate(f, good, dict(timestamp=2))
        co = dict(
            timestamp=2,
            summary=dict(total_companies=1, total_pp_hr=3),
            by_items={"a": 1},
            by_countries={"b": 1},
        )
        validate("latest_companies.json", co)
        with self.assertRaises(ValueError):
            validate("latest_companies.json", dict(co, by_items={}))
        validate(
            "latest_trades.json.gz",
            dict(
                timestamp=3,
                summary={"total_market_tx": 0},
                periods={"24h": {}},
                items={"a": {}},
                raw_trades=[],
            ),
        )
        with self.assertRaises(ValueError):
            validate(
                "history_companies.json", dict(labels=[1, 2], items={"x": {"y": [1]}})
            )
