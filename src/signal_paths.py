"""Causal signal episodes and independent first-passage statistics."""

from bisect import bisect_left, bisect_right
from itertools import accumulate
from math import isfinite

from src import config, signal_room, signal_verdicts

LIMITS = (1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20)
RAW = ["iron", "lead", "wood", "limestone", "grain", "coca", "petroleum"]
CASES = ["case1", "case2", "scraps"]
GROUPS = {
    "raw": RAW,
    "craft": sorted(set(config.ALL_MARKET_ITEMS) - set(RAW + CASES)),
    "cases": CASES,
}
HOURS = {"6h": 21600, "24h": 86400}


def valid_num(v):
    return type(v) in (float, int) and isfinite(v)


def pair_ticks(bid, ask):
    """Bid plus Ask in ticks, so Mid is half of it. None when the pair is unusable.

    Bid and Ask come from separate requests. The price can move between them and
    leave Bid slightly above Ask, up to 1% is such a skew and not a broken pair.
    """
    if not (valid_num(bid) and valid_num(ask)):
        return None
    b, a = round(bid * 1000), round(ask * 1000)
    return b + a if 0 < b and 0 < a and b * 100 <= a * 101 else None


def mids_of(v):
    return [pair_ticks(b, a) for b, a in zip(v["best_bid"], v["best_ask"])]


def spread_ticks(v, j):
    """Ask minus Bid in ticks. A Bid slightly above Ask is a skew between two requests, not a negative spread."""
    return max(0, round(v["best_ask"][j] * 1000) - round(v["best_bid"][j] * 1000))


def version(log, ts):
    return max(
        (
            e["effective_ts"]
            for e in log.get("spec_history", [])
            if e["effective_ts"] <= ts
        ),
        default=0,
    )


def header(log, schema=1):
    ts = log.get("labels") or [0]
    return {
        "snapshot_ts": ts[-1],
        "schema_version": schema,
        "model_version": str(version(log, ts[-1])),
        "coverage_start_ts": ts[0],
        "coverage_end_ts": ts[-1],
    }


def carry_for(log, key):
    state = log.get(key, {})
    return state if isinstance(state, dict) else {}


def scan(log, code, h, stop=None):
    """Read only retained prefix when rolling. Unknown starts cannot promote."""
    ts = log["labels"]
    n = len(ts) if stop is None else stop
    v = log["items"][code]
    tiers, scores = v["tier_" + h], v.get("score_" + h) or [None] * n
    prev = carry_for(log, "run_carry").get(code + h, {})
    if not (
        0 < ts[0] - prev.get("ts", ts[0]) <= 1800
        and prev.get("model_version") == version(log, ts[0])
    ):
        prev = {}
    last = prev.get("ts", 0)
    old = prev.get("tier")
    birth = prev.get("series_emit_ts")
    strong = prev.get("run_state", "").endswith("_strong")
    boundaries = {
        bisect_left(ts, x["effective_ts"])
        for x in log.get("spec_history", [])
        if ts[0] <= x["effective_ts"] <= ts[n - 1]
    }
    events = []
    zones = []
    bad = []
    breaks = []
    for i in range(n):
        t = ts[i]
        x = tiers[i]
        if t - last > 1800 or i in boundaries:
            old = birth = None
            strong = False
            breaks.append(i)
        last = t
        if type(x) != int or not -2 <= x <= 2 or not valid_num(scores[i]):
            old = birth = None
            strong = False
            bad.append(i)
            continue
        if x:
            if not i or old != x:
                zones.append([t, t, x])
            elif zones:
                zones[-1][1] = t
        if x != old and old is not None:
            if not x:
                if birth is not None:
                    events.append((i, 3, birth))
                birth = None
                strong = False
            elif x * old <= 0:
                strong = abs(x) == 2
                birth = t
                events.append((i, int(strong), None))
            elif birth is not None:
                events.append((i, 1 if abs(x) == 2 and not strong else 2, birth))
                strong = True
        old = x
    sign = "bull" if old and old > 0 else "bear"
    state = (
        "unknown"
        if old is None
        else "neutral"
        if not old
        else "unknown_" + sign
        if birth is None
        else sign + ("_strong" if strong else "_reg")
    )
    return (
        events,
        zones,
        bad,
        breaks,
        {
            "ts": last,
            "tier": old,
            "score": scores[n - 1] if old is not None else None,
            "model_version": version(log, last),
            "series_emit_ts": birth,
            "run_state": state,
        },
    )


def roll(log, cut):
    carry = log.setdefault("run_carry", {})
    for code in log["items"]:
        for h in HOURS:
            carry[code + h] = scan(log, code, h, cut)[-1]


def bucket():
    return {"c": [0, 0, 0]}


