"""What the site shows about the signals of src/one_signal.py: the signal now, the chart, results and events.

A signal begins when the arrow lights up. It is closed when the arrow turns to the other side or has been off
for three hours, a shorter pause still belongs to it. A player sees an update a little after it was counted,
so every check here starts with the next one.
"""

from bisect import bisect_left, bisect_right

from src import config, signal_room, signal_verdicts
from src.one_signal import BLOCK, CLOSED_AFTER, Prices
from src.signal_paths import GROUPS, mids_of, spread_ticks

DAY = 86400
WITHIN = 12 * 3600  # Time for the first real move
HOLE = 3600  # What happened in a longer gap of the data is not known
NEAR = 7 * DAY  # "Usually" is the same item a week before and after the signal
STEP = 7200  # ... at every second hour
ENOUGH, ENOUGH_ROOM = 20, 10  # Windows
RAW_DAYS, ARCHIVE_STEP = 31, 10800
CHART_GAP = 1800
STRONG = 2  # Medium and high strength is worth a mark on the star

# One signal in signals_history.json and in signal_results.json, one value for each name. The files name them too
CHART_FIELDS = (
    "start", "lit", "end", "side", "level", "best", "price", "result", "moved", "high", "high_at", "low", "last",
    "own", "trip", "room", "runs",
)
RESULT_FIELDS = (
    "start", "end", "side", "level", "result", "moved", "own", "trip", "room", "with_moments", "known_moments",
    "usual_with", "usual_against", "usual_own", "usual_trip", "usual_trip_room",
)


def side_of(arrows):
    return (arrows > 0) - (arrows < 0) if arrows else 0


def episodes(ts, arrows):
    """Signals of one item: [first lit sample, last lit one, where it was closed or None, side]."""
    out, now = [], None
    for i, v in enumerate(arrows):
        side = side_of(v)
        if now:
            if side == now[3]:
                now[1] = i
            elif side or ts[i] - ts[now[1]] >= CLOSED_AFTER:
                now[2], now = i, None
        if side and not now:
            now = [i, i, None, side]
            out.append(now)
    return out


class Item:
    """Prices of one item and what happened after any moment."""

    def __init__(self, ts, row):
        self.ts = ts
        mids = mids_of(row)
        self.quotes = signal_verdicts.Quotes(ts, row["best_bid"], row["best_ask"], mids, [])
        self.prices = Prices(ts, row["best_bid"], row["best_ask"])
        self.moves = signal_room.Moves(ts, mids, DAY)
        self.holes, known = [], None
        for i, m in enumerate(mids):
            if not m:
                continue
            if known is not None and ts[i] - known > HOLE:
                self.holes.append(i)
            known = ts[i]
        self._first, self._room = {}, {}
        due, self.samples = 0, []
        for i, t in enumerate(ts):
            if t >= due and mids[i]:
                self.samples.append(i)
                due = t + STEP

    def hole(self, a, b):
        """Is a part of the prices between two samples lost?"""
        k = bisect_right(self.holes, a)
        return k < len(self.holes) and self.holes[k] <= b

    def first(self, i):
        """(result, time) of the first real move after sample i. The result is its side, 0 for no move in
        twelve hours, "open" when it is too early to tell and "lost" when the prices have a hole."""
        if i not in self._first:
            ts, e = self.ts, i + 1
            found = self.prices.first_move(i, WITHIN)
            if e >= len(ts):
                out = "open", None
            elif found is None:
                out = "lost" if self.hole(i, len(ts) - 1) or not self.quotes.mids[e] else "open", None
            else:
                side, at = found
                last = at + 1 if side else bisect_right(ts, ts[e] + WITHIN) - 1
                out = ("lost", None) if self.hole(i, last) or not self.quotes.mids[e] else (side, at and ts[at])
            self._first[i] = out
        return self._first[i]

    def room(self, i):
        if i not in self._room:
            q = self.quotes
            cost = signal_room.spread(q.sell[i], q.buy[i]) if q.mids[i] else None
            self._room[i] = signal_room.level(self.moves.at(self.ts[i]), cost) if cost else None
        return self._room[i]

    def usual(self, i, side, length, room):
        """The same checks for the same item in the same two weeks, signal or not, in percent.

        Returns [with the arrow first, against it first, own goods better, round trip in plus, the same with
        the same room]. None for what has too little data to compare with.
        """
        ts, q = self.ts, self.quotes
        a = bisect_left(self.samples, ts[i] - NEAR, key=ts.__getitem__)
        b = bisect_right(self.samples, ts[i] + NEAR, key=ts.__getitem__)
        moves, trades, same = [0, 0, 0], [0, 0, 0], [0, 0]
        for k in self.samples[a:b]:
            result = self.first(k)[0]
            if type(result) is int:
                moves[0] += 1
                moves[1] += result == side
                moves[2] += result == -side
            if length is None or ts[k] + length > ts[-1]:
                continue
            j = bisect_right(ts, ts[k] + length) - 1
            if j == k or not q.mids[j] or self.hole(k, j):
                continue
            own, trip = signal_verdicts.outcome(q, k, j, side)
            trades[0] += 1
            trades[1] += own
            trades[2] += trip
            if self.room(k) == room:
                same[0] += 1
                same[1] += trip

        def share(count, of, enough=ENOUGH):
            return round(100 * count / of, 1) if of >= enough else None

        paid = share(trades[2], trades[0])
        alike = share(same[1], same[0], ENOUGH_ROOM)
        return [
            share(moves[1], moves[0]),
            share(moves[2], moves[0]),
            share(trades[1], trades[0]),
            paid,
            paid if alike is None else alike,
        ]


