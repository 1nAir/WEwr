"""Did a signal give a chance to profit? The rule behind the signal card and Results.

A signal repeats its forecast with every update while it is on. So it is judged from its start
until one horizon after it faded, and a move against it before that is not a failure yet.
Every price has to hold for two updates in a row, a single odd snapshot does not count.

- worked:  moved with the signal by the limit, and a trade at market prices covered the spread
- right:   moved with the signal by the limit, but the spread took it all
- against: never moved with the signal by the limit, but moved against it by the limit
- flat:    neither
"""

from bisect import bisect_left, bisect_right

LIMITS = (1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20)  # Tenths of a percent
DEFAULT = 4
RESULTS = ("worked", "right", "against", "flat")
GAP = 1800
NEVER = float("inf")
# How much longer than the horizon the window can be. The usual level is counted for each step.
EXTRA = (0, 7200, 21600, 43200, 86400)
STEP = 7200  # The usual level looks at a window from every second hour
ENOUGH = 20


class Quotes:
    """Prices of one item in ticks, and the same prices held for two updates in a row."""

    def __init__(self, ts, bids, asks, mids, breaks):
        self.ts = ts
        self.mids = mids  # Bid plus Ask, None when the pair is unusable
        # A lost snapshot is skipped, a longer hole ends every window that reaches it
        faults, known = set(breaks), None
        for i, m in enumerate(mids):
            if m:
                known = ts[i]
            elif known is None or ts[i] - known > GAP:
                faults.add(i)
        self.faults = sorted(faults) + [len(ts)]
        # Bid can be slightly above Ask, then the worse price of the two is taken.
        # Without a price the pair of snapshots can not be the best nor the worst.
        self.sell = [
            round(min(b, a) * 1000) if m else 0 for b, a, m in zip(bids, asks, mids)
        ]
        self.buy = [
            round(max(b, a) * 1000) if m else NEVER for b, a, m in zip(bids, asks, mids)
        ]
        self.high = list(map(min, [m or 0 for m in mids], [m or 0 for m in mids[1:]]))
        self.low = list(
            map(max, [m or NEVER for m in mids], [m or NEVER for m in mids[1:]])
        )
        self.bid = list(map(min, self.sell, self.sell[1:]))
        self.ask = list(map(max, self.buy, self.buy[1:]))


def window_end(ts, i, deadline, fault):
    """Index of the last sample of a complete window, or None."""
    last = bisect_right(ts, deadline, i) - 1
    if deadline > ts[-1] or fault <= last or deadline - ts[last] > GAP:
        return None
    return last


def levels(gain, start):
    """How many of LIMITS a move reached."""
    return bisect_right(LIMITS, gain * 1000 / start + 1e-9) if gain > 0 else 0


def classify(level, ahead, back, covered):
    if ahead > level:
        return 0 if covered else 1
    return 2 if back > level else 3


def usual(q, starts, horizon):
    """The same check at any time, signal or not.

    Returns [start][extra] -> (windows, {direction: [level][result]}).
    """
    out = [
        [[0, {d: [[0, 0, 0] for _ in LIMITS] for d in (1, -1)}] for _ in EXTRA]
        for _ in starts
    ]
    ts, mids, due = q.ts, q.mids, 0
    for i in range(bisect_left(ts, min(starts)), len(ts)):
        if ts[i] < due or not mids[i]:
            continue
        due = ts[i] + STEP
        m, fault = mids[i], q.faults[bisect_right(q.faults, i)]
        high = low = m
        bid, ask, at = 0, NEVER, i + 1
        for k, extra in enumerate(EXTRA):
            last = window_end(ts, i, ts[i] + horizon + extra, fault)
            if last is None:
                break
            if last > at:
                high = max(high, max(q.high[at:last]))
                low = min(low, min(q.low[at:last]))
                bid = max(bid, max(q.bid[at:last]))
                ask = min(ask, min(q.ask[at:last]))
                at = last
            up, down = levels(high - m, m), levels(m - low, m)
            covered = {1: bid > q.buy[i], -1: ask < q.sell[i]}
            for start, cells in zip(starts, out):
                if ts[i] < start:
                    continue
                cells[k][0] += 1
                for d, rows in cells[k][1].items():
                    ahead, back = (up, down) if d > 0 else (down, up)
                    for level in range(max(up, down)):
                        result = classify(level, ahead, back, covered[d])
                        if result < 3:
                            rows[level][result] += 1
    return out


