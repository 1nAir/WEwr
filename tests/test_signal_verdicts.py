import unittest
from random import Random

from src import signal_paths as paths
from src import signal_verdicts as sv

HOUR = 6  # Samples in an hour


def log_of(tiers, ticks, spread=0, step=600):
    """ticks are the middle price in thousandths, spread is Ask minus Bid in thousandths."""
    item = {
        "tier_6h": tiers,
        "tier_24h": tiers,
        "score_6h": [t or 0 for t in tiers],
        "score_24h": [t or 0 for t in tiers],
        "best_bid": [m and (m - spread / 2) / 1000 for m in ticks],
        "best_ask": [m and (m + spread / 2) / 1000 for m in ticks],
    }
    return {"labels": [10000 + i * step for i in range(len(tiers))], "items": {"steel": item}}


def run(log):
    history = {"labels": log["labels"], "items": {}, "thresholds": {}, "cal_groups": {}}
    which, perf = paths.build(log, history)
    return which["periods"]["all"]["items"]["steel"]["6h"], perf["verdicts"]["steel"]["6h"], perf["items"]["steel"]["6h"]


def bear(on, prices, tail=6 * HOUR + 2, **kw):
    """A bearish signal that is on for `on` samples. The price starts at 2000 and ends on its last value."""
    n = 1 + on + tail
    ticks = [2000, 2000] + prices
    ticks += [ticks[-1]] * (n - len(ticks))
    return run(log_of([0] + [-1] * on + [0] * tail, ticks, **kw))