def judge(item, arrows, episode, shift):
    """Everything about one signal. Moves are in percent, a plus is with the arrow."""
    i, lit, end, side = episode
    ts, q = item.ts, item.quotes
    start = i + shift  # Prices begin earlier than signals
    now = len(ts) - 1
    result, moved = item.first(start)
    if type(result) is int:
        result = {side: "with", -side: "against", 0: "still"}[result]
    out = dict.fromkeys(CHART_FIELDS + RESULT_FIELDS)
    out.update(
        start=ts[start],
        lit=ts[lit + shift],
        end=None if end is None else ts[end + shift],
        side=side,
        level=abs(arrows[i]),
        best=max(abs(v) for v in arrows[i : lit + 1] if side_of(v) == side),
        price=q.mids[start] / 2000 if q.mids[start] else None,
        result=result,
        moved=moved,
        room=item.room(start),
    )

    # Each moment while the arrow was on: 1 the price then went with it first, 0 it did not, 2 not known, 3 a pause
    runs, known, right = [], 0, 0
    for j in range(i, lit + 1):
        state = 3
        if side_of(arrows[j]) == side:
            found = item.first(j + shift)[0]
            state = 2
            if type(found) is int:
                state = int(found == side)
                known += 1
                right += state
        if not runs or runs[-1] != state:
            runs += [round((ts[j + shift] - ts[start]) / 60), state]
    out.update(runs=runs, with_moments=right, known_moments=known)

    # From the update after the start to the update after the close
    e = start + 1
    z = now if end is None else end + shift + 1
    length = None
    if e < min(z, now + 1) and q.mids[e] and not item.hole(start, min(z, now)):
        base, last = q.mids[e], min(z, now)
        while not q.mids[last]:
            last -= 1

        def pct(ticks, of):
            return round(100 * ticks / of, 2)

        best = worst = 0
        for j in range(e, last):
            ahead = q.high[j] - base if side > 0 else base - q.low[j]
            back = base - q.low[j] if side > 0 else q.high[j] - base
            worst = max(worst, back)
            if ahead > best:
                best, out["high_at"] = ahead, ts[j]
        # The very last price has not lasted for two updates yet and must not look larger than the best one
        change = max(-worst, min(best, (q.mids[last] - base) * side)) if last > e else 0
        out.update(high=pct(best, base), low=pct(-worst, base), last=pct(change, base))
        if end is not None and z <= now and q.mids[z]:
            length = ts[z] - ts[e]
            if side > 0:
                out.update(own=pct(q.sell[z] - q.sell[e], q.sell[e]), trip=pct(q.sell[z] - q.buy[e], q.buy[e]))
            else:
                out.update(own=pct(q.buy[e] - q.buy[z], q.buy[e]), trip=pct(q.sell[e] - q.buy[z], q.sell[e]))
    names = RESULT_FIELDS[-5:]
    out.update(zip(names, item.usual(start, side, length, out["room"])))
    return out


