"""Offline, point-in-time research. Nothing here is used for live scores."""

import argparse
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from datetime import datetime
import gzip
import hashlib
import json
from pathlib import Path
from statistics import correlation, mean, median
import sys
import tarfile
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.analyzers.analytics import AnalyticsAnalyzer
from src.forecast_results import GAP, mid_ticks, movement, starts
from src.research_archive import execute, read

LEGACY_CUTOFF = "2026-12-20T21:03:47+00:00"
BUDGETS = (500, 1000, 5000, 10000)
MODES = ("new_direction", "level_change", "spaced", "all_bars")
FADE_HOURS = (1, 3, 6, 7, 12, 24)


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def segments(root, cache, download, first, last):
    """Read members in place. Never extract paths from a tar archive."""
    manifest = read(root / "manifest.json", {"files": {}})
    assets = defaultdict(dict)
    for key, d in sorted(manifest["files"].items()):
        if d["max_ts"] < first or d["min_ts"] > last:
            continue
        if (
            key != f"{d['kind']}/{d['day']}.json.gz"
            or ".." in key
            or d["kind"] not in ("l2", "trades", "traces")
        ):
            raise ValueError("Invalid archive path")
        if d["location"] == "hot":
            path = root / key
            if sha(path) != d["sha256"]:
                raise ValueError("Corrupt " + key)
            yield d["kind"], read(path)
        else:
            assets[d["asset_name"]][key] = d
    for name, entries in assets.items():
        d = next(iter(entries.values()))
        tag = d["release_tag"]
        if (
            not tag.startswith("research-archive-")
            or not all(c.isalnum() or c == "-" for c in tag)
            or name != tag + ".tar.gz"
        ):
            raise ValueError("Invalid release asset")
        path = cache / name
        if not path.exists() and download:
            cache.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".part")
            url = f"https://github.com/1nAir/WEwr/releases/download/{tag}/{name}"
            urllib.request.urlretrieve(url, tmp)
            if sha(tmp) != d["asset_sha256"]:
                raise ValueError("Invalid download")
            tmp.replace(path)
        if sha(path) != d["asset_sha256"]:
            raise ValueError("Corrupt " + name)
        with tarfile.open(path, "r:gz") as tar:
            for key, row in entries.items():
                member = tar.getmember(key)
                if not member.isfile():
                    raise ValueError("Expected regular gzip member")
                body = tar.extractfile(member).read()
                if hashlib.sha256(body).hexdigest() != row["sha256"]:
                    raise ValueError("Corrupt " + key)
                yield row["kind"], json.loads(gzip.decompress(body))


def archive_data(args, labels, codes):
    # Retain only replay inputs, discard per-owner summaries and model diagnostics.
    books = defaultdict(dict)
    trades = defaultdict(list)
    traces = defaultdict(dict)
    counts = Counter()
    for kind, rows in segments(
        args.data_dir / "research_daily",
        args.archive_dir,
        args.download,
        labels[0] - 1800,
        labels[-1] + 1200,
    ):
        counts[kind] += len(rows)
        for row in rows:
            ts = row["ts"]
            for code in codes:
                item = row["items"].get(code)
                if not item:
                    continue
                if kind == "traces":
                    traces[code][ts] = (
                        row.get("build_done_ts"),
                        row.get("model_version_id"),
                        item.get("shadow", {}),
                    )
                elif kind == "l2" and args.execution:
                    books[code][ts] = {k: item[k] for k in ("b", "s", "truncated")}
                    books[code][ts]["partial"] = bool(row.get("failed_owners"))
                elif kind == "trades" and args.execution:
                    trades[code].append(
                        (ts, item.get("offer_age_p50_sec"), item["minutes"])
                    )
    return books, trades, traces, counts


def observe(times, values, target):
    i = bisect_left(times, target)
    while i < len(times) and times[i] <= target + 1200:
        if values[i] is not None:
            return i
        i += 1
    return None


def rank_ic(pairs):
    if len(pairs) < 3:
        return None
    x, y = zip(*pairs)
    if len(set(x)) < 2 or len(set(y)) < 2:
        return None
    return correlation(x, y, method="ranked")