def evaluate(ts, tiers, mids, i, kind, parent, deadline, fault):
    """A phase may end cleanly even when a later observation invalidates the path."""
    last = bisect_right(ts, deadline) - 1
    missing = fault <= last or (deadline <= ts[-1] and deadline - ts[last] > 1800)
    state = 2 if missing else int(deadline > ts[-1])
    m = mids[i]
    direction = 1 if tiers[i] > 0 else -1
    phase = "active" if state == 1 else "gap" if missing else "horizon_cap"
    end = i
    best = worst = i
    hi = lo = 0
    with_at = [None] * 12
    against_at = [None] * 12
    wi = ai = 0
    active = True
    track = not state and kind != 2
    thresholds = [b * m for b in LIMITS] if track else None
    if m:
        for j in range(i + 1, min(last + 1, fault)):
            d = direction * (mids[j] - m)
            if active:
                end = j
                if d > hi:
                    hi = d
                    best = j
                if d < lo:
                    lo = d
                    worst = j
                if not tiers[j] or tiers[j] * direction < 0:
                    phase = "neutral" if not tiers[j] else "reversal"
                    active = False
                    if not track:
                        break
            if track:
                distance = d * 1000
                while wi < 12 and distance >= thresholds[wi]:
                    with_at[wi] = j
                    wi += 1
                while ai < 12 and -distance >= thresholds[ai]:
                    against_at[ai] = j
                    ai += 1
                if wi == ai == 12 and not active:
                    break
    w, a = with_at[4], against_at[4]
    status = cross = None
    if kind != 2:
        if state:
            status = "missing" if state == 2 else "pending"
        elif w and (not a or w < a):
            status = "with_then_against" if a else "with_only"
            cross = ts[w]
        elif a:
            status = "against_first"
            cross = ts[a]
        else:
            status = "no_crossing"

    def pct(j):
        return round(100 * direction * (mids[j] - m) / m, 5)

    rec = [
        ts[i],
        ("reg", "str", "chg")[kind],
        tiers[i],
        m / 2000 if m else None,
        ts[end],
        phase,
        *(
            [None] * 6
            if phase == "gap" or not m
            else [
                mids[end] / 2000,
                pct(end),
                pct(best),
                ts[best],
                pct(worst),
                ts[worst],
            ]
        ),
        status,
        cross,
        parent,
    ]
    return rec, state, with_at, against_at


def usual(ts, mids, faults, lower, starts):
    """The same first-passage check from every hour, with or without a signal.

    Returns, for each horizon, one cell per start time: how many windows were complete,
    and for each threshold how often the price crossed the upper and the lower bound first.
    """
    cells = {h: [[0, [[0, 0] for _ in LIMITS]] for _ in starts] for h in HOURS}
    down = [-m if m else None for m in mids]
    due = lower
    for i in range(bisect_left(ts, lower), len(ts)):
        if ts[i] < due:
            continue
        due = ts[i] + 3600
        m = mids[i]
        if not m:
            continue
        ends = {}
        for h, seconds in HOURS.items():
            deadline = ts[i] + seconds
            if deadline > ts[-1]:
                continue
            last = bisect_right(ts, deadline, i) - 1
            if deadline - ts[last] <= 1800 and faults[h][bisect_right(faults[h], i)] > last:
                ends[h] = last - i
        if not ends:
            continue
        # Running extremes only grow, so a bisect finds the first crossing of any bound.
        # The short window is the beginning of the long one, both share the extremes.
        stop = i + 1 + max(ends.values())
        highs = list(accumulate(mids[i + 1 : stop], max))
        lows = list(accumulate(down[i + 1 : stop], max))
        reach = max(highs[-1] - m, lows[-1] + m)
        crossed = []
        for b in LIMITS:
            need = (m * b + 999) // 1000
            if need > reach:
                break
            up, low = bisect_left(highs, m + need), bisect_left(lows, need - m)
            crossed.append((up, 0) if up < low else (low, 1))
        for h, size in ends.items():
            for start, cell in zip(starts, cells[h]):
                if ts[i] < start:
                    continue
                cell[0] += 1
                for pair, (at, side) in zip(cell[1], crossed):
                    if at < size:
                        pair[side] += 1
    return {
        h: [{"n": n, "t": t} if n else {"n": 0} for n, t in found]
        for h, found in cells.items()
    }


