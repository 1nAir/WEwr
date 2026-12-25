"""Did a signal give a chance to profit? The rule behind the signal card and Results.

A signal repeats its forecast with every update while it is on. So it is judged from its start
until one horizon after it faded, and a move against it before that is not a failure yet.
Every price has to hold for two updates in a row, a single odd snapshot does not count.

- worked:  moved with the signal by the limit, and a trade at market prices made as much after the spread
- right:   moved with the signal by the limit, but the spread left less than that
- against: never moved with the signal by the limit, but moved against it by the limit
- flat:    neither
"""

from bisect import bisect_left, bisect_right
from collections import deque

LIMITS = (1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20)  # Tenths of a percent
DEFAULT = 4
RESULTS = ("worked", "right", "against", "flat")
GAP = 1800
NEVER = float("inf")
# How much longer than the horizon the window can be. The usual level is counted for each step.
EXTRA = (0, 7200, 21600, 43200, 86400)
STEP = 7200  # The usual level looks at a window from every second hour
ENOUGH = 20
# How long a signal can be on, for the usual level of a trade made when it fades
SPANS = (600, 1200, 2400, 3600, 7200, 14400, 28800, 57600, 86400, 172800)
ROOMS = 3
ENOUGH_ROOM = 10  # Windows with the same room, 20 hours of them
ENOUGH_MOMENTS = 6  # An hour of updates, below that the share of moments says nothing new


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


def classify(level, ahead, back, net):
    if ahead > level:
        return 0 if net > level else 1
    return 2 if back > level else 3