def smooth(sig, code, ts, h, field):
    t = sig["labels"]
    end = bisect_right(t, ts)
    start = bisect_left(t, ts - (2250 if h == 6 else 4950))
    arr = sig["items"].get(code, {}).get(field, [])
    vals = [x for x in arr[start:end] if x is not None]
    return mean(vals) if vals else None


def quotes(item):
    return [mid_ticks(b, a) for b, a in zip(item["best_bid"], item["best_ask"])]


def early(sig, count):
    times = sig["labels"][:count]
    results = {}
    for h in [6, 24]:
        groups = defaultdict(list)
        for code, item in sig["items"].items():
            # Reproduce the audit's original positive-both-sides filter as a
            # separate cohort. The release additionally rejects crossed quotes.
            mids = quotes(item)[:count]
            legacy = [
                a + b if a and b and min(a, b) > 0 else None
                for a, b in zip(item["best_bid"][:count], item["best_ask"][:count])
            ]
            for i, t in enumerate(times):
                a, b = bisect_left(times, t + 900), bisect_left(times, t + h * 3600)
                if (
                    b < len(times)
                    and times[a] <= t + 2100
                    and times[b] <= t + h * 3600 + 1200
                    and legacy[a]
                    and legacy[b]
                ):
                    x = smooth(sig, code, t, h, "bp_h1")
                    if x is not None:
                        for g in ("all", AnalyticsAnalyzer._item_group(code)):
                            groups["audit_" + g].append((x, legacy[b] / legacy[a] - 1))
                j = observe(times, mids, t + 900)
                k = observe(times, mids, t + h * 3600)
                x = smooth(sig, code, t, h, "bp_h1")
                if j is not None and k is not None and x is not None:
                    pair = (x, mids[k] / mids[j] - 1)
                    for g in ("all", AnalyticsAnalyzer._item_group(code)):
                        groups[g].append(pair)
        results[h] = {g: dict(n=len(p), ic=rank_ic(p)) for g, p in groups.items()}
    return dict(first=times[0], last=times[-1], snapshots=len(times), scores=results)


def peak(times, mids, i, end, sign):
    """Strict right boundary. A quote after the deadline cannot be a peak."""
    last = i
    best = None
    incomplete = times[-1] < end
    for j in range(i + 1, bisect_right(times, end)):
        if not mids[j]:
            incomplete = True
            continue
        if times[j] - times[last] > GAP:
            incomplete = True
        last = j
        change = sign * (mids[j] - mids[i])
        best = change if best is None else max(best, change)
    return dict(
        peak_pct=best * 100 / mids[i] if best is not None else None,
        reached=best is not None and best * 100000 > mids[i],
        incomplete=incomplete or end - times[last] > GAP,
    )


def path_after_neutral(t, mids, tiers, i, sign):
    if not mids[i]:
        return {"reason": "no_entry"}
    j = i + 1
    while j < len(t):
        if t[j] - t[j - 1] > GAP or tiers[j] is None or not mids[j]:
            return {"reason": "gap"}
        if tiers[j] == 0:
            break
        if tiers[j] * sign < 0:
            return {"reason": "reversal", "ts": t[j]}
        j += 1
    if j == len(t):
        return {"reason": "active"}
    result = dict(
        neutral_ts=t[j],
        flat_until_neutral=all(not movement(mids[i], m) for m in mids[i : j + 1]),
        windows={},
    )
    for hours in FADE_HOURS:
        end = t[j] + 3600 * hours
        k = observe(t, mids, end)
        last = j
        positive = 0
        first = None
        gap = False
        same = opposite = False
        for n in range(j + 1, bisect_right(t, end)):
            if not mids[n] or t[n] - t[last] > GAP:
                gap = True
                break
            if sign * movement(mids[i], mids[last]) > 0:
                positive += t[n] - t[last]
            if sign * movement(mids[i], mids[n]) > 0 and first is None:
                first = t[n]
            same |= sign * (tiers[n] or 0) > 0
            opposite |= sign * (tiers[n] or 0) < 0
            last = n
        result["windows"][hours] = dict(
            first_positive_ts=first,
            positive_sec=positive,
            gap=gap or end - t[last] > GAP,
            same_signal=same,
            opposite_signal=opposite,
            signed_move_pct=100 * sign * (mids[k] / mids[i] - 1)
            if k is not None and not gap
            else None,
        )
    return result


