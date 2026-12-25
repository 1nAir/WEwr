"""The one signal: the model against a plain count of the same formulas, and what the site gets from it."""

import io
import json
import os
import unittest
from contextlib import redirect_stdout
from math import exp, log, log1p, sqrt
from random import Random
from unittest.mock import patch

from src import config, signal_verdicts
from src import one_signal as model
from src import signal_feed as feed
from src.signal_paths import GROUPS
from src.storage import Storage

HOUR, DAY = 3600, 86400
T0 = 1_796_000_000 // DAY * DAY  # Midnight, UTC
STEP = 1200
ITEMS = ("iron", "bread", "case1")


def market(days=9, step=STEP, seed=1, items=ITEMS):
    """Random but lively books. Some values are lost, some quotes cross, one hole of two hours."""
    rnd = Random(seed)
    labels = [T0 + 300 + i * step for i in range(days * DAY // step)]
    hole = len(labels) * 2 // 3
    labels = [t + (2 * HOUR if i >= hole else 0) for i, t in enumerate(labels)]
    out = {}
    for code in items:
        price, lean, row = rnd.uniform(1, 4), 0.0, {k: [] for k in model.FIELDS}
        for i in range(len(labels)):
            lean = 0.97 * lean + rnd.gauss(0, 0.25)
            if rnd.random() < 0.12:
                price *= 1 + 0.004 * lean + rnd.gauss(0, 0.003)
            tick = 0.001 * rnd.randrange(-1, 9)
            lost = i % 151 == 77
            row["best_bid"].append(None if lost else round(price, 3))
            row["best_ask"].append(None if lost else round(price + tick, 3))
            share = 50 + 18 * lean + rnd.gauss(0, 6)
            for name, noise in (("bp_h1", 5), ("bp_h5", 3), ("bp_top1", 25)):
                value = max(0.5, min(99.5, share + rnd.gauss(0, noise)))
                row[name].append(None if i % 173 == 9 else round(value, 1))
            for name in ("buy_w2", "sell_w2", "buy_top1_btc", "sell_top1_btc"):
                row[name].append(round(exp(rnd.gauss(8, 0.7)), 2))
            trade = 0 if rnd.random() < 0.1 else round(exp(rnd.gauss(7, 1)), 2)
            row["vol_15m_btc"].append(trade)
            row["taker_buy_pct_15m"].append(round(max(0, min(100, share)), 1) if trade else None)
            row["unique_buyers_15m"].append(None if i < 20 else rnd.randrange(12))
            row["unique_sellers_15m"].append(None if i < 20 else rnd.randrange(12))
        out[code] = row
    return {"labels": labels, "items": out}


def head(history, n):
    return {
        "labels": history["labels"][:n],
        "items": {c: {k: v[:n] for k, v in row.items()} for c, row in history["items"].items()},
    }


class Plain:
    """The same formulas, written the long way: every window is collected from scratch."""

    def __init__(self, history):
        self.ts, self.items, self.memo = history["labels"], history["items"], {}

    def mean(self, name, code, i, width, least=1):
        found, t = [], self.ts[i]
        for j in range(i, -1, -1):
            if self.ts[j] <= t - width:
                break
            v = self.value(name, code, j)
            if v is not None:
                found.append(v)
        return sum(found) / len(found) if len(found) >= least else None

    def total(self, name, code, i, width):
        found, t = 0, self.ts[i]
        for j in range(i, -1, -1):
            if self.ts[j] <= t - width:
                break
            found += self.value(name, code, j) or 0
        return found

    def unusual(self, name, code, i, width, least, cut):
        found, t, now = [], self.ts[i], self.value(name, code, i)
        for j in range(i, -1, -1):
            if self.ts[j] <= t - width:
                break
            v = self.value(name, code, j)
            if v is not None:
                found.append(v)
        if now is None or len(found) < least:
            return None
        m = sum(found) / len(found)
        s = sqrt(sum((v - m) ** 2 for v in found) / len(found))
        return max(-cut, min(cut, (now - m) / s)) if s > 1e-9 else 0

    def value(self, name, code, i):
        key = name, code, i
        if key not in self.memo:
            self.memo[key] = self.count(name, code, i)
        return self.memo[key]

    def count(self, name, code, i):
        row, ts = self.items[code], self.ts
        if name in row:
            return row[name][i]
        kind, *rest = name.split(":")
        if kind == "soft":
            return self.mean(rest[0], code, i, 2250)
        if kind == "days":
            return self.unusual(":".join(rest), code, i, 3 * DAY, 60, 4)
        if kind == "week":
            return self.unusual(":".join(rest), code, i, 7 * DAY, 120, 3)
        volume, share = row["vol_15m_btc"][i], row["taker_buy_pct_15m"][i]
        if kind == "bought":
            return volume * share / 100 if volume and share is not None else 0
        if kind == "sold":
            return volume - self.value("bought", code, i)
        if kind == "net":
            return volume * (2 * share / 100 - 1) if volume and share is not None else 0
        if kind == "price":
            b, a = row["best_bid"][i], row["best_ask"][i]
            return log((a + b) / 2) if a and b else None
        if kind == "usual":
            steps = [900 if not j or ts[j] - ts[j - 1] > HOUR else ts[j] - ts[j - 1] for j in range(i + 1) if ts[j] > ts[i] - 3 * DAY]
            if len(steps) < 24:
                return None
            return self.total("vol_15m_btc", code, i, 3 * DAY) / max(6 * HOUR, sum(steps)) * HOUR
        if kind == "order":
            usual = self.value("usual", code, i)
            return None if usual is None else log((row[rest[0]][i] + 20) / (usual + 20))
        if kind == "best":
            return self.mean("order:" + rest[0], code, i, 2250)
        if kind in ("upto", "downto"):
            wall, side = ("sell_w2", "bought") if kind == "upto" else ("buy_w2", "sold")
            hours = int(rest[0])
            flow = self.total(side, code, i, hours * HOUR) / hours
            return log((self.value("soft:" + wall, code, i) + 50) / (flow + 20))
        if kind == "race":
            return self.value("downto:" + rest[0], code, i) - self.value("upto:" + rest[0], code, i)
        if kind == "slope":
            near, deep = self.value("soft:bp_h1", code, i), self.value("soft:bp_h5", code, i)
            return None if near is None or deep is None else near - deep
        if kind == "people":
            b, s = (self.mean(f"unique_{k}_15m", code, i, int(rest[0]) * HOUR) for k in ("buyers", "sellers"))
            return None if b is None or s is None else log((b + 0.5) / (s + 0.5))
        if kind == "away":
            m, now = self.mean("price", code, i, 7 * DAY, 200), self.value("price", code, i)
            return None if m is None or now is None else 100 * (now - m)
        if kind == "flow":
            whole = self.total("vol_15m_btc", code, i, 3 * HOUR)
            return self.total("net", code, i, 3 * HOUR) / whole if whole > 0 else 0
        if kind == "agree":
            a, b = self.value("days:soft:bp_h1", code, i), self.value("days:flow", code, i)
            return 0 if a is None or b is None or a * b <= 0 else sqrt(a * b) * (1 if a > 0 else -1)
        if kind == "still":
            last = ts[0]
            for j in range(1, i + 1):
                now = self.value("price", code, j)
                k = next((k for k in range(j - 1, -1, -1) if self.value("price", code, k) is not None), None)
                if now is not None and k is not None and (abs(now - self.value("price", code, k)) > 0.0015 or ts[j] - ts[k] > 3 * HOUR):
                    last = ts[j]
            pressure = self.value("soft:bp_h1", code, i)
            return None if pressure is None else (pressure - 50) / 25 * log1p((ts[i] - last) / HOUR)
        raise KeyError(name)


# family: (what, is it already a distance from the usual level of the item, sign)
RECIPE = {
    "raw": {
        "level": [("bp_h1", 0, 1), ("soft:bp_h1", 0, 1)],
        "top": [("soft:bp_top1", 0, 1)],
        "thin": [("week:best:sell_top1_btc", 1, -1), ("week:best:buy_top1_btc", 1, 1)],
        "race": [("race:24", 0, 1), ("race:3", 0, 1)],
        "quiet": [("still", 0, 1)],
    },
    "craft": {
        "level": [("bp_h1", 0, 1), ("soft:bp_h1", 0, 1)],
        "own": [("week:bp_h1", 1, 1), ("days:soft:bp_h1", 0, 1)],
        "slope": [("slope", 0, 1), ("week:slope", 1, 1)],
        "racez": [("days:race:24", 0, 1), ("week:upto:3", 1, -1)],
        "people": [("week:people:24", 1, 1), ("days:people:6", 0, 1)],
        "back": [("week:away", 1, -1)],
        "pflow": [("agree", 0, 1)],
    },
}
RECIPE["cases"] = {k: v for k, v in RECIPE["craft"].items() if k not in ("level", "pflow")}


def plain_score(plain, group, code, i):
    """The score of one update with the shares of its families."""
    ts, shares = plain.ts, {}
    hour = [j for j in range(i + 1) if ts[j] > ts[i] - 3750]
    for family, parts in RECIPE[group].items():
        values = []
        for j in hour:
            day, total = ts[j] // DAY * DAY, 0
            pool_at = [k for k in range(len(ts)) if max(T0 + 3 * DAY, day - 14 * DAY) <= ts[k] < day]
            for name, own, sign in parts:
                key = "pool", group, name, day
                if key not in plain.memo:
                    pool = sorted(v for c in plain.items if c in GROUPS[group] for k in pool_at if (v := plain.value(name, c, k)) is not None)
                    low, high = pool[int(0.01 * len(pool))], pool[int(0.99 * len(pool))]
                    held = [max(low, min(high, v)) for v in pool]
                    m = sum(held) / len(held)
                    plain.memo[key] = 0 if own else m, sqrt(sum((v - m) ** 2 for v in held) / len(held))
                middle, width = plain.memo[key]
                v = plain.value(name, code, j)
                total += 0 if v is None else sign * max(-3, min(3, (v - middle) / width))
            values.append(total / len(parts))
        shares[family] = sum(values) / len(values) / len(RECIPE[group])
    return sum(shares.values()), shares


class Model(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.history = market()
        cls.log = {}
        model.update(cls.log, cls.history)
        cls.journal = cls.log["signal"]

    def test_score_matches_a_plain_count(self):
        plain, labels = Plain(self.history), self.journal["labels"]
        shift = self.history["labels"].index(labels[0])
        for group, code in zip(("raw", "craft", "cases"), ITEMS):
            for back in (1, 40):
                i = len(labels) - back
                score, shares = plain_score(plain, group, code, i + shift)
                self.assertAlmostEqual(self.journal["items"][code]["s"][i], score, delta=0.0002, msg=(code, back))
                if back == 1:
                    for family, value in shares.items():
                        self.assertAlmostEqual(self.journal["why"][code][family], value, delta=0.001)

    def test_one_update_at_a_time_is_the_same(self):
        n, log_data = len(self.history["labels"]), {}
        for k in (n - 70, n - 69, n - 40, n - 3, n):
            self.assertTrue(model.update(log_data, head(self.history, k)))
        self.assertFalse(model.update(log_data, self.history))
        found = log_data["signal"]
        for key in ("labels", "items", "lines", "why", "models"):
            self.assertEqual(found[key], self.journal[key], key)
        # Counted afterwards until the first live reading, and it stays there
        self.assertEqual(found["live_from"], self.history["labels"][n - 71])
        self.assertEqual(self.journal["live_from"], self.history["labels"][-1])

    def test_an_error_leaves_the_log_whole(self):
        n, log_data = len(self.history["labels"]), {}
        model.update(log_data, head(self.history, n - 5))
        before = json.dumps(log_data)
        broken = patch.object(model, "side_after", side_effect=ZeroDivisionError)
        with broken, self.assertLogs(level="ERROR"), redirect_stdout(io.StringIO()) as told:
            self.assertFalse(Storage.update_signals(log_data, self.history))
        self.assertIn("::warning::", told.getvalue())
        self.assertEqual(json.dumps(log_data), before)
        # The next run counts everything that was missed
        self.assertTrue(Storage.update_signals(log_data, self.history))
        self.assertEqual(log_data["signal"]["items"], self.journal["items"])

    def test_arrows_follow_the_lines_and_the_strength(self):
        journal = self.journal
        seen, too_small = set(), 0
        for group, codes in GROUPS.items():
            lines = dict(zip(journal["lines"]["block"], journal["lines"][group]))
            for code in codes:
                row, arrows = journal["items"][code], 0
                self.assertEqual({len(v) for v in row.values()}, {len(journal["labels"])})
                for t, s, now, p in zip(journal["labels"], row["s"], row["t"], row["p"]):
                    line, lit, side = lines[t // 7200], (arrows > 0) - (arrows < 0), 0
                    if s is not None and line:
                        if abs(s) >= line[0]:
                            side = 1 if s > 0 else -1
                        elif lit * s > 0 and abs(s) >= line[1]:
                            side = lit
                    self.assertEqual(p is None, not side)
                    level = 0
                    if side:
                        stays = side == lit
                        strong = p >= (350 if stays and abs(arrows) == 2 else 400)
                        # A small chance keeps the arrow from lighting up, but never puts it out
                        level = 2 if strong else int(stays or p >= 200)
                        too_small += not level
                    self.assertEqual(now, side * level)
                    seen.add(now)
                    arrows = now
        self.assertGreater(len(seen), 3)
        self.assertGreater(too_small, 0)

    def test_lines_look_only_at_scores_before_them(self):
        journal = self.journal
        k = len(journal["lines"]["block"]) - 1
        t = journal["lines"]["block"][k] * 7200
        pool = sorted(
            abs(v) for c in GROUPS["craft"] for at, v in zip(journal["labels"], journal["items"][c]["s"]) if v is not None and at < t
        )
        for value, share in zip(journal["lines"]["craft"][k], (0.12, 0.25, 0.1)):
            self.assertAlmostEqual(sum(v >= value for v in pool) / len(pool), share, delta=0.01)
        # No signal until there is something to compare with
        self.assertIsNone(journal["lines"]["craft"][0])

    def test_half_a_year(self):
        old = json.loads(json.dumps(self.journal))
        with patch.object(config, "HISTORY_RETENTION_DAYS", 2):
            found = model.trimmed(old)
        self.assertGreaterEqual(found["labels"][0], found["labels"][-1] - 2 * DAY)
        n, blocks = len(found["labels"]), len(found["lines"]["block"])
        self.assertTrue(0 < n < len(old["labels"]))
        self.assertTrue(all(len(v) == n for row in found["items"].values() for v in row.values()))
        self.assertTrue(all(len(v) == blocks for v in found["lines"].values()))
        self.assertLessEqual(found["lines"]["block"][0], found["labels"][0] // 7200)


def quotes(prices, spread=0.002, step=600):
    """Prices of one item: a number, None for a lost one, or a pair of Bid and Ask."""
    pairs = [p if isinstance(p, tuple) else (None, None) if p is None else (p, round(p + spread, 3)) for p in prices]
    ts = [T0 + i * step for i in range(len(pairs))]
    return ts, [p[0] for p in pairs], [p[1] for p in pairs]


class RealMove(unittest.TestCase):
    def move(self, prices, i=0, within=12 * HOUR):
        return model.Prices(*quotes(prices)).first_move(i, within)

    def test_both_prices_for_two_updates(self):
        flat = [1.0] * 80
        self.assertEqual(self.move(flat), (0, None))
        self.assertIsNone(self.move(flat[:50]))  # Too early
        # It counts from the update after the first one
        self.assertEqual(self.move([1.0, 1.01] + [1.01] * 80), (0, None))
        self.assertEqual(self.move([1.0, 1.0, 1.01, 1.01] + flat), (1, 2))
        self.assertEqual(self.move([1.0, 1.0, 0.99, 0.99] + flat), (-1, 2))
        # One odd update, one side of the book, or a change of side in between is not a move
        self.assertEqual(self.move([1.0, 1.0, 1.01, 1.0, 1.01, 1.0] + flat), (0, None))
        self.assertEqual(self.move([1.0, 1.0] + [(1.0, 1.02)] * 5 + flat), (0, None))
        self.assertEqual(self.move([1.0, 1.0, 1.01, 0.99, 1.01, 0.99] + flat), (0, None))
        # A lost price in the middle says nothing
        self.assertEqual(self.move([1.0, 1.0, 1.01, None, 1.01] + flat), (1, 2))
        # The first move decides, and it has to come in time
        self.assertEqual(self.move([1.0, 1.0, 0.99, 0.99, 1.02, 1.02] + flat), (-1, 2))
        self.assertEqual(self.move([1.0] * 74 + [1.01] * 9), (0, None))
        self.assertEqual(self.move([1.0] * 73 + [1.01] * 9, 0, 13 * HOUR), (1, 73))

    def test_how_often_an_item_moves(self):
        rnd = Random(3)
        price, prices = 1.0, []
        for _ in range(1200):
            price *= 1 + (rnd.random() < 0.05) * rnd.choice((-0.006, 0.006))
            prices.append(round(price, 4))
        ts, bids, asks = quotes(prices)
        p = model.Prices(ts, bids, asks)
        found = model.liveliness(p, 1000)
        for i in (1000, 1100, 1199):
            done = [
                k for k in range(len(ts) - 1) if ts[i] - 5 * DAY <= ts[k] and ts[k + 1] + 3 * HOUR <= ts[i]
            ]
            moved = sum(bool(p.first_move(k, 3 * HOUR)[0]) for k in done)
            self.assertAlmostEqual(found[i - 1000], (moved + 3) / (len(done) + 20))
        self.assertEqual(model.liveliness(model.Prices(ts[:30], bids[:30], asks[:30]), 29), [0.15])

    def test_strength(self):
        for group in GROUPS:
            base = {"size": 1.0, "side": 1, "alive": 0.2, "order": 0.0, "pressure": 55}
            normal = model.chance(group, **base)
            # More score, a livelier item and more pressure raise the chance, a big order in the way lowers it
            self.assertGreater(model.chance(group, **{**base, "size": 1.6}), normal)
            self.assertGreater(model.chance(group, **{**base, "alive": 0.6}), normal)
            self.assertGreater(model.chance(group, **{**base, "pressure": 80}), normal)
            self.assertLess(model.chance(group, **{**base, "order": 2.0}), normal)
            self.assertEqual(model.chance(group, **{**base, "side": -1, "pressure": 45}), normal)
        self.assertEqual([model.level(p) for p in (0, 199, 200, 399, 400, 999)], [0, 0, 1, 1, 2, 2])
        # A signal that is on stays on, a strong one turns regular only well below its border
        self.assertEqual([model.level(p, 1) for p in (0, 199, 399, 400)], [1, 1, 1, 2])
        self.assertEqual([model.level(p, 2) for p in (350, 349, 0)], [2, 1, 1])


def log_for(arrows, prices, spread=0.002, code="steel", step=600):
    """A log with these arrows and a history with the prices of the days before it."""
    ts, bids, asks = quotes(prices, spread, step)
    n = len(ts) - len(arrows)
    zero = [0] * len(arrows)
    items = {
        c: {"s": [0.5 * a for a in (arrows if c == code else zero)], "t": arrows if c == code else zero,
            "p": [{1: 250, 2: 450}.get(abs(a or 0)) for a in (arrows if c == code else zero)]}
        for c in config.ALL_MARKET_ITEMS
    }
    blocks = sorted({t // 7200 for t in ts[n:]})
    lines = {"block": blocks, **{g: [[0.5, 0.4, 0.6]] * len(blocks) for g in GROUPS}}
    journal = {
        "labels": ts[n:], "items": items, "lines": lines, "live_from": ts[-1], "models": [["s1", ts[n]]],
        "why": {c: {"own": 0.25} for c in items},
    }
    row = {"best_bid": bids, "best_ask": asks}
    return {"signal": journal}, {"labels": ts, "items": {c: row for c in config.ALL_MARKET_ITEMS}}


def built(*args, **kwargs):
    log_data, history = log_for(*args, **kwargs)
    out = feed.build(log_data, history, {"snapshot_ts": history["labels"][-1]})
    signals = [dict(zip(feed.CHART_FIELDS, s)) for s in out["chart"]["items"]["steel"]["signals"]]
    results = [dict(zip(feed.RESULT_FIELDS, s)) for s in out["results"]["items"]["steel"]]
    return out, signals, results


class Feed(unittest.TestCase):
    def test_where_a_signal_begins_and_ends(self):
        ts = [T0 + i * 600 for i in range(80)]

        def found(*runs):
            arrows = [a for a, n in runs for _ in range(n)]
            return feed.episodes(ts, arrows)

        self.assertEqual(found((0, 3), (1, 4), (0, 17), (2, 3), (0, 30)), [[3, 26, 44, 1]])  # A pause under three hours
        self.assertEqual(found((0, 3), (1, 4), (0, 18), (2, 3)), [[3, 6, 24, 1], [25, 27, None, 1]])
        self.assertEqual(found((0, 3), (1, 4), (-2, 5)), [[3, 6, 7, 1], [7, 11, None, -1]])  # A turn
        self.assertEqual(found((0, 3), (2, 1), (0, 10)), [[3, 3, None, 1]])  # Still waiting
        self.assertEqual(found((None, 3), (1, 2), (None, 2), (1, 1)), [[3, 7, None, 1]])

    def test_a_signal_that_worked(self):
        # On for an hour from update 0 of the log, the price goes up at update 4 and stays there
        before, after = [1.0] * 1200, [1.0] * 4 + [1.02] * 80
        out, signals, results = built([2] * 7 + [0] * 77, before + after)
        ts = out["chart"]["labels"]
        (s,), (r,) = signals, results
        self.assertEqual((s["start"], s["lit"], s["end"]), (ts[0], ts[6], ts[24]))
        self.assertEqual((s["side"], s["level"], s["best"], s["price"]), (1, 2, 2, 1.001))
        self.assertEqual((s["result"], s["moved"]), ("with", ts[4]))
        self.assertEqual((s["high"], s["low"], s["last"], s["high_at"]), (2.0, 0, 2.0, ts[4]))
        # Bought at 1.002 and sold at 1.02, own goods sold at 1.02 and not at 1.0
        self.assertEqual((s["own"], s["trip"]), (2.0, 1.8))
        # Two moments before the jump went with the arrow, the later ones did not
        self.assertEqual(s["runs"], [0, 1, 30, 0])
        self.assertEqual((r["with_moments"], r["known_moments"]), (3, 7))
        # The price stood still for a week. The jump is ahead of 7 of its 99 samples
        self.assertEqual((r["usual_with"], r["usual_against"]), (7.1, 0))

    def test_down_arrow_counts_the_other_way(self):
        before, after = [1.0] * 1200, [1.0] * 4 + [0.98] * 60
        _, (s,), _ = built([-1] * 7 + [0] * 57, before + after)
        self.assertEqual((s["side"], s["result"], s["high"], s["last"]), (-1, "with", 2.0, 2.0))
        # Goods bought at 0.982 and not at 1.002. Sold at 1.0 and bought back at 0.982
        self.assertEqual((s["own"], s["trip"]), (2.0, 1.8))
        _, (s,), _ = built([1] * 7 + [0] * 57, before + after)
        self.assertEqual((s["result"], s["high"], s["low"], s["last"]), ("against", 0, -2.0, -2.0))
        self.assertEqual((s["own"], s["trip"]), (-2.0, -2.2))

    def test_open_and_lost(self):
        flat = [1.0] * 1200
        _, (s,), (r,) = built([1] * 7, flat + [1.0] * 7)
        self.assertEqual((s["end"], s["result"], s["own"], s["high"]), (None, "open", None, 0))
        self.assertEqual((s["runs"], r["known_moments"], r["usual_own"]), ([0, 2], 0, None))
        # It has just begun: there is no next update yet
        _, (s,), _ = built([0] * 6 + [1], flat + [1.0] * 7)
        self.assertEqual((s["result"], s["high"], s["last"]), ("open", None, None))
        # Two hours without a price
        _, (s,), _ = built([1] * 7 + [0] * 100, flat + [1.0] * 3 + [None] * 12 + [1.02] * 92)
        self.assertEqual((s["result"], s["own"], s["high"]), ("lost", None, None))
        # A move that came before the hole is known
        _, (s,), _ = built([1] * 7 + [0] * 100, flat + [1.0] * 2 + [1.02] * 10 + [None] * 12 + [1.02] * 83)
        self.assertEqual((s["result"], s["own"]), ("with", None))

    def test_usual_matches_a_plain_count(self):
        rnd = Random(5)
        price, prices = 2.0, []
        for i in range(2600):
            price *= 1 + (rnd.random() < 0.06) * rnd.choice((-0.004, -0.002, 0.002, 0.0045))
            prices.append(None if i % 401 == 3 else round(price, 3))
        arrows = [0] * 1400
        for a in range(20, 1300, 97):
            arrows[a : a + 25] = [rnd.choice((-2, -1, 1, 2))] * 25
        log_data, history = log_for(arrows, prices, 0.008)
        out = feed.build(log_data, history, {"snapshot_ts": 0})
        ts = history["labels"]
        row = history["items"]["steel"]
        item = feed.Item(ts, row)
        self.assertGreater(len(out["results"]["items"]["steel"]), 10)
        starts, due = [], 0
        for i, t in enumerate(ts):
            if t >= due and row["best_bid"][i]:
                starts.append(i)
                due = t + 7200
        for values in out["results"]["items"]["steel"]:
            r = dict(zip(feed.RESULT_FIELDS, values))
            near = [k for k in starts if abs(ts[k] - r["start"]) <= 7 * DAY]
            known = [f for k in near if type(f := item.first(k)[0]) is int]
            self.assertAlmostEqual(r["usual_with"], 100 * known.count(r["side"]) / len(known), delta=0.06)
            self.assertAlmostEqual(r["usual_against"], 100 * known.count(-r["side"]) / len(known), delta=0.06)
            if r["end"] is None:
                self.assertIsNone(r["usual_own"])
                continue
            i, z = ts.index(r["start"]) + 1, ts.index(r["end"]) + 1
            length = ts[z] - ts[i]
            better = paid = n = 0
            for k in near:
                j = k + length // 600
                if j >= len(ts) or row["best_bid"][j] is None:
                    continue
                n += 1
                if r["side"] > 0:
                    better += row["best_bid"][j] > row["best_bid"][k]
                    paid += row["best_bid"][j] > row["best_ask"][k]
                else:
                    better += row["best_ask"][j] < row["best_ask"][k]
                    paid += row["best_ask"][j] < row["best_bid"][k]
            self.assertAlmostEqual(r["usual_own"], 100 * better / n, delta=0.06)
            self.assertAlmostEqual(r["usual_trip"], 100 * paid / n, delta=0.06)

    def test_events_tell_the_whole_story(self):
        # Regular, then strong, a pause, back as regular, strong again, regular, off, closed. Then a turn
        arrows = [0, 1, 1, 2, 2, 0, 0, 1, 1, 2, 2, 1] + [0] * 18 + [2, -1, -1]
        out, _, _ = built(arrows, [1.0] * 1200 + [1.0] * len(arrows))
        ts = out["chart"]["labels"]
        told = [(ts.index(e["ts"]), e["kind"], e["side"] * e["level"], e["from"]) for e in reversed(out["events"])]
        self.assertEqual(told, [
            (1, "new", 1, 0), (3, "stronger", 2, 1), (5, "quiet", 0, 2), (7, "back", 1, 0), (9, "level", 2, 1),
            (11, "level", 1, 2), (12, "quiet", 0, 1), (29, "closed", 0, 2), (30, "new", 2, 0), (31, "new", -1, 0),
            (31, "closed", 0, 2),
        ])
        self.assertEqual([e["turned"] for e in out["events"] if e["kind"] == "closed"], [True, False])
        # A link to an event opens its own signal, also when two of them share one update
        self.assertEqual([ts.index(e["start"]) for e in reversed(out["events"])], [1] * 8 + [30, 31, 30])
        # The star counts signals by their start
        self.assertEqual(out["newest"], {"steel": ts[31]})
        now = out["now"]["steel"]
        self.assertEqual((now["side"], now["level"], now["started"], now["closes"]), (-1, 1, ts[31], None))
        self.assertEqual(now["ended"], [1, 2, ts[31]])
        self.assertEqual({e["kind"] for e in now["news"]}, {"new", "closed"})
        # The score and its reasons in units of the line where the arrow lights up
        self.assertEqual((now["score"], now["stays"], now["why"]), (-1.0, 0.8, {"own": 0.5}))
        self.assertEqual(feed.brief(now), [-1, 1, ts[31], ts[32], 1])
        self.assertIsNone(feed.brief(out["now"]["iron"]))

    def test_a_large_score_with_a_small_chance_is_explained(self):
        log_data, history = log_for([0] * 9, [1.0] * 1209)
        row = log_data["signal"]["items"]["steel"]
        row["s"][-1], row["p"][-1] = 0.7, 199
        now = feed.build(log_data, history, {"snapshot_ts": history["labels"][-1]})["now"]
        # Never rounded up to the 20% that an arrow needs
        self.assertEqual((now["steel"]["side"], now["steel"]["score"], now["steel"]["chance"]), (0, 1.4, 19))
        self.assertIsNone(now["iron"]["chance"])

    def test_a_quiet_signal_waits_for_three_hours(self):
        arrows = [0] * 3 + [2] * 5 + [0] * 4
        out, _, _ = built(arrows, [1.0] * (1200 + len(arrows)))
        now, ts = out["now"]["steel"], out["chart"]["labels"]
        self.assertEqual((now["side"], now["level"], now["best"]), (1, 0, 2))
        self.assertEqual((now["lit"], now["closes"]), (ts[7], ts[7] + 3 * HOUR))
        self.assertEqual(feed.brief(now), [1, 0, ts[3], ts[7], 2])
        self.assertEqual(out["results"]["latest_mid"]["steel"], 1.001)

    def test_old_samples_are_thinned_but_signals_stay_exact(self):
        ts = [T0 + i * 1800 for i in range(40 * 48)]
        kept = feed.picked(ts)
        cut = (ts[-1] - 31 * DAY) // 10800 * 10800
        self.assertEqual([ts[i] for i in kept if ts[i] >= cut], [t for t in ts if t >= cut])
        old = [ts[i] for i in kept if ts[i] < cut]
        self.assertTrue(old and all(t % 10800 == 0 for t in old))
        self.assertEqual(kept, sorted(set(kept)))
        # A gap between two kept samples is marked at the later one
        self.assertEqual(feed.cuts([0, 5, 9], [1, 5, 7, 12]), [1, 2])

    def test_my_market_gets_the_same_line(self):
        arrows = [0] * 3 + [2] * 5 + [0] * 24
        out, signals, _ = built(arrows, [1.0] * (1200 + len(arrows)))
        labels = out["chart"]["labels"]
        watch = {"labels": [labels[0] - 600, *labels[2:6]], "items": {"steel": {}}}
        feed.add_to_watchlist(watch, out["chart"])
        self.assertEqual(watch["items"]["steel"]["t"], [None, 0, 2, 2, 2])
        self.assertEqual(watch["items"]["steel"]["s"], [None, 0, 2, 2, 2])
        self.assertEqual(watch["signal_fields"], feed.CHART_FIELDS[:7])
        self.assertEqual(watch["items"]["steel"]["signals"], [[signals[0][k] for k in feed.CHART_FIELDS[:7]]])

    def test_files_of_the_site(self):
        arrows = [0] * 3 + [2] * 5 + [0] * 24
        log_data, history = log_for(arrows, [1.0] * (1200 + len(arrows)))
        log_data.update(labels=[history["labels"][-1]], spec_history=[])
        written = []
        meta, analytics = {}, {"items": {"steel": {}, "iron": {}}}
        watch = {"labels": log_data["signal"]["labels"], "items": {"steel": {}}}
        spike = {"item": "iron", "ts": history["labels"][-1], "changes": [], "hot_vol": {"vol_spike_x": 4.26}}
        with patch.object(Storage, "_write_json", side_effect=lambda path, data: written.append((os.path.basename(path), data))):
            args = (log_data, history, {"events": [spike, {**spike, "hot_vol": None}]}, analytics, meta, watch)
            now = Storage.write_signals(*args)
            self.assertEqual(
                sorted(name for name, _ in written),
                ["signal_events.json", "signal_results.json", "signals_history.json"],
            )
            self.assertEqual(now["steel"], analytics["items"]["steel"]["signal"])
            self.assertEqual(list(meta["last_signal_ts_by_item"]), ["steel"])
            events = dict(written)["signal_events.json"]["events"]
            self.assertEqual(events[0], {"item": "iron", "ts": history["labels"][-1], "kind": "volume", "times": 4.3})
            self.assertTrue(all(json.dumps(v) for _, v in written))
            # The rest of the build goes on without the signals
            written.clear()
            broken = patch.object(feed, "judge", side_effect=ZeroDivisionError)
            with broken, self.assertLogs(level="ERROR"), redirect_stdout(io.StringIO()):
                self.assertEqual(Storage.write_signals(*args), {})
            self.assertEqual(written, [])
            log_data["labels"][-1] += 600  # The signals are behind the prices
            with self.assertLogs(level="WARNING"), redirect_stdout(io.StringIO()) as told:
                self.assertEqual(Storage.write_signals(*args), {})
            self.assertIn("::warning::", told.getvalue())
            self.assertEqual(written, [])


class SameRules(unittest.TestCase):
    def test_trade_at_the_close(self):
        """The site has one rule for a trade, the numbers next to it must not disagree with their sign."""
        rnd = Random(11)
        price, prices = 2.0, []
        for _ in range(1500):
            price *= 1 + (rnd.random() < 0.1) * rnd.choice((-0.004, 0.004))
            prices.append(round(price, 3))
        arrows = ([0] * 9 + [1] * 5 + [0] * 21 + [-2] * 5) * 7
        log_data, history = log_for(arrows, prices[: 1200 + len(arrows)], 0.004)
        out = feed.build(log_data, history, {"snapshot_ts": 0})
        ts, row = history["labels"], history["items"]["steel"]
        item = feed.Item(ts, row)
        closed = 0
        for s in out["chart"]["items"]["steel"]["signals"]:
            s = dict(zip(feed.CHART_FIELDS, s))
            if s["own"] is None:
                continue
            i, z = ts.index(s["start"]) + 1, ts.index(s["end"]) + 1
            own, trip = signal_verdicts.outcome(item.quotes, i, z, s["side"])
            self.assertEqual((s["own"] > 0, s["trip"] > 0), (bool(own), bool(trip)))
            closed += 1
        self.assertGreater(closed, 8)


if __name__ == "__main__":
    unittest.main()
