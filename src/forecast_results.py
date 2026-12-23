"""One definition of forecast events, shared by history, scorecards and replay."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
from statistics import median
from src.research_archive import ages
from src import signal_paths

HORIZONS = {"6h": 21600, "24h": 86400}
GAP = 1800
mid_ticks = signal_paths.pair_ticks


def movement(start, end):
    if abs(end - start) * 100000 <= start:
        return 0
    return 1 if end > start else -1


def outcome(labels, mids, i, tier, horizon):
    target = labels[i] + horizon
    if not mids[i] or not tier:
        return ("g", None, None, None)
    j = bisect_left(labels, target)
    while j < len(labels) and labels[j] <= target + 1200:
        if mids[j]:
            sign = movement(mids[i], mids[j]) * tier
            return (
                "m" if sign > 0 else "x" if sign < 0 else "f",
                labels[j] - target,
                mids[j] / 2000,
                (mids[j] - mids[i]) * 100 / mids[i],
            )
        j += 1
    return ("p" if labels[-1] <= target + 1200 else "g", None, None, None)


def summary(rows):
    moves = [r[2] for r in rows if r[2] is not None]
    counts = {
        k: sum(r[1] == s for r in rows)
        for k, s in zip(("match", "flat", "miss", "pending", "missing"), "mfxpg")
    }
    n = len(moves)
    signed = [r[2] * (1 if r[0] > 0 else -1) for r in rows if r[2] is not None]
    return dict(
        counts,
        n=n,
        match_pct=round(counts["match"] * 100 / n, 1) if n else None,
        match_plus_flat_pct=round((counts["match"] + counts["flat"]) * 100 / n, 1)
        if n
        else None,
        median_move_pct=round(median(moves), 4) if n else None,
        median_signed_move_pct=round(median(signed), 4) if n else None,
    )


def faded_step(state, ts, mid, tier, start, broken):
    """At most one open candidate per item/horizon, regardless of later badges."""
    closed = None
    if state:
        if broken or mid is None or (tier is None and not state.get("neutral")):
            if state.get("neutral"):
                closed = dict(
                    state, status="interrupted", reason="gap" if broken else "quote"
                )
            state = None
        elif direction := movement(state["mid"], mid):
            if state.get("neutral"):
                closed = dict(
                    state,
                    status="with_signal"
                    if direction * state["sign"] > 0
                    else "against_signal",
                    wait_sec=ts - state["neutral"],
                )
            state = None
        elif state.get("neutral"):
            if tier:
                state[
                    "later_same" if state["sign"] * tier > 0 else "later_opposite"
                ] = True
        elif tier == 0:
            state["neutral"] = ts
        elif tier * state["sign"] < 0:
            state = None
    if not state and start and mid and tier:
        state = dict(emit=ts, mid=mid, sign=1 if tier > 0 else -1)
    return state, closed


def faded_summary(rows, ts):
    counts = {
        key: sum(r["status"] == key for r in rows)
        for key in ("with_signal", "against_signal", "waiting", "interrupted")
    }
    waits = [r["wait_sec"] for r in rows if "wait_sec" in r]
    return dict(
        counts,
        with_share_pct=round(counts["with_signal"] * 100 / len(waits), 1)
        if waits
        else None,
        median_wait_sec=median(waits) if waits else None,
        as_of_ts=ts,
    )


def starts(old, tier):
    return bool(tier and old is not None and tier * old <= 0)


def roll_open(log, cut):
    """Persist state immediately BEFORE the first retained row, never a future result."""
    if cut <= 0:
        return
    signal_paths.roll(log, cut)
    labels = log["labels"]
    carry = log.setdefault("fade_carry", {})
    edges = {x["effective_ts"] for x in log.get("spec_history", [])}
    for code, v in log["items"].items():
        for h in HORIZONS:
            prev = carry.get(code + h, {})
            if not (0 < labels[0] - prev.get("ts", labels[0]) <= GAP and
                    prev.get("model_version") == signal_paths.version(log, labels[0])):
                prev = {}
            state = prev.get("state")
            for i, ts in enumerate(labels[:cut]):
                old_ts = labels[i - 1] if i else prev.get("ts")
                old = v["tier_" + h][i - 1] if i else prev.get("tier")
                tier = v["tier_" + h][i]
                gap = old_ts is None or ts - old_ts > GAP
                if ts in edges and state and not state.get("neutral"):
                    state = None
                state, _ = faded_step(
                    state,
                    ts,
                    mid_ticks(v["best_bid"][i], v["best_ask"][i]),
                    tier,
                    not gap and ts not in edges and starts(old, tier),
                    gap,
                )
            carry[code + h] = dict(ts=ts, tier=tier, state=state, model_version=signal_paths.version(log, ts))


def build(log, history, analytics):
    labels = log.get("labels", [])
    if not labels:
        return {"periods": {}, "events": [], "last_event_ts_by_item": {}, "last_strong_ts_by_item": {}}
    now = labels[-1]
    versions = log.get("spec_history", [])
    lower = max(
        (x["effective_ts"] for x in versions if x["effective_ts"] <= now),
        default=labels[0],
    )
    edges = {x["effective_ts"] for x in versions}
    first = bisect_left(labels, lower)
    kept = {ts: j for j, ts in enumerate(history["labels"])}
    data = defaultdict(list)
    fades = defaultdict(list)
    events = {}
    hot_since = None

    def event(code, ts):
        return events.setdefault((code, ts), dict(item=code, ts=ts, changes=[]))

    for code, v in log["items"].items():
        mids = signal_paths.mids_of(v)
        hot = v.get("is_hot_vol", [])
        if hot:
            t = next((ts for ts, flag in zip(labels, hot) if flag is not None), None)
            if t:
                hot_since = max(hot_since or t, t)
            for i in range(max(1, bisect_right(labels, now - 86400)), len(hot)):
                if (
                    hot[i]
                    and hot[i - 1] in (0, False)
                    and labels[i] - labels[i - 1] <= GAP
                ):
                    event(code, labels[i])["hot_vol"] = dict(
                        vol_spike_x=v["vol_spike_x"][i],
                        vol_1h_btc=v["vol_1h_btc"][i],
                        rule="3x+5000",
                    )
        for h, secs in HORIZONS.items():
            forecast = analytics.get("items", {}).get(code, {}).get("forecast_" + h)
            if forecast is not None:
                forecast.update(ages(log, code, h))
            arr = v["tier_" + h]
            series = []
            carry = log.get("fade_carry", {}).get(code + h, {})
            if not (0 < labels[0] - carry.get("ts", labels[0]) <= GAP and
                    carry.get("model_version") == signal_paths.version(log, labels[0])):
                carry = {}
            state = carry.get("state")
            if state:
                state = dict(state)
            for i, ts in enumerate(labels):
                tier = arr[i]
                prev = labels[i - 1] if i else carry.get("ts")
                gap = prev is None or ts - prev > GAP
                old = arr[i - 1] if i else carry.get("tier")
                if gap or ts in edges:
                    old = None
                if ts in edges and state and not state.get("neutral"):
                    state = None
                changed = tier is not None and old is not None and tier != old
                new = starts(old, tier)
                if changed and ts > now - 86400:
                    event(code, ts)["changes"].append(
                        dict(
                            horizon=h,
                            from_tier=old,
                            to_tier=tier,
                            score=v["score_" + h][i],
                            kind="direction"
                            if new
                            else "neutral"
                            if tier == 0
                            else "level",
                        )
                    )
                state, closed = faded_step(state, ts, mids[i], tier, new, gap)
                if closed:
                    fades[code, h].append(closed)
                if tier and (changed or ts in kept):
                    status, offset, price, move = outcome(labels, mids, i, tier, secs)
                    if ts in kept:
                        series.append(
                            [
                                kept[ts],
                                status,
                                offset,
                                price,
                                round(move, 6) if move is not None else None,
                            ]
                        )
                    if changed and i >= first:
                        row = (tier, status, move, ts)
                        data[code, h, "level_change"].append(row)
                        if new:
                            data[code, h, "new_direction"].append(row)
            if state and state.get("neutral"):
                fades[code, h].append(dict(state, status="waiting"))
            history["items"][code]["o" + h[:-1]] = series
    ordered = sorted(events.values(), key=lambda x: (-x["ts"], x["item"]))
    last = {e["item"]: e["ts"] for e in reversed(ordered)}
    last_strong = {
        e["item"]: e["ts"]
        for e in reversed(ordered)
        if any(abs(c["to_tier"]) == 2 for c in e["changes"])
    }
    periods = {}
    codes = list(log["items"])
    for period, days in (("7d", 7), ("30d", 30), ("all", 180)):
        start = max(labels[0], lower, now - days * 86400)
        block = periods[period] = dict(
            coverage_start_ts=start,
            coverage_end_ts=now,
            retention_limited=lower < labels[0] or lower < now - 180 * 86400,
            model_version=(log.get("model_spec") or {}).get("version"),
            items={},
        )
        for code in [*codes, "all_items"]:
            keys = codes if code == "all_items" else [code]
            by_h = block["items"][code] = {}
            for h in HORIZONS:
                sect = by_h[h] = {}
                for method in ("new_direction", "level_change"):
                    rows = [
                        r for k in keys for r in data[k, h, method] if r[3] >= start
                    ]
                    sect[method] = dict(
                        all_signals=summary(rows),
                        levels={
                            str(n): summary([r for r in rows if r[0] == n])
                            for n in (2, 1, -1, -2)
                        },
                    )
                sect["after_fade"] = dict(
                    faded_summary(
                        [r for k in keys for r in fades[k, h] if r["emit"] >= start],
                        now,
                    ),
                    incomplete_coverage=bool(
                        not log.get("fade_carry") and lower < labels[0]
                    ),
                )
    return dict(
        timestamp=now,
        events=ordered,
        last_event_ts_by_item=last,
        last_strong_ts_by_item=last_strong,
        periods=periods,
        hot_vol_events_since_ts=hot_since,
    )