def fifo_bounds(book, tape, entry, end, sign, q):
    # A passive buy joins the bid queue. A passive sale joins the ask queue.
    tick, ahead, *_ = book["b" if sign > 0 else "s"][0]
    confirmed = possible = 0
    age = []
    for ts, median_age, minutes in tape:
        if not entry < ts <= end:
            continue
        if median_age is not None:
            age.append(median_age)
        for minute, p, side, count, qty, money, lo, hi, first, last, *_ in minutes:
            if p != tick or last <= entry or first > end:
                continue
            if (
                side == ("sell" if sign > 0 else "buy")
                and first > entry
                and last <= end
            ):
                confirmed += qty
            possible += qty
    return dict(
        queue_ahead=ahead,
        conservative_qty=min(q, max(0, confirmed - ahead)),
        optimistic_qty=min(q, possible),
        median_of_offer_age_p50_sec=median(age) if age else None,
    )


def execution(t, tiers, i, sign, target, budget, book_times, books, tape):
    k = bisect_left(book_times, t[i])
    if k == len(book_times) or book_times[k] > min(t[i] + 1200, target):
        return dict(reason="missing_entry")
    entry = book_times[k]
    book = books[entry]
    if (
        book["partial"]
        or not book["b"]
        or not book["s"]
        or book["b"][0][0] > book["s"][0][0]
    ):
        return dict(reason="incomplete_book")
    buy = sign > 0
    opened = execute(
        book["s" if buy else "b"],
        budget_btc=budget,
        is_buy=buy,
        truncated=book["truncated"],
    )
    q = opened["filled_qty"]
    j = bisect_right(t, entry) - 1
    result = dict(
        entry_ts=entry, entry=opened, stale_at_entry=sign * (tiers[j] or 0) <= 0
    )
    if not q:
        return result
    result["fifo"] = fifo_bounds(book, tape, entry, target, sign, q)

    def close(b):
        return execute(
            b["b" if buy else "s"],
            mode="qty_pcs",
            qty_pcs=q,
            is_buy=not buy,
            truncated=b["truncated"],
        )

    baseline = close(book)
    result["initial_exit"] = baseline
    last = entry
    previous_positive = False
    result["positive_sec"] = 0
    last_signal = j
    for n in range(k + 1, bisect_right(book_times, target + 1200)):
        ts = book_times[n]
        b = books[ts]
        if (
            ts - last > GAP
            or b["partial"]
            or not b["b"]
            or not b["s"]
            or b["b"][0][0] > b["s"][0][0]
        ):
            result["gap"] = True
            break
        closed = close(b)
        if previous_positive:
            result["positive_sec"] += min(target, ts) - last
        last = ts
        if not closed["is_complete"]:
            if ts >= target:
                result["exit"] = closed
                break
            previous_positive = False
            continue
        pnl = sign * (closed["filled_btc"] - opened["filled_btc"])
        previous_positive = pnl > 0
        quote_shift = (
            sign * (closed["filled_btc"] - baseline["filled_btc"])
            if baseline["is_complete"]
            else None
        )
        state = dict(
            ts=ts, hold_sec=ts - entry, pnl_btc=pnl, exit_change_btc=quote_shift, qty=q
        )
        idx = bisect_right(t, ts) - 1
        for s in range(last_signal + 1, idx + 1):
            if tiers[s] and tiers[s] != tiers[s - 1]:
                result.setdefault(
                    "reversal_exit" if sign * tiers[s] < 0 else "same_signal", state
                )
        last_signal = idx
        if ts <= target:
            if pnl > 0:
                result.setdefault("first_profit", state)
            if quote_shift:
                result.setdefault("favorable" if quote_shift > 0 else "adverse", state)
        if ts >= target:
            result.update(exit=closed, final=state, full=opened["is_complete"])
            break
    return result