def fade_of(q, tiers, i, fault):
    """Index of the sample where the signal went out or turned, or None. False when the level was lost."""
    known = q.ts[i]
    for j in range(i + 1, min(fault, len(q.ts))):
        if type(tiers[j]) is not int:
            if q.ts[j] - known > GAP:
                return False
            continue
        known = q.ts[j]
        if tiers[j] * tiers[i] <= 0:
            return j
    return None if fault >= len(q.ts) else False


def judge(q, tiers, i, horizon):
    """Returns (state, window length, levels ahead, levels back, spread covered, record).

    State is 0 for a closed window, 1 for an open one, 2 when prices are missing.
    Record: [result, best %, its time, worst % before it, best % after the spread,
             worst %, last %, faded at, judged until]. A plus means with the signal.
    """
    ts, m = q.ts, q.mids[i]
    d = 1 if tiers[i] > 0 else -1
    fault = q.faults[bisect_right(q.faults, i)]
    fade = fade_of(q, tiers, i, fault) if m else False
    faded_at = ts[fade] if fade else None
    until = faded_at + horizon if fade else None
    state = int(fade is None or bool(fade) and until > ts[-1])
    if fade is False:
        last = None
    elif state:
        last = len(ts) - 1 if fault == len(ts) else None
    else:
        last = window_end(ts, i, until, fault)
    if last is None:
        return 2, 0, 0, 0, False, ["missing"] + [None] * 6 + [faded_at, until]
    while not q.mids[last]:
        last -= 1

    best = worst = before = 0
    best_at, trade = None, None
    first = q.buy[i] if d > 0 else q.sell[i]
    for j in range(i + 1, last):
        ahead = q.high[j] - m if d > 0 else m - q.low[j]
        back = m - q.low[j] if d > 0 else q.high[j] - m
        net = q.bid[j] - first if d > 0 else first - q.ask[j]
        worst = max(worst, back)
        if ahead > best:
            best, best_at, before = ahead, j, worst
        if q.bid[j] if d > 0 else q.ask[j] < NEVER:
            trade = net if trade is None else max(trade, net)
    covered = trade is not None and trade > 0
    ahead, back = levels(best, m), levels(worst, m)
    result = RESULTS[classify(DEFAULT, ahead, back, covered)]
    if state and result != "worked":
        result = "open"

    def pct(ticks, base=m):
        return round(100 * ticks / base, 4)

    record = [
        result,
        pct(best),
        ts[best_at] if best_at else None,
        pct(-before),
        pct(trade, first) if trade is not None else None,
        pct(-worst),
        # A jump in the very last snapshot must not look larger than the best or worst price
        pct(max(-worst, min(best, (q.mids[last] - m) * d))),
        faded_at,
        until,
    ]
    return state, (until or ts[-1]) - ts[i], ahead, back, covered, record


def nearest_extra(length, horizon):
    extra = length - horizon
    return min(range(len(EXTRA)), key=lambda k: abs(EXTRA[k] - extra))


def empty_cell():
    return {"c": [0, 0, 0]}


def add(cell, judged, horizon, direction, common):
    """Counts one signal, and next to it how often the same happens at any time."""
    state, length, ahead, back, covered, _ = judged
    cell["c"][state] += 1
    if state:
        return
    rows = cell.setdefault("t", [[0, 0, 0] for _ in LIMITS])
    for level in range(max(ahead, back)):
        result = classify(level, ahead, back, covered)
        if result < 3:
            rows[level][result] += 1
    if cell.get("u", 1) is None:
        return
    count, by_side = common[nearest_extra(length, horizon)]
    if count < ENOUGH:
        cell["u"] = None
        return
    usual_rows = cell.setdefault("u", [[0, 0, 0] for _ in LIMITS])
    for row, source in zip(usual_rows, by_side[direction]):
        for k in range(3):
            row[k] += source[k] / count


def finish(cell):
    """Rounds the sums once. Rounding after every signal would add up on a long history."""
    if cell and cell.get("u"):
        cell["u"] = [[round(x, 4) for x in row] for row in cell["u"]]