class Verdicts(unittest.TestCase):
    def result(self, *args, **kw):
        return bear(*args, **kw)[1][0]

    def test_against_first_while_on_then_with(self):
        v = self.result(20, [2100] * 10 + [1950] * 5)
        self.assertEqual(v[0], "worked")
        self.assertEqual(v[1], 2.5)
        self.assertEqual(v[3], -5)

    def test_long_signal_is_judged_after_it_faded(self):
        # Against it for 10 hours, longer than the 6h window, and only then with it
        v = self.result(11 * HOUR, [2100] * 10 * HOUR + [1950] * 5)
        self.assertEqual(v[0], "worked")
        self.assertEqual(v[8] - v[7], 21600)

    def test_faded_first_then_moved(self):
        self.assertEqual(self.result(3, [2100] * 5 * HOUR + [1950] * 3)[0], "worked")
        # Too late: more than 6 hours after the fade
        late = self.result(3, [2100] * 7 * HOUR + [1950] * 3, tail=9 * HOUR)
        self.assertEqual(late[0], "against")

    def test_turn_after_a_good_move(self):
        v = self.result(3, [1950] * 4 + [2100] * 5)
        self.assertEqual(v[0], "worked")
        self.assertEqual(v[3], 0)
        self.assertEqual(v[6], -5)

    def test_other_results(self):
        self.assertEqual(self.result(3, [2100] * 3)[0], "against")
        self.assertEqual(self.result(3, [2005, 1995])[0], "flat")
        self.assertEqual(self.result(3, [1950, 2000])[0], "flat", "One snapshot is not enough")
        self.assertEqual(self.result(3, [2100, 2000])[0], "flat", "The same for a move against")
        self.assertEqual(self.result(3, [1985] * 3, spread=20)[0], "right", "The spread took it")
        self.assertEqual(self.result(3, [1975] * 3, spread=20)[0], "worked")
        self.assertEqual(self.result(3, [1980] * 3, spread=20)[0], "right", "Break even is no profit")

    def test_directions_mirror(self):
        tiers = [0] + [1] * 3 + [0] * 38
        self.assertEqual(run(log_of(tiers, [2000, 2000] + [2050] * 40, spread=20))[1][0][0], "worked")
        self.assertEqual(run(log_of(tiers, [2000, 2000] + [1950] * 40, spread=20))[1][0][0], "against")

    def test_open(self):
        still_on = run(log_of([0] + [-1] * 60, [2000, 2000] + [2100] * 59))
        self.assertEqual(still_on[1][0][0], "open")
        self.assertIsNone(still_on[1][0][8])
        faded = bear(3, [2100] * 3, tail=5)
        self.assertEqual(faded[1][0][0], "open")
        done = bear(3, [1950] * 3, tail=5)
        self.assertEqual(done[1][0][0], "worked", "A result that can not change any more")
        for cell in (still_on, faded, done):
            self.assertEqual(cell[0]["bear"]["regular"]["v"]["c"], [0, 1, 0], "Counted when the window closes")

    def test_lost_prices(self):
        log = log_of([0] + [-1] * 3 + [0] * 40, [2000, 2000] + [1950] * 42)
        prices = log["items"]["steel"]
        prices["best_ask"][20] = None
        self.assertEqual(run(log)[1][0][0], "worked", "One lost snapshot is skipped")
        prices["best_ask"][20:25] = [None] * 5
        self.assertEqual(run(log)[1][0][0], "missing")
        self.assertEqual(run(log)[0]["bear"]["regular"]["v"]["c"], [0, 0, 1])
        log = log_of([0, -1, None, -1, -1, 0] + [0] * 38, [2000, 2000] + [1950] * 42)
        log["items"]["steel"]["score_6h"][2] = None
        self.assertEqual(run(log)[1][0][0], "worked", "One lost level does not end the signal")

    def test_lost_price_is_no_trade(self):
        for sign in (1, -1):
            tiers = [0] + [sign] * 3 + [0] * 40
            log = log_of(tiers, [2000] * 44, spread=20)
            log["items"]["steel"]["best_ask"][20] = None
            # The price never moves, so the best trade only loses the spread of 1%
            self.assertAlmostEqual(run(log)[1][0][4], -1, delta=0.01)

    def test_long_history_does_not_drift(self):
        for count, rows in ((30, {1: [[20, 5, 5]] * 12}), (60, {1: [[7, 13, 40]] * 12}), (70, {1: [[1, 26, 43]] * 12})):
            cell = sv.empty_cell()
            for _ in range(300):
                sv.add(cell, (0, 21600, 9, 0, True, None), 21600, 1, [(count, rows)] * len(sv.EXTRA))
            sv.finish(cell)
            for row, source in zip(cell["u"], rows[1]):
                self.assertLessEqual(sum(row), 300 + 0.001)
                for value, part in zip(row, source):
                    self.assertAlmostEqual(value, 300 * part / count, delta=0.0001)

    def test_changes_have_no_verdict(self):
        _, verdicts, records = run(log_of([0, 1, 2, 1, 0] + [0] * 40, [2000] * 45))
        self.assertEqual([r[1] for r in records], ["reg", "str", "chg"])
        self.assertEqual([v and v[0] for v in verdicts], ["flat", "flat", None])

    def test_counts_and_usual_level(self):
        rnd = Random(4)
        n, price, tiers, ticks = 900, 2000, [0], []
        for _ in range(n):
            price += rnd.choice((-9, -3, 0, 0, 3, 9)) - (price - 2000) // 60
            ticks.append(price)
        while len(tiers) < n:
            tiers += [rnd.choice((-2, -1, 0, 0, 1, 2))] * rnd.randrange(1, 30)
        log = log_of(tiers[:n], ticks, spread=8)
        cells, verdicts, records = run(log)
        ts = log["labels"]
        horizon = 21600

        def brute(i, sign, end):
            m, first = ticks[i], ticks[i] - 4 * sign * -1
            pairs = [(ticks[j], ticks[j + 1]) for j in range(i + 1, n - 1) if ts[j + 1] <= end]
            ahead = any(min(sign * (p - m) for p in x) * 200 >= m for x in pairs)
            back = any(min(-sign * (p - m) for p in x) * 200 >= m for x in pairs)
            net = any(min(sign * (p - first) - 4 for p in x) > 0 for x in pairs)
            return 0 if ahead and net else 1 if ahead else 2 if back else 3

        for side, sign in (("bull", 1), ("bear", -1)):
            for strength, kind in (("regular", "reg"), ("strong", "str")):
                cell = cells[side][strength]["v"]
                mine = [
                    (r, v)
                    for r, v in zip(records, verdicts)
                    if r[1] == kind and r[2] * sign > 0 and v[8] and v[8] <= ts[-1]
                ]
                self.assertGreater(len(mine), 2)
                self.assertEqual(cell["c"][0], len(mine))
                got, expected = [0] * 4, [0.0] * 3
                for r, v in mine:
                    result = brute(ts.index(r[0]), sign, v[8])
                    self.assertEqual(sv.RESULTS[result], v[0])
                    got[result] += 1
                    extra = min(sv.EXTRA, key=lambda e: abs(e - (v[8] - r[0] - horizon)))
                    starts = [
                        i for i in range(0, n, 12) if ts[i] + horizon + extra <= ts[-1]
                    ]
                    found = [brute(i, sign, ts[i] + horizon + extra) for i in starts]
                    for k in range(3):
                        expected[k] += found.count(k) / len(found)
                self.assertEqual(cell["t"][sv.DEFAULT], got[:3])
                for a, b in zip(cell["u"][sv.DEFAULT], expected):
                    self.assertAlmostEqual(a, b, delta=0.01)


if __name__ == "__main__":
    unittest.main()