def version_at(log, ts):
    history = log.get("spec_history", [])
    versions = [v for v in history if v["effective_ts"] <= ts]
    return (
        versions[-1]["spec"].get("version")
        if versions
        else "pre_history"
        if history
        else log.get("model_spec", {}).get("version", "unknown")
    )


def candidates(sig, log, traces, code, i, h):
    t = log["labels"][i]
    item = log["items"][code]
    shadow = traces[code].get(t, (None, None, {}))[2]
    mins = 45 if h == 6 else 90
    values = {f"score_{m}h": item[f"score_{m}h"][i] for m in [6, 24]}
    for name, field in [("smooth", "bp_h1"), ("clean", "bp_h1_clean")]:
        key = f"bp_h1_{name}_{mins}m"
        values[name] = shadow[key] if key in shadow else smooth(sig, code, t, h, field)
    return values


def candidate_report(groups):
    output = {}
    for key, bars in groups.items():
        stats = defaultdict(list)
        spaced = defaultdict(list)
        n = windows = 0
        next_ts = -1
        for ts, (end, rows) in sorted(bars.items()):
            if len(rows) < 3:
                continue
            correlations = {
                k: rank_ic([(x[k], y) for x, y in rows]) for k in rows[0][0]
            }
            if None in correlations.values():
                continue
            n += len(rows)
            independent = ts > next_ts
            if independent:
                next_ts = end
                windows += 1
            for k, v in correlations.items():
                stats[k].append(v)
                if independent:
                    spaced[k].append(v)
        output[key] = dict(
            pairs=n,
            non_overlapping_windows=windows,
            snapshots=len(next(iter(stats.values()), [])),
            mean_cross_section_ic={k: mean(v) for k, v in stats.items()},
            spaced_cross_section_ic={k: mean(v) for k, v in spaced.items()},
        )
    return output