def build(log, history, prices=None):
    """prices are signal_history, they give the days before the log to the room of its first signals."""
    ts = log.get("labels") or []
    ww = dict(
        **header(log),
        thresholds=LIMITS,
        default_threshold_idx=4,
        groups=GROUPS,
        periods={},
        latest_mid={},
    )
    perf = dict(**header(log), threshold_tenths=5, items={}, verdicts={}, moments={})
    history.update(header(log, 2))
    if not ts:
        return ww, perf
    now = ts[-1]
    lower = version(log, now)
    for name, days in (("7d", 7), ("30d", 30), ("all", None)):
        start = max(lower, now - days * 86400 if days else 0)
        ww["periods"][name] = {
            "coverage_start_ts": max(ts[0], start),
            "coverage_end_ts": now,
            "retention_limited": start < ts[0],
            "items": {},
        }
    selected = [bisect_left(ts, t) for t in history["labels"]]

    def gaps(indices):
        return sorted(
            {k for j in indices if 0 < (k := bisect_left(selected, j)) < len(selected)}
        )

    history["gaps"] = gaps(i for i in range(1, len(ts)) if ts[i] - ts[i - 1] > 1800)
    for code, v in log["items"].items():
        if code not in config.ALL_MARKET_ITEMS:
            continue
        mids = mids_of(v)
        missing = [i for i, m in enumerate(mids) if not m]
        if mids and mids[-1]:
            ww["latest_mid"][code] = mids[-1] / 2000
        chart = history["items"].setdefault(code, {})
        chart["mg"] = gaps(missing)
        chart["mid"] = [mids[j] / 2000 if mids[j] else None for j in selected]
        chart["w"] = [spread_ticks(v, j) if mids[j] else None for j in selected]
        perf["items"][code] = {}
        perf["verdicts"][code] = {}  # Same order as the records in items
        perf["moments"][code] = {}  # The same order too
        scans = {h: scan(log, code, h) for h in HOURS}
        quotes = signal_verdicts.Quotes(
            ts, v["best_bid"], v["best_ask"], mids, scans["24h"][3]
        )
        fault_lists = {
            h: sorted(set(bad + missing + breaks)) + [len(ts)]
            for h, (_, _, bad, breaks, _) in scans.items()
        }
        starts = [p["coverage_start_ts"] for p in ww["periods"].values()]
        common = usual(ts, mids, fault_lists, lower, starts)
        later = signal_verdicts.usual_later(quotes, starts)
        past = signal_room.with_past(ts, mids, prices, code)
        for h, seconds in HOURS.items():
            moves = signal_room.Moves(*past, seconds)
            tiers = v["tier_" + h]
            events, zones = scans[h][:2]
            faults = fault_lists[h]
            chart["z" + h[:-1]] = zones
            chart["m" + h[:-1]] = [
                [ts[i], k, tiers[i], mids[i] / 2000 if mids[i] else None]
                for i, k, _ in events
            ]
            records = perf["items"][code][h] = []
            verdicts = perf["verdicts"][code][h] = []
            anytime = perf["moments"][code][h] = []
            values = signal_verdicts.moments(quotes, seconds)

            def room_at(i, moves=moves, quotes=quotes):
                return signal_room.level(
                    moves.at(ts[i]), signal_room.spread(quotes.sell[i], quotes.buy[i])
                )

            typical = signal_verdicts.usual(quotes, starts, seconds, room_at)
            periods = []
            for p, cell, windows, at_fade in zip(
                ww["periods"].values(), common[h], typical, later
            ):
                dest = p["items"].setdefault(code, {})[h] = {
                    side: {"regular": bucket(), "strong": bucket()}
                    for side in ("bull", "bear")
                }
                dest["usual"] = cell
                periods.append((p["coverage_start_ts"], dest, windows, at_fade))
            for i, k, parent in events:
                if k == 3:
                    continue
                fault = i if not mids[i] else faults[bisect_right(faults, i)]
                record, state, w, a = evaluate(
                    ts, tiers, mids, i, k, parent, ts[i] + seconds, fault
                )
                records.append(record)
                judged = (
                    signal_verdicts.judge(quotes, tiers, i, seconds)
                    if k != 2
                    else None
                )
                verdicts.append(judged[-1] if judged else None)
                found = (
                    signal_verdicts.while_on(quotes, tiers, i, values)
                    if k != 2
                    else None
                )
                anytime.append(signal_verdicts.moments_record(found))
                if k == 2 or ts[i] < lower:
                    continue
                room = room_at(i) if mids[i] else None
                cells = [
                    (
                        dest["bull" if tiers[i] > 0 else "bear"][
                            "strong" if k else "regular"
                        ],
                        windows,
                        at_fade,
                    )
                    for start, dest, windows, at_fade in periods
                    if ts[i] >= start
                ]
                for cell, windows, at_fade in cells:
                    signal_verdicts.add(
                        cell.setdefault("v", signal_verdicts.empty_cell()),
                        judged,
                        seconds,
                        1 if tiers[i] > 0 else -1,
                        windows,
                        at_fade,
                        room,
                        found,
                    )
                    cell["c"][state] += 1
                    if state:
                        continue
                    if "t" not in cell:
                        cell["t"] = [[0, 0, 0] for _ in LIMITS]
                    for row, x, y in zip(cell["t"], w, a):
                        if x and (not y or x < y):
                            row[0] += 1
                            if y:
                                row[2] += 1
                        elif y:
                            row[1] += 1
            for _, dest, _, _ in periods:
                for side in ("bull", "bear"):
                    for cell in dest[side].values():
                        signal_verdicts.finish(cell.get("v"))
    return ww, perf
