"""One signal for every item: which way the price is likely to go first, and how soon.

The score is an average of a few families of factors. A factor only looks back, is measured on the scale
of its own group (raw materials, craft, cases) and is cut at three usual deviations, so nothing decides alone.
The arrow lights up when the score is among the largest 12% of its group over the last 14 days and the chance
of a real move to that side within six hours is at least 20%. It stays on while the score is among the largest
25%. A signal with a chance of 40% is strong. The weights of the chance were fitted once on 5-25 December 2026.

A real move: the best Bid and the best Ask both shifted by half a percent to one side, for two updates in a row.

Every reading stays in forecast_log.json.gz under "signal" the way it was first counted. New ones are added to
it, the old ones are never counted again, so a later change of the formula does not rewrite the past.
"""

from bisect import bisect_left, bisect_right
from itertools import accumulate, pairwise
from math import exp, isfinite, isnan, log, log1p, nan, sqrt

from src import config
from src.signal_paths import GROUPS

HOUR, DAY = 3600, 86400
MODEL = "s1"
MOVE = 0.5  # Percent
CLOSED_AFTER = DAY  # A signal is over after so much silence, whatever the score says

FAMILIES = {
    "raw": ("level", "top", "thin", "race", "quiet"),
    "craft": ("level", "own", "slope", "racez", "people", "back", "pflow"),
    "cases": ("own", "slope", "racez", "people", "back"),
}
SMOOTH = 2250  # The order book is an average of 3-4 updates
SCORE = 3750  # The score is an average of the last hour
SCALE_DAYS = 14
CUT = 3
QUIET_MOVE = 0.0015  # A smaller change of the middle price does not end its silence
HOLE = 3 * HOUR  # After so long without data the silence is counted anew
# How much history one new reading needs: the scale of the day before, and the 7-day averages of 7-day averages
REACH = 31 * DAY
WARM = 3  # Days of history before its values join the scale
FIRST = 5  # Days of history before the first score

BLOCK = 7200  # The lines of a group are drawn every two hours
SHARES = (0.12, 0.25, 0.10)  # Of the largest scores: lights up, stays on, unit of the strength
LINES_AFTER = 18 * HOUR  # From the first score

# Chance of a real move within six hours: constant, score, how often the item moves, best order in the way, pressure
WEIGHTS = {
    "raw": (-2.380, 1.016, 0.524, -0.495, 1.466),
    "craft": (-2.249, 1.150, 0.609, -0.046, 0.289),
    "cases": (-3.423, 1.498, 0.071, -0.263, 0.480),
}
ENOUGH, STRONG = 200, 400  # Per mille. The arrow does not light up with a smaller chance, two arrows from the second
HELD = 50  # A strong signal turns regular only when its chance is this much below, so the arrows do not flicker
ALIVE_DAYS, ALIVE_WITHIN = 5, 3 * HOUR
FIELDS = (
    "best_bid", "best_ask", "bp_h1", "bp_h5", "bp_top1", "buy_w2", "sell_w2", "buy_top1_btc", "sell_top1_btc",
    "vol_15m_btc", "taker_buy_pct_15m", "unique_buyers_15m", "unique_sellers_15m",
)


def level(per_mille, before=0):
    """Number of arrows: 1 regular, 2 strong, 0 for a chance too small to begin with. before is their number one reading ago."""
    if per_mille >= STRONG - (HELD if before == 2 else 0):
        return 2
    return 1 if before or per_mille >= ENOUGH else 0


