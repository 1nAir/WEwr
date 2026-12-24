import copy
import unittest

from src import config, market_exports
from src.storage import Storage


class HistoryRetentionAndDownsamplingTests(unittest.TestCase):
    def test_trim_history_by_age_keeps_180d_raw_beyond_legacy_point_cap(self):
        # 190 days at 10-minute cadence would be 27,360 points (> legacy 12,288 cap).
        # Use 1-hour cadence over 190 days (4,560 points) to keep test fast while checking 180d cutoff.
        end_ts = 1_800_000_000
        start_ts = end_ts - 190 * 86400
        labels = list(range(start_ts, end_ts + 1, 3600))
        n = len(labels)
        hist = {
            "labels": list(labels),
            "battles": {"hits_15m": list(range(n))},
            "items": {"iron": {"mid": [float(i) for i in range(n)]}},
        }

        trimmed = Storage.trim_history_by_age(hist, max_days=180)
        self.assertGreater(len(trimmed["labels"]), 0)
        self.assertEqual(trimmed["labels"][-1], end_ts)
        self.assertGreaterEqual(trimmed["labels"][0], end_ts - 180 * 86400)
        # Exactly 180*24 + 1 = 4321 hourly points kept
        self.assertEqual(len(trimmed["labels"]), 180 * 24 + 1)
        self.assertEqual(len(trimmed["battles"]["hits_15m"]), len(trimmed["labels"]))
        self.assertEqual(len(trimmed["items"]["iron"]["mid"]), len(trimmed["labels"]))
        # Values remain aligned to their timestamps
        expected_offset = n - len(trimmed["labels"])
        self.assertEqual(trimmed["battles"]["hits_15m"][0], expected_offset)
        self.assertEqual(trimmed["items"]["iron"]["mid"][0], float(expected_offset))

    def test_compact_history_archive_preserves_35d_raw_and_is_idempotent(self):
        # Span 190 days at 2-hour cadence (covers >180d drop, 35-180d 6h compaction, 0-35d raw)
        end_ts = 1_800_000_000 - (1_800_000_000 % 21600) + 7200  # non-aligned latest ts
        start_ts = end_ts - 190 * 86400
        labels = list(range(start_ts, end_ts + 1, 7200))
        n = len(labels)
        hist = {
            "bp_half_life": 0.01,
            "labels": labels,
            "items": {
                "steel": {
                    "buy_pressure_pct": [50.0 + (i % 5) for i in range(n)],
                    "total_units": [1000 + i for i in range(n)],
                }
            },
        }

        compacted = Storage.compact_history_archive(hist)
        self.assertEqual(compacted["bp_half_life"], 0.01)
        self.assertGreaterEqual(compacted["labels"][0], end_ts - 180 * 86400)
        self.assertEqual(compacted["labels"][-1], end_ts)
        # Strictly increasing timestamps
        self.assertTrue(
            all(a < b for a, b in zip(compacted["labels"], compacted["labels"][1:]))
        )

        # Last 35 days remain 100% raw (2-hour spacing preserved)
        raw_cutoff = ((end_ts - 35 * 86400) // 21600) * 21600
        orig_raw = [ts for ts in labels if ts >= raw_cutoff]
        comp_raw = [ts for ts in compacted["labels"] if ts >= raw_cutoff]
        self.assertEqual(comp_raw, orig_raw)

        # Older 35..180d archive points collapsed ~3x (2h -> 6h)
        orig_arch = [ts for ts in labels if end_ts - 180 * 86400 <= ts < raw_cutoff]
        comp_arch = [ts for ts in compacted["labels"] if ts < raw_cutoff]
        self.assertLess(len(comp_arch), len(orig_arch) // 2)

        # Second pass must be 100% idempotent
        compacted_again = Storage.compact_history_archive(compacted)
        self.assertEqual(compacted_again, compacted)

    def test_export_frontend_history_tiers_positive_vwap_negative_pp_and_non_mutating(self):
        # Span 45 days at 30-min cadence to exercise all 3 frontend tiers (0-7d, 7-30d, 30-180d)
        end_ts = 1_800_000_000 - (1_800_000_000 % 21600) + 1800
        start_ts = end_ts - 45 * 86400
        labels = list(range(start_ts, end_ts + 1, 1800))
        n = len(labels)

        # Include zeros in hourly_vwap (missing trades) and negative min_pp (valid unprofitable craft)
        vwap = [0.0 if (i % 2 == 0) else 2.5 for i in range(n)]
        min_pp = [-0.15 if (i % 2 == 0) else -0.05 for i in range(n)]
        companies = [100 + (i % 4) for i in range(n)]

        orig = {
            "countries_meta": {"us": {"code": "us", "name": "USA"}},
            "labels": list(labels),
            "global": {"companies": list(companies)},
            "items": {
                "ammo": {
                    "hourly_vwap": list(vwap),
                    "min_pp": list(min_pp),
                    "hourly_units": list(companies),
                }
            },
            "countries": {
                "us": {
                    "companies": list(companies),
                    "tax_total_hr": [12.3456 for _ in range(n)],
                }
            },
        }
        orig_copy = copy.deepcopy(orig)

        fe = Storage.export_frontend_history(orig)
        # Must NOT mutate caller's data_store dict
        self.assertEqual(orig, orig_copy)
        self.assertEqual(fe["countries_meta"], orig["countries_meta"])

        # 0-7d raw preserved exactly
        b7 = ((end_ts - config.FE_HISTORY_RAW_DAYS * 86400) // config.FE_HISTORY_MID_BUCKET_SEC) * config.FE_HISTORY_MID_BUCKET_SEC
        b30 = ((end_ts - config.FE_HISTORY_MID_DAYS * 86400) // config.FE_HISTORY_ARCHIVE_BUCKET_SEC) * config.FE_HISTORY_ARCHIVE_BUCKET_SEC
        self.assertEqual(
            [ts for ts in fe["labels"] if ts >= b7],
            [ts for ts in labels if ts >= b7],
        )

        # 7-30d collapsed to 2h (~4x fewer than 30m) and 30-45d collapsed to 6h (~12x fewer)
        mid_cnt = len([ts for ts in fe["labels"] if b30 <= ts < b7])
        arch_cnt = len([ts for ts in fe["labels"] if ts < b30])
        self.assertLessEqual(mid_cnt, 24 * 12 + 4)
        self.assertLessEqual(arch_cnt, 16 * 4 + 4)

        # In a full averaged archive bucket (index 1 avoids leading partial boundary bucket):
        # - hourly_vwap ignores 0.0 -> stays 2.5 (never dragged down to 1.25!)
        # - min_pp keeps negative values -> averages equal count of (-0.15, -0.05) = -0.1
        # - integer metrics remain int
        self.assertAlmostEqual(fe["items"]["ammo"]["hourly_vwap"][1], 2.5, places=4)
        self.assertAlmostEqual(fe["items"]["ammo"]["min_pp"][1], -0.1, places=4)
        self.assertIsInstance(fe["items"]["ammo"]["hourly_units"][1], int)
        self.assertIsInstance(fe["global"]["companies"][1], int)
        self.assertIsInstance(fe["countries"]["us"]["companies"][1], int)
        self.assertAlmostEqual(fe["countries"]["us"]["tax_total_hr"][1], 12.3456, places=4)

    def test_analytics_history_slice_raw_31d_and_authentic_3h_archive(self):
        # 40 days of forecast_log at 30-minute cadence
        # Shift by +120s (2 minutes past the hour) to simulate realistic cron jitter
        base = 1_800_000_000 - (1_800_000_000 % 10800) + 120
        start_ts = base - 40 * 86400
        labels = list(range(start_ts, base + 1, 1800))
        n = len(labels)

        # Every bar has unique mid & discrete tier; verify archive points are authentic (never averaged!)
        mids = [round(1.0 + i * 0.0001, 4) for i in range(n)]
        s6 = [round(((i % 7) - 3) * 0.4, 2) for i in range(n)]
        t6 = [2 if v >= 1.0 else (-2 if v <= -1.0 else 0) for v in s6]
        forecast_log = {
            "labels": labels,
            "items": {
                "iron": {
                    "mid": mids,
                    "score_6h": s6,
                    "tier_6h": t6,
                    "score_24h": s6,
                    "tier_24h": t6,
                }
            },
        }

        out = Storage.build_analytics_history_slice(
            forecast_log,
            analytics_payload={"timestamp": base, "items": {"iron": {"cal_group": "raw"}}},
            max_days=180,
            raw_days=31,
            archive_bucket_sec=10800,
        )
        out_labels = out["labels"]
        self.assertEqual(out_labels[-1], base)
        self.assertTrue(all(a < b for a, b in zip(out_labels, out_labels[1:])))

        # Every exported point must exist verbatim in raw forecast_log (zero synthetic averaging)
        idx_by_ts = {ts: idx for idx, ts in enumerate(labels)}
        for k, ts in enumerate(out_labels):
            self.assertIn(ts, idx_by_ts)
            orig_i = idx_by_ts[ts]
            self.assertEqual(out["items"]["iron"]["mid"][k], mids[orig_i])
            self.assertEqual(out["items"]["iron"]["s6"][k], s6[orig_i])
            self.assertEqual(out["items"]["iron"]["t6"][k], t6[orig_i])

        # Last 31 days are 100% raw
        raw_cut = ((base - 31 * 86400) // 10800) * 10800
        self.assertEqual(
            [ts for ts in out_labels if ts >= raw_cut],
            [ts for ts in labels if ts >= raw_cut],
        )

        # Archive (days 31..40) has ~8 points/day (3h spacing), and every archive point
        # finds an exact +6h and +24h partner within <= 600s!
        arch_ts = [ts for ts in out_labels if ts < raw_cut]
        self.assertGreaterEqual(len(arch_ts), 9 * 7)
        self.assertLessEqual(len(arch_ts), 10 * 8 + 2)
        out_set = set(out_labels)
        for ts in arch_ts:
            self.assertIn(ts + 6 * 3600, out_set)
            self.assertIn(ts + 24 * 3600, out_set)


class SlimExportTests(unittest.TestCase):
    """public/data has only what the screens read, and the sources stay whole."""

    def entry(self, **row):
        return {
            "id": "u1", "name": "Ann", "type": "user", "avatar_url": "a", "profile_url": "p", "updated_at": 5,
            "value": 20.0, "sub_metric": "units", "sub_value": 10,
            "by_item": [{"item": "steel", "pretty_name": "Steel", "units": 10, "pp": 100, "money": 20.0, "avg_price": 2.0, **row}],
        }

    def test_leaderboards_keep_the_shown_lists_and_one_form_of_orders(self):
        live = self.entry(orders=[{"p": 2.0, "q": 10, "price": 2.0, "quantity": 10}])
        trade = self.entry(orders=[{"price": 2.0, "quantity": 10}])
        other = [self.entry(orders=[]), self.entry(orders=[])]
        periods = {"24h": {"top_buyers": [trade], "top_sellers": [], "top_buyers_money": other, "top_sellers_money": [trade],
                           "top_buyers_volume": other, "top_sellers_volume": other},
                   "7d": {"top_buyers": [trade], "top_sellers": []}}
        boards = {
            "timestamp": 7, "periods_info": {"24h": {"days_count": 1}}, "unmanufactured": {"x": 1},
            "by_item": {"steel": {"live_depth": {"top_sellers": [live], "top_buyers": []}, "trades": periods}},
            "global_pp": {"live_depth": {"top_sellers_pp": [live], "top_buyers_pp": [live]}, "trades": periods},
        }
        before = copy.deepcopy(boards)
        slim = market_exports.slim_leaderboards(boards)
        self.assertEqual(boards, before)
        self.assertEqual(set(slim), {"timestamp", "periods_info", "by_item", "global_pp"})
        steel = slim["by_item"]["steel"]
        self.assertEqual(steel["live_depth"]["top_sellers"][0], {
            "id": "u1", "name": "Ann", "type": "user", "avatar_url": "a", "profile_url": "p", "value": 20.0, "sub_value": 10,
            "by_item": [{"item": "steel", "units": 10, "pp": 100, "money": 20.0, "avg_price": 2.0, "orders": [{"p": 2.0, "q": 10}]}],
        })
        self.assertEqual(set(steel["trades"]["24h"]), {"top_buyers", "top_sellers"})
        self.assertEqual(steel["trades"]["24h"]["top_buyers"][0]["by_item"][0]["orders"], [{"p": 2.0, "q": 10}])
        self.assertEqual(steel["trades"]["7d"]["top_buyers"][0]["by_item"], [
            {"item": "steel", "units": 10, "pp": 100, "money": 20.0, "avg_price": 2.0}])  # Its prices are by day
        self.assertEqual(len(steel["trades"]["24h"]["top_sellers"]), 1)  # The spare list by money
        self.assertEqual(set(slim["global_pp"]["live_depth"]), {"top_sellers_pp", "top_buyers_pp"})
        self.assertEqual(len(slim["global_pp"]["trades"]["24h"]["top_buyers"]), 1)

    def test_trades_keep_facts_and_prices(self):
        item = {"vwap": 2.0, "poc_price": 2.0, "top_buyers": [1], "top_sellers": [1], "sparkline_vwap": [1],
                "price_profile": [{"price": 2.0, "units": 3, "pp": 30, "money": 6.0, "share_pct": 100.0, "trades_count": 1}]}
        front = {"timestamp": 7, "periods": {"24h": {"total_market_tx": 1, "items": {"steel": item}}}}
        before = copy.deepcopy(front)
        slim = market_exports.slim_trades(front)
        self.assertEqual(front, before)
        self.assertEqual(slim, {"timestamp": 7, "items": {"steel": {}}, "periods": {"24h": {"total_market_tx": 1, "items": {"steel": {
            "vwap": 2.0, "poc_price": 2.0, "price_profile": [{"price": 2.0, "units": 3, "money": 6.0}]}}}}})

    def test_company_history_leaves_countries_in_the_store(self):
        full = {"labels": [1], "global": {}, "items": {"steel": {}}, "countries": {"us": {}}, "countries_meta": {"us": {}}}
        self.assertEqual(market_exports.slim_companies_history(full), {"labels": [1], "global": {}, "items": {"steel": {}}})
        self.assertIn("countries", full)


if __name__ == "__main__":
    unittest.main()
