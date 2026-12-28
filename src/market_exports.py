"""Time-aligned views built from market snapshots, before client-side sampling."""

from bisect import bisect_left
from collections import defaultdict
from datetime import datetime, timedelta

from src import config
from src.research_archive import dump, read, epoch
from src.signal_paths import pair_ticks


def split_scan(fetched, old, updated, t):
    """Do not advance past an execution that arrived during the scan."""
    # Keep data-only jobs independent of the API client's dependencies.
    from src.transaction_collector import trade_time

    future = set()
    rows = {}
    for r in fetched:
        if trade_time(r["createdAt"]) > t:
            future.add(r["itemCode"])
        else:
            rows[r["_id"]] = r
    for code in future:
        boundary = old[code]
        last = trade_time(boundary["createdAt"])
        ids = set(boundary["ids"])
        for r in rows.values():
            if r["itemCode"] != code:
                continue
            stamp = trade_time(r["createdAt"])
            if stamp > last:
                ids = set()
                last = stamp
            if stamp == last:
                ids.add(r["_id"])
        updated[code] = dict(createdAt=last.isoformat(), ids=sorted(ids))
    return list(rows.values())


def top_shares(buy, sell, total):
    def pct(values):
        return (
            round(100 * sum(sorted(values, reverse=True)[:3]) / total, 1)
            if total
            else None
        )

    return dict(
        top3_buyers_money_share_pct=pct(buy), top3_sellers_money_share_pct=pct(sell)
    )


def diff(a, b):
    return round(100 * (a / b - 1), 2) if a is not None and b and b > 0 else None


def compare(curr, prev, complete):
    return dict(
        turnover_delta_pct=diff(curr[0], prev[0]) if complete else None,
        pp_delta_pct=diff(curr[2], prev[2]) if complete else None,
        tx_delta_pct=diff(curr[3], prev[3]) if complete else None,
        reason="incomplete_prev_window"
        if not complete
        else "zero_base"
        if not prev[0]
        else None,
    )


def totals(rows):
    return [sum(values) for values in zip(*rows)] if rows else [0] * 4


def update_windows(root, snapshot, new_rows, daily):
    # Event timestamps are retained at full precision. Only the collector's
    # checkpoint-deduplicated increment is appended to the previous buffer.
    now = datetime.fromisoformat(snapshot["trade_scan_started_at"])
    stop = now.timestamp()
    file = root / "trade_rolling_48h.json.gz"
    previous = read(file, {})
    if previous.get("end", 0) > stop:
        raise ValueError("Rolling window timestamp regression")
    rows = defaultdict(dict)
    for code, events in previous.get("items", {}).items():
        for ts, *values in events:
            if stop - 172800 < ts <= stop:
                rows[code][ts] = values
    increment = new_rows if previous else snapshot["raw_trades"]
    if previous.get("end") != stop:
        for tx in {r["_id"]: r for r in increment}.values():
            ts = epoch(tx["createdAt"])
            if not stop - 172800 < ts <= stop:
                continue
            code = tx["itemCode"]
            q = tx["quantity"]
            target = rows[code].setdefault(ts, [0, 0, 0, 0])
            target[0] += round(tx["money"] * 1000)
            target[1] += q
            target[2] += q * config.ALL_ITEMS_PP.get(code, 0)
            target[3] += 1
    coverage = max(previous.get("start", stop - 86400), stop - 172800)
    dump(
        file,
        dict(
            start=coverage,
            end=stop,
            units="milli-BTC,pcs,PP,count",
            items={
                code: [[ts, *v] for ts, v in group.items()]
                for code, group in rows.items()
            },
        ),
    )
    days_path = root / "daily_trade_totals.json"
    days = read(days_path, {})
    for day, items in daily.get("day_item_profiles", {}).items():
        days[day] = {}
        for code, levels in items.items():
            days[day][code] = totals(
                [
                    [
                        round(p["money"] * 1000),
                        p["units"],
                        p["units"] * config.ALL_ITEMS_PP.get(code, 0),
                        p.get("count", 1),
                    ]
                    for p in levels.values()
                ]
            )
        days[day]["market"] = totals(list(days[day].values()))
    days = {
        d: r
        for d, r in days.items()
        if d >= (now.date() - timedelta(days=180)).isoformat()
    }
    dump(days_path, days)
    for key, n in (("24h", 1), ("7d", 7), ("30d", 30), ("all", 0)):
        period = snapshot["periods"][key]
        if not n:
            period["comparison"] = dict(reason="not_applicable_all_time")
            continue
        if n == 1:
            end = stop
            complete = coverage <= stop - 172800
        else:
            end = now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
            dates = [
                (now.date() - timedelta(days=i + 1)).isoformat() for i in range(2 * n)
            ]
            complete = all(day in days for day in dates)
        past = {}
        for code, item in period["items"].items():
            past[code] = totals(
                [v for ts, v in rows[code].items() if ts <= stop - 86400]
                if n == 1
                else [days.get(d, {}).get(code, [0] * 4) for d in dates[n:]]
            )
            item["comparison"] = compare(
                [
                    round(item["total_money"] * 1000),
                    0,
                    item["total_pp"],
                    item["tx_count"],
                ],
                past[code],
                complete,
            )
        period["comparison"] = dict(
            end_ts=end,
            split_ts=end - n * 86400,
            start_ts=end - 2 * n * 86400,
            is_complete=complete,
            **compare(
                [
                    round(period["total_market_money"] * 1000),
                    0,
                    period["total_market_pp"],
                    period["total_market_tx"],
                ],
                totals(list(past.values())),
                complete,
            ),
        )