class Windows:
    """Sums over the time before every sample, (t - width, t]. Missing values (nan) are skipped."""

    def __init__(self, ts):
        self.ts = ts
        self._first = {}

    def first(self, width):
        if width not in self._first:
            found, a = [], 0
            for t in self.ts:
                while self.ts[a] <= t - width:
                    a += 1
                found.append(a)
            self._first[width] = found
        return self._first[width]

    @staticmethod
    def _totals(values):
        lost = list(map(isnan, values))
        if not any(lost):
            return [0.0, *accumulate(values)], range(len(values) + 1)
        return (
            [0.0, *accumulate(0.0 if no else v for v, no in zip(values, lost))],
            [0, *accumulate(not no for no in lost)],
        )

    def total(self, values, width, least=1):
        s, n = self._totals(values)
        return [
            s[i] - s[a] if n[i] - n[a] >= least else nan
            for i, a in enumerate(self.first(width), 1)
        ]

    def mean(self, values, width, least=1):
        s, n = self._totals(values)
        return [
            (s[i] - s[a]) / (n[i] - n[a]) if n[i] - n[a] >= least else nan
            for i, a in enumerate(self.first(width), 1)
        ]

    def unusual(self, values, width, least, cut):
        """How far a value is from its own average of that time, in its own deviations."""
        base = next((v for v in values if not isnan(v)), 0.0)
        moved = [v - base for v in values]
        s, n = self._totals(moved)
        q, _ = self._totals([v * v for v in moved])
        out = []
        for i, a in enumerate(self.first(width), 1):
            k, v = n[i] - n[a], moved[i - 1]
            if k < least or isnan(v):
                out.append(nan)
                continue
            m = (s[i] - s[a]) / k
            spread = sqrt(max(0.0, (q[i] - q[a]) / k - m * m))
            out.append(max(-cut, min(cut, (v - m) / spread)) if spread > 1e-5 else 0.0)
        return out


def numbers(values):
    return [nan if v is None else float(v) for v in values]


def middle(bids, asks):
    """Logarithm of the price between Bid and Ask."""
    return [
        log((b + a) / 2) if b and a and b > 0 and a > 0 else nan
        for b, a in zip(bids, asks)
    ]


def usual_hour(win, volume):
    """Trade of a usual hour over the last three days. Records are 10 to 60 minutes long, so it is counted by the clock."""
    ts = win.ts
    steps = [900, *(b - a if b - a <= HOUR else 900 for a, b in pairwise(ts))]
    return [
        s / max(6 * HOUR, t) * HOUR
        for s, t in zip(win.total(volume, 3 * DAY, 24), win.total(steps, 3 * DAY))
    ]


def silence(ts, prices):
    """Hours since the middle price last moved, on a log scale."""
    out, since, before, known = [], ts[0], ts[0], nan
    for t, v in zip(ts, prices):
        if not isnan(v):
            if abs(v - known) > QUIET_MOVE or t - before > HOLE:
                since = t
            known, before = v, t
        out.append(log1p((t - since) / HOUR))
    return out