def level_at_first(ts, arrows, episode):
    """When the signal first became medium or high, or None."""
    i, lit, _, side = episode
    return next((ts[j] for j in range(i, lit + 1) if arrows[j] * side >= STRONG), None)


def changes(ts, arrows, episode, signal, since):
    """What happened to one signal, one entry for each update where something did. start tells signals apart."""
    i, lit, end, side = episode
    out, before, best = [], 0, 0

    def tell(j, kind, level, **more):
        if ts[j] > since:
            out.append({"ts": ts[j], "start": ts[i], "kind": kind, "side": side, "level": level, "from": before, **more})

    for j in range(i, lit + 1):
        level = max(0, (arrows[j] or 0) * side)
        kind = None
        if j == i:
            kind = "new"
        elif level > best:
            kind = "stronger"
        elif level != before:
            kind = "quiet" if not level else "back" if not before else "level"
        if kind:
            tell(j, kind, level)
        before, best = level, max(best, level)
    if lit + 1 < len(ts) and lit + 1 != end:
        tell(lit + 1, "quiet", 0)
    if end is not None:
        before = signal["best"]
        # The change of the price itself, a plus is up
        move = None if signal["last"] is None else signal["last"] * side or 0
        tell(end, "closed", 0, move=move, result=signal["result"], turned=side_of(arrows[end]) == -side)
    return out


def picked(ts):
    """Samples of the chart: every update of the last month, before that the nearest one to every third hour."""
    cut = (ts[-1] - RAW_DAYS * DAY) // ARCHIVE_STEP * ARCHIVE_STEP
    nearest = {}
    recent = bisect_left(ts, cut)
    for i, t in enumerate(ts[:recent]):
        slot = round(t / ARCHIVE_STEP) * ARCHIVE_STEP
        far = abs(t - slot)
        if slot < cut and (slot not in nearest or far < nearest[slot][0]):
            nearest[slot] = far, i
    return sorted(i for _, i in nearest.values()) + list(range(recent, len(ts)))


def cuts(chosen, places):
    """Which of the chosen samples come right after one of these places."""
    return sorted({k for i in places if 0 < (k := bisect_left(chosen, i)) < len(chosen)})


def plain(value, digits):
    return None if value is None else round(value, digits)