def usual(q, starts, horizon, room_at=None):
    """The same check at any time, signal or not.

    Returns [start][extra] -> (windows, {direction: [level][result]}, by room), where by room is
    [room] -> [windows, {direction: [level] worked}] for the windows that start with this room.
    room_at(i) is the room at a sample, or None.
    """
    out = [
        [
            [
                0,
                {d: [[0, 0, 0] for _ in LIMITS] for d in (1, -1)},
                [[0, {d: [0] * len(LIMITS) for d in (1, -1)}] for _ in range(ROOMS)],
            ]
            for _ in EXTRA
        ]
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
        room = room_at(i) if room_at else None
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
            net = {
                1: levels(bid - q.buy[i], q.buy[i]),
                -1: levels(q.sell[i] - ask, q.sell[i]),
            }
            for start, cells in zip(starts, out):
                if ts[i] < start:
                    continue
                cells[k][0] += 1
                box = None if room is None else cells[k][2][room]
                if box:
                    box[0] += 1
                for d, rows in cells[k][1].items():
                    ahead, back = (up, down) if d > 0 else (down, up)
                    for level in range(max(up, down)):
                        result = classify(level, ahead, back, net[d])
                        if result < 3:
                            rows[level][result] += 1
                        if box and not result:
                            box[1][d][level] += 1
    return out


def moments(q, horizon):
    """What a trade started at each sample could make within one horizon, signal or not.

    The same check as in usual(): {direction: how many of LIMITS it passed}, or None until the whole
    window is over and without gaps.
    """
    ts, out = q.ts, [None] * len(q.ts)
    # The best values of a window that only moves forward
    tracks = [
        (values, sign, deque())
        for values, sign in ((q.high, 1), (q.low, -1), (q.bid, 1), (q.ask, -1))
    ]
    filled = 0
    for i, m in enumerate(q.mids):
        if not m:
            continue
        last = window_end(
            ts, i, ts[i] + horizon, q.faults[bisect_right(q.faults, i)]
        )
        if last is None or last <= i + 1:
            continue
        filled = max(filled, i + 1)
        for values, sign, line in tracks:
            for j in range(filled, last):
                while line and sign * values[line[-1]] <= sign * values[j]:
                    line.pop()
                line.append(j)
            while line[0] <= i:
                line.popleft()
        filled = max(filled, last)
        high, low, bid, ask = (values[line[0]] for values, _, line in tracks)
        out[i] = {
            1: min(levels(high - m, m), levels(bid - q.buy[i], q.buy[i])),
            -1: min(levels(m - low, m), levels(q.sell[i] - ask, q.sell[i])),
        }
    return out


def while_on(q, tiers, i, values):
    """A trade started at any update while the signal that began at i was on. values are moments().

    Returns (known moments, how many of them passed each limit, runs), where runs are pairs
    [minutes from the start, state] in one flat list: 1 paid by the default limit, 0 did not, 2 not known.
    None when the prices or the level were lost.
    """
    fade = fade_of(q, tiers, i, q.faults[bisect_right(q.faults, i)]) if q.mids[i] else False
    if fade is False:
        return None
    d = 1 if tiers[i] > 0 else -1
    known, paid, runs = 0, [0] * len(LIMITS), []
    for j in range(i, len(q.ts) if fade is None else fade):
        if not q.mids[j]:
            continue
        state = 2
        if values[j]:
            known += 1
            for level in range(values[j][d]):
                paid[level] += 1
            state = int(values[j][d] > DEFAULT)
        if not runs or runs[-1] != state:
            runs += [round((q.ts[j] - q.ts[i]) / 60), state]
    return known, paid, runs


def moments_record(found):
    """For the signal card: [paid by the default limit, known moments, runs], or None when there is little to say."""
    if not found or found[0] < ENOUGH_MOMENTS:
        return None
    known, paid, runs = found
    return [paid[DEFAULT], known, runs]


def outcome(q, i, j, d):
    """A trade at one later moment: is the own side better, and does a full round trip pay."""
    if d > 0:
        return int(q.sell[j] > q.sell[i]), int(q.sell[j] > q.buy[i])
    return int(q.buy[j] < q.buy[i]), int(q.buy[j] < q.sell[i])


def usual_later(q, starts):
    """outcome() at any time, signal or not.

    Returns [start][span] -> [windows, {direction: [own side, round trip]}].
    """
    out = [[[0, {1: [0, 0], -1: [0, 0]}] for _ in SPANS] for _ in starts]
    ts, due = q.ts, 0
    for i in range(bisect_left(ts, min(starts)), len(ts)):
        if ts[i] < due or not q.mids[i]:
            continue
        due = ts[i] + STEP
        fault = q.faults[bisect_right(q.faults, i)]
        for k, span in enumerate(SPANS):
            last = window_end(ts, i, ts[i] + span, fault)
            if last is None:
                break
            if last == i or not q.mids[last]:
                continue
            found = {d: outcome(q, i, last, d) for d in (1, -1)}
            for start, cells in zip(starts, out):
                if ts[i] < start:
                    continue
                cells[k][0] += 1
                for d, pair in found.items():
                    cells[k][1][d][0] += pair[0]
                    cells[k][1][d][1] += pair[1]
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
    """Returns (state, window length, levels ahead, levels back, levels after the spread, at the fade, record).

    State is 0 for a closed window, 1 for an open one, 2 when prices are missing.
    At the fade, for a closed window: how long it took and the outcome() of a trade made then. A player sees
    the signal a little later, so this trade starts with the update after it. None when it faded by then.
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
        return 2, 0, 0, 0, 0, None, ["missing"] + [None] * 6 + [faded_at, until]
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
    after = levels(trade, first) if trade is not None else 0
    ahead, back = levels(best, m), levels(worst, m)
    result = RESULTS[classify(DEFAULT, ahead, back, after)]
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
    at_fade = None
    if not state:
        begin, end = i + 1, fade
        while begin < fade and not q.mids[begin]:
            begin += 1
        while end < last and not q.mids[end]:
            end += 1
        if begin < fade:
            at_fade = ts[end] - ts[begin], outcome(q, begin, end, d)
    return state, (until or ts[-1]) - ts[i], ahead, back, after, at_fade, record


def nearest_span(length):
    return min(range(len(SPANS)), key=lambda k: abs(SPANS[k] - length))


def nearest_extra(length, horizon):
    extra = length - horizon
    return min(range(len(EXTRA)), key=lambda k: abs(EXTRA[k] - extra))


def empty_cell():
    return {"c": [0, 0, 0]}


def add_later(cell, at_fade, direction, later):
    """cell["f"]: own side was better, round trip paid, the usual shares of both, and the number of trades."""
    f = cell.setdefault("f", [0, 0, 0, 0, 0])
    if not at_fade:
        return
    f[4] += 1
    length, pair = at_fade
    f[0] += pair[0]
    f[1] += pair[1]
    count, by_side = later[nearest_span(length)]
    if count < ENOUGH or f[2] is None:
        f[2] = f[3] = None
        return
    f[2] += by_side[direction][0] / count
    f[3] += by_side[direction][1] / count


def add_room(cell, room, ahead, back, net, windows, direction):
    """cell["r"]: for low, medium and high room the signals, how many worked by each limit, and usually.

    Usually is counted over the times when the item had the same room. When these are few, over all times.
    """
    rooms = cell.setdefault("r", [None] * ROOMS)
    if rooms[room] is None:
        rooms[room] = [0, [0] * len(LIMITS), [0] * len(LIMITS)]
    box = rooms[room]
    box[0] += 1
    count, by_side, by_room = windows
    same, worked = by_room[room][0], by_room[room][1][direction]
    if same < ENOUGH_ROOM:
        same, worked = count, [row[0] for row in by_side[direction]]
        if count < ENOUGH:
            box[2] = None
    for level in range(len(LIMITS)):
        box[1][level] += classify(level, ahead, back, net) == 0
        if box[2]:
            box[2][level] += worked[level] / same


def add_moments(cell, found, window, direction):
    """cell["a"]: number of signals, the sum of their shares of paid moments by each limit, and usually.

    Every signal counts once, however long it was on. Usually is the same trade at any time.
    """
    a = cell.setdefault("a", [0, [0] * len(LIMITS), [0] * len(LIMITS)])
    if not found or not found[0]:
        return
    known, paid, _ = found
    count, by_side = window[:2]
    if count < ENOUGH:
        a[2] = None
    a[0] += 1
    for level in range(len(LIMITS)):
        a[1][level] += paid[level] / known
        if a[2]:
            a[2][level] += by_side[direction][level][0] / count


def add(cell, judged, horizon, direction, common, later=None, room=None, found=None):
    """Counts one signal, and next to it how often the same happens at any time."""
    state, length, ahead, back, net, at_fade, _ = judged
    cell["c"][state] += 1
    if state:
        return
    rows = cell.setdefault("t", [[0, 0, 0] for _ in LIMITS])
    for level in range(max(ahead, back)):
        result = classify(level, ahead, back, net)
        if result < 3:
            rows[level][result] += 1
    windows = common[nearest_extra(length, horizon)]
    count, by_side = windows[:2]
    if later:
        add_later(cell, at_fade, direction, later)
    add_moments(cell, found, common[0], direction)
    if room is not None:
        add_room(cell, room, ahead, back, net, windows, direction)
    if cell.get("u", 1) is None:
        return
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
    if cell and cell.get("f"):
        cell["f"] = [x if x is None else round(x, 4) for x in cell["f"]]
    if cell and cell.get("a"):
        cell["a"] = [x and [round(y, 4) for y in x] if k else x for k, x in enumerate(cell["a"])]
    for box in (cell or {}).get("r") or []:
        if box and box[2]:
            box[2] = [round(x, 4) for x in box[2]]
