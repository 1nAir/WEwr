"""Point-in-time, anonymous research snapshots. No calls to the game API."""

import gzip
import hashlib
import json
import os
import time
from bisect import bisect_right, bisect_left
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from statistics import mean

from src import config

BUDGETS = {500: "500", 1000: "1k", 5000: "5k", 10000: "10k", 25000: "25k"}
METRICS = [f"vwap_{s}_{tag}" for s in ("ask", "bid") for tag in BUDGETS.values()]
METRICS += [f"fill_{s}_{tag}" for s in ("ask", "bid") for tag in ("500", "5k")]
METRICS += [
    "interval_sec",
    "spread_ticks",
    "microprice",
    "ob_near_top1_buy_share_v2",
    "ob_near_top1_sell_share_v2",
]


def execute(
    ladder,
    *,
    mode="budget_btc",
    budget_btc=None,
    qty_pcs=None,
    is_buy=True,
    truncated=False,
):
    """Walk asks (buy) or bids (sell) in integer milli-coins and pieces."""
    by_qty = mode == "qty_pcs"
    if mode not in ("budget_btc", "qty_pcs") or (
        by_qty and not isinstance(qty_pcs, int)
    ):
        raise ValueError("Specify integer quantity or monetary budget")
    target = qty_pcs if by_qty else round((budget_btc or 0) * 1000)
    if target <= 0:
        raise ValueError("Positive execution target required")
    filled = amount = levels = 0
    remaining = target
    last = None
    reason = "empty_book"
    prev = None
    for row in ladder:
        p, q = (
            (round(row["p"] * 1000), int(row["q"]))
            if isinstance(row, dict)
            else row[:2]
        )
        if min(p, q) <= 0 or (prev and (prev > p if is_buy else prev < p)):
            raise ValueError("Invalid or unsorted ladder")
        prev = p
        reason = "insufficient_depth"
        take = min(q, remaining if by_qty else remaining // p)
        if take:
            filled += take
            amount += take * p
            levels += 1
            last = p / 1000
            remaining -= take if by_qty else take * p
        if not remaining:
            reason = "ok"
            break
        if take < q:
            reason = "dust_remainder"
            break
    else:
        if truncated:
            reason = "truncated_archive"
        elif not by_qty and filled and remaining < 1:
            reason = "dust_remainder"
    return dict(
        filled_qty=filled,
        filled_btc=amount / 1000,
        levels_used=levels,
        last_price=last,
        vwap=amount / (1000 * filled) if filled else None,
        remainder=remaining if by_qty else remaining / 1000,
        fill_pct=round(100 * (target - remaining) / target, 4),
        is_complete=bool(filled and reason in ("ok", "dust_remainder")),
        reason=reason,
    )


compute_execution_vwap = execute


def quantile(nums, pct):
    if not nums:
        return None
    x = (len(nums) - 1) * pct / 100
    i = int(x)
    return round(nums[i] + (nums[min(i + 1, len(nums) - 1)] - nums[i]) * (x - i), 4)


def epoch(value):
    try:
        dt = datetime.fromisoformat(value)
        return dt.timestamp() if dt.tzinfo else None
    except (ValueError, TypeError, OverflowError):
        return None


def share(part, total):
    return round(100 * part / total, 5) if total else None


def concentration(amounts):
    total = sum(amounts.values())
    values = sorted(amounts.values(), reverse=True)
    unknown = amounts.get(("unknown", ""), 0)
    org = sum(n for (typ, _), n in amounts.items() if typ not in ("user", "unknown"))
    return {
        **{f"top{k}_share": share(sum(values[:k]), total) for k in (1, 3, 5)},
        "hhi": round(sum((n / total) ** 2 for n in values), 7) if total else None,
        "unique_owners": len(values) - bool(unknown),
        "org_share": share(org, total),
        "unknown_owner_share": share(unknown, total),
    }


def book_side(orders, buy, ts):
    depth, counts, owners = Counter(), Counter(), defaultdict(set)
    extreme = Counter()
    pools = {
        z: Counter()
        for z in ("top1_tick", "band_1pct", "band_2pct", "band_5pct", "working_all")
    }
    ages = {"top1_tick": [], "band_1pct": []}
    best = (max if buy else min)((round(o["price"] * 1000) for o in orders), default=0)
    for o in orders:
        p, q = round(o["price"] * 1000), o["quantity"]
        if 2 * p < best if buy else p >= best * 2:
            extreme[p] += q
            continue
        who = (o["owner_type"], o["owner_id"])
        depth[p] += q
        counts[p] += 1
        owners[p].add(who)
        pools["working_all"][who] += p * q
        for n, zone in [
            (0, "top1_tick"),
            (1, "band_1pct"),
            (2, "band_2pct"),
            (5, "band_5pct"),
        ]:
            if abs(p - best) * 100 <= best * n:
                pools[zone][who] += p * q
                if zone in ages:
                    ages[zone].append(o)
    age_info = {}
    for z, orders_in_zone in ages.items():
        observed = [(o, epoch(o.get("createdAt"))) for o in orders_in_zone]
        valid = sorted(ts - v for _, v in observed if v and 0 < v <= ts)
        bounds = sorted(
            ts - o["first_seen"] for o, v in observed if not v and o.get("first_seen")
        )
        vals = valid or bounds
        age_info[z] = dict(
            age_source="createdAt"
            if valid
            else "first_seen_lower_bound"
            if bounds
            else "unavailable",
            median_age_sec=quantile(vals, 50),
            p90_age_sec=quantile(vals, 90),
            oldest_age_sec=max(vals, default=None),
            covered=len(vals),
            count=len(observed),
            lower_bound_count=len(bounds),
            new_orders_cnt=None,
            gone_orders_cnt=None,
            change_counts_reason="no_comparable_pair",
            observed_owners_both_runs_pct=None,
        )
    ladder = [
        [p, depth[p], counts[p], len(owners[p])] for p in sorted(depth, reverse=buy)
    ]
    ext = dict(
        qty=sum(extreme.values()),
        levels=len(extreme),
        btc=sum(p * q for p, q in extreme.items()) / 1000,
    )
    if not buy:
        ext["floor_btc"] = 2 * best * ext["qty"] / 1000
    return ladder, ext, {z: concentration(a) for z, a in pools.items()}, age_info


def build_book(codes, bids, asks, ts, expected, ok):
    result = dict(
        ts=ts,
        expected_owners=expected,
        ok_owners=ok,
        failed_owners=expected - ok,
        completeness_pct=share(ok, expected),
        unknown_owner_share=None,
        items={},
    )
    for code in codes:
        block = dict(
            ext={},
            concentration={},
            ages={},
            truncated=False,
            depth_coverage_btc={},
            tail_qty=0,
            tail_btc=0,
        )
        for side, orders in (("b", bids), ("s", asks)):
            ladder, ext, pools, age_info = book_side(
                orders.get(code, []), side == "b", ts
            )
            block[side] = ladder
            block["depth_coverage_btc"][side] = sum(p * q for p, q, *_ in ladder) / 1000
            block["ext"].update(
                {
                    side + "_" + ("nom_btc" if side == "s" and k == "btc" else k): v
                    for k, v in ext.items()
                }
            )
            block["concentration"][side] = pools
            block["ages"][side] = age_info
        result["items"][code] = block
    return result


def signal_extras(snapshot, block, duration):
    out = dict.fromkeys(METRICS)
    out["interval_sec"] = duration
    tops = []
    for side, key, field in (("b", "bid", "buy"), ("s", "ask", "sell")):
        levels = block.get(side)
        if levels is None:
            raw = snapshot.get(field, {}).get("ladder", [])
            levels = [
                [round(d["p"] * 1000), d["q"]] for d in raw if d.get("p") and d.get("q")
            ]
            if levels:
                best = levels[0][0]
                levels = [
                    r
                    for r in levels
                    if (2 * r[0] >= best if side == "b" else r[0] < 2 * best)
                ]
        if not levels:
            continue
        tops.append(levels[0][:2])
        for n, tag in BUDGETS.items():
            v = execute(levels, budget_btc=n, is_buy=side == "s")
            out[f"vwap_{key}_{tag}"] = round(v["vwap"], 8) if v["vwap"] else None
            if n in (500, 5000):
                out[f"fill_{key}_{tag}"] = v["fill_pct"]
        if block:
            out[f"ob_near_top1_{field}_share_v2"] = block["concentration"][side][
                "band_2pct"
            ]["top1_share"]
    if len(tops) == 2:
        (bid, bq), (ask, aq) = tops
        if bid <= ask:
            out["spread_ticks"] = ask - bid
            out["microprice"] = round((ask * bq + bid * aq) / ((bq + aq) * 1000), 9)
    return out


def entity(row, side):
    for suffix, kind in (
        ("MuId", "mu"),
        ("CountryId", "country"),
        ("PartyId", "party"),
        ("Id", "user"),
    ):
        if row.get(side + suffix):
            return kind, row[side + suffix]
    return "unknown", ""


def participants(rows):
    buyers = {entity(x, "buyer") for x in rows} - {("unknown", "")}
    sellers = {entity(x, "seller") for x in rows} - {("unknown", "")}
    return dict(buyers=len(buyers), sellers=len(sellers), unique=len(buyers | sellers))


def aggregate(rows, start, end, quotes, labels, fallback):
    prices, matrix, ages = Counter(), Counter(), []
    amounts = {s: {u: Counter() for u in ("btc", "qty")} for s in ("buyer", "seller")}
    sizes = {"btc": [], "qty": []}
    bins = [[0, 0] for _ in range(7)]
    stats = Counter()
    minutes = {}
    for r in rows:
        ts = epoch(r["createdAt"])
        q, m = int(r["quantity"]), round(r["money"] * 1000)
        if q <= 0 or not ts:
            continue
        p = round(m / q)
        prices[p] += q
        sizes["qty"].append(q)
        sizes["btc"].append(m / 1000)
        idx = bisect_left(labels, ts) - 1
        side = "unknown"
        if idx >= 0 and 0 < ts - labels[idx] <= 1800:
            b, a = quotes["best_bid"][idx], quotes["best_ask"][idx]
            if b and a and a >= b:
                diff = 2 * p - round((a + b) * 1000)
                side = "buy" if diff > 0 else "sell" if diff < 0 else "unknown"
        if side == "unknown":
            stats["unknown_side_btc"] += m
            stats["unknown_side_qty"] += q
        key = (int(ts // 60) * 60, p, side)
        v = minutes.setdefault(key, [0, 0, 0, q, q, ts, ts, 0, 0])
        v[0] += 1
        v[1] += q
        v[2] += m
        v[3:7] = min(q, v[3]), max(q, v[4]), min(v[5], ts), max(v[6], ts)
        types = []
        for offset, who in enumerate(amounts):
            owner = entity(r, who)
            types.append(owner[0])
            amounts[who]["btc"][owner] += m
            amounts[who]["qty"][owner] += q
            if owner[0] not in ("unknown", "user"):
                v[7 + offset] += m
        matrix["/".join(types)] += m
        created = epoch(r.get("offerCreatedAt"))
        if not r.get("offerCreatedAt"):
            stats["offer_age_missing_n"] += 1
        elif not created or ts < created:
            stats["offer_age_anomalies_n"] += 1
        else:
            age = ts - created
            ages.append(age)
            z = bins[bisect_right([60, 300, 900, 3600, 21600, 86400], age)]
            z[0] += q
            z[1] += m
    ages.sort()
    units, money = sum(prices.values()), sum(matrix.values())
    out = dict(
        start_ts=start,
        end_ts=end,
        duration_sec=end - start,
        is_fallback_window=fallback,
        tx_cnt=len(sizes["qty"]),
        sum_qty=units,
        sum_btc=money / 1000,
        vwap=money / (1000 * units) if units else None,
        poc_tick=prices.most_common(1)[0][0] if prices else None,
        matrix_types={k: v / 1000 for k, v in matrix.items()},
        unknown_side_btc=stats["unknown_side_btc"] / 1000,
        unknown_side_qty=stats["unknown_side_qty"],
        offer_age_missing_n=stats["offer_age_missing_n"],
        offer_age_anomalies_n=stats["offer_age_anomalies_n"],
        offer_age_valid_n=len(ages),
        offer_age_p50_sec=quantile(ages, 50),
        offer_age_p90_sec=quantile(ages, 90),
        offer_age_shares=[[share(q, units), share(m, money)] for q, m in bins],
    )
    for unit, values in sizes.items():
        values.sort()
        for n in (50, 90, 99):
            out[f"{unit}_p{n}"] = quantile(values, n)
        out[unit + "_max"] = max(values, default=None)
    for who, by_unit in amounts.items():
        out[who] = {u: concentration(c) for u, c in by_unit.items()}
    out["org_buy_btc"] = sum(v[7] for v in minutes.values()) / 1000
    out["org_sell_btc"] = sum(v[8] for v in minutes.values()) / 1000
    out["minutes"] = [
        [*k, *v[:2], v[2] / 1000, *v[3:7], v[7] / 1000, v[8] / 1000]
        for k, v in minutes.items()
    ]
    return out


def dump(path, payload):
    path.parent.mkdir(exist_ok=True, parents=True)
    part = path.with_suffix(path.suffix + ".part")
    data = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
    if path.suffix == ".gz":
        data = gzip.compress(data, compresslevel=5, mtime=0)
    part.write_bytes(data)
    part.replace(path)
    return dict(bytes_gz=len(data), sha256=hashlib.sha256(data).hexdigest())


def read(path, default=None):
    if not path.exists() and default is not None:
        return default
    data = path.read_bytes()
    return json.loads(gzip.decompress(data) if path.suffix == ".gz" else data)


def append_day(root, records, version, spec):
    """One writer under the data workflow lock. Validate previous data before append."""
    manifest = root / "manifest.json"
    index = read(
        manifest,
        dict(
            schema_version=1, files={}, versions={}, events_log=[], field_dictionary={}
        ),
    )
    index["versions"].setdefault(version, spec)
    fields = index["field_dictionary"]
    for key, formula in {
        "traces.publish_observed_ts": "First subsequent checkout observing that export (upper bound, not CDN time)",
        "traces.companies_available_ts": "First observed checkout of this company snapshot",
        "trades.items.*.minutes": "[event minute UTC, tick, inferred taker, count, pcs, BTC, min/max pcs, first/last event_ts, org buy/sell BTC], grouped at detection",
        "trades.items.*.offer_age_shares": "Pairs of pcs and money shares, edges at 60,300,900,3600,21600,86400 seconds",
        "l2.items.*.b": "Descending bid levels [milli-BTC tick, pcs, order count, owners]",
        "l2.items.*.s": "Ascending ask levels [milli-BTC tick, pcs, order count, owners]",
    }.items():
        fields.setdefault(
            key,
            dict(
                storage_path=key,
                source_or_formula=formula,
                effective_ts=next(iter(records.values()))["ts"],
                null_meaning="unobserved",
            ),
        )
    for unavailable in (
        "true_aggressor",
        "unfilled_queue_position",
        "order_cancel_time",
    ):
        fields.setdefault(
            unavailable,
            dict(
                source_or_formula="Unavailable from snapshots",
                storage_path=None,
                effective_ts=None,
                status="unavailable_in_source",
                null_meaning="not supplied",
            ),
        )
    for group, filename, names in (
        ("signal_history", "signal_history.json.gz", METRICS),
        ("forecast_log", "forecast_log.json.gz", ["is_hot_vol", "vol_1h_btc"]),
    ):
        for key in names:
            path = f"{group}.items.*.{key}"
            fields.setdefault(
                path,
                dict(
                    storage_path=filename + ":items.*." + key,
                    source_or_formula="signal_extras() from working levels"
                    if group == "signal_history"
                    else "observed 1h trades and Hot Vol rule",
                    effective_ts=next(iter(records.values()))["ts"],
                    null_meaning="no observation / legacy row",
                ),
            )
    for kind, record in records.items():
        ts = record["ts"]
        day = datetime.fromtimestamp(ts, timezone.utc).date().isoformat()
        key = f"{kind}/{day}.json.gz"
        path = root / key
        old = index["files"].get(key)
        if old and (
            old["location"] != "hot"
            or hashlib.sha256(path.read_bytes()).hexdigest() != old["sha256"]
        ):
            raise ValueError(f"Refusing to overwrite {key}")
        if not old and path.exists():
            raise ValueError(f"Unindexed {key}")
        rows = read(path, [])
        if rows and rows[-1]["ts"] >= ts:
            if rows[-1]["ts"] == ts:
                continue
            raise ValueError("Out of order archive")
        rows.append(record)
        index["files"][key] = dict(
            path=key,
            kind=kind,
            day=day,
            location="hot",
            records=len(rows),
            min_ts=rows[0]["ts"],
            max_ts=ts,
            **dump(path, rows),
        )
        describe(index["field_dictionary"], kind, record, ts)
    dump(manifest, index)


def describe(fields, kind, row, ts):
    """Keep the schema independent of item names and archive length."""

    def walk(path, value):
        if isinstance(value, dict):
            for key, child in value.items():
                name = (
                    "*"
                    if path.endswith(".items") or path.endswith(".matrix_types")
                    else key
                )
                walk(f"{path}.{name}", child)
        elif path not in fields:
            fields[path] = dict(
                storage_path=path,
                effective_ts=ts,
                source_or_formula={
                    "trades": "deduplicated executions / aggregate()",
                    "traces": "AnalyticsAnalyzer, production, signal history",
                    "l2": "public orders by owner before top-N / book_side()",
                }[kind],
                null_meaning="not observable, not applicable or insufficient history",
            )

    walk(kind, row)


def capture_orders(codes, bids, asks, successful, expected):
    """Cache is disposable. Fingerprints are linkable, never publish them in the archives."""
    ts = int(time.time())
    cache = os.getenv("ORDER_AGE_CACHE")
    prev = {}
    if cache:
        try:
            prev = read(Path(cache))
            if prev.get("schema") != 1 or not 0 < ts - prev["ts"] <= 1800:
                prev = {}
            if not isinstance(prev.get("owners"), list) or not isinstance(
                prev.get("orders"), dict
            ):
                prev = {}
            if any(not isinstance(x, str) for x in prev.get("owners", [])) or any(
                not isinstance(x, list)
                or len(x) != 6
                or not all(isinstance(y, str) for y in x[:3])
                or type(x[3]) is not int
                or not 0 < x[3] <= prev["ts"]
                for x in prev.get("orders", {}).values()
            ):
                prev = {}
        except (OSError, ValueError, TypeError, KeyError, AttributeError, EOFError):
            prev = {}

    def key(value):
        return hashlib.sha256(str(value).encode()).hexdigest()[:32]

    owners = {key(o) for o in successful}
    both = owners.intersection(prev.get("owners", []))
    previous = prev.get("orders", {})
    current = {}
    for side, source in (("b", bids), ("s", asks)):
        for code, orders in source.items():
            best = (max if side == "b" else min)(
                (o["price"] for o in orders), default=0
            )
            for o in orders:
                who = key((o["owner_type"], o["owner_id"]))
                tok = key((who, code, side, o["id"]))
                prior = previous.get(tok)
                first = (
                    prior[3]
                    if prior and prior[0] == who and isinstance(prior[3], int)
                    else ts
                )
                if prior:
                    o["first_seen"] = first
                current[tok] = [
                    who,
                    code,
                    side,
                    first,
                    o["price"] == best,
                    abs(o["price"] - best) <= best * 0.01,
                ]
    book = build_book(codes, bids, asks, ts, expected, len(successful))
    if both and previous and current and not previous.keys() & current.keys():
        # A complete key turnover cannot establish persistent identities.
        for block in book["items"].values():
            for side in block["ages"].values():
                for info in side.values():
                    info["change_counts_reason"] = "unstable_ids"
        both = set()
    if both:
        for rows, other, metric in (
            (current, previous, "new_orders_cnt"),
            (previous, current, "gone_orders_cnt"),
        ):
            counts = Counter()
            for k in rows.keys() - other.keys():
                who, code, side, _, top, near = rows[k]
                if who in both:
                    if top:
                        counts[code, side, "top1_tick"] += 1
                    if near:
                        counts[code, side, "band_1pct"] += 1
            for code, block in book["items"].items():
                for side, zones in block["ages"].items():
                    for zone, info in zones.items():
                        info[metric] = counts[code, side, zone]
                        info.update(
                            change_counts_reason=None,
                            observed_owners_both_runs_pct=share(len(both), expected),
                        )
    if cache:
        try:
            dump(
                Path(cache),
                dict(schema=1, ts=ts, owners=sorted(owners), orders=current),
            )
        except OSError:
            pass
    return book


def trace_item(model, fmap, stats, weights, thresholds, value):
    features = {}
    for name, w in weights:
        x = fmap[name][-1]
        mu, sd = stats[name]
        z = model._z_clip(x, mu, sd)
        features[name] = dict(
            x=x,
            z_raw=None if x is None else (x - mu) / sd if sd > 1e-9 else 0,
            z=z,
            contribution=None if z is None else z * w,
        )
    return dict(
        features=features,
        score_exact=value,
        distance_to_threshold=min(abs(t - value) for t in thresholds)
        if value is not None
        else None,
    )


def ages(log, code, horizon):
    labels = log["labels"]
    arr = log["items"][code]["tier_" + horizon]
    base = max(
        (
            v["effective_ts"]
            for v in log.get("spec_history", [])
            if v["effective_ts"] <= labels[-1]
        ),
        default=0,
    )
    out = {"prev_tier": None}
    for key in ("tier", "dir"):
        i = len(labels) - 1
        level = arr[i]
        if level is None or (key == "dir" and not level):
            out.update(
                {
                    key + "_age_sec": None,
                    key + "_started_ts": None,
                    key + "_age_lower_bound": False,
                }
            )
            continue
        lower = True
        while (
            i
            and labels[i - 1] >= base
            and labels[i] - labels[i - 1] <= 1800
            and arr[i - 1] is not None
        ):
            if arr[i - 1] != level if key == "tier" else arr[i - 1] * level <= 0:
                lower = False
                if key == "tier":
                    out["prev_tier"] = arr[i - 1]
                break
            i -= 1
        out.update(
            {
                key + "_age_sec": labels[-1] - labels[i],
                key + "_started_ts": labels[i],
                key + "_age_lower_bound": lower,
            }
        )
    return out


def observe_published(dest, analytics_ts, company_ts, observed):
    """Only annotate the staged copy. A later checkout proves an upper bound."""
    root = dest / "research_daily"
    if not (root / "manifest.json").exists():
        return
    manifest = read(root / "manifest.json")
    for key, d in manifest["files"].items():
        if (
            d["kind"] != "traces"
            or d["max_ts"] != analytics_ts
            or d["location"] != "hot"
        ):
            continue
        path = root / key
        if not path.exists():
            continue
        if hashlib.sha256(path.read_bytes()).hexdigest() != d["sha256"]:
            raise ValueError("Invalid prior trace")
        rows = read(path)
        if rows[-1].get("publish_observed_ts") is None and observed >= analytics_ts:
            rows[-1]["publish_observed_ts"] = observed
            d.update(dump(path, rows))
    if company_ts and company_ts <= observed:
        previous = manifest.get("last_company", {})
        if previous.get("ts") != company_ts:
            manifest["last_company"] = dict(ts=company_ts, available=observed)
    dump(root / "manifest.json", manifest)


class Run:
    """Ephemeral handoff between pipeline stages. Disabled for standalone UI rebuilds."""

    def __init__(self):
        self.book = None
        self.new = []
        self.scan_ok = False
        self.trace = {}

    def archive(self, log, an, sig, prof, comp, trades, sources):
        if not self.book:
            return
        ts = log["labels"][-1]
        labels = sig["labels"]
        start = labels[-2] if len(labels) > 1 else 0
        fallback = not 0 < ts - start <= 3600
        start = ts - 900 if fallback else start
        scan = epoch((trades or {}).get("trade_scan_started_at"))
        recent, detected = defaultdict(list), defaultdict(list)
        if self.scan_ok:
            for r in trades["raw_trades"]:
                recent[r["itemCode"]].append(r)
            for r in self.new:
                detected[r["itemCode"]].append(r)
        tape = dict(ts=ts, scan_ok=self.scan_ok, scan_cutoff=scan, items={})
        trace = self.trace
        run_id = os.getenv("GITHUB_RUN_ID", str(ts))
        for row in (tape, trace, self.book):
            row["run_id"] = run_id
        recipe = {code: d.get("needs", {}) for code, d in (prof or {}).items()}
        version = (
            log["model_spec"]["version"]
            + "-"
            + hashlib.sha256(json.dumps(recipe, sort_keys=True).encode()).hexdigest()[
                :10
            ]
        )
        last = read(
            Path(config.DATA_STORE_DIR) / "research_daily/manifest.json", {}
        ).get("last_company", {})
        trace.update(
            ts=ts,
            snap_ts=ts,
            sources_ts=sources,
            model_version_id=version,
            publish_observed_ts=None,
            companies_available_ts=last.get("available")
            if last.get("ts") == sources.get("companies")
            else None,
            new_companies_snapshot=bool(
                sources.get("companies")
                and last.get("available", sources["companies"]) > start
            ),
            battles={
                k: a[-1] for k, a in sig["battles"].items() if isinstance(a, list) and a
            },
        )
        for code, live in an["items"].items():
            hist = sig["items"][code]
            if self.scan_ok:
                rows = recent[code]
                inc = [r for r in rows if start < epoch(r["createdAt"]) <= ts]
                stats = aggregate(inc, start, ts, hist, labels, fallback)
                stats.pop("minutes")
                detected_stats = aggregate(
                    detected[code], start, ts, hist, labels, fallback
                )
                stats["minutes"] = detected_stats["minutes"]
                stats["detected_offer_age"] = {
                    key: value
                    for key, value in detected_stats.items()
                    if key.startswith("offer_age_")
                }
                stats["late_tx_cnt"] = sum(
                    epoch(r["createdAt"]) <= start for r in detected[code]
                )
                times = [(epoch(r["createdAt"]), r) for r in rows]
                stats["participants"] = {
                    str(seconds): participants(
                        [r for stamp, r in times if scan - seconds < stamp <= scan]
                    )
                    for seconds in (900, 3600, 21600, 86400)
                }
                stats.update(
                    {
                        k: live[k]
                        for k in (
                            "vol_1h_btc",
                            "vol_spike_x",
                            "vol_24h_btc",
                            "vol_24h_avg_hr",
                        )
                    }
                )
                stats["is_hot_vol"] = live["is_hot_anomaly"]
                tape["items"][code] = stats
            item = trace["items"][code]
            item["companies_snap_ts"] = sources.get("companies")
            item["raw"] = {
                k: hist[k][-1] for k in ("bp_h1", "bp_h5", "bp_h1_clean", "bp_h5_clean")
            }
            item["shadow"] = {}
            for mins, cut in ((45, 2250), (90, 4950)):
                for k, name in (("bp_h1", "smooth"), ("bp_h1_clean", "clean")):
                    vals = [
                        v
                        for v in hist[k][bisect_right(labels, ts - cut - 1) :]
                        if v is not None
                    ]
                    item["shadow"][f"bp_h1_{name}_{mins}m"] = (
                        mean(vals) if vals else None
                    )
                    if name == "smooth":
                        item[f"smooth_{6 if mins == 45 else 24}h_pts"] = len(vals)
            for h in ("6h", "24h"):
                f = live["forecast_" + h]
                item[h].update(score=f["score"], tier=f["tier"], **ages(log, code, h))
            info = (comp or {}).get("by_items", {}).get(code, {})
            item["production"] = {
                k: v for k, v in (prof or {}).get(code, {}).items() if k != "needs"
            }
            item.update(companies_cnt=info.get("companies"), pp_hr=info.get("pp_hr"))
        trace["build_done_ts"] = int(time.time())
        from src.analyzers.analytics import AnalyticsAnalyzer as model

        settings = dict(
            model=log["model_spec"],
            recipes=recipe,
            weights=[model.WEIGHTS_6H, model.WEIGHTS_24H_FULL, model.WEIGHTS_24H_CASES],
            commit=os.getenv("GITHUB_SHA"),
        )
        self.pending = (
            dict(l2=self.book, trades=tape, traces=trace),
            version,
            settings,
        )

    def finish(self):
        if getattr(self, "pending", None):
            self.trace["build_done_ts"] = int(time.time())
            append_day(Path(config.DATA_STORE_DIR) / "research_daily", *self.pending)
            self.pending = None


current = None