def build(log_data, history, head):
    """All files at once. head are the common fields of a snapshot."""
    journal = log_data["signal"]
    ts, labels = journal["labels"], history["labels"]
    shift = bisect_left(labels, ts[0])
    if labels[shift:] != ts:
        raise ValueError("Signals and prices are not on the same timeline")
    now, chosen, day = ts[-1], picked(ts), ts[-1] - DAY
    group_of = {code: group for group, codes in GROUPS.items() for code in codes}
    lines = {
        group: dict(zip(journal["lines"]["block"], journal["lines"][group])) for group in GROUPS
    }
    head = {**head, "coverage_start_ts": ts[0], "live_from": journal["live_from"]}
    chart = {**head, "labels": [ts[i] for i in chosen], "signal_fields": CHART_FIELDS, "items": {}}
    chart["gaps"] = cuts(chosen, [i for i in range(1, len(ts)) if ts[i] - ts[i - 1] > CHART_GAP])
    results = {**head, "signal_fields": RESULT_FIELDS, "groups": GROUPS, "latest_mid": {}, "items": {}}
    events, current, newest = [], {}, {}
    for code in config.ALL_MARKET_ITEMS:
        row, prices = journal["items"].get(code), history["items"].get(code)
        if not row or not prices:
            continue
        item, arrows = Item(labels, prices), row["t"]
        found = episodes(ts, arrows)
        signals = [judge(item, arrows, episode, shift) for episode in found]
        line = lines[group_of[code]]
        mids = item.quotes.mids[shift:]

        def relative(i, line=line, row=row):
            """The score against the line where the arrow lights up."""
            drawn, score = line.get(ts[i] // BLOCK), row["s"][i]
            return score / drawn[0] if drawn and drawn[0] and score is not None else None

        chart["items"][code] = {
            "mid": [mids[i] / 2000 if mids[i] else None for i in chosen],
            "w": [spread_ticks(prices, i + shift) if mids[i] else None for i in chosen],
            "s": [plain(relative(i), 2) for i in chosen],
            "t": [arrows[i] for i in chosen],
            "mg": cuts(chosen, [i for i, m in enumerate(mids) if not m]),
            "signals": [[signal[name] for name in CHART_FIELDS] for signal in signals],
        }
        results["items"][code] = [[signal[name] for name in RESULT_FIELDS] for signal in signals]
        results["latest_mid"][code] = next((m / 2000 for m in reversed(mids) if m), None)
        news = []
        for episode, signal in zip(found, signals):
            news += changes(ts, arrows, episode, signal, day)
            newest[code] = level_at_first(ts, arrows, episode) or newest.get(code, 0)
        events += [{"item": code, **change} for change in news]
        drawn = line.get(now // BLOCK)
        last = signals[-1] if signals and signals[-1]["end"] is None else None
        ended = next((s for s in reversed(signals) if s["end"]), None)
        quiet = bool(last) and not arrows[-1]
        current[code] = {
            "side": last["side"] if last else 0,
            "level": abs(arrows[-1] or 0),
            "best": last["best"] if last else 0,
            "started": last["start"] if last else None,
            "lit": last["lit"] if last else None,
            "closes": last["lit"] + CLOSED_AFTER if quiet else None,
            "ended": [ended["side"], ended["best"], ended["end"]] if ended else None,
            "news": [change for change in news if change["ts"] > now - 3600],
            "score": plain(relative(len(ts) - 1), 2),
            "stays": plain(drawn[1] / drawn[0], 2) if drawn and drawn[0] else None,
            "why": {
                name: plain(v / drawn[0], 2) if drawn and drawn[0] else None
                for name, v in (journal["why"].get(code) or {}).items()
            },
        }
    events.sort(key=lambda e: (-e["ts"], e["item"]))
    return {
        "chart": chart,
        "results": results,
        "events": events,
        "now": current,
        "newest": {code: t for code, t in newest.items() if t},
    }


def brief(signal):
    """The signal now for the summary: [side, arrows, started, last lit, most arrows], or None without one."""
    return [signal[k] for k in ("side", "level", "started", "lit", "best")] if signal and signal["side"] else None


def add_to_watchlist(watch, chart):
    """The same line of the signal for the charts of My Market. Its samples come from another file."""
    known = 7  # Without the results
    watch["signal_fields"] = CHART_FIELDS[:known]
    place = {t: i for i, t in enumerate(chart["labels"])}
    where = [place.get(t) for t in watch["labels"]]
    oldest = watch["labels"][0] if watch["labels"] else 0
    for code, out in watch["items"].items():
        row = chart["items"].get(code)
        if not row:
            continue
        for name in ("s", "t"):
            out[name] = [None if i is None else row[name][i] for i in where]
        out["signals"] = [s[:known] for s in row["signals"] if (s[2] or s[1]) >= oldest]