def factors(group, x, win):
    """{family: [(values, own, sign)]} of one item, and the best orders in hours of usual trade for the strength.

    own: the value is already a distance from what is usual for this item, so its group has no say in the middle.
    """

    def soft(values):
        return win.mean(values, SMOOTH)

    def days(values):
        return win.unusual(values, 3 * DAY, 60, 4)

    def week(values):
        return win.unusual(values, 7 * DAY, 120, CUT)

    volume, share = x["vol_15m_btc"], x["taker_buy_pct_15m"]
    known = [v > 0 and not isnan(s) for v, s in zip(volume, share)]
    bought = [s / 100 * v if ok else 0.0 for v, s, ok in zip(volume, share, known)]
    sold = [v - b for v, b in zip(volume, bought)]
    usual = usual_hour(win, volume)

    def lasts(wall, trades, hours):
        """How long the wall would stand against such trades."""
        flow = win.total(trades, hours * HOUR)
        return [log((w + 50) / (f / hours + 20)) for w, f in zip(wall, flow)]

    def best(order):
        return soft([log((v + 20) / (u + 20)) for v, u in zip(order, usual)])

    pressure = soft(x["bp_h1"])
    asks = best(x["sell_top1_btc"])
    bids = best(x["buy_top1_btc"])
    walls = soft(x["buy_w2"]), soft(x["sell_w2"])

    def race(hours):
        """Above zero the trades would clear the asks sooner than the bids."""
        return [
            a - b
            for a, b in zip(lasts(walls[0], sold, hours), lasts(walls[1], bought, hours))
        ]

    out = {}
    if group == "raw":
        still = silence(win.ts, middle(x["best_bid"], x["best_ask"]))
        out["top"] = [(soft(x["bp_top1"]), False, 1)]
        out["thin"] = [(week(asks), True, -1), (week(bids), True, 1)]
        out["race"] = [(race(24), False, 1), (race(3), False, 1)]
        out["quiet"] = [([(p - 50) / 25 * q for p, q in zip(pressure, still)], False, 1)]
    else:
        slope = [a - b for a, b in zip(pressure, soft(x["bp_h5"]))]

        def people(hours):
            buyers = win.mean(x["unique_buyers_15m"], hours * HOUR)
            sellers = win.mean(x["unique_sellers_15m"], hours * HOUR)
            return [log((a + 0.5) / (b + 0.5)) for a, b in zip(buyers, sellers)]

        price = middle(x["best_bid"], x["best_ask"])
        away = [100 * (v - m) for v, m in zip(price, win.mean(price, 7 * DAY, 200))]
        unusual = days(pressure)
        out["own"] = [(week(x["bp_h1"]), True, 1), (unusual, False, 1)]
        out["slope"] = [(slope, False, 1), (week(slope), True, 1)]
        out["racez"] = [(days(race(24)), False, 1), (week(lasts(walls[1], bought, 3)), True, -1)]
        out["people"] = [(week(people(24)), True, 1), (days(people(6)), False, 1)]
        out["back"] = [(week(away), True, -1)]
    if group != "cases":
        out["level"] = [(x["bp_h1"], False, 1), (pressure, False, 1)]
    if group == "craft":
        net = [(2 * s / 100 - 1) * v if ok else 0.0 for v, s, ok in zip(volume, share, known)]
        flow = days(
            [
                a / b if b > 0 else 0.0
                for a, b in zip(win.total(net, 3 * HOUR), win.total(volume, 3 * HOUR))
            ]
        )
        # Orders and trades count only when they agree
        out["pflow"] = [
            (
                [(sqrt(a * b) if a > 0 else -sqrt(a * b)) if a * b > 0 else 0.0 for a, b in zip(unusual, flow)],
                False,
                1,
            )
        ]
    return out, bids, asks


def scale(pool, own):
    """Middle and width of a group. The rarest 1% on each side does not stretch it."""
    pool.sort()
    n = len(pool)
    a, b = n // 100, int(0.99 * n)
    held = [pool[a]] * a + pool[a : b + 1] + [pool[b]] * (n - b - 1)
    m = sum(held) / n
    width = sqrt(max(0.0, sum(v * v for v in held) / n - m * m)) or 1.0
    return 0.0 if own else m, width