def replay(args, stream):
    sig = read(args.data_dir / "signal_history.json.gz")
    log = read(args.data_dir / "forecast_log.json.gz")
    times = log["labels"]
    codes = args.item or list(log["items"])
    books, tapes, traces, archive = archive_data(args, times, codes)
    report = dict(
        archive_snapshots=archive,
        forecast_snapshots=len(times),
        signal_snapshots=len(sig["labels"]),
        first=times[0],
        last=times[-1],
        cutoff=args.after,
        exploratory=args.after is None,
    )
    if args.early:
        report["early"] = early(sig, args.early)
    totals = defaultdict(Counter)
    holds = defaultdict(list)
    exposure = defaultdict(dict)
    comparisons = defaultdict(dict)
    versions = [version_at(log, t) for t in times]
    for code in codes:
        item = log["items"][code]
        mids = quotes(item)
        book_times = sorted(books[code])
        tape = sorted(tapes[code])
        for model in args.models:
            tiers = item[f"tier_{model}h"]
            eligible = [
                i
                for i, t in enumerate(times)
                if (args.after is None or t > args.after)
                and (args.version is None or versions[i] == args.version)
            ]
            if args.limit:
                eligible = eligible[-args.limit :]
            for hours in args.hours or [model]:
                h = hours * 3600
                features = {
                    i: candidates(sig, log, traces, code, i, model) for i in eligible
                }
                for lag in args.lags:
                    if lag * 60 >= h:
                        continue
                    next_start = -1
                    for i in eligible:
                        ts = times[i]
                        version = versions[i]
                        target = ts + h
                        tag = f"{version}/{model}h/{hours}h/{lag}m"
                        exposure[tag][code] = (exposure[tag].get(code, (ts,))[0], ts)
                        tier = tiers[i]
                        prev = (
                            tiers[i - 1]
                            if i
                            and times[i] - times[i - 1] <= GAP
                            and versions[i - 1] == version
                            else None
                        )
                        j = observe(times, mids, ts + lag * 60)
                        k = observe(times, mids, target)
                        if lag == 0 and not mids[i]:
                            j = None
                        valid = j is not None and k is not None and times[j] < target
                        if valid and all(v is not None for v in features[i].values()):
                            for group in ("all", AnalyticsAnalyzer._item_group(code)):
                                bars = comparisons[tag + "/" + group]
                                end, rows = bars.setdefault(ts, (times[k], []))
                                rows.append((features[i], mids[k] / mids[j] - 1))
                                bars[ts] = (max(end, times[k]), rows)
                        if not tier:
                            continue
                        modes = ["all_bars"]
                        if starts(prev, tier):
                            modes.append("new_direction")
                        if prev is not None and tier != prev:
                            modes.append("level_change")
                        if ts > next_start:
                            modes.append("spaced")
                            next_start = times[k] if k is not None else target + 1200
                        modes = [m for m in modes if m in args.modes]
                        if not modes:
                            continue
                        sign = 1 if tier > 0 else -1
                        state = "missing" if times[-1] > target + 1200 else "pending"
                        if j is None or times[j] >= target:
                            state = "no_entry"
                        elif valid:
                            state = {1: "match", 0: "flat", -1: "miss"}[
                                sign * movement(mids[j], mids[k])
                            ]
                        row = dict(
                            code=code,
                            emit_ts=ts,
                            tier=tier,
                            model=model,
                            hours=hours,
                            lag_min=lag,
                            version=version,
                            modes=modes,
                            status=state,
                            target_ts=target,
                            observed_ts=times[k] if k is not None else None,
                        )
                        if j is not None:
                            row.update(
                                entry_ts=times[j],
                                mid_in=mids[j] / 2000,
                                stale=sign * (tiers[j] or 0) <= 0,
                            )
                        if valid:
                            row.update(
                                mid_out=mids[k] / 2000,
                                move_pct=100 * (mids[k] / mids[j] - 1),
                            )
                            row["signed_move_pct"] = sign * row["move_pct"]
                            for delay in (1, 4):
                                later = observe(times, mids, target + delay * 3600)
                                if later is None:
                                    continue
                                good = movement(mids[j], mids[later]) * sign > 0
                                row[f"late_{delay}h"] = (
                                    "gained"
                                    if good and state != "match"
                                    else "lost"
                                    if not good and state == "match"
                                    else "unchanged"
                                )
                        if (
                            "new_direction" in modes
                            and j is not None
                            and times[j] < target
                        ):
                            row.update(
                                peak(times, mids, i, target, sign) if mids[i] else {}
                            )
                            if lag == 0:
                                row["fade"] = path_after_neutral(
                                    times, mids, tiers, i, sign
                                )
                            if args.execution:
                                row["execution"] = {}
                                for budget in args.budgets:
                                    result = execution(
                                        times,
                                        tiers,
                                        j,
                                        sign,
                                        target,
                                        budget,
                                        book_times,
                                        books[code],
                                        tape,
                                    )
                                    row["execution"][budget] = result
                                    q = result.get("entry", {}).get("filled_qty")
                                    if not q:
                                        continue
                                    # Same entry and Q for all alternative exit times.
                                    exits = {
                                        "+1h": target + 3600,
                                        "+4h": target + 14400,
                                    }
                                    if row.get("fade", {}).get("neutral_ts"):
                                        exits.update(
                                            {
                                                f"neutral+{n}h": row["fade"][
                                                    "neutral_ts"
                                                ]
                                                + n * 3600
                                                for n in FADE_HOURS
                                            }
                                        )
                                    for name, deadline in exits.items():
                                        alt = execution(
                                            times,
                                            tiers,
                                            j,
                                            sign,
                                            deadline,
                                            budget,
                                            book_times,
                                            books[code],
                                            tape,
                                        )
                                        result[name] = dict(
                                            final=alt.get("final"),
                                            first_profit=alt.get("first_profit"),
                                            gap=alt.get("gap", False),
                                            positive_sec=alt.get("positive_sec"),
                                        )
                        for mode in modes:
                            c = totals[tag + "/" + mode]
                            c[state] += 1
                            c["stale"] += int(row.get("stale", False))
                            for d in (1, 4):
                                key = f"late_{d}h"
                                if key in row:
                                    c[key + "_" + row[key]] += 1
                            if "reached" in row:
                                c[
                                    "peak_incomplete"
                                    if row["incomplete"]
                                    else "peak_reached"
                                    if row["reached"]
                                    else "peak_missed"
                                ] += 1
                            for b, result in row.get("execution", {}).items():
                                c[f"attempted_{b}"] += 1
                                c[f"full_{b}"] += int(result.get("full", False))
                                c[f"stale_{b}"] += int(
                                    result.get("stale_at_entry", False)
                                )
                                if result.get("full"):
                                    holds[tag, mode, b, code].append(
                                        (result["entry_ts"], result["final"]["ts"])
                                    )
                        if stream:
                            stream.write(json.dumps(row, separators=(",", ":")) + "\n")
    report["counts"] = totals
    for (tag, mode, b, code), intervals in holds.items():
        counts = totals[tag + "/" + mode]
        start, end = exposure[tag][code]
        until = start
        for left, right in sorted(intervals):
            counts[f"capital_sec_{b}"] += max(0, min(right, end) - max(left, until))
            until = max(until, right)
        counts[f"opportunity_sec_{b}"] = sum(
            max(0, z - a) for a, z in exposure[tag].values()
        )
        if n := counts[f"opportunity_sec_{b}"]:
            counts[f"capital_time_share_{b}"] = counts[f"capital_sec_{b}"] / n
    report["common_candidates"] = candidate_report(comparisons)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("data_store"))
    parser.add_argument("--archive-dir", type=Path, default=Path(".cache/research"))
    parser.add_argument(
        "--download",
        action="store_true",
        help="Download missing release assets to cache",
    )
    parser.add_argument(
        "--early",
        type=int,
        help="Also test first N raw snapshots without reconstructed forecasts",
    )
    parser.add_argument(
        "--models", type=int, nargs="+", choices=[6, 24], default=[6, 24]
    )
    parser.add_argument(
        "--hours", type=int, nargs="+", choices=[1, 3, 6, 12, 24, 48, 72]
    )
    parser.add_argument(
        "--lags",
        type=int,
        nargs="+",
        choices=[0, 10, 15, 30, 60],
        default=[0, 10, 15, 30, 60],
    )
    parser.add_argument("--modes", nargs="+", choices=MODES, default=MODES)
    parser.add_argument("--item", nargs="+")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--version")
    parser.add_argument("--execution", action="store_true")
    parser.add_argument("--budgets", type=int, nargs="+", default=BUDGETS)
    parser.add_argument("--oot", choices=["december", "new"])
    parser.add_argument(
        "--frozen-after",
        help="Timezone-aware cutoff after last inspected data and rule freeze",
    )
    parser.add_argument("--rows", type=Path, help="Detailed records (JSON lines)")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    args.after = None
    if args.oot == "december":
        if args.execution:
            parser.error("L2 execution requires a separate freeze date")
        args.after = datetime.fromisoformat(LEGACY_CUTOFF).timestamp()
    if args.oot == "new":
        if not args.frozen_after:
            parser.error("Specify --frozen-after for newly frozen hypotheses")
        cutoff = datetime.fromisoformat(args.frozen_after)
        if not cutoff.tzinfo or cutoff <= datetime.fromisoformat(LEGACY_CUTOFF):
            parser.error("Invalid OOT boundary")
        args.after = cutoff.timestamp()
    if args.frozen_after and args.oot != "new":
        parser.error("Use --oot new with --frozen-after")
    if args.oot and args.early:
        parser.error("Early data are development only")
    if args.hours and all(l >= h * 60 for h in args.hours for l in args.lags):
        parser.error("Entry must precede the target")
    if args.rows:
        with args.rows.open("x", encoding="utf8") as stream:
            report = replay(args, stream)
    else:
        report = replay(args, None)
    data = json.dumps(report, indent=2, allow_nan=False)
    if args.out:
        args.out.write_text(data, encoding="utf8")
    else:
        print(data)


if __name__ == "__main__":
    main()