def average_price(item):
    """The file has the average rounded to 0.001. For the cheapest items half of that step is already 0.7% of the price."""
    money, units = item.get("total_money"), item.get("total_units")
    return money / units if money and units else item.get("vwap")


def enrich_trades(front, ob):
    for key, p in front.get("periods", {}).items():
        for code, item in p.get("items", {}).items():
            book = (ob or {}).get(code, {})
            b, a = book.get("best_bid"), book.get("best_ask")
            mid = (a + b) / 2 if pair_ticks(b, a) else None
            item.update(
                market_share_pct=round(
                    100 * item["total_money"] / p["total_market_money"], 2
                )
                if p.get("total_market_money")
                else None,
                mid_vs_vwap_pct=diff(mid, average_price(item)),
                mid_vs_poc_pct=diff(mid, item.get("poc_price")),
            )


def pick(row, keys):
    return {k: row[k] for k in keys if k in row}


# The browser gets only what the screens read. The full data stays in data_store.
PARTICIPANT = ("id", "name", "type", "code", "avatar_url", "profile_url", "value", "sub_value")


def slim_participant(entry, with_orders):
    rows = []
    for row in entry.get("by_item") or []:
        out = pick(row, ("item", "units", "pp", "money", "avg_price"))
        if with_orders:
            out["orders"] = [
                {"p": o.get("p", o.get("price")), "q": o.get("q", o.get("quantity"))}
                for o in row.get("orders") or []
            ]
        rows.append(out)
    return {**pick(entry, PARTICIPANT), "by_item": rows}


def slim_boards(source, live):
    # Longer periods show the average price of each day instead, from leaderboard_days.json.
    def board(lists, name, spare, with_orders=True):
        return [
            slim_participant(e, with_orders) for e in lists.get(name) or lists.get(spare) or []
        ]

    depth = source.get("live_depth") or {}
    return dict(
        live_depth={name: board(depth, name, "") for name in live},
        trades={
            period: {
                side: board(lists, side, side + "_money", period == "24h")
                for side in ("top_buyers", "top_sellers")
            }
            for period, lists in (source.get("trades") or {}).items()
        },
    )