def measure(history, since):
    """Scores from that moment on, with the shares of the families and the inputs of the strength.

    Returns (labels, {item: (scores, {family: shares}, bids, asks, pressure)}).
    """
    labels = history["labels"]
    cut = bisect_left(labels, since - REACH)
    ts = labels[cut:]
    win = Windows(ts)
    # The average of the last hour reaches a little further back
    begin, start = bisect_left(ts, since - SCORE), bisect_left(ts, since)
    oldest = (labels[0] // DAY + WARM) * DAY
    edges = [begin]
    while edges[-1] < len(ts):
        edges.append(bisect_left(ts, (ts[edges[-1]] // DAY + 1) * DAY))
    late = Windows(ts[begin:])
    found = {}
    for group, codes in GROUPS.items():
        rows = {}
        for code in codes:
            row = history["items"].get(code) or {}
            if all(len(row.get(k) or []) == len(labels) for k in FIELDS):
                x = {k: numbers(row[k][cut:]) for k in FIELDS}
                rows[code] = (x["bp_h1"], *factors(group, x, win))
        if not rows:
            continue
        shares = {code: {} for code in rows}
        for name in FAMILIES[group]:
            sums = {code: [0.0] * (len(ts) - begin) for code in rows}
            size = len(next(iter(rows.values()))[1][name])
            for k in range(size):
                for a, b in pairwise(edges):
                    day = ts[a] // DAY * DAY
                    low, high = bisect_left(ts, max(oldest, day - SCALE_DAYS * DAY)), bisect_left(ts, day)
                    pool = [v for row in rows.values() for v in row[1][name][k][0][low:high] if not isnan(v)]
                    own, sign = next(iter(rows.values()))[1][name][k][1:]
                    known = len(pool) >= 100
                    mid, width = scale(pool, own) if known else (0.0, 1.0)
                    for code, row in rows.items():
                        values, out = row[1][name][k][0], sums[code]
                        for i in range(a, b):
                            v = values[i]
                            if not known:
                                out[i - begin] = nan
                            elif not isnan(v):
                                out[i - begin] += sign * max(-CUT, min(CUT, (v - mid) / width))
            for code, values in sums.items():
                shares[code][name] = late.mean(
                    [v / size / len(FAMILIES[group]) for v in values], SCORE
                )[start - begin :]
        for code, (pressure, _, bids, asks) in rows.items():
            found[code] = (
                [sum(v) for v in zip(*shares[code].values())],
                shares[code],
                bids[start:],
                asks[start:],
                pressure[start:],
            )
    return ts[start:], found


class Prices:
    """Best prices of one item, to tell a real move from a jump of one order."""

    def __init__(self, ts, bids, asks):
        self.ts = ts
        # Bid and Ask come from separate requests and can cross for a moment
        pairs = [
            (min(b, a), max(b, a)) if b and a and b > 0 and a > 0 else None
            for b, a in zip(bids, asks)
        ]
        self.bid = [100 * log(p[0]) if p else nan for p in pairs]
        self.ask = [100 * log(p[1]) if p else nan for p in pairs]

    def first_move(self, i, within):
        """The first real move after the update that follows sample i.

        Returns (side, index where it began). Side 0: there was none in that time. None: too early to tell.
        """
        ts, e = self.ts, i + 1
        if e >= len(ts):
            return None
        bid, ask, end = self.bid, self.ask, ts[e] + within
        b, a = bid[e], ask[e]
        up, down = MOVE - 1e-9, -MOVE + 1e-9
        before = at = 0
        for j in range(e + 1, len(ts)):
            if ts[j] > end:
                return 0, None
            p, q = bid[j] - b, ask[j] - a
            if p >= up and q >= up:
                side = 1
            elif p <= down and q <= down:
                side = -1
            elif not isnan(p):
                side = 0
            else:
                continue  # A lost price says nothing
            if side and side == before:
                return side, at
            before, at = side, j
        return (0, None) if ts[-1] >= end else None


def liveliness(prices, start):
    """Share of the moments of the last days that were followed by a real move within three hours.

    Only moments whose three hours are over count, otherwise the quick moves would come first.
    """
    ts = prices.ts
    first = bisect_left(ts, ts[start] - (ALIVE_DAYS + 1) * DAY) if start < len(ts) else len(ts)
    ends, moved = [], [0]
    for i in range(first, len(ts) - 1):
        found = prices.first_move(i, ALIVE_WITHIN)
        if found is None:
            break
        ends.append(ts[i + 1] + ALIVE_WITHIN)
        moved.append(moved[-1] + bool(found[0]))
    out = []
    for t in ts[start:]:
        b = bisect_right(ends, t)
        a = min(b, bisect_left(ts, t - ALIVE_DAYS * DAY, first) - first)
        out.append((moved[b] - moved[a] + 3) / (b - a + 20) if b - a > 40 else 0.15)
    return out


def cut(value, low, high):
    return 0.0 if isnan(value) else max(low, min(high, value))


def chance(group, size, side, alive, order, pressure):
    """Per mille. order is the best order in the way, pressure is the share of bids now."""
    c, k_score, k_alive, k_order, k_pressure = WEIGHTS[group]
    x = (
        c
        + k_score * cut(size, 0, 2.5)
        + k_alive * cut(log(alive) + 2, -2, 2)
        + k_order * cut(order, -4, 4)
        + k_pressure * cut(side * (pressure - 50) / 25, -2, 2)
    )
    return round(1000 / (1 + exp(-x)))


def draw_lines(labels, scores, block):
    """[lights up, stays on, unit of the strength] of one group for two hours, from its scores before them."""
    t = block * BLOCK
    if t < labels[0] // DAY * DAY + LINES_AFTER:
        return None
    a, b = bisect_left(labels, t - SCALE_DAYS * DAY), bisect_left(labels, t)
    pool = sorted(abs(v) for row in scores for v in row[a:b] if v is not None)
    if len(pool) < 100:
        return None
    return [pool[int((1 - share) * (len(pool) - 1) + 1e-9)] for share in SHARES]


def side_after(side, score, lines):
    """Side of the arrow after one more reading, 0 when it is off."""
    if not score or not lines:
        return 0
    now = 1 if score > 0 else -1
    if abs(score) >= lines[0] or (side == now and abs(score) >= lines[1]):
        return now
    return 0


def update(log_data, history):
    """Adds the readings that are not in the log yet. Returns True when the log has changed.

    The log gets its new state in one step at the end, so an error on the way leaves the old one whole.
    """
    labels = (history or {}).get("labels") or []
    old = log_data.get("signal") or {}
    done = old.get("labels") or []
    if not labels:
        return False
    since = done[-1] + 1 if done else (labels[0] // DAY + FIRST) * DAY
    if labels[-1] < since:
        return False
    ts, found = measure(history, since)
    was, first, all_labels = len(done), len(labels) - len(ts), done + ts
    drawn = old.get("lines") or {"block": []}
    blocks = sorted({*drawn["block"], *(t // BLOCK for t in ts)})
    lines, items = {"block": blocks}, {}
    for group, codes in GROUPS.items():
        rows = {}
        for code in codes:
            # s: score, t: arrows from -2 to 2, p: chance, also when it was too small for an arrow
            saved = (old.get("items") or {}).get(code) or {k: [None] * was for k in "stp"}
            fresh = found[code][0] if code in found else [nan] * len(ts)
            rows[code] = {
                "s": saved["s"] + [round(v, 4) if isfinite(v) else None for v in fresh],
                "t": list(saved["t"]),
                "p": list(saved["p"]),
            }
        known = dict(zip(drawn["block"], drawn.get(group) or []))
        scores = [row["s"] for row in rows.values()]
        for block in blocks:
            if block not in known:
                known[block] = draw_lines(all_labels, scores, block)
        lines[group] = [known[block] for block in blocks]
        for code, row in rows.items():
            arrows, alive = (row["t"][-1] if was else 0) or 0, None
            for i, t in enumerate(ts):
                score, line = row["s"][was + i], known[t // BLOCK]
                before = (arrows > 0) - (arrows < 0)
                side = side_after(before, score, line)
                if not side:
                    arrows = 0
                    row["t"].append(0)
                    row["p"].append(None)
                    continue
                if alive is None:
                    prices = history["items"][code]
                    alive = liveliness(Prices(labels, prices["best_bid"], prices["best_ask"]), first)
                _, _, bids, asks, pressure = found[code]
                order = (asks if side > 0 else bids)[i]
                per_mille = chance(group, abs(score) / (line[2] or 1), side, alive[i], order, pressure[i])
                arrows = side * level(per_mille, abs(arrows) if side == before else 0)
                row["t"].append(arrows)
                row["p"].append(per_mille)
        items.update(rows)
    models = old.get("models") or []
    if not models or models[-1][0] != MODEL:
        models = [*models, [MODEL, ts[0]]]
    log_data["signal"] = trimmed(
        {
            "models": models,
            # Everything before the first live reading was counted afterwards
            "live_from": old.get("live_from") or ts[-1],
            # The rule that closes a signal in signal_feed is newer: before this moment it was applied afterwards
            "closing_from": old.get("closing_from") or ts[-1],
            "labels": all_labels,
            "items": items,
            "lines": lines,
            # What the last score is made of
            "why": {
                code: {name: round(v[-1], 3) if isfinite(v[-1]) else 0 for name, v in shares.items()}
                for code, (_, shares, *_) in found.items()
            },
        }
    )
    return True


def trimmed(journal):
    """The same half a year as the other histories."""
    oldest = journal["labels"][-1] - config.HISTORY_RETENTION_DAYS * DAY
    k, b = bisect_left(journal["labels"], oldest), bisect_left(journal["lines"]["block"], oldest // BLOCK)
    return {
        **journal,
        "labels": journal["labels"][k:],
        "items": {code: {name: v[k:] for name, v in row.items()} for code, row in journal["items"].items()},
        "lines": {name: v[b:] for name, v in journal["lines"].items()},
    }
