import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from src import forecast_results as f, market_exports as v
from src.research_archive import dump, read


def sample(tiers, mids=None, times=None, versions=(), keep=None, hot=None):
    size = len(tiers)
    times = times or [85000 + i * 600 for i in range(size)]
    mids = mids or [2000] * size
    item = dict(
        best_bid=[x // 2 / 1000 if x else None for x in mids],
        best_ask=[(x + 1) // 2 / 1000 if x else None for x in mids],
        tier_6h=tiers,
        tier_24h=tiers,
        score_6h=tiers,
        score_24h=tiers,
        is_hot_vol=hot,
        vol_spike_x=[3] * size,
        vol_1h_btc=[5000] * size,
    )
    log = dict(
        labels=times,
        items={"lead": item},
        spec_history=[dict(effective_ts=times[i]) for i in versions],
    )
    hist = dict(labels=keep or times, items={"lead": {}})
    return f.build(log, hist, {}), hist


def fade(*args, **kw):
    return sample(*args, **kw)[0]["periods"]["all"]["items"]["lead"]["6h"]["after_fade"]


class Outcomes(unittest.TestCase):
    def test_deadline(self):
        for offset, status in [(-60, "p"), (420, "m"), (1200, "m"), (1260, "g")]:
            self.assertEqual(
                f.outcome([0, 21600 + offset], [2000, 2001], 0, 1, 21600)[0], status
            )
        self.assertEqual(
            f.outcome([0, 21600, 22200], [2000, None, 2000], 0, -1, 21600)[0], "f"
        )
        self.assertEqual(f.movement(100000, 100001), 0)
        self.assertIsNone(f.mid_ticks(1, None))

    def test_shared_observation_thinned_and_old_version(self):
        r, h = sample(
            [0, 1, -1, 0, 0],
            [2000, 1999, 2001, 2000, 2000],
            [0, 300, 600, 22620, 40 * 86400],
            versions=[3],
            keep=[0, 300, 600, 40 * 86400],
        )
        bars = h["items"]["lead"]["o6"]
        self.assertEqual([x[1:4] for x in bars], [["m", 720, 1], ["m", 420, 1]])
        self.assertEqual(
            r["periods"]["7d"]["items"]["all_items"]["6h"]["new_direction"][
                "all_signals"
            ]["n"],
            0,
        )

    def test_levels(self):
        r, _ = sample(
            [0, 1, 2, 1, 0, -1, 0],
            [2000] * 6 + [1999],
            [0, 60, 120, 180, 240, 300, 21900],
        )
        block = r["periods"]["all"]["items"]["lead"]["6h"]
        self.assertEqual(block["new_direction"]["all_signals"]["n"], 2)
        self.assertEqual(block["level_change"]["all_signals"]["n"], 4)
        self.assertLess(block["new_direction"]["levels"]["-1"]["median_move_pct"], 0)
        self.assertEqual(
            block["new_direction"]["levels"]["-1"]["match_plus_flat_pct"], 100
        )

    def test_after_neutral(self):
        result = fade([0, 1, 0, 1, -1] + [0] * 180, [2000] * 184 + [2001])
        self.assertEqual(
            (result["with_signal"], result["median_wait_sec"]), (1, 182 * 600)
        )
        self.assertEqual(
            fade([0, 1, 0, 0], times=[0, 60, 120, 108120])["interrupted"], 1
        )
        self.assertEqual(fade([0, 1, 0, 0], [2000] * 3 + [None])["interrupted"], 1)
        self.assertEqual(
            fade([0, 1, 0, -1, 0], [2000] * 3 + [1999, 2020])["against_signal"], 1
        )
        self.assertEqual(fade([0, 1, 1, 0], [2000, 2000, 1999, 2000])["waiting"], 0)
        self.assertEqual(fade([0, -1, 0, 0], [2000] * 3 + [1999])["with_signal"], 1)
        self.assertEqual(fade([0, 1, 0])["waiting"], 1)
        self.assertIsNone(fade([0, 1, 0])["with_share_pct"])
        # After a version boundary a second flat episode cannot own the same move.
        self.assertEqual(
            fade([0, 1, 0, 0, 1, 0, 0], [2000] * 6 + [2001], versions=[3])[
                "with_signal"
            ],
            0,
        )

    def test_all_events(self):
        r, _ = sample([0, 1] * 100, times=list(range(200)), hot=[False, True] * 100)
        self.assertEqual(len(r["events"]), 199)
        self.assertEqual(len(r["events"][0]["changes"]), 2)
        self.assertEqual(r["events"][0]["hot_vol"]["vol_1h_btc"], 5000)

    def test_spark_and_spread(self):
        labels = list(range(0, 9 * 86400, 600))
        sp = v.spark(labels, {"n": labels})
        self.assertEqual(sp["span_hours"], 168)
        self.assertLessEqual(len(sp["n"]), 42)
        self.assertEqual(sp["n"][-1], labels[-1])
        self.assertIsNone(v.spark([0, 24000], {"n": [0, 1]})["n"][1])
        self.assertEqual(v.spread(1, 1.02), 2)
        self.assertIsNone(v.spread(0, 1))

    def test_exact_trade_boundary(self):
        t = datetime.fromisoformat("2026-12-21T13:33:12.500+00:00")
        tx = [
            dict(
                _id=str(i),
                itemCode="lead",
                quantity=1,
                money=2**i,
                createdAt=(
                    t - timedelta(days=2 - i // 2) + timedelta(milliseconds=i % 2)
                ).isoformat(),
            )
            for i in range(6)
        ]
        old = {"lead": dict(createdAt=tx[0]["createdAt"], ids=[])}
        updated = {}
        current = v.split_scan(tx + tx, old, updated, t)
        self.assertEqual(len(current), 5)
        self.assertEqual(updated["lead"]["ids"], ["4"])
        self.assertEqual(
            len(v.split_scan(tx[5:] * 2, updated, {}, t + timedelta(seconds=1))), 1
        )
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            file = root / "trade_rolling_48h.json.gz"
            dump(
                file,
                dict(start=t.timestamp() - 172800, end=t.timestamp() - 1, items={}),
            )
            snap = dict(
                trade_scan_started_at=t.isoformat(),
                periods={
                    k: dict(
                        total_market_money=24,
                        total_market_pp=2,
                        total_market_tx=2,
                        items={"lead": dict(total_money=24, total_pp=2, tx_count=2)},
                    )
                    for k in ["24h", "7d", "30d", "all"]
                },
            )
            for _ in range(2):
                v.update_windows(root, snap, current, {})
                self.assertEqual(
                    snap["periods"]["24h"]["comparison"]["turnover_delta_pct"], 300
                )
                self.assertEqual(len(read(file, {})["items"]["lead"]), 4)
                self.assertEqual(
                    snap["periods"]["30d"]["comparison"]["reason"],
                    "incomplete_prev_window",
                )
            self.assertEqual(v.compare([0] * 4, [0] * 4, True)["reason"], "zero_base")
