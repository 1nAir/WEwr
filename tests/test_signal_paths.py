import unittest
from itertools import product
from random import Random

from src import forecast_results, market_exports
from src import signal_paths as paths
from src.analyzers.trades import archived_items
from src.data_pipeline import valid_usual


def series(tiers, ticks=None, step=600):
    n = len(tiers)
    ticks = ticks or [2000] * n
    item = {
        "tier_6h": tiers,
        "tier_24h": tiers,
        "score_6h": tiers.copy(),
        "score_24h": tiers.copy(),
        "best_bid": [(m // 2) / 1000 for m in ticks],
        "best_ask": [((m + 1) // 2) / 1000 for m in ticks],
    }
    return {"labels": [10000 + i * step for i in range(n)], "items": {"steel": item}}


def export(log):
    history = {"labels": log["labels"], "items": {}, "thresholds": {}, "cal_groups": {}}
    w, p = paths.build(log, history)
    return (
        w["periods"]["all"]["items"]["steel"]["6h"],
        p["items"]["steel"]["6h"],
        history,
    )


class Paths(unittest.TestCase):
    def test_six_cases(self):
        totals = [0, 0, 0]
        for sign, a, b, outcome in (
            (1, 2010, 2004, "with_only"),
            (1, 2010, 1990, "with_then_against"),
            (1, 1990, 2012, "against_first"),
            (1, 1991, 2009, "no_crossing"),
            (-1, 1990, 1992, "with_only"),
            (-1, 2010, 2010, "against_first"),
        ):
            w, r, _ = export(series([0, sign] + [0] * 36, [2000, 2000, a] + [b] * 35))
            self.assertEqual(r[0][12], outcome)
            c = w["bull" if sign > 0 else "bear"]["regular"]
            self.assertEqual(c["c"], [1, 0, 0])
            totals = [x + y for x, y in zip(totals, c["t"][4])]
        self.assertEqual(totals, [3, 2, 1])
        self.assertEqual((6 - totals[1] - totals[2]) / 6, 0.5)

    def test_separate_entries_at_same_fade(self):
        w, r, _ = export(
            series([0, 1, 2] + [0] * 37, [2000, 2000, 2020, 2010] + [1980] * 36)
        )
        a, b = r
        self.assertEqual(a[4:8], [11800, "neutral", 1.005, 0.5])
        self.assertEqual(a[12], "with_then_against")
        self.assertEqual(b[12], "against_first")
        self.assertEqual(b[14], a[0])
        self.assertAlmostEqual(b[7], -0.49505)
        self.assertEqual(a[4], b[4])
        self.assertNotEqual(a[0], b[0])
        self.assertEqual(w["bull"]["strong"]["c"], [1, 0, 0])

    def test_time_boundaries(self):
        log = series([0] + [1] * 13, [2000] * 13 + [2010], 1800)
        self.assertEqual(export(log)[1][0][12], "with_only")
        log["labels"][-1] += 1
        r = export(log)[1][0]
        self.assertEqual(r[12], "no_crossing")
        self.assertEqual(r[4], log["labels"][-2])
        log["labels"][-2] -= 1
        self.assertEqual(export(log)[1][0][12], "missing")

    def test_lost_start(self):
        for sign in [-1, 1]:
            for tail, expected in [
                ([1, 2], ["reg", "str"]),
                ([0, 1], ["reg", "str", "reg"]),
                ([1, -2], ["reg", "str", "str"]),
            ]:
                log = series([0, sign, 2 * sign] + [sign * x for x in tail])
                log["labels"][-2:] = [13001, 13601]
                self.assertEqual([r[1] for r in export(log)[1]], expected)
            log = series([0, sign, 2 * sign])
            log["spec_history"] = [{"effective_ts": 10600}]
            self.assertFalse(export(log)[1])

    def test_changes_and_carry(self):
        log = series([0, 1, 2, 2, 1, 2, 0, -2])
        self.assertEqual(
            [r[1] for r in export(log)[1]], ["reg", "str", "chg", "chg", "str"]
        )
        paths.roll(log, 3)
        log["labels"] = log["labels"][3:]
        for k, v in log["items"]["steel"].items():
            log["items"]["steel"][k] = v[3:]
        self.assertEqual([r[1] for r in export(log)[1]], ["chg", "chg", "str"])
        log["run_carry"]["steel6h"]["ts"] -= 4000
        self.assertEqual([r[1] for r in export(log)[1]], ["str"])

    def test_missing_before_pending(self):
        log = series([0, 1, 0, 0], [2000, 2000, 2020, 2000])
        self.assertEqual(export(log)[1][0][12], "pending")
        log["items"]["steel"]["best_ask"][-1] = 0
        a = export(log)[1][0]
        self.assertEqual(a[12], "missing")
        self.assertEqual(a[7], 1)
        log = series([0, 2, 1, 2])
        log["items"]["steel"]["best_bid"][1] = None
        self.assertEqual(export(log)[0]["bull"]["strong"]["c"], [0, 0, 1])

    def test_invalid(self):
        for k, bad in [
            ("tier_6h", True),
            ("tier_6h", 3),
            ("score_6h", None),
            ("score_6h", float("nan")),
        ]:
            log = series([0, 1, 2])
            log["items"]["steel"][k][1] = bad
            self.assertEqual(export(log)[1], [])

    def test_gaps_before_thinning(self):
        log = series([0, 1, 0, -1, 0])
        log["items"]["lead"] = series([0] * 5)["items"]["steel"]
        log["items"]["steel"]["best_bid"][2] = None
        history = {"labels": log["labels"][::4], "items": {}}
        paths.build(log, history)
        self.assertEqual(history["gaps"], [])
        self.assertEqual(history["items"]["steel"]["mg"], [1])
        self.assertEqual(history["items"]["lead"]["mg"], [])
        self.assertEqual(len(history["items"]["lead"]["w"]), len(history["labels"]))
        self.assertEqual(len(history["items"]["steel"]["z6"]), 2)

    def test_spread(self):
        log = series([0, 0, 0, 0])
        row = log["items"]["steel"]
        row["best_bid"][:] = [1.0, 1.001, None, 0.102]
        row["best_ask"][:] = [1.02, 1.0, 1.0, 0.103]
        history = {"labels": log["labels"], "items": {}}
        paths.build(log, history)
        self.assertEqual(history["items"]["steel"]["w"], [20, 0, None, 1])

    def test_pressure(self):
        log = series([0, 1, 0, 0])
        hist = export(log)[2]
        hist["items"]["steel"].update(t6=[0] * 4, t24=[0] * 4, s6=[0] * 4, s24=[0] * 4)
        watch = market_exports.build_watchlist_history(
            log,
            {"labels": [9100, 11201], "items": {"steel": {"bp_h1": [42, 55]}}},
            hist,
        )
        self.assertEqual(watch["items"]["steel"]["bp"], [42, None, None, 55])
        self.assertEqual(watch["items"]["steel"]["w"], hist["items"]["steel"]["w"])

    def test_crossed_quotes(self):
        cases = [
            (1.0, 1.0, 2000),
            (1.0, 1.01, 2010),
            (1.01, 1.0, 2010),  # Exactly 1% above Ask
            (1.011, 1.0, None),  # One tick more
            (0.101, 0.1, 201),
            (0.102, 0.1, None),
            (0, 1.0, None),
            (1.0, 0, None),
            (None, 1.0, None),
            (1.0, None, None),
        ]
        for bid, ask, ticks in cases:
            with self.subTest(bid=bid, ask=ask):
                self.assertEqual(paths.pair_ticks(bid, ask), ticks)
                self.assertEqual(paths.mids_of({"best_bid": [bid], "best_ask": [ask]}), [ticks])
                front = {"periods": {"24h": {"items": {"steel": {"total_money": 1, "vwap": 1, "poc_price": 1}}}}}
                market_exports.enrich_trades(front, {"steel": {"best_bid": bid, "best_ask": ask}})
                move = front["periods"]["24h"]["items"]["steel"]["mid_vs_vwap_pct"]
                self.assertEqual(move, None if ticks is None else round(ticks / 20 - 100, 2))

    def test_percent_to_the_exact_average(self):
        # The average in the file is rounded: 0.0685 is 0.069 there, and the whole percent would be about the rounding
        grain = dict(total_money=68.5, total_units=1000, vwap=0.069, poc_price=0.068)
        front = {"periods": {"24h": {"total_market_money": 100, "items": {"grain": grain}}}}
        market_exports.enrich_trades(front, {"grain": {"best_bid": 0.068, "best_ask": 0.069}})
        self.assertEqual((grain["mid_vs_vwap_pct"], grain["mid_vs_poc_pct"], grain["vwap"]), (0.0, 0.74, 0.069))
        meta = {"generated_at": 1, "timestamps": {}}
        card = market_exports.overview(meta, {"items": {}}, {}, {"grain": {"best_bid": 0.068, "best_ask": 0.069}}, front, {})["items"]["grain"]
        self.assertEqual((card["bid_vs_vwap_pct"], card["ask_vs_vwap_pct"], card["vwap_24h"]), (-0.73, 0.73, 0.069))
        self.assertIsNone(market_exports.average_price({}))
        self.assertEqual(market_exports.average_price(dict(total_units=5, total_money=None, vwap=0.069)), 0.069)

    def test_crossed_quotes_in_event_outcomes(self):
        # A fade needs a price on both ends. One skewed pair no longer erases it.
        log = series([0, 1, 1, 0, 0])
        steel = log["items"]["steel"]
        steel["best_bid"][3] = round(steel["best_ask"][3] * 1.01, 3)
        reference = paths.mids_of(steel)
        self.assertNotIn(None, reference)
        history = {"labels": log["labels"], "items": {"steel": {}}}
        forecast_results.build(log, history, {"items": {}})
        perf = export(log)[1][0]
        self.assertEqual((perf[4], perf[5]), (log["labels"][3], "neutral"))

    def test_usual_matches_a_plain_count(self):
        random = Random(7)
        ts, prices = [10000], [2000]
        for i in range(1300):
            ts.append(ts[-1] + (4000 if i in (200, 450) else random.choice((590, 600, 610))))
            prices.append(prices[-1] + random.choice((-7, -3, 0, 0, 3, 7)))
        mids = [None if i in (90, 91, 500) else p for i, p in enumerate(prices)]
        faults = sorted({i for i, m in enumerate(mids) if m is None} |
                        {i for i in range(1, len(ts)) if ts[i] - ts[i - 1] > 1800}) + [len(ts)]
        starts = [ts[40], ts[300]]
        # A longer window must not leak into the short one, so each has its own faults.
        cells = paths.usual(ts, mids, {"6h": faults, "24h": sorted(faults + [610])}, ts[40], starts)
        for (h, seconds), (start, cell) in product(paths.HOURS.items(), zip(starts, range(2))):
            broken = set(faults) | ({610} if h == "24h" else set())
            n, rows, due = 0, [[0, 0] for _ in paths.LIMITS], ts[40]
            for i, t in enumerate(ts):
                if t < due:
                    continue
                due = t + 3600
                window = [j for j in range(i + 1, len(ts)) if ts[j] <= t + seconds]
                if (t < start or t + seconds > ts[-1] or mids[i] is None or
                        t + seconds - ts[window[-1]] > 1800 or set(window) & broken):
                    continue
                n += 1
                for row, b in zip(rows, paths.LIMITS):
                    for j in window:
                        if abs(mids[j] - mids[i]) * 1000 >= b * mids[i]:
                            row[mids[j] < mids[i]] += 1
                            break
            self.assertGreater(n, 3)
            self.assertEqual(cells[h][cell], {"n": n, "t": rows})

    def test_usual_without_a_complete_window(self):
        ww = export(series([0, 1, 1, 0]))[0]
        self.assertEqual(ww["usual"], {"n": 0})

    def test_latest_mid_skips_a_broken_last_quote(self):
        log = series([0, 1, 1])
        self.assertEqual(paths.build(log, {"labels": log["labels"], "items": {}})[0]["latest_mid"], {"steel": 1.0})
        log["items"]["steel"]["best_ask"][-1] = 0.9
        self.assertEqual(paths.build(log, {"labels": log["labels"], "items": {}})[0]["latest_mid"], {})

    def test_usual_validation(self):
        pairs = [[1, 2]] * 12
        for cell, ok in (({"n": 3, "t": pairs}, True), ({"n": 0}, True), ({"n": 2, "t": pairs}, False),
                         ({"n": 3, "t": pairs[:11]}, False), ({"n": 3}, False), ({"n": 0, "t": []}, False),
                         ({"n": 3, "t": [[1.5, 0]] * 12}, False), ({"n": 3, "t": [[-1, 0]] * 12}, False),
                         ({"n": -1}, False), ([], False), (None, False)):
            with self.subTest(cell=cell):
                self.assertEqual(valid_usual(cell), ok)

    def test_archives(self):
        self.assertIsNone(archived_items({}, {}, 1))
        stats = {
            k: {"money": 0.009, "units": 2, "pp": 0}
            for k in ("woodenCase", "old", "steel")
        }
        block = archived_items(stats, {"old": {1: {"count": 3}}}, 10)
        self.assertEqual(
            block,
            {
                "codes_count": 2,
                "total_units": 4,
                "total_money": 0.02,
                "total_pp": 0,
                "tx_count": 3,
                "market_share_pct": 0.18,
            },
        )
