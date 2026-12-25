"""Room to profit: how much the price of an item usually moves against its spread.

The strength of a signal hardly tells whether the move will be larger than the spread, this does.
It says nothing about the direction.
"""

from bisect import bisect_left, bisect_right

DAYS = 7
STEP = 3600
GAP = 1800
ENOUGH = 20  # Windows
LEVELS = (1, 2)  # Below 1 is low, from 2 is high
NARROWEST = 0.02  # Percent. Bid and Ask can meet for a moment
ORDER = ("1k", 1000)  # Coins. The best price alone is often a tiny order


class Moves:
    """Average size of the price move over one horizon in the last days before a moment."""

    def __init__(self, ts, mids, horizon):
        self.starts, self.ends, self.sums = [], [], [0]
        due = 0
        for i, t in enumerate(ts):
            if t < due or not mids[i]:
                continue
            due = t + STEP
            if t + horizon > ts[-1]:
                break
            last = bisect_right(ts, t + horizon) - 1
            if not mids[last] or t + horizon - ts[last] > GAP:
                continue
            self.starts.append(t)
            self.ends.append(t + horizon)
            self.sums.append(self.sums[-1] + abs(100 * (mids[last] / mids[i] - 1)))

    def at(self, t):
        """In percent. Only finished windows count, None when there are too few."""
        first = bisect_left(self.starts, t - DAYS * 86400)
        last = bisect_right(self.ends, t)
        if last - first < ENOUGH:
            return None
        return (self.sums[last] - self.sums[first]) / (last - first)


def spread(sell, buy):
    return max(NARROWEST, 200 * (buy - sell) / (buy + sell))


def level(move, cost):
    """0 low, 1 medium, 2 high."""
    return None if move is None else bisect_right(LEVELS, move / cost)


def with_past(ts, mids, past, item):
    """The log of signals is shorter than the history of prices, which fills the days before it."""
    from src.signal_paths import mids_of

    labels = (past or {}).get("labels") or []
    prices = (past or {}).get("items", {}).get(item)
    stop = bisect_left(labels, ts[0]) if ts else 0
    if not stop or not prices or len(prices.get("best_bid", [])) != len(labels):
        return ts, mids
    return labels[:stop] + ts, mids_of(prices)[:stop] + mids


def attach(analytics, history, hours):
    """Adds the room of every item now to analytics.json."""
    from src.signal_paths import mids_of

    ts = (history or {}).get("labels") or []
    for code, row in (analytics.get("items") or {}).items():
        row["room"] = None
        prices = (history or {}).get("items", {}).get(code)
        if not ts or not prices or len(prices.get("best_bid", [])) != len(ts):
            continue
        mids = mids_of(prices)
        if not mids[-1]:
            continue
        best = prices["best_bid"][-1], prices["best_ask"][-1]
        deep = [(prices.get(f"vwap_{side}_{ORDER[0]}") or [None])[-1] for side in ("bid", "ask")]
        known = all(deep) and deep[0] <= best[0] and deep[1] >= best[1]
        # Bid can be slightly above Ask, then the worse price of the two is taken
        cost = spread(*sorted(deep if known else best))
        room = {"spread_pct": round(cost, 2), "order": ORDER[1] if known else None}
        for name, seconds in hours.items():
            move = Moves(ts, mids, seconds).at(ts[-1])
            room["move_" + name] = None if move is None else round(move, 2)
            room["level_" + name] = level(move, cost)
        row["room"] = room
