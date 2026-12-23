import unittest

from src import forecast_results, market_exports
from src import signal_paths as paths
from src.analyzers.trades import archived_items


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
        self.assertEqual(len(history["items"]["steel"]["z6"]), 2)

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
