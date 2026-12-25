import unittest
from random import Random

from src import signal_paths as paths
from src import signal_room as room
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
        self.assertEqual(self.result(3, [1970] * 3, spread=20)[0], "worked", "0.503% after the spread")
        self.assertEqual(self.result(3, [1971] * 3, spread=20)[0], "right", "0.45% after the spread")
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
                sv.add(cell, (0, 21600, 9, 0, 12, None, None), 21600, 1, [(count, rows)] * len(sv.EXTRA))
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
            net = any(min(sign * (p - first) - 4 for p in x) * 200 >= first for x in pairs)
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

    def test_any_moment_matches_a_plain_count(self):
        rnd = Random(7)
        n, price, tiers, ticks = 900, 2000, [0], []
        for i in range(n):
            price += rnd.choice((-9, -3, 0, 0, 3, 9)) - (price - 2000) // 60
            ticks.append(None if i % 97 == 50 or 400 <= i < 405 else price)
        while len(tiers) < n:
            tiers += [rnd.choice((-2, -1, 0, 0, 1, 2))] * rnd.randrange(1, 30)
        tiers = tiers[:n]
        log = log_of(tiers, ticks, spread=8)
        history = {"labels": log["labels"], "items": {}, "thresholds": {}, "cal_groups": {}}
        which, perf = paths.build(log, history)
        ts, found = log["labels"], perf["moments"]["steel"]["6h"]
        records, verdicts = (perf[k]["steel"]["6h"] for k in ("items", "verdicts"))
        self.assertEqual(len(found), len(records))

        def paid(i, sign):
            """True, False, or None while the window is open or has a hole."""
            window = range(i, i + 36 + 1)
            if window[-1] >= n:
                return None
            holes = [j for j in window if all(ticks[k] is None for k in (j - 3, j - 2, j - 1, j) if k >= 0)]
            if holes:
                return None
            m, first = ticks[i], ticks[i] + 4 * sign
            pairs = [(ticks[j], ticks[j + 1]) for j in window[1:-1] if ticks[j] and ticks[j + 1]]
            return any(
                min(sign * (p - m) for p in x) * 200 >= m
                and min(sign * (p - first) - 4 for p in x) * 200 >= first
                for x in pairs
            )

        checked, sums = 0, {}
        for record, verdict, got in zip(records, verdicts, found):
            if record[1] == "chg":
                self.assertIsNone(got)
                continue
            i, sign = ts.index(record[0]), 1 if record[2] > 0 else -1
            if verdict[0] == "missing":
                continue
            end = i
            while end < n and tiers[end] * sign > 0:
                end += 1
            states = {j: paid(j, sign) for j in range(i, end) if ticks[j]}
            known = [s for s in states.values() if s is not None]
            if verdict[8] and verdict[8] <= ts[-1] and known:
                key = ("bull" if sign > 0 else "bear", "strong" if record[1] == "str" else "regular")
                sums.setdefault(key, []).append(sum(known) / len(known))
            if len(known) < sv.ENOUGH_MOMENTS:
                self.assertIsNone(got)
                continue
            self.assertEqual(got[:2], [sum(known), len(known)])
            # The stretches of the bar say the same about every update
            runs = list(zip(got[2][::2], got[2][1::2]))
            for j, state in states.items():
                drawn = [s for minute, s in runs if minute * 60 <= ts[j] - ts[i]][-1]
                self.assertEqual(drawn, 2 if state is None else int(state))
            checked += 1
        self.assertGreater(checked, 20)
        for (side, strength), shares in sums.items():
            a = which["periods"]["all"]["items"]["steel"]["6h"][side][strength]["v"]["a"]
            self.assertEqual(a[0], len(shares))
            self.assertAlmostEqual(a[1][sv.DEFAULT], sum(shares), places=3)

    def test_trade_when_the_signal_faded(self):
        # On for 5 samples: 1990 at the fade, a spread of 6 takes less than the move
        cell = bear(5, [2000] + [1990] * 10, spread=6)[0]["bear"]["regular"]["v"]
        self.assertEqual(cell["f"][:2], [1, 1])
        cell = bear(5, [2000] + [1990] * 10, spread=20)[0]["bear"]["regular"]["v"]
        self.assertEqual(cell["f"][:2], [1, 0], "Better to buy later, but no profit for a round trip")
        cell = bear(5, [2000] + [2010] * 10, spread=6)[0]["bear"]["regular"]["v"]
        self.assertEqual(cell["f"][:2], [0, 0])
        self.assertEqual(cell["f"][4], 1)

    def test_faded_before_the_trade(self):
        # The next update has no signal any more, the later fall must not count
        cell = bear(1, [2000] + [1990] * 10, spread=6)[0]["bear"]["regular"]["v"]
        self.assertEqual((cell["c"], cell["f"]), ([1, 0, 0], [0, 0, 0, 0, 0]))
        cell = bear(2, [2000, 2000] + [1990] * 10, spread=6)[0]["bear"]["regular"]["v"]
        self.assertEqual(cell["f"][4], 1)
        # The same when the only update before the fade has no price
        cell = bear(2, [None] + [1990] * 10, spread=6)[0]["bear"]["regular"]["v"]
        self.assertEqual(cell["f"], [0, 0, 0, 0, 0])
        cell = bear(3, [None, 2000, 1990] + [1990] * 10, spread=6)[0]["bear"]["regular"]["v"]
        self.assertEqual((cell["f"][:2], cell["f"][4]), ([1, 1], 1), "Starts with the first known price")

    def test_fade_in_the_newest_snapshot(self):
        for on in (1, 5):
            cell = bear(on, [1990] * on, tail=1)[0]["bear"]["regular"]["v"]
            self.assertEqual(cell["c"], [0, 1, 0])
            self.assertNotIn("f", cell)

    def test_rooms_add_up(self):
        rnd = Random(9)
        n, price, tiers, ticks = 1500, 2000, [0], []
        for _ in range(n):
            price += rnd.choice((-9, -3, 0, 0, 3, 9)) - (price - 2000) // 60
            ticks.append(price)
        while len(tiers) < n:
            tiers += [rnd.choice((-2, -1, 0, 0, 1, 2))] * rnd.randrange(1, 30)
        log = log_of(tiers[:n], ticks, spread=8)
        cells, _, records = run(log)
        ts, first = log["labels"], log["labels"][0]

        def brute(t):
            moves = []
            for i in range(0, n, 6):
                if t - 7 * 86400 <= ts[i] and ts[i] + 21600 <= t:
                    moves.append(abs(100 * (ticks[i + 36] / ticks[i] - 1)))
            return sum(moves) / len(moves) if len(moves) >= 20 else None

        moves = room.Moves(ts, ticks, 21600)
        self.assertIsNone(moves.at(first + 20 * 3600), "Too little history")
        for r in records:
            self.assertAlmostEqual(moves.at(r[0]) or 0, brute(r[0]) or 0, places=9)
        for side, sign in (("bull", 1), ("bear", -1)):
            for strength, kind in (("regular", "reg"), ("strong", "str")):
                cell = cells[side][strength]["v"]
                done = [r for r in records if r[1] == kind and r[2] * sign > 0 and brute(r[0])]
                boxes = [b for b in cell["r"] if b]
                self.assertLessEqual(sum(b[0] for b in boxes), len(done))
                self.assertGreater(sum(b[0] for b in boxes), 2)
                for level in range(12):
                    self.assertLessEqual(sum(b[1][level] for b in boxes), cell["t"][level][0])
                for b in boxes:
                    self.assertTrue(all(0 <= u <= b[0] + 0.001 for u in b[2]))

    def test_usually_with_the_same_room(self):
        # Quiet and busy days with one spread: the share of each kind of day, by hand
        rnd = Random(3)
        n, price, ticks = 1200, 2000, []
        for i in range(n):
            price += rnd.choice((-1, 1) if i // 300 % 2 else (-14, 14)) - (price - 2000) // 40
            ticks.append(price)
        log = log_of([0] * n, ticks, spread=8)
        ts = log["labels"]
        item = log["items"]["steel"]
        q = sv.Quotes(ts, item["best_bid"], item["best_ask"], paths.mids_of(item), [])
        kind = [None if i < 100 else 2 * (i // 300 % 2 == 0) for i in range(n)]
        whole = sv.usual(q, [ts[0]], 21600)[0][0]
        cells = sv.usual(q, [ts[0]], 21600, lambda i: kind[i])[0][0]
        self.assertEqual(cells[:2], whole[:2], "The common level does not change")
        starts = [i for i in range(0, n, 12) if ts[i] + 21600 <= ts[-1]]
        for room_, (count, by_side) in enumerate(cells[2]):
            mine = [i for i in starts if kind[i] == room_]
            self.assertEqual(count, len(mine))
            for d in (1, -1):
                hits = 0
                for i in mine:
                    first = ticks[i] + 4 * d
                    hits += any(
                        min(d * (ticks[k] - first) - 4 for k in (j, j + 1)) * 200 >= first
                        and min(d * (ticks[k] - ticks[i]) for k in (j, j + 1)) * 200 >= ticks[i]
                        for j in range(i + 1, i + 36)
                    )
                self.assertEqual(by_side[d][sv.DEFAULT], hits)
        self.assertGreater(cells[2][2][1][1][sv.DEFAULT], cells[2][0][1][1][sv.DEFAULT])

    def test_few_times_with_the_same_room(self):
        def share(same, count=40):
            row, cell = [[10, 0, 0]] * 12, {}
            box = [[0, {}], [0, {}], [same, {1: [same] * 12}]]
            sv.add_room(cell, 2, 5, 0, 5, [count, {1: row}, box], 1)
            return cell["r"][2][2] and cell["r"][2][2][0]

        self.assertEqual(share(sv.ENOUGH_ROOM), 1, "The same room")
        self.assertEqual(share(sv.ENOUGH_ROOM - 1), 0.25, "Any time")
        self.assertIsNone(share(1, sv.ENOUGH - 1))

    def test_levels(self):
        self.assertEqual([room.level(m, 1) for m in (None, 0.99, 1, 1.99, 2)], [None, 0, 1, 1, 2])
        self.assertAlmostEqual(room.spread(1990, 2010), 1)
        self.assertEqual(room.spread(2000, 2000), room.NARROWEST)

    def test_past_prices_reach_the_first_signals(self):
        prices = {"labels": list(range(0, 10000, 600)), "items": {"steel": {}}}
        count = len(prices["labels"])
        prices["items"]["steel"] = {"best_bid": [2] * count, "best_ask": [2.002] * count}
        ts, mids = room.with_past([9000, 9600], [1, 1], prices, "steel")
        self.assertEqual((ts[-3:], mids[-3:]), ([8400, 9000, 9600], [4002, 1, 1]))
        self.assertEqual(room.with_past([9000], [1], None, "steel"), ([9000], [1]))

    def test_room_now(self):
        labels = [600 * i for i in range(300)]
        # 1% up and back every 6 hours
        bid = [2 if i // 36 % 2 else 2.02 for i in range(300)]
        item = {"best_bid": bid, "best_ask": [b + 0.002 for b in bid], "vwap_bid_1k": [None] * 299 + [bid[-1] - 0.009],
                "vwap_ask_1k": [None] * 299 + [bid[-1] + 0.011]}
        analytics = {"items": {"steel": {}, "iron": {}}}
        room.attach(analytics, {"labels": labels, "items": {"steel": item}}, paths.HOURS)
        now = analytics["items"]["steel"]["room"]
        self.assertAlmostEqual(now["spread_pct"], 1, delta=0.02, msg="The spread of a 1,000 coin order")
        self.assertEqual(now["order"], 1000)
        self.assertAlmostEqual(now["move_6h"], 1, delta=0.05)
        self.assertEqual(now["level_6h"], room.level(now["move_6h"], now["spread_pct"]))
        # Bid slightly above Ask: the 1,000 coin order is still known
        item["best_bid"][-1], item["best_ask"][-1] = item["best_ask"][-1], item["best_bid"][-1]
        room.attach(analytics, {"labels": labels, "items": {"steel": item}}, paths.HOURS)
        self.assertEqual(analytics["items"]["steel"]["room"], now)
        # Prices of another moment do not fit
        item["vwap_bid_1k"][-1] = item["best_bid"][-1] + 0.001
        room.attach(analytics, {"labels": labels, "items": {"steel": item}}, paths.HOURS)
        self.assertIsNone(analytics["items"]["steel"]["room"]["order"])
        self.assertIsNone(analytics["items"]["iron"]["room"])


if __name__ == "__main__":
    unittest.main()