def slim_leaderboards(boards):
    """One list per board. Other orderings of the same people are left out."""
    out = {
        k: v for k, v in boards.items() if k not in {"by_item", "global_pp", "unmanufactured"}
    }
    out["by_item"] = {
        code: slim_boards(source, ("top_sellers", "top_buyers"))
        for code, source in (boards.get("by_item") or {}).items()
    }
    out["global_pp"] = slim_boards(
        boards.get("global_pp") or {}, ("top_sellers_pp", "top_buyers_pp")
    )
    return out


def slim_trades(front):
    """Leaderboards show the buyers and sellers, trades_history.json draws the lines."""
    unused = {"top_buyers", "top_sellers", "sparkline_vwap"}

    def slim(item):
        out = {k: v for k, v in item.items() if k not in unused}
        out["price_profile"] = [
            pick(row, ("price", "units", "money")) for row in item.get("price_profile") or []
        ]
        return out

    codes = ((front.get("periods") or {}).get("24h") or {}).get("items") or {}
    return {
        **front,
        # Released copies of the site refuse the file without this list
        "items": {code: {} for code in codes},
        "periods": {
            key: {**p, "items": {c: slim(v) for c, v in (p.get("items") or {}).items()}}
            for key, p in (front.get("periods") or {}).items()
        },
    }


def slim_companies_history(history):
    """The history chart has items only. Countries stay in data_store."""
    return {k: v for k, v in history.items() if k not in {"countries", "countries_meta"}}


def spark(labels, series, days=7, target_points=42):
    if not labels:
        return dict(labels=[], span_hours=0, **{k: [] for k in series})
    start = bisect_left(labels, labels[-1] - days * 86400)
    span = labels[-1] - labels[start]
    points = [start]
    bucket = {}
    for i in range(start + 1, len(labels) - 1):
        k = (labels[i] - labels[start]) * (target_points - 2) // max(1, span)
        if len(labels) - start <= target_points:
            k = i
        bucket.setdefault(k, []).append(i)
    for group in bucket.values():
        points.append(group[len(group) // 2])
    if start < len(labels) - 1:
        points.append(len(labels) - 1)
    selected = []
    for i in points:
        if selected and any(
            labels[j] - labels[j - 1] > 21600 for j in range(selected[-1] + 1, i + 1)
        ):
            selected.append(None)
        selected.append(i)
    times = [
        labels[i]
        if i is not None
        else (labels[selected[j - 1]] + labels[selected[j + 1]]) // 2
        for j, i in enumerate(selected)
    ]
    return dict(
        labels=times,
        span_hours=round(span / 3600, 2),
        **{
            k: [v[i] if i is not None and i < len(v) else None for i in selected]
            for k, v in series.items()
        },
    )


def spread(b, a):
    return round(100 * (a - b) / b, 2) if a and b and a >= b > 0 else None


def fill_spread(hist, sig):
    labels = sig.get("labels", [])
    if not labels:
        return False
    changed = False
    for code, v in hist.get("items", {}).items():
        raw = sig.get("items", {}).get(code)
        if not raw or v.get("spread_backfilled"):
            continue
        series = v.setdefault("spread_pct", [None] * len(hist["labels"]))
        for i, t in enumerate(hist["labels"]):
            if series[i] is not None:
                continue
            j = bisect_left(labels, t)
            j = min(
                max(j - 1, 0), min(j, len(labels) - 1), key=lambda x: abs(labels[x] - t)
            )
            if abs(labels[j] - t) <= 120:
                series[i] = spread(raw["best_bid"][j], raw["best_ask"][j])
        v["spread_backfilled"] = True
        changed = True
    return changed


def company_delta(labels, series, item):
    if not labels:
        return {}
    i = min(range(len(labels)), key=lambda j: abs(labels[-1] - 259200 - labels[j]))
    ok = abs(labels[-1] - 259200 - labels[i]) <= 14400
    pp = series["pp_hr"][i] if ok and i < len(series.get("pp_hr", [])) else None
    count = (
        series["companies"][i] if ok and i < len(series.get("companies", [])) else None
    )
    return dict(
        delta_72h_base_ts=labels[i] if ok else None,
        delta_pp_72h_pct=diff(item.get("pp_hr"), pp),
        delta_companies_72h=item["companies"] - count
        if count is not None and item.get("companies") is not None
        else None,
    )


def forecast_wall(item):
    """Show resistance to the 24h move. Without direction, prefer the slower side."""
    tier = (item.get("forecast_24h") or {}).get("tier") or 0
    bid_hours = item.get("clear_buy_hrs")
    ask_hours = item.get("clear_sell_hrs")
    bid = tier < 0 or (
        tier == 0
        and bid_hours is not None
        and (ask_hours is None or bid_hours > ask_hours)
    )
    hours = bid_hours if bid else ask_hours
    if hours is None:
        return None
    return dict(
        side="bid" if bid else "ask",
        btc=item.get("buy_w2_btc" if bid else "sell_w2_btc"),
        clear_hrs=hours,
    )


def overview(meta, analytics, prof, books, trades, companies):
    data = dict(
        generated_at=meta["generated_at"], timestamps=meta["timestamps"], items={}
    )
    for code in config.ALL_MARKET_ITEMS:
        book = (books or {}).get(code, {})
        a = analytics.get("items", {}).get(code, {})
        p = (prof or {}).get(code, {})
        comp = companies.get(code, {})
        trade = trades.get("periods", {}).get("24h", {}).get("items", {}).get(code, {})
        bid, ask = book.get("best_bid"), book.get("best_ask")
        average = average_price(trade)

        def qty(side):
            rows = book.get(side, {}).get("ladder") or []
            return rows[0]["q"] if rows else None

        def fc(h):
            f = a.get("forecast_" + h) or {}
            return {
                k: f.get(k)
                for k in (
                    "tier",
                    "score",
                    "tier_age_sec",
                    "tier_age_lower_bound",
                    "dir_age_sec",
                    "tier_started_ts",
                    "dir_started_ts",
                    "dir_age_lower_bound",
                    "prev_tier",
                )
            }

        data["items"][code] = dict(
            bid=bid,
            ask=ask,
            mid=a.get("mid"),
            spread_pct=spread(bid, ask),
            spread_ticks=round((ask - bid) * 1000)
            if spread(bid, ask) != None
            else None,
            bid_top1_qty=qty("buy"),
            ask_top1_qty=qty("sell"),
            bp_h1=a.get("bp_h1"),
            wall=forecast_wall(a),
            walls={side: [a[key], a.get("clear_"+direction+"_hrs")]
                   if a.get(key) else None
                   for side,direction,key in (("bid","buy","buy_w2_btc"),("ask","sell","sell_w2_btc"))},
            vwap_24h=trade.get("vwap"),
            bid_vs_vwap_pct=diff(bid, average),
            ask_vs_vwap_pct=diff(ask, average),
            f6=fc("6h"),
            f24=fc("24h"),
            min_pp=p.get("min_pp"),
            max_pp=p.get("max_pp"),
            delta_pp_72h_pct=comp.get("delta_pp_72h_pct"),
        )
    return data


def build_watchlist_history(log, signals, history):
    from bisect import bisect_left, bisect_right
    from src.signal_paths import header

    labels = history["labels"]
    start = bisect_left(labels, labels[-1] - 604800) if labels else 0
    times = labels[start:]
    src = signals.get("labels", [])
    indices = [bisect_right(src, t) - 1 for t in times]
    out = header(log)
    out.update(labels=times, coverage_start_ts=times[0] if times else 0,
               gaps=[i-start for i in history.get("gaps", []) if i > start],
               thresholds=history["thresholds"], cal_groups=history["cal_groups"], items={})
    for code, row in history["items"].items():
        pressure = signals.get("items", {}).get(code, {}).get("bp_h1", [])
        data = {k:row[k][start:] for k in ("mid","s6","s24","t6","t24")}
        data["bp"] = [pressure[j] if 0 <= j < len(pressure) and t-src[j] <= 900 else None
                      for j,t in zip(indices, times)]
        if "w" in row:
            data["w"] = row["w"][start:]
        out["items"][code] = data
    return out
