import bisect
from datetime import datetime, timezone
import gzip
import json
import logging
import math
import os
import statistics
from typing import Any

from src import config, research_archive as research

logger = logging.getLogger(__name__)


class Storage:
    """
    Manages reading/writing internal cumulative JSON data in `data_store/`
    and exporting optimized, lightweight JSON slices to `public/data/`.
    """

    @staticmethod
    def _ensure_dirs() -> None:
        os.makedirs(config.DATA_STORE_DIR, exist_ok=True)
        os.makedirs(config.PUBLIC_DATA_DIR, exist_ok=True)

    @staticmethod
    def _read_json(path: str, default: Any = None) -> Any:
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8-sig") as f:
                    return json.load(f)
            except Exception as e:
                logger.warning(f"Failed to read {path}: {e}")
        return default

    @staticmethod
    def _write_json(path: str, data: Any, compact: bool = True) -> None:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            if compact:
                json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
            else:
                json.dump(data, f, indent=2, ensure_ascii=False)

    @staticmethod
    def _read_json_gz(path: str, default: Any = None) -> Any:
        if os.path.exists(path):
            try:
                with gzip.open(path, "rt", encoding="utf-8-sig") as f:
                    return json.load(f)
            except Exception as e:
                logger.warning(f"Failed to read gzip JSON {path}: {e}")
        return default

    @staticmethod
    def _write_json_gz(path: str, data: Any, compresslevel: int = 6) -> None:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with gzip.open(path, "wt", encoding="utf-8", compresslevel=compresslevel) as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    # =========================================================================
    # 0. TIME-BASED RETENTION & MULTI-RESOLUTION HISTORY DOWNSAMPLING
    # =========================================================================

    _INT_HISTORY_METRICS: frozenset[str] = frozenset(
        {
            "companies",
            "total_units",
            "total_pp",
            "buy_total_units",
            "buy_total_pp",
            "sell_supply",
            "hourly_units",
            "hourly_pp",
            "hourly_tx",
        }
    )
    _POSITIVE_ONLY_HISTORY_METRICS: frozenset[str] = frozenset(
        {
            "bid",
            "ask",
            "hourly_vwap",
        }
    )
    _PREC4_HISTORY_METRICS: frozenset[str] = frozenset(
        {
            "min_pp",
            "max_pp",
            "bid",
            "ask",
            "hourly_vwap",
            "wages_hr",
            "tax_total_hr",
        }
    )

    @staticmethod
    def _align_series_to_len(series: list[Any], n: int) -> list[Any]:
        cur_len = len(series)
        if cur_len == n:
            return series
        if cur_len < n:
            return [None] * (n - cur_len) + series
        return series[-n:]

    @classmethod
    def trim_history_by_age(
        cls,
        history: dict[str, Any],
        max_days: int = config.HISTORY_RETENTION_DAYS,
    ) -> dict[str, Any]:
        """
        Trims a timestamp-indexed history dict in-place to keep at most `max_days`
        relative to the latest timestamp, preserving 100% raw points within the window.
        Works across `items`, `countries`, `global`, and `battles` series containers.
        """
        labels = history.get("labels")
        if not isinstance(labels, list) or not labels:
            return history
        n = len(labels)
        latest_ts = int(labels[-1])
        cutoff_ts = latest_ts - max(1, int(max_days)) * 86400
        start_idx = bisect.bisect_left(labels, cutoff_ts)
        if start_idx <= 0:
            return history

        history["labels"] = labels[start_idx:]
        for flat_key in ("global", "battles"):
            container = history.get(flat_key)
            if isinstance(container, dict):
                for mk, arr in container.items():
                    if isinstance(arr, list):
                        container[mk] = cls._align_series_to_len(arr, n)[start_idx:]

        for nested_key in ("items", "countries"):
            container = history.get(nested_key)
            if isinstance(container, dict):
                for entity_map in container.values():
                    if isinstance(entity_map, dict):
                        for mk, arr in entity_map.items():
                            if isinstance(arr, list):
                                entity_map[mk] = cls._align_series_to_len(arr, n)[start_idx:]
        return history

    @classmethod
    def _average_metric_bucket(
        cls, series: list[Any], indices: list[int], metric_key: str
    ) -> Any:
        if len(indices) == 1:
            return series[indices[0]]
        positive_only = metric_key in cls._POSITIVE_ONLY_HISTORY_METRICS
        vals: list[float] = []
        for idx in indices:
            v = series[idx]
            if v is None or isinstance(v, bool) or not isinstance(v, (int, float)):
                continue
            fv = float(v)
            if not math.isfinite(fv):
                continue
            if positive_only and fv <= 0.0:
                continue
            vals.append(fv)
        if not vals:
            return None
        avg = sum(vals) / len(vals)
        if metric_key in cls._INT_HISTORY_METRICS:
            return int(round(avg))
        if metric_key in cls._PREC4_HISTORY_METRICS:
            return round(avg, 4)
        return round(avg, 2)

    @classmethod
    def downsample_history_averaging(
        cls,
        history: dict[str, Any],
        *,
        max_days: int,
        tiers: tuple[tuple[int, int], ...],
    ) -> dict[str, Any]:
        """
        Returns a NEW history dict retained up to `max_days` with clock-aligned
        multi-resolution averaging across `tiers` (ordered newest -> oldest,
        each `(max_age_days, bucket_sec)` with `bucket_sec=0` meaning raw).

        Tier boundaries are snapped down to the next coarser tier's clock boundary
        so no bucket is ever split across tiers, making repeated compaction idempotent.
        """
        if not isinstance(history, dict):
            return history
        raw_labels = history.get("labels")
        if not isinstance(raw_labels, list) or not raw_labels:
            return dict(history)

        n = len(raw_labels)
        int_labels = [int(ts) for ts in raw_labels]
        latest_ts = int_labels[-1]
        min_ts = latest_ts - max(1, int(max_days)) * 86400

        # Compute clock-aligned lower timestamp cutoffs for each tier (except oldest)
        # Example tiers: ((7, 0), (30, 7200), (180, 21600))
        #   tier 0 lower bound snapped to 7200s; tier 1 lower bound snapped to 21600s.
        tier_bounds: list[tuple[int, int]] = []
        num_tiers = len(tiers)
        for idx, (age_days, bucket_sec) in enumerate(tiers):
            if idx < num_tiers - 1:
                next_bucket = max(1, int(tiers[idx + 1][1]))
                raw_cut = latest_ts - int(age_days) * 86400
                aligned_cut = (raw_cut // next_bucket) * next_bucket
                tier_bounds.append((aligned_cut, int(bucket_sec)))
            else:
                tier_bounds.append((min_ts, int(bucket_sec)))

        # Group indices into ordered contiguous buckets
        groups: list[list[int]] = []
        group_labels: list[int] = []
        current_key: tuple[int, int] | None = None
        current_indices: list[int] = []

        def _flush() -> None:
            nonlocal current_indices
            if not current_indices:
                return
            groups.append(current_indices)
            if len(current_indices) == 1:
                group_labels.append(int_labels[current_indices[0]])
            else:
                avg_ts = sum(int_labels[i] for i in current_indices) / len(current_indices)
                group_labels.append(int(round(avg_ts)))
            current_indices = []

        start_idx = bisect.bisect_left(int_labels, min_ts)
        for i in range(start_idx, n):
            ts = int_labels[i]
            # Find the finest (newest) tier whose lower bound <= ts
            chosen_tier = num_tiers - 1
            chosen_bucket = tier_bounds[-1][1]
            for t_idx, (lower_cut, b_sec) in enumerate(tier_bounds):
                if ts >= lower_cut:
                    chosen_tier = t_idx
                    chosen_bucket = b_sec
                    break

            if chosen_bucket <= 0:
                _flush()
                current_key = None
                groups.append([i])
                group_labels.append(ts)
            else:
                key = (chosen_tier, ts // chosen_bucket)
                if key != current_key:
                    _flush()
                    current_key = key
                current_indices.append(i)
        _flush()

        # Fast-path: if nothing was dropped or collapsed, return a shallow copy
        if len(groups) == n and all(len(g) == 1 for g in groups):
            return {
                k: (
                    list(v)
                    if k == "labels"
                    else (
                        {
                            ek: (
                                {mk: list(arr) if isinstance(arr, list) else arr for mk, arr in ev.items()}
                                if isinstance(ev, dict)
                                else (list(ev) if isinstance(ev, list) else ev)
                            )
                            for ek, ev in v.items()
                        }
                        if isinstance(v, dict) and k in ("items", "countries", "global", "battles")
                        else v
                    )
                )
                for k, v in history.items()
            }

        def _collapse_flat_dict(src: dict[str, Any]) -> dict[str, Any]:
            out: dict[str, Any] = {}
            for mk, arr in src.items():
                if isinstance(arr, list):
                    aligned = cls._align_series_to_len(arr, n)
                    out[mk] = [
                        cls._average_metric_bucket(aligned, idxs, mk)
                        for idxs in groups
                    ]
                else:
                    out[mk] = arr
            return out

        result: dict[str, Any] = {}
        for k, v in history.items():
            if k == "labels":
                result["labels"] = group_labels
            elif k in ("global", "battles") and isinstance(v, dict):
                result[k] = _collapse_flat_dict(v)
            elif k in ("items", "countries") and isinstance(v, dict):
                result[k] = {
                    ek: (_collapse_flat_dict(ev) if isinstance(ev, dict) else ev)
                    for ek, ev in v.items()
                }
            else:
                result[k] = v
        return result

    @classmethod
    def compact_history_archive(cls, history: dict[str, Any]) -> dict[str, Any]:
        """
        Maintains data_store history up to 180 days:
        - 0..35d: 100% raw (preserves full precision for 30d analytics calibration)
        - 35..180d: clock-aligned 6h averaged buckets
        """
        return cls.downsample_history_averaging(
            history,
            max_days=config.HISTORY_RETENTION_DAYS,
            tiers=(
                (config.DATA_STORE_RAW_DAYS, 0),
                (config.HISTORY_RETENTION_DAYS, config.DATA_STORE_ARCHIVE_BUCKET_SEC),
            ),
        )

    @classmethod
    def export_frontend_history(cls, history: dict[str, Any]) -> dict[str, Any]:
        """
        Builds a lightweight browser history slice up to 180 days without mutating `history`:
        - 0..7d: 100% raw (24H, 3D, 7D buttons)
        - 7..30d: clock-aligned 2h averages (30D button)
        - 30..180d: clock-aligned 6h averages (All Time button)
        """
        return cls.downsample_history_averaging(
            history,
            max_days=config.HISTORY_RETENTION_DAYS,
            tiers=(
                (config.FE_HISTORY_RAW_DAYS, 0),
                (config.FE_HISTORY_MID_DAYS, config.FE_HISTORY_MID_BUCKET_SEC),
                (config.HISTORY_RETENTION_DAYS, config.FE_HISTORY_ARCHIVE_BUCKET_SEC),
            ),
        )

    # =========================================================================
    # 1. PROFITABILITY STORAGE
    # =========================================================================

    @staticmethod
    def save_latest_profitability(snapshot: dict[str, Any]) -> None:
        payload = {
            "timestamp": int(datetime.now(timezone.utc).timestamp()),
            "data": snapshot,
        }
        Storage._write_json(config.LATEST_PROFITABILITY_FILE, payload)

    @staticmethod
    def load_latest_profitability() -> tuple[dict[str, Any] | None, int | None]:
        raw = Storage._read_json(config.LATEST_PROFITABILITY_FILE)
        if isinstance(raw, dict) and "data" in raw:
            return raw["data"], raw.get("timestamp")
        return None, None

    @staticmethod
    def load_profitability_history() -> dict[str, Any]:
        raw = Storage._read_json(config.HISTORY_PROFITABILITY_FILE)
        if isinstance(raw, dict) and "labels" in raw and "items" in raw:
            return raw
        return {
            "labels": [],
            "items": {
                item: {"min_pp": [], "max_pp": [], "bid": [], "ask": []}
                for item in config.ITEM_PRETTY_NAMES
            },
        }

    @staticmethod
    def append_profitability_snapshot(
        history: dict[str, Any], snapshot: dict[str, Any]
    ) -> dict[str, Any]:
        now_ts = int(datetime.now(timezone.utc).timestamp())
        history["labels"].append(now_ts)
        current_len = len(history["labels"])

        for item in config.ITEM_PRETTY_NAMES:
            if item not in history["items"]:
                history["items"][item] = {
                    "min_pp": [None] * (current_len - 1),
                    "max_pp": [None] * (current_len - 1),
                    "bid": [None] * (current_len - 1),
                    "ask": [None] * (current_len - 1),
                }
            item_hist = history["items"][item]
            metrics = snapshot.get(item)
            for k in ("min_pp", "max_pp", "bid", "ask"):
                if k not in item_hist:
                    item_hist[k] = [None] * (current_len - 1)
                val = metrics.get(k) if metrics else None
                item_hist[k].append(val)

        # Retain 180d (0-35d raw, 35-180d 6h archive)
        history = Storage.compact_history_archive(history)

        return Storage.clean_profitability_history(history)

    @staticmethod
    def _get_global_thresholds(data: dict[str, Any]) -> tuple[float, float]:
        """Calculates thresholds based on global market median (SpikeCleaner)."""
        all_values = []
        for item_data in data.get("items", {}).values():
            for metric in ("min_pp", "avg_pp", "max_pp"):
                if metric in item_data and isinstance(item_data[metric], list):
                    valid_vals = [
                        x
                        for x in item_data[metric]
                        if x is not None and isinstance(x, (int, float)) and x > 0.001
                    ]
                    all_values.extend(valid_vals)

        if not all_values:
            return 0.05, 0.15

        median_val = statistics.median(all_values)
        min_val_thresh = median_val * config.GLOBAL_COEF_MIN
        global_thresh = median_val * config.GLOBAL_COEF_THRESH
        return min_val_thresh, global_thresh

    @staticmethod
    def _smooth_series(
        series: list[float | None], min_abs_val: float, min_val_thresh: float
    ) -> tuple[list[float | None], int]:
        """Recursive smoothing logic from original spike_cleaner.py."""
        cleaned = series[:]
        n = len(cleaned)
        changes_count = 0
        i = 1

        while i < n - 1:
            prev_val = cleaned[i - 1]
            curr_val = cleaned[i]

            # A zero or None is a missing-history placeholder, not a low measurement.
            if curr_val is None or curr_val == 0:
                i += 1
                continue

            # 1. Protection from zero/dips
            if curr_val < min_abs_val:
                next_val = cleaned[i + 1]
                if (
                    prev_val is not None
                    and next_val is not None
                    and prev_val > 0
                    and next_val > 0
                ):
                    avg = (prev_val + next_val) / 2
                elif prev_val is not None and prev_val > 0:
                    avg = prev_val
                elif next_val is not None and next_val > 0:
                    avg = next_val
                else:
                    avg = min_abs_val * 1.1
                if avg < min_abs_val:
                    avg = min_abs_val * 1.1
                cleaned[i] = round(avg, 4)
                changes_count += 1
                i += 1
                continue

            if prev_val is None or prev_val <= 0.001:
                i += 1
                continue

            # 2. GROUP OUTLIERS (5, 4, 3, 2 points)
            found_group = False
            for size in (5, 4, 3, 2):
                if i < n - size:
                    end_neighbor_val = cleaned[i + size]
                    if end_neighbor_val is None or end_neighbor_val <= 0.001:
                        continue
                    step_size = (end_neighbor_val - prev_val) / (size + 1)
                    is_group_outlier = True
                    expected_vals = []

                    for k in range(size):
                        check_val = cleaned[i + k]
                        if check_val is None:
                            is_group_outlier = False
                            break
                        expected_val = prev_val + step_size * (k + 1)
                        expected_vals.append(expected_val)

                        if not (
                            (check_val > expected_val * config.THRESHOLD_MULTIPLIER)
                            and (check_val > min_val_thresh)
                        ):
                            is_group_outlier = False
                            break

                    if is_group_outlier:
                        for k in range(size):
                            cleaned[i + k] = round(expected_vals[k], 4)
                        changes_count += size
                        i += size
                        found_group = True
                        break

            if found_group:
                continue

            # 3. SINGLE SPIKE
            next_val = cleaned[i + 1]
            if next_val is not None and next_val > 0.001:
                expected = (prev_val + next_val) / 2
                is_spike = (curr_val > expected * config.THRESHOLD_MULTIPLIER) and (
                    curr_val > min_val_thresh
                )

                if is_spike:
                    cleaned[i] = round(expected, 4)
                    changes_count += 1

            i += 1

        # Recursive pass if changes happened
        if changes_count > 0:
            cleaned, extra_changes = Storage._smooth_series(
                cleaned, min_abs_val, min_val_thresh
            )
            changes_count += extra_changes

        return cleaned, changes_count

    @classmethod
    def clean_profitability_history(cls, history: dict[str, Any]) -> dict[str, Any]:
        """Runs the SpikeCleaner process on the full profitability history object."""
        if not isinstance(history, dict) or "items" not in history:
            return history

        glob_min, glob_thresh = cls._get_global_thresholds(history)
        total_fixes = 0

        for item_name, item_data in history["items"].items():
            for metric in ("min_pp", "avg_pp", "max_pp"):
                if metric in item_data and isinstance(item_data[metric], list):
                    original_series = item_data[metric]
                    new_series, count = cls._smooth_series(
                        original_series, glob_min, glob_thresh
                    )
                    if count > 0:
                        history["items"][item_name][metric] = new_series
                        total_fixes += count

        if total_fixes > 0:
            logger.info(f"SpikeCleaner: Fixed {total_fixes} profitability anomalies.")

        return history

    @staticmethod
    def save_profitability_history(history: dict[str, Any]) -> None:
        Storage._write_json(config.HISTORY_PROFITABILITY_FILE, history)

    # =========================================================================
    # 2. ORDER BOOK (MARKET DEPTH) STORAGE
    # =========================================================================

    @staticmethod
    def save_latest_orderbook(snapshot: dict[str, Any]) -> None:
        payload = {
            "timestamp": int(datetime.now(timezone.utc).timestamp()),
            "data": snapshot,
        }
        Storage._write_json(config.LATEST_ORDERBOOK_FILE, payload)

    @staticmethod
    def load_latest_orderbook() -> tuple[dict[str, Any] | None, int | None]:
        raw = Storage._read_json(config.LATEST_ORDERBOOK_FILE)
        if isinstance(raw, dict) and "data" in raw:
            return raw["data"], raw.get("timestamp")
        return None, None

    BUY_PRESSURE_HALF_LIFE = 0.01
    # 2026-11-30 15:20:00 UTC — cutoff right before the first Buy Pressure + signal_history snapshot (1796052130).
    # All pre-cutoff buy_pressure_pct points (legacy 75% / ±10% formulas) are nulled out while keeping
    # Buy (₿) and Sell (PP) order book history intact. Post-cutoff points use H=1% (backfilled seamlessly
    # from signal_history.json.gz bp_h1).
    BUY_PRESSURE_H2_START_TS = 1796052000

    @staticmethod
    def compute_weighted_depth_money(
        ladder: list[dict[str, Any]],
        best_price: float,
        is_buy: bool,
        half_life: float = BUY_PRESSURE_HALF_LIFE,
    ) -> float:
        """
        Computes exponentially distance-weighted ₿ depth from the top-of-book price:
        w(d) = 0.5 ** (d / half_life), where:
        - Buy (Bids):  d = max(0, (best_bid - price) / best_bid)
        - Sell (Asks): d = max(0, (price - best_ask) / best_ask)
        With half_life = 0.01 (1%):
          0% -> 100%, 0.5% -> 71%, 1% -> 50%, 2% -> 25%, 3% -> 12.5%, 5% -> 3.1%.
        """
        if not ladder or best_price <= 0 or half_life <= 0:
            return 0.0
        max_dist = half_life * 40.0  # 0.5 ** 40 < 1e-12
        total_weighted = 0.0
        for row in ladder:
            p = float(row.get("p", row.get("price", 0.0)))
            q = int(row.get("q", row.get("quantity", 0)))
            if q <= 0 or p <= 0:
                continue
            money = float(row.get("m", p * q))
            if money <= 0:
                continue
            dist = ((best_price - p) / best_price) if is_buy else ((p - best_price) / best_price)
            if dist < 0.0:
                dist = 0.0
            if dist > max_dist:
                continue
            total_weighted += money * (0.5 ** (dist / half_life))
        return total_weighted

    @staticmethod
    def compute_effective_price(
        ladder: list[dict[str, Any]],
        threshold_btc: float = 500.0,
    ) -> float:
        """
        Returns the marginal price level where cumulative order-book depth reaches
        `threshold_btc` (filtering out tiny dust orders sitting inside the spread).
        Falls back to the deepest valid level if total ladder depth < threshold_btc.
        """
        if not ladder or threshold_btc <= 0:
            return 0.0
        cum_money = 0.0
        last_valid_p = 0.0
        for row in ladder:
            p = float(row.get("p", row.get("price", 0.0)))
            q = int(row.get("q", row.get("quantity", 0)))
            if p <= 0 or q <= 0:
                continue
            money = float(row.get("m", p * q))
            if money <= 0:
                continue
            last_valid_p = p
            cum_money += money
            if cum_money >= threshold_btc:
                return p
        return last_valid_p

    @staticmethod
    def compute_near_top1_share(
        ladder: list[dict[str, Any]],
        top_owners: list[dict[str, Any]] | None,
        anchor_price: float,
        is_buy: bool,
        band_pct: float = 0.02,
    ) -> float | None:
        """
        Returns the largest single owner's percentage share of near-book liquidity
        within `band_pct` (default 2%) of `anchor_price`. Distinguishes single-whale
        walls from broad distributed market depth.
        """
        if not ladder or not top_owners or anchor_price <= 0:
            return None
        tot_near = 0.0
        for row in ladder:
            p = float(row.get("p", row.get("price", 0.0)))
            q = int(row.get("q", row.get("quantity", 0)))
            if p <= 0 or q <= 0:
                continue
            dist = ((anchor_price - p) / anchor_price) if is_buy else ((p - anchor_price) / anchor_price)
            if dist <= band_pct:
                tot_near += float(row.get("m", p * q))
        if tot_near <= 0:
            return None

        max_owner_m = 0.0
        for owner in top_owners:
            if not isinstance(owner, dict):
                continue
            owner_m = 0.0
            for ord_row in owner.get("orders") or []:
                p = float(ord_row.get("p", ord_row.get("price", 0.0)))
                q = int(ord_row.get("q", ord_row.get("quantity", 0)))
                if p <= 0 or q <= 0:
                    continue
                dist = ((anchor_price - p) / anchor_price) if is_buy else ((p - anchor_price) / anchor_price)
                if dist <= band_pct:
                    owner_m += p * q
            if owner_m > max_owner_m:
                max_owner_m = owner_m
        return round(min(100.0, (max_owner_m / tot_near) * 100.0), 1)

    @staticmethod
    def compute_buy_pressure_pct(
        buy_ladder: list[dict[str, Any]],
        best_bid: float,
        sell_ladder: list[dict[str, Any]],
        best_ask: float,
        half_life: float = BUY_PRESSURE_HALF_LIFE,
    ) -> float:
        """
        Computes Buy Pressure (%) = Weighted Order Book Imbalance in [0, 100]:
        buy_weighted / (buy_weighted + sell_weighted) * 100.
        """
        buy_w = Storage.compute_weighted_depth_money(buy_ladder, best_bid, True, half_life)
        sell_w = Storage.compute_weighted_depth_money(sell_ladder, best_ask, False, half_life)
        total_w = buy_w + sell_w
        return round((buy_w / total_w) * 100, 1) if total_w > 0 else 50.0

    @staticmethod
    def clean_orderbook_history(history: dict[str, Any]) -> dict[str, Any]:
        """
        Migrates legacy 'liquidity_pct' -> 'buy_pressure_pct' and nulls out any
        buy_pressure_pct entries recorded prior to BUY_PRESSURE_H2_START_TS so the
        chart and future backtests only contain pure H=2% values.
        """
        if not isinstance(history, dict) or "items" not in history:
            return history
        labels = history.get("labels") or []
        cutoff_ts = Storage.BUY_PRESSURE_H2_START_TS
        nulled_points = 0

        for item_hist in (history.get("items") or {}).values():
            if not isinstance(item_hist, dict):
                continue
            if "liquidity_pct" in item_hist:
                legacy_series = item_hist.pop("liquidity_pct")
                if "buy_pressure_pct" not in item_hist:
                    item_hist["buy_pressure_pct"] = legacy_series
            bp_series = item_hist.get("buy_pressure_pct")
            if isinstance(bp_series, list) and labels:
                limit = min(len(bp_series), len(labels))
                for idx in range(limit):
                    if labels[idx] < cutoff_ts and bp_series[idx] is not None:
                        bp_series[idx] = None
                        nulled_points += 1

        if nulled_points > 0:
            logger.info(
                f"OrderBookHistory cleaner: cleared {nulled_points} legacy pre-cutoff buy_pressure_pct points."
            )
        return history

    @staticmethod
    def backfill_orderbook_bp_h1(
        ob_hist: dict[str, Any],
        sig_hist: dict[str, Any] | None,
        max_dt_sec: int = 300,
    ) -> bool:
        """
        One-time seamless upgrade of post-cutoff buy_pressure_pct history from H=2%
        to exact H=1% using `bp_h1` already recorded in `signal_history.json.gz`.
        Returns True if ob_hist was modified and should be persisted.
        """
        if not isinstance(ob_hist, dict) or ob_hist.get("bp_half_life") == Storage.BUY_PRESSURE_HALF_LIFE:
            return False
        if not isinstance(sig_hist, dict):
            return False

        ob_labels = ob_hist.get("labels") or []
        sig_labels = sig_hist.get("labels") or []
        ob_items = ob_hist.get("items") or {}
        sig_items = sig_hist.get("items") or {}
        if not ob_labels or not sig_labels:
            return False

        cutoff_ts = Storage.BUY_PRESSURE_H2_START_TS
        # Map each post-cutoff ob_hist index -> nearest sig_hist index within ±max_dt_sec
        idx_map: list[tuple[int, int]] = []
        n_sig = len(sig_labels)
        for oi, ots in enumerate(ob_labels):
            if ots is None or ots < cutoff_ts:
                continue
            pos = bisect.bisect_left(sig_labels, ots)
            best_si = -1
            best_dt = max_dt_sec + 1
            for cand in (pos - 1, pos):
                if 0 <= cand < n_sig:
                    dt = abs(sig_labels[cand] - ots)
                    if dt < best_dt:
                        best_dt = dt
                        best_si = cand
            if best_si >= 0:
                idx_map.append((oi, best_si))

        if not idx_map:
            return False

        updated_points = 0
        for code, ob_it in ob_items.items():
            if not isinstance(ob_it, dict):
                continue
            bp_series = ob_it.get("buy_pressure_pct")
            sig_bp_h1 = (sig_items.get(code) or {}).get("bp_h1")
            if not isinstance(bp_series, list) or not isinstance(sig_bp_h1, list):
                continue
            for oi, si in idx_map:
                if oi < len(bp_series) and si < len(sig_bp_h1):
                    new_v = sig_bp_h1[si]
                    if new_v is not None and bp_series[oi] != new_v:
                        bp_series[oi] = new_v
                        updated_points += 1

        ob_hist["bp_half_life"] = Storage.BUY_PRESSURE_HALF_LIFE
        logger.info(
            f"OrderBookHistory H=1% backfill: updated {updated_points} buy_pressure_pct points "
            f"across {len(idx_map)} snapshots from signal_history.json.gz."
        )
        return True

    @staticmethod
    def load_orderbook_history() -> dict[str, Any]:
        raw = Storage._read_json(config.HISTORY_ORDERBOOK_FILE)
        if isinstance(raw, dict) and "labels" in raw and "items" in raw:
            return Storage.clean_orderbook_history(raw)
        return {
            "labels": [],
            "items": {
                item: {
                    "buy_pressure_pct": [],
                    "buy_money_btc": [],
                    "sell_supply": [],
                    "total_units": [],
                    "total_pp": [],
                    "buy_total_units": [],
                    "buy_total_pp": [],
                    "sell_value_btc": [],
                }
                for item in config.ALL_MARKET_ITEMS
            },
        }

    @staticmethod
    def append_orderbook_snapshot(
        history: dict[str, Any], snapshot: dict[str, Any]
    ) -> dict[str, Any]:
        Storage.clean_orderbook_history(history)
        now_ts = int(datetime.now(timezone.utc).timestamp())
        history["labels"].append(now_ts)
        prev_len = len(history["labels"]) - 1

        metrics_keys = (
            "buy_pressure_pct",
            "buy_money_btc",
            "sell_supply",
            "total_units",
            "total_pp",
            "buy_total_units",
            "buy_total_pp",
            "sell_value_btc",
        )

        for item in config.ALL_MARKET_ITEMS:
            if item not in history["items"]:
                history["items"][item] = {
                    k: ([None] * prev_len if k == "buy_pressure_pct" else [0] * prev_len)
                    for k in metrics_keys
                }

            item_hist = history["items"][item]
            for k in metrics_keys:
                pad_val = None if k == "buy_pressure_pct" else 0
                if k not in item_hist:
                    item_hist[k] = [pad_val] * prev_len
                while len(item_hist[k]) < prev_len:
                    item_hist[k].insert(0, pad_val)

            it_snap = snapshot.get(item, {})
            sell_block = it_snap.get("sell", it_snap)
            buy_block = it_snap.get("buy", it_snap.get("buy_depth", {}))

            s_ladder = sell_block.get("ladder", it_snap.get("ladder", []))
            b_ladder = buy_block.get("ladder", [])
            best_bid = float(b_ladder[0].get("p", b_ladder[0].get("price", 0.0))) if b_ladder else 0.0
            best_ask = float(s_ladder[0].get("p", s_ladder[0].get("price", 0.0))) if s_ladder else 0.0
            s_ask_limit = (best_ask * 2.0) if best_ask > 0 else 0.0
            b_bid_limit = (best_bid * 0.5) if best_bid > 0 else 0.0

            pp_rate = config.ALL_ITEMS_PP.get(item, 0)
            s_units = int(sell_block.get("total_units", it_snap.get("total_units", 0)))
            s_pp = int(sell_block.get("total_pp", it_snap.get("total_pp", s_units * pp_rate)))
            s_btc = float(sell_block.get("total_value_btc", 0.0))
            if not s_btc and s_ladder:
                s_btc = round(
                    sum(
                        float(r.get("price", r.get("p", 0))) * int(r.get("quantity", r.get("q", 0)))
                        for r in s_ladder
                        if not (s_ask_limit > 0 and float(r.get("price", r.get("p", 0))) >= s_ask_limit - 1e-9)
                    ),
                    2,
                )

            b_units = int(buy_block.get("total_units", it_snap.get("buy_total_units", 0)))
            b_pp = int(buy_block.get("total_pp", it_snap.get("buy_total_pp", b_units * pp_rate)))
            b_btc = float(
                buy_block.get(
                    "total_money_btc",
                    buy_block.get("total_money_invested", it_snap.get("buy_total_money", 0.0)),
                )
            )
            if not b_btc and b_ladder:
                b_btc = round(
                    sum(
                        float(r.get("price", r.get("p", 0))) * int(r.get("quantity", r.get("q", 0)))
                        for r in b_ladder
                        if not (b_bid_limit > 0 and float(r.get("price", r.get("p", 0))) < b_bid_limit - 1e-9)
                    ),
                    2,
                )
            buy_pressure_pct = Storage.compute_buy_pressure_pct(
                b_ladder, best_bid, s_ladder, best_ask
            )
            sell_supply = s_pp if pp_rate > 0 else s_units

            item_hist["buy_pressure_pct"].append(buy_pressure_pct)
            item_hist["buy_money_btc"].append(round(b_btc, 2))
            item_hist["sell_supply"].append(sell_supply)
            item_hist["total_units"].append(s_units)
            item_hist["total_pp"].append(s_pp)
            item_hist["buy_total_units"].append(b_units)
            item_hist["buy_total_pp"].append(b_pp)
            item_hist["sell_value_btc"].append(round(s_btc, 2))

        return Storage.compact_history_archive(history)

    @staticmethod
    def save_orderbook_history(history: dict[str, Any]) -> None:
        Storage._write_json(config.HISTORY_ORDERBOOK_FILE, history)

    # =========================================================================
    # 2B. FORECASTING SIGNAL RESEARCH LOG (data_store/signal_history.json.gz)
    # =========================================================================

    compute_execution_vwap = staticmethod(research.execute)
    SIGNAL_HISTORY_METRICS = (
        *research.METRICS,
        "best_bid",
        "best_ask",
        "buy_w2",
        "sell_w2",
        "bp_top1",
        "bp_h1",
        "bp_h2",
        "bp_h3",
        "bp_h5",
        "buy_top1_btc",
        "sell_top1_btc",
        "taker_buy_pct_15m",
        "vol_15m_btc",
        "tx_15m",
        "vwap_15m",
        "unique_buyers_15m",
        "unique_sellers_15m",
        "top1_buyer_share_15m",
        "top1_seller_share_15m",
        # Clean dust-filtered anchor (>=500 BTC) & execution-impact / whale / org research fields
        "eff_bid",
        "eff_ask",
        "bp_h1_clean",
        "bp_h5_clean",
        "buy_w2_clean",
        "sell_w2_clean",
        "bid_5k",
        "ask_5k",
        "ob_near_top1_buy_share",
        "ob_near_top1_sell_share",
        "org_buy_vol_15m",
        "org_sell_vol_15m",
    )

    SIGNAL_BATTLE_METRICS = (
        "active_battles",
        "hits_15m",
        "damage_15m",
        "active_bounty_pool",
        "funded_battles",
        "funded_hits_15m",
    )

    @staticmethod
    def load_signal_history() -> dict[str, Any]:
        raw = Storage._read_json_gz(config.HISTORY_SIGNALS_FILE)
        if isinstance(raw, dict) and "labels" in raw and "items" in raw:
            return raw
        return {
            "version": 2,
            "started_at": Storage.BUY_PRESSURE_H2_START_TS,
            "labels": [],
            "battles": {k: [] for k in Storage.SIGNAL_BATTLE_METRICS},
            "_battle_state": {},
            "items": {
                item: {k: [] for k in Storage.SIGNAL_HISTORY_METRICS}
                for item in config.ALL_MARKET_ITEMS
            },
        }

    @staticmethod
    def _extract_battle_totals(battle: dict[str, Any]) -> tuple[int, float, float]:
        """Returns (total_hits, total_damage, active_bounty_pool) for a single battle."""
        att = battle.get("attacker") or {}
        dfn = battle.get("defender") or {}
        total_hits = int(att.get("hitCount", 0) or 0) + int(dfn.get("hitCount", 0) or 0)
        top_dmg = float(att.get("damages", 0.0) or 0.0) + float(dfn.get("damages", 0.0) or 0.0)
        cr = battle.get("currentRound") or {}
        # While currentRound is active its live damage is NOT yet folded into top-level damages;
        # once finished, top-level damages already includes it.
        if battle.get("isActive") and cr.get("isActive"):
            cr_att = cr.get("attacker") or {}
            cr_dfn = cr.get("defender") or {}
            top_dmg += float(cr_att.get("damages", 0.0) or 0.0) + float(
                cr_dfn.get("damages", 0.0) or 0.0
            )
        bounty_pool = 0.0
        if battle.get("isActive"):
            bounty_pool = max(0.0, float(att.get("moneyPool", 0.0) or 0.0)) + max(
                0.0, float(dfn.get("moneyPool", 0.0) or 0.0)
            )
        return total_hits, top_dmg, bounty_pool

    @staticmethod
    def append_signal_snapshot(
        history: dict[str, Any],
        ob_snapshot: dict[str, Any],
        trades_cache: dict[str, Any] | None = None,
        battles_list: list[dict[str, Any]] | None = None,
        now_ts: int | None = None,
    ) -> dict[str, Any]:
        """
        Records a compact microstructure, order-flow, and global battle-activity snapshot
        for future price-direction backtesting (stored only in data_store/signal_history.json.gz).
        """
        if not isinstance(ob_snapshot, dict) or not ob_snapshot:
            return history

        snap_ts = int(now_ts if now_ts is not None else datetime.now(timezone.utc).timestamp())
        history["version"] = 2
        labels = history.setdefault("labels", [])
        prev_ts = labels[-1] if labels else None

        # Guard against duplicate appends within 2 minutes (e.g. manual re-runs)
        if prev_ts is not None and abs(snap_ts - prev_ts) < 120:
            logger.info(
                f"Signal history already recorded at {prev_ts} ({snap_ts - prev_ts}s ago); skipping duplicate."
            )
            return history

        prev_len = len(labels)
        use_prev_window = prev_ts is not None and 0 < (snap_ts - prev_ts) <= 3600
        window_start = prev_ts if use_prev_window else (snap_ts - 900)

        # Group recent executed trades within (window_start, snap_ts] by itemCode
        # Tuple: (tx_ts, price, money, qty, buyer_id, seller_id, is_org_buyer, is_org_seller)
        trades_by_item: dict[
            str, list[tuple[float, float, float, int, str | None, str | None, bool, bool]]
        ] = {}
        raw_trades = (trades_cache or {}).get("raw_trades") or []
        for tx in raw_trades:
            if not isinstance(tx, dict):
                continue
            code = tx.get("itemCode")
            if code not in config.ALL_MARKET_ITEMS:
                continue
            qty = int(tx.get("quantity", 0) or 0)
            money = float(tx.get("money", 0.0) or 0.0)
            created_str = tx.get("createdAt")
            if qty <= 0 or money <= 0 or not created_str:
                continue
            try:
                tx_ts = datetime.fromisoformat(
                    str(created_str).replace("Z", "+00:00")
                ).timestamp()
            except Exception:
                continue
            if tx_ts <= window_start or tx_ts > snap_ts:
                continue
            is_org_buyer = bool(
                tx.get("buyerCountryId") or tx.get("buyerPartyId") or tx.get("buyerMuId")
            )
            is_org_seller = bool(
                tx.get("sellerCountryId") or tx.get("sellerPartyId") or tx.get("sellerMuId")
            )
            buyer_id = (
                tx.get("buyerCountryId")
                or tx.get("buyerPartyId")
                or tx.get("buyerMuId")
                or tx.get("buyerId")
            )
            seller_id = (
                tx.get("sellerCountryId")
                or tx.get("sellerPartyId")
                or tx.get("sellerMuId")
                or tx.get("sellerId")
            )
            trades_by_item.setdefault(code, []).append(
                (
                    tx_ts,
                    money / qty,
                    money,
                    qty,
                    str(buyer_id) if buyer_id else None,
                    str(seller_id) if seller_id else None,
                    is_org_buyer,
                    is_org_seller,
                )
            )

        for tlist in trades_by_item.values():
            tlist.sort(key=lambda r: r[0])

        # Compute global battle activity (active battles, 15m hits & damage delta, active bounty pool)
        battles_hist = history.setdefault(
            "battles", {k: [None] * prev_len for k in Storage.SIGNAL_BATTLE_METRICS}
        )
        for bk in Storage.SIGNAL_BATTLE_METRICS:
            if bk not in battles_hist:
                battles_hist[bk] = [None] * prev_len
            while len(battles_hist[bk]) < prev_len:
                battles_hist[bk].insert(0, None)

        prev_battle_state = history.get("_battle_state")
        if not isinstance(prev_battle_state, dict):
            prev_battle_state = {}

        if isinstance(battles_list, list):
            active_battles = 0
            funded_battles = 0
            active_bounty_pool = 0.0
            new_battle_state: dict[str, list[float]] = {}
            has_prev_state = bool(prev_battle_state) and use_prev_window
            hits_delta = 0 if has_prev_state else None
            funded_hits_delta = 0 if has_prev_state else None
            dmg_delta = 0.0 if has_prev_state else None

            for b in battles_list:
                if not isinstance(b, dict) or not b.get("_id"):
                    continue
                bid = str(b["_id"])
                cur_hits, cur_dmg, b_pool = Storage._extract_battle_totals(b)
                if b.get("isActive"):
                    active_battles += 1
                    active_bounty_pool += b_pool
                    if b_pool > 0.0:
                        funded_battles += 1
                new_battle_state[bid] = [cur_hits, round(cur_dmg, 1)]

                if has_prev_state and hits_delta is not None and dmg_delta is not None:
                    h_inc = 0
                    if bid in prev_battle_state and isinstance(prev_battle_state[bid], list) and len(prev_battle_state[bid]) >= 2:
                        prev_h = int(prev_battle_state[bid][0] or 0)
                        prev_d = float(prev_battle_state[bid][1] or 0.0)
                        h_inc = max(0, cur_hits - prev_h)
                        hits_delta += h_inc
                        dmg_delta += max(0.0, cur_dmg - prev_d)
                    else:
                        # Brand new battle created within this window
                        b_created = b.get("createdAt")
                        if b_created:
                            try:
                                b_ts = datetime.fromisoformat(
                                    str(b_created).replace("Z", "+00:00")
                                ).timestamp()
                                if b_ts > window_start:
                                    h_inc = cur_hits
                                    hits_delta += h_inc
                                    dmg_delta += cur_dmg
                            except Exception:
                                pass
                    if funded_hits_delta is not None and b_pool > 0.0:
                        funded_hits_delta += h_inc

            battles_hist["active_battles"].append(active_battles)
            battles_hist["hits_15m"].append(hits_delta)
            battles_hist["damage_15m"].append(round(dmg_delta) if dmg_delta is not None else None)
            battles_hist["active_bounty_pool"].append(round(active_bounty_pool, 2))
            battles_hist["funded_battles"].append(funded_battles)
            battles_hist["funded_hits_15m"].append(funded_hits_delta)
            history["_battle_state"] = new_battle_state
        else:
            battles_hist["active_battles"].append(None)
            battles_hist["hits_15m"].append(None)
            battles_hist["damage_15m"].append(None)
            battles_hist["active_bounty_pool"].append(None)
            battles_hist["funded_battles"].append(None)
            battles_hist["funded_hits_15m"].append(None)

        items_map = history.setdefault("items", {})
        labels.append(snap_ts)

        for item in config.ALL_MARKET_ITEMS:
            if item not in items_map:
                items_map[item] = {k: [None] * prev_len for k in Storage.SIGNAL_HISTORY_METRICS}
            item_hist = items_map[item]
            for k in Storage.SIGNAL_HISTORY_METRICS:
                if k not in item_hist:
                    item_hist[k] = [None] * prev_len
                while len(item_hist[k]) < prev_len:
                    item_hist[k].insert(0, None)

            it_snap = ob_snapshot.get(item, {})
            sell_block = it_snap.get("sell", it_snap)
            buy_block = it_snap.get("buy", it_snap.get("buy_depth", {}))
            s_ladder = sell_block.get("ladder", it_snap.get("ladder", [])) or []
            b_ladder = buy_block.get("ladder", []) or []

            best_bid = (
                round(float(b_ladder[0].get("p", b_ladder[0].get("price", 0.0))), 4)
                if b_ladder
                else 0.0
            )
            best_ask = (
                round(float(s_ladder[0].get("p", s_ladder[0].get("price", 0.0))), 4)
                if s_ladder
                else 0.0
            )

            if b_ladder and best_bid > 0:
                b0_q = int(b_ladder[0].get("q", b_ladder[0].get("quantity", 0)))
                buy_top1_btc = round(float(b_ladder[0].get("m", best_bid * b0_q)), 2)
            else:
                buy_top1_btc = 0.0

            if s_ladder and best_ask > 0:
                s0_q = int(s_ladder[0].get("q", s_ladder[0].get("quantity", 0)))
                sell_top1_btc = round(float(s_ladder[0].get("m", best_ask * s0_q)), 2)
            else:
                sell_top1_btc = 0.0

            tot_top1 = buy_top1_btc + sell_top1_btc
            bp_top1 = round((buy_top1_btc / tot_top1) * 100, 1) if tot_top1 > 0 else None

            def _weighted_pair_at(
                half_life: float, bid_anchor: float, ask_anchor: float
            ) -> tuple[float, float, float | None]:
                bw = Storage.compute_weighted_depth_money(b_ladder, bid_anchor, True, half_life)
                sw = Storage.compute_weighted_depth_money(s_ladder, ask_anchor, False, half_life)
                tot = bw + sw
                bp = round((bw / tot) * 100, 1) if tot > 0 else None
                return bw, sw, bp

            _, _, bp_h1 = _weighted_pair_at(0.01, best_bid, best_ask)
            buy_w2_raw, sell_w2_raw, bp_h2 = _weighted_pair_at(0.02, best_bid, best_ask)
            _, _, bp_h3 = _weighted_pair_at(0.03, best_bid, best_ask)
            _, _, bp_h5 = _weighted_pair_at(0.05, best_bid, best_ask)

            # Dust-filtered anchor (>= 500 BTC) + 5K BTC price-impact depth + near-book whale share
            eff_bid = round(Storage.compute_effective_price(b_ladder, 500.0), 4) if b_ladder else 0.0
            eff_ask = round(Storage.compute_effective_price(s_ladder, 500.0), 4) if s_ladder else 0.0
            bid_5k = round(Storage.compute_effective_price(b_ladder, 5000.0), 4) if b_ladder else 0.0
            ask_5k = round(Storage.compute_effective_price(s_ladder, 5000.0), 4) if s_ladder else 0.0

            _, _, bp_h1_clean = _weighted_pair_at(0.01, eff_bid, eff_ask)
            buy_w2_clean, sell_w2_clean, _ = _weighted_pair_at(0.02, eff_bid, eff_ask)
            _, _, bp_h5_clean = _weighted_pair_at(0.05, eff_bid, eff_ask)

            ob_near_top1_buy_share = Storage.compute_near_top1_share(
                b_ladder,
                buy_block.get("top_buyers") or it_snap.get("top_buyers") or [],
                eff_bid if eff_bid > 0 else best_bid,
                True,
                0.02,
            )
            ob_near_top1_sell_share = Storage.compute_near_top1_share(
                s_ladder,
                sell_block.get("top_sellers") or it_snap.get("top_sellers") or [],
                eff_ask if eff_ask > 0 else best_ask,
                False,
                0.02,
            )

            # Taker Buy % + participant breadth & whale/org concentration over the interval
            prev_bid = item_hist["best_bid"][-1] if prev_len > 0 else None
            prev_ask = item_hist["best_ask"][-1] if prev_len > 0 else None
            prev_mid = (
                (float(prev_bid) + float(prev_ask)) / 2.0
                if (prev_bid and prev_ask and prev_bid > 0 and prev_ask > 0)
                else 0.0
            )
            cur_mid = (best_bid + best_ask) / 2.0 if (best_bid > 0 and best_ask > 0) else 0.0

            item_trades = trades_by_item.get(item) or []
            buy_vol = 0.0
            sell_vol = 0.0
            org_buy_vol = 0.0
            org_sell_vol = 0.0
            total_money = 0.0
            total_units = 0
            buyer_vols: dict[str, float] = {}
            seller_vols: dict[str, float] = {}
            last_tx_price: float | None = None
            span = float(snap_ts - prev_ts) if use_prev_window and prev_ts is not None else 0.0

            for tx_ts, tx_price, tx_money, tx_qty, b_id, s_id, is_org_b, is_org_s in item_trades:
                total_money += tx_money
                total_units += tx_qty
                if is_org_b:
                    org_buy_vol += tx_money
                if is_org_s:
                    org_sell_vol += tx_money
                if b_id:
                    buyer_vols[b_id] = buyer_vols.get(b_id, 0.0) + tx_money
                if s_id:
                    seller_vols[s_id] = seller_vols.get(s_id, 0.0) + tx_money

                if use_prev_window and prev_mid > 0 and cur_mid > 0 and span > 0:
                    alpha = min(1.0, max(0.0, (tx_ts - prev_ts) / span))
                    ref_mid = prev_mid + alpha * (cur_mid - prev_mid)
                else:
                    ref_mid = cur_mid if cur_mid > 0 else prev_mid

                if ref_mid > 0:
                    if tx_price > ref_mid + 1e-9:
                        buy_vol += tx_money
                    elif tx_price < ref_mid - 1e-9:
                        sell_vol += tx_money
                    elif last_tx_price is not None and tx_price > last_tx_price + 1e-9:
                        buy_vol += tx_money
                    elif last_tx_price is not None and tx_price < last_tx_price - 1e-9:
                        sell_vol += tx_money
                    else:
                        buy_vol += tx_money * 0.5
                        sell_vol += tx_money * 0.5
                last_tx_price = tx_price

            classified_vol = buy_vol + sell_vol
            taker_buy_pct_15m = (
                round((buy_vol / classified_vol) * 100, 1) if classified_vol > 0 else None
            )
            vol_15m_btc = round(total_money, 2)
            tx_15m = len(item_trades)
            vwap_15m = round(total_money / total_units, 4) if total_units > 0 else None
            unique_buyers_15m = len(buyer_vols)
            unique_sellers_15m = len(seller_vols)
            top1_buyer_share_15m = (
                round((max(buyer_vols.values()) / total_money) * 100, 1)
                if (total_money > 0 and buyer_vols)
                else None
            )
            top1_seller_share_15m = (
                round((max(seller_vols.values()) / total_money) * 100, 1)
                if (total_money > 0 and seller_vols)
                else None
            )

            item_hist["best_bid"].append(best_bid if best_bid > 0 else None)
            item_hist["best_ask"].append(best_ask if best_ask > 0 else None)
            item_hist["buy_w2"].append(round(buy_w2_raw, 2))
            item_hist["sell_w2"].append(round(sell_w2_raw, 2))
            item_hist["bp_top1"].append(bp_top1)
            item_hist["bp_h1"].append(bp_h1)
            item_hist["bp_h2"].append(bp_h2)
            item_hist["bp_h3"].append(bp_h3)
            item_hist["bp_h5"].append(bp_h5)
            item_hist["buy_top1_btc"].append(buy_top1_btc)
            item_hist["sell_top1_btc"].append(sell_top1_btc)
            item_hist["taker_buy_pct_15m"].append(taker_buy_pct_15m)
            item_hist["vol_15m_btc"].append(vol_15m_btc)
            item_hist["tx_15m"].append(tx_15m)
            item_hist["vwap_15m"].append(vwap_15m)
            item_hist["unique_buyers_15m"].append(unique_buyers_15m)
            item_hist["unique_sellers_15m"].append(unique_sellers_15m)
            item_hist["top1_buyer_share_15m"].append(top1_buyer_share_15m)
            item_hist["top1_seller_share_15m"].append(top1_seller_share_15m)
            item_hist["eff_bid"].append(eff_bid if eff_bid > 0 else None)
            item_hist["eff_ask"].append(eff_ask if eff_ask > 0 else None)
            item_hist["bp_h1_clean"].append(bp_h1_clean)
            item_hist["bp_h5_clean"].append(bp_h5_clean)
            item_hist["buy_w2_clean"].append(round(buy_w2_clean, 2))
            item_hist["sell_w2_clean"].append(round(sell_w2_clean, 2))
            item_hist["bid_5k"].append(bid_5k if bid_5k > 0 else None)
            item_hist["ask_5k"].append(ask_5k if ask_5k > 0 else None)
            item_hist["ob_near_top1_buy_share"].append(ob_near_top1_buy_share)
            item_hist["ob_near_top1_sell_share"].append(ob_near_top1_sell_share)
            item_hist["org_buy_vol_15m"].append(round(org_buy_vol, 2))
            item_hist["org_sell_vol_15m"].append(round(org_sell_vol, 2))
            book = (research.current.book if research.current else None) or {}
            extra = research.signal_extras(it_snap, book.get("items", {}).get(item, {}), snap_ts-window_start)
            for key, value in extra.items():
                item_hist[key].append(value)

        return Storage.trim_history_by_age(history, max_days=config.HISTORY_RETENTION_DAYS)

    @staticmethod
    def save_signal_history(history: dict[str, Any]) -> None:
        Storage._write_json_gz(config.HISTORY_SIGNALS_FILE, history)

    # =========================================================================
    # 2C. LIVE FORECAST AUDIT LOG (data_store/forecast_log.json.gz)
    # =========================================================================

    FORECAST_LOG_METRICS = (
        "vol_1h_btc", "is_hot_vol",
        "best_bid",
        "best_ask",
        "mid",
        "spread_pct",
        "vol_spike_x",
        "score_6h",
        "tier_6h",
        "score_24h",
        "tier_24h",
    )

    CURRENT_FORECAST_MODEL_SPEC = {
        "version": "v2_smooth_45m_90m",
        "h6": "NoTop1_A(0.25*bp_h1+0.20*slope+0.30*z72+0.25*ofi6; book_smooth=45m)",
        "h24": "FINAL_24h(0.32*z72+0.18*ofi24+0.20*-d7+0.18*-pp3+0.12*-rel; L2_cases; book_smooth=90m)",
        "hot_vol": ">=3.0x & >=5000 BTC",
        "cal_window_days": 30,
        "cal_mode": "per_group(raw7,craft13;cases3->craft)",
    }

    @staticmethod
    def load_forecast_log() -> dict[str, Any]:
        raw = Storage._read_json_gz(config.HISTORY_FORECAST_LOG_FILE)
        if isinstance(raw, dict) and "labels" in raw and "items" in raw:
            return raw
        return {
            "version": 2,
            "model_spec": dict(Storage.CURRENT_FORECAST_MODEL_SPEC),
            "spec_history": [],
            "labels": [],
            "items": {
                item: {k: [] for k in Storage.FORECAST_LOG_METRICS}
                for item in config.ALL_MARKET_ITEMS
            },
        }

    @staticmethod
    def append_forecast_log(
        log_data: dict[str, Any], analytics_payload: dict[str, Any]
    ) -> tuple[dict[str, Any], bool]:
        """
        Appends live emitted 6h/24h forecasts + bid/ask/mid/spread/vol_spike_x
        to data_store/forecast_log.json.gz for clean out-of-time auditing.
        Deduped strictly by analytics_payload['timestamp'] so hourly companies
        rebuilds never log duplicate entries.
        """
        if not isinstance(analytics_payload, dict):
            return log_data, False
        snap_ts = int(analytics_payload.get("timestamp") or 0)
        items_src = analytics_payload.get("items") or {}
        if snap_ts <= 0 or not items_src:
            return log_data, False

        labels = log_data.setdefault("labels", [])
        if labels and labels[-1] == snap_ts:
            return log_data, False
        # Also guard against out-of-order / already-recorded timestamps
        if labels and snap_ts < labels[-1]:
            return log_data, False

        # Record model spec transitions with exact effective_ts for clean audit slicing
        if log_data.get("model_spec") != Storage.CURRENT_FORECAST_MODEL_SPEC:
            spec_hist = log_data.setdefault("spec_history", [])
            if isinstance(spec_hist, list):
                spec_hist.append(
                    {
                        "effective_ts": snap_ts,
                        "spec": dict(Storage.CURRENT_FORECAST_MODEL_SPEC),
                    }
                )
            log_data["version"] = 2
            log_data["model_spec"] = dict(Storage.CURRENT_FORECAST_MODEL_SPEC)

        prev_len = len(labels)
        labels.append(snap_ts)
        items_map = log_data.setdefault("items", {})

        for code in config.ALL_MARKET_ITEMS:
            if code not in items_map:
                items_map[code] = {k: [None] * prev_len for k in Storage.FORECAST_LOG_METRICS}
            ih = items_map[code]
            for k in Storage.FORECAST_LOG_METRICS:
                if k not in ih:
                    ih[k] = [None] * prev_len
                while len(ih[k]) < prev_len:
                    ih[k].insert(0, None)

            it = items_src.get(code) or {}
            f6 = it.get("forecast_6h") or {}
            f24 = it.get("forecast_24h") or {}
            ih["best_bid"].append(it.get("best_bid"))
            ih["best_ask"].append(it.get("best_ask"))
            ih["mid"].append(it.get("mid"))
            ih["spread_pct"].append(it.get("spread_pct"))
            ih["vol_spike_x"].append(it.get("vol_spike_x"))
            ih["is_hot_vol"].append(it.get("is_hot_anomaly"))
            ih["vol_1h_btc"].append(it.get("vol_1h_btc"))
            ih["score_6h"].append(f6.get("score"))
            ih["tier_6h"].append(f6.get("tier") if f6.get("score") is not None else None)
            ih["score_24h"].append(f24.get("score"))
            ih["tier_24h"].append(f24.get("tier") if f24.get("score") is not None else None)

        Storage.trim_history_by_age(log_data, max_days=config.HISTORY_RETENTION_DAYS)

        return log_data, True

    @staticmethod
    def build_analytics_history_slice(
        forecast_log: dict[str, Any] | None,
        analytics_payload: dict[str, Any] | None = None,
        max_days: int = config.HISTORY_RETENTION_DAYS,
        raw_days: int = config.FE_ANALYTICS_RAW_DAYS,
        archive_bucket_sec: int = config.FE_ANALYTICS_ARCHIVE_BUCKET_SEC,
    ) -> dict[str, Any]:
        """
        Exports a compact frontend slice (`public/data/analytics_history.json`)
        strictly from live emitted records in `data_store/forecast_log.json.gz`
        (no retroactive recalculation and no averaging of mid/score/tier):
        - 0..`raw_days` (30d): 100% raw live snapshots (zero missed short signals).
        - `raw_days`..`max_days` (30-180d): nearest real live snapshot to each
          clock-aligned `archive_bucket_sec` (3h: 00/03/06/09/12/15/18/21 UTC)
          boundary, strictly dividing both 6h and 24h horizons for exact forward checks.
        """
        fl = forecast_log if isinstance(forecast_log, dict) else {}
        raw_labels = [int(x) for x in (fl.get("labels") or []) if x is not None]
        n = len(raw_labels)
        an = analytics_payload if isinstance(analytics_payload, dict) else {}
        thresholds = (an.get("calibration") or {}).get("thresholds") or {}
        cal_groups = {
            code: (it.get("cal_group") or "craft")
            for code, it in (an.get("items") or {}).items()
            if isinstance(it, dict)
        }

        if n == 0:
            return {
                "timestamp": int(an.get("timestamp") or 0),
                "labels": [],
                "thresholds": thresholds,
                "cal_groups": cal_groups,
                "items": {},
            }

        latest_ts = raw_labels[-1]
        min_ts = latest_ts - max(1, int(max_days)) * 86400
        start_idx = bisect.bisect_left(raw_labels, min_ts)

        bucket = max(0, int(archive_bucket_sec))
        if bucket > 0 and raw_days < max_days:
            raw_cutoff = ((latest_ts - max(0, int(raw_days)) * 86400) // bucket) * bucket
        else:
            raw_cutoff = min_ts

        # Pick authentic snapshots: nearest real record per 3h boundary in [min_ts, raw_cutoff),
        # plus 100% of raw records for ts >= raw_cutoff.
        archive_best: dict[int, tuple[int, int]] = {}  # target_ts -> (abs_diff, idx)
        raw_indices: list[int] = []
        for i in range(start_idx, n):
            ts = raw_labels[i]
            if ts >= raw_cutoff or bucket <= 0:
                raw_indices.append(i)
            else:
                target = int(round(ts / bucket)) * bucket
                if target >= raw_cutoff:
                    # Boundary slot already covered by raw zone; snap down to previous slot
                    target = (ts // bucket) * bucket
                diff = abs(ts - target)
                prev = archive_best.get(target)
                if prev is None or diff < prev[0]:
                    archive_best[target] = (diff, i)

        selected_indices = sorted(
            {idx for _, idx in archive_best.values()}
        ) + raw_indices
        sliced_labels = [raw_labels[i] for i in selected_indices]
        m = len(sliced_labels)

        def _pick_round(arr: Any, decimals: int | None) -> list[Any]:
            if not isinstance(arr, list):
                return [None] * m
            aligned = Storage._align_series_to_len(arr, n)
            out: list[Any] = []
            for idx in selected_indices:
                v = aligned[idx]
                if v is None:
                    out.append(None)
                elif decimals is None:
                    out.append(int(v))
                else:
                    out.append(round(float(v), decimals))
            return out

        fl_items = fl.get("items") or {}
        items_out: dict[str, dict[str, list[Any]]] = {}
        for code in config.ALL_MARKET_ITEMS:
            ih = fl_items.get(code)
            if not isinstance(ih, dict):
                continue
            items_out[code] = {
                "mid": _pick_round(ih.get("mid"), 4),
                "s6": _pick_round(ih.get("score_6h"), 2),
                "t6": _pick_round(ih.get("tier_6h"), None),
                "s24": _pick_round(ih.get("score_24h"), 2),
                "t24": _pick_round(ih.get("tier_24h"), None),
            }

        return {
            "timestamp": sliced_labels[-1],
            "labels": sliced_labels,
            "thresholds": thresholds,
            "cal_groups": cal_groups,
            "items": items_out,
        }

    @staticmethod
    def save_forecast_log(log_data: dict[str, Any]) -> None:
        Storage._write_json_gz(config.HISTORY_FORECAST_LOG_FILE, log_data)

    # =========================================================================
    # 3. TRADES, DAILY STATS, LEADERBOARDS & PLAYERS CACHE
    # =========================================================================

    @staticmethod
    def load_latest_trades() -> tuple[dict[str, Any] | None, int | None]:
        raw = None
        if os.path.exists(config.LATEST_TRADES_FILE):
            raw = Storage._read_json_gz(config.LATEST_TRADES_FILE)
        elif os.path.exists(config.LEGACY_LATEST_TRADES_FILE):
            raw = Storage._read_json(config.LEGACY_LATEST_TRADES_FILE)
        if isinstance(raw, dict):
            return raw, raw.get("timestamp")
        return None, None

    @staticmethod
    def save_latest_trades(data: dict[str, Any]) -> None:
        if "timestamp" not in data:
            data["timestamp"] = int(datetime.now(timezone.utc).timestamp())
        Storage._write_json_gz(config.LATEST_TRADES_FILE, data)
        if os.path.exists(config.LEGACY_LATEST_TRADES_FILE):
            try:
                os.remove(config.LEGACY_LATEST_TRADES_FILE)
            except OSError as e:
                logger.warning(f"Failed to remove legacy {config.LEGACY_LATEST_TRADES_FILE}: {e}")

    @staticmethod
    def load_trades_history() -> dict[str, Any]:
        raw = Storage._read_json(config.HISTORY_TRADES_FILE)
        if isinstance(raw, dict) and "labels" in raw and "items" in raw:
            return raw
        return {
            "labels": [],
            "items": {
                item: {
                    "hourly_units": [],
                    "hourly_pp": [],
                    "hourly_money": [],
                    "hourly_vwap": [],
                    "hourly_tx": [],
                }
                for item in config.ALL_MARKET_ITEMS
            },
        }

    @staticmethod
    def save_trades_history(history: dict[str, Any]) -> None:
        Storage._write_json(config.HISTORY_TRADES_FILE, history)

    @staticmethod
    def empty_daily_archive() -> dict[str, Any]:
        return {
            "days_count": 0,
            "start_date": None,
            "end_date": None,
            "archived_days": [],
            "tx_count": 0,
            "players": {},
            "item_profiles": {},
            "item_daily_vwap": {},
        }

    @staticmethod
    def load_daily_trader_stats() -> dict[str, Any]:
        stats_dir = config.DAILY_TRADER_STATS_DIR
        if os.path.isdir(stats_dir):
            entries = sorted(os.listdir(stats_dir))
            shard_files = [
                f for f in entries if f.endswith(".json.gz") and f != "archive.json.gz"
            ]
            meta_path = os.path.join(stats_dir, "meta.json")
            archive_path = os.path.join(stats_dir, "archive.json.gz")
            if shard_files or os.path.exists(meta_path) or os.path.exists(archive_path):
                meta = Storage._read_json(meta_path, default={}) or {}
                archive = Storage._read_json_gz(archive_path)
                if not isinstance(archive, dict):
                    archive = Storage.empty_daily_archive()

                days: dict[str, Any] = {}
                day_item_profiles: dict[str, Any] = {}
                day_tx_counts: dict[str, int] = {}
                for fname in shard_files:
                    shard = Storage._read_json_gz(os.path.join(stats_dir, fname))
                    if not isinstance(shard, dict):
                        continue
                    day_key = str(shard.get("day") or fname[:-8])
                    days[day_key] = shard.get("players") or {}
                    day_item_profiles[day_key] = shard.get("item_profiles") or {}
                    day_tx_counts[day_key] = int(shard.get("tx_count", 0) or 0)

                return {
                    "last_updated": int(meta.get("last_updated", 0) or 0),
                    "days": days,
                    "day_item_profiles": day_item_profiles,
                    "day_tx_counts": day_tx_counts,
                    "archive": archive,
                }

        # Fallback: migrate seamlessly from legacy monolithic daily_trader_stats.json
        if os.path.exists(config.LEGACY_DAILY_TRADER_STATS_FILE):
            raw = Storage._read_json(config.LEGACY_DAILY_TRADER_STATS_FILE)
            if isinstance(raw, dict) and "days" in raw:
                raw.setdefault("day_item_profiles", {})
                raw.setdefault("day_tx_counts", {})
                if not isinstance(raw.get("archive"), dict):
                    raw["archive"] = Storage.empty_daily_archive()
                return raw

        return {
            "last_updated": 0,
            "days": {},
            "day_item_profiles": {},
            "day_tx_counts": {},
            "archive": Storage.empty_daily_archive(),
        }

    @staticmethod
    def save_daily_trader_stats(stats: dict[str, Any]) -> None:
        stats_dir = config.DAILY_TRADER_STATS_DIR
        os.makedirs(stats_dir, exist_ok=True)

        dirty_days = stats.get("_dirty_days")
        archive_dirty = bool(stats.get("_archive_dirty", False))

        days = stats.get("days") or {}
        profiles = stats.get("day_item_profiles") or {}
        tx_counts = stats.get("day_tx_counts") or {}
        archive = stats.get("archive") or Storage.empty_daily_archive()

        Storage._write_json(
            os.path.join(stats_dir, "meta.json"),
            {
                "last_updated": int(
                    stats.get("last_updated")
                    or datetime.now(timezone.utc).timestamp()
                )
            },
            compact=True,
        )

        archive_path = os.path.join(stats_dir, "archive.json.gz")
        if archive_dirty or (
            archive.get("days_count", 0) > 0 and not os.path.exists(archive_path)
        ):
            Storage._write_json_gz(archive_path, archive)

        for day_key, players_data in days.items():
            shard_path = os.path.join(stats_dir, f"{day_key}.json.gz")
            if (
                dirty_days is None
                or day_key in dirty_days
                or not os.path.exists(shard_path)
            ):
                shard_payload = {
                    "day": day_key,
                    "players": players_data,
                    "item_profiles": profiles.get(day_key) or {},
                    "tx_count": int(tx_counts.get(day_key, 0) or 0),
                }
                Storage._write_json_gz(shard_path, shard_payload)

        # Prune rolled-off daily shard files no longer present in `days`
        active_shards = {f"{d}.json.gz" for d in days}
        for fname in os.listdir(stats_dir):
            if (
                fname.endswith(".json.gz")
                and fname != "archive.json.gz"
                and fname not in active_shards
            ):
                try:
                    os.remove(os.path.join(stats_dir, fname))
                except OSError as e:
                    logger.warning(f"Failed to remove obsolete shard {fname}: {e}")

        if os.path.exists(config.LEGACY_DAILY_TRADER_STATS_FILE):
            try:
                os.remove(config.LEGACY_DAILY_TRADER_STATS_FILE)
            except OSError as e:
                logger.warning(
                    f"Failed to remove legacy {config.LEGACY_DAILY_TRADER_STATS_FILE}: {e}"
                )

    @staticmethod
    def load_market_leaderboards() -> dict[str, Any] | None:
        return Storage._read_json(config.MARKET_LEADERBOARDS_FILE)

    @staticmethod
    def save_market_leaderboards(leaderboards: dict[str, Any]) -> None:
        Storage._write_json(config.MARKET_LEADERBOARDS_FILE, leaderboards)

    @staticmethod
    def load_known_players() -> dict[str, dict[str, Any]]:
        raw = Storage._read_json(config.KNOWN_PLAYERS_FILE)
        if isinstance(raw, dict) and "players" in raw:
            players_data = raw["players"]
            if isinstance(players_data, list):
                return {
                    uid: {"id": uid, "name": f"Player_{uid[:6]}", "type": "user"}
                    for uid in players_data
                    if isinstance(uid, str)
                }
            if isinstance(players_data, dict):
                return players_data
        return {}

    @staticmethod
    def save_known_players(players: dict[str, dict[str, Any]]) -> None:
        payload = {
            "updated_at": int(datetime.now(timezone.utc).timestamp()),
            "count": len(players),
            "players": dict(sorted(players.items())),
        }
        Storage._write_json(config.KNOWN_PLAYERS_FILE, payload)

    @staticmethod
    def load_player_meta_cache() -> dict[str, dict[str, Any]]:
        return {}

    @staticmethod
    def save_player_meta_cache(entities: dict[str, dict[str, Any]]) -> None:
        pass

    # =========================================================================
    # 3B. COMPANIES & REGIONAL TAX STORAGE
    # =========================================================================

    @staticmethod
    def load_company_owner_cache() -> dict[str, Any]:
        payload = Storage._read_json_gz(config.COMPANY_OWNER_CACHE_FILE, {})
        if isinstance(payload, dict) and payload.get("version") == 1:
            owners = payload.get("owners")
            if isinstance(owners, dict):
                return owners
        return {}

    @staticmethod
    def save_company_owner_cache(owners: dict[str, Any]) -> None:
        path = config.COMPANY_OWNER_CACHE_FILE
        # A failed write must not replace the previous complete cache.
        temp_path = path + ".tmp"
        try:
            Storage._write_json_gz(temp_path, {"version": 1, "owners": owners})
            os.replace(temp_path, path)
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)

    @staticmethod
    def save_latest_companies(snapshot: dict[str, Any]) -> None:
        if "timestamp" not in snapshot:
            snapshot["timestamp"] = int(datetime.now(timezone.utc).timestamp())
        Storage._write_json(config.LATEST_COMPANIES_FILE, snapshot)

    @staticmethod
    def load_latest_companies() -> tuple[dict[str, Any] | None, int | None]:
        raw = Storage._read_json(config.LATEST_COMPANIES_FILE)
        if isinstance(raw, dict) and ("by_items" in raw or "by_countries" in raw):
            return raw, raw.get("timestamp")
        return None, None

    # v0.28.3-beta capped ranking.getRanking at Top 100 (2026-11-16T13:59:40Z),
    # recording corrupted snapshots (< 10k companies vs ~90k baseline).
    _COMPANIES_INCIDENT_START_TS = 1794837000
    _COMPANIES_INCIDENT_END_TS = 1794960000
    _COMPANIES_INCIDENT_MIN_VALID = 10000
    _COMPANIES_V_DIP_RATIO = 0.92  # Single-point dropout (>8% below both immediate neighbors)

    @staticmethod
    def _prune_series_by_indices(
        container: dict[str, Any], keep_indices: list[int]
    ) -> None:
        for key, series in container.items():
            if isinstance(series, list):
                container[key] = [
                    series[i] if i < len(series) else 0 for i in keep_indices
                ]

    @classmethod
    def _is_v_shaped_dip(cls, series: list[Any], idx: int) -> bool:
        if idx <= 0 or idx >= len(series) - 1:
            return False
        prev_v = series[idx - 1]
        curr_v = series[idx]
        next_v = series[idx + 1]
        if not (
            isinstance(prev_v, (int, float))
            and isinstance(curr_v, (int, float))
            and isinstance(next_v, (int, float))
        ):
            return False
        neighbor_min = min(prev_v, next_v)
        return neighbor_min > 0 and curr_v < neighbor_min * cls._COMPANIES_V_DIP_RATIO

    @classmethod
    def clean_companies_history(cls, history: dict[str, Any]) -> dict[str, Any]:
        """
        Removes corrupted companies snapshots captured during the v0.28.3-beta ranking outage
        as well as single-point V-shaped dropouts caused by partial API batch failures.
        """
        if not isinstance(history, dict):
            return history
        labels = history.get("labels")
        glob = history.get("global")
        if not isinstance(labels, list) or not isinstance(glob, dict):
            return history
        comp_series = glob.get("companies")
        if not isinstance(comp_series, list) or not labels:
            return history
        pp_series = glob.get("pp_hr") if isinstance(glob.get("pp_hr"), list) else []

        keep_indices: list[int] = []
        removed = 0
        for idx, ts in enumerate(labels):
            comp_val = comp_series[idx] if idx < len(comp_series) else None
            is_outage = (
                isinstance(ts, (int, float))
                and cls._COMPANIES_INCIDENT_START_TS <= ts <= cls._COMPANIES_INCIDENT_END_TS
                and isinstance(comp_val, (int, float))
                and comp_val < cls._COMPANIES_INCIDENT_MIN_VALID
            )
            is_v_dip = cls._is_v_shaped_dip(comp_series, idx) or (
                len(pp_series) == len(labels) and cls._is_v_shaped_dip(pp_series, idx)
            )
            if is_outage or is_v_dip:
                removed += 1
            else:
                keep_indices.append(idx)

        if removed == 0:
            return history

        history["labels"] = [labels[i] for i in keep_indices]
        cls._prune_series_by_indices(glob, keep_indices)
        for item_hist in (history.get("items") or {}).values():
            if isinstance(item_hist, dict):
                cls._prune_series_by_indices(item_hist, keep_indices)
        for country_hist in (history.get("countries") or {}).values():
            if isinstance(country_hist, dict):
                cls._prune_series_by_indices(country_hist, keep_indices)

        logger.info(
            f"Cleaned {removed} corrupted companies history snapshot(s) from {config.HISTORY_COMPANIES_FILE}."
        )
        return history

    @staticmethod
    def load_companies_history() -> dict[str, Any]:
        raw = Storage._read_json(config.HISTORY_COMPANIES_FILE)
        if (
            isinstance(raw, dict)
            and "labels" in raw
            and "items" in raw
            and "countries" in raw
            and "global" in raw
        ):
            return Storage.clean_companies_history(raw)
        return {
            "labels": [],
            "global": {
                "companies": [],
                "pp_hr": [],
                "wages_hr": [],
                "tax_total_hr": [],
            },
            "items": {
                item: {
                    "companies": [],
                    "pp_hr": [],
                    "wages_hr": [],
                    "traded_pct": [],
                }
                for item in config.ITEM_PRETTY_NAMES
            },
            "countries": {},
            "countries_meta": {},
        }

    @staticmethod
    def append_companies_snapshot(
        history: dict[str, Any], snapshot: dict[str, Any]
    ) -> dict[str, Any]:
        now_ts = int(
            snapshot.get("timestamp") or datetime.now(timezone.utc).timestamp()
        )
        history["labels"].append(now_ts)
        prev_len = len(history["labels"]) - 1

        if "global" not in history:
            history["global"] = {}
        summary = snapshot.get("summary") or {}
        tax_inc = summary.get("global_tax_income") or {}
        global_vals = {
            "companies": int(summary.get("total_companies", 0) or 0),
            "pp_hr": round(float(summary.get("total_pp_hr", 0.0) or 0.0), 2),
            "wages_hr": round(float(summary.get("total_wages_hr", 0.0) or 0.0), 4),
            "tax_total_hr": round(float(tax_inc.get("total", 0.0) or 0.0), 4),
        }
        for gk, gval in global_vals.items():
            if gk not in history["global"]:
                history["global"][gk] = [0] * prev_len
            while len(history["global"][gk]) < prev_len:
                history["global"][gk].insert(0, 0)
            history["global"][gk].append(gval)

        # Per-item history
        by_items = snapshot.get("by_items") or {}
        if "items" not in history:
            history["items"] = {}

        trades_snap, _ = Storage.load_latest_trades()
        trades_24h_items = (
            (trades_snap or {}).get("periods", {}).get("24h", {}).get("items", {})
        )

        for code in config.ITEM_PRETTY_NAMES:
            if code not in history["items"]:
                history["items"][code] = {
                    k: [0] * prev_len
                    for k in ("companies", "pp_hr", "wages_hr", "traded_pct")
                }
            ih = history["items"][code]
            it_snap = by_items.get(code) or {}

            tr_24h = trades_24h_items.get(code) or {}
            traded_units_24h = int(tr_24h.get("total_units", 0) or 0)
            units_24h_val = float(it_snap.get("units_24h", 0.0) or 0.0)
            traded_pct = (
                round((traded_units_24h / units_24h_val) * 100, 1)
                if units_24h_val > 0
                else 0.0
            )

            for k, val in (
                ("companies", int(it_snap.get("companies", 0) or 0)),
                ("pp_hr", round(float(it_snap.get("pp_hr", 0.0) or 0.0), 2)),
                ("wages_hr", round(float(it_snap.get("wages_hr", 0.0) or 0.0), 4)),
                ("traded_pct", traded_pct),
            ):
                if k not in ih:
                    ih[k] = [0] * prev_len
                while len(ih[k]) < prev_len:
                    ih[k].insert(0, 0)
                ih[k].append(val)

        # Per-country history
        by_countries = snapshot.get("by_countries") or {}
        if "countries" not in history:
            history["countries"] = {}
        if "countries_meta" not in history:
            history["countries_meta"] = {}

        all_c_keys = set(history["countries"].keys()) | set(by_countries.keys())
        for c_key in all_c_keys:
            if c_key not in history["countries"]:
                history["countries"][c_key] = {
                    k: [0] * prev_len
                    for k in ("companies", "pp_hr", "wages_hr", "tax_total_hr")
                }
            ch = history["countries"][c_key]
            c_snap = by_countries.get(c_key) or {}
            if c_snap.get("name"):
                history["countries_meta"][c_key] = {
                    "code": c_key,
                    "name": c_snap["name"],
                }
            c_inc = c_snap.get("income") or {}
            for k, val in (
                ("companies", int(c_snap.get("companies", 0) or 0)),
                ("pp_hr", round(float(c_snap.get("pp_hr", 0.0) or 0.0), 2)),
                ("wages_hr", round(float(c_snap.get("wages_hr", 0.0) or 0.0), 4)),
                ("tax_total_hr", round(float(c_inc.get("total", 0.0) or 0.0), 4)),
            ):
                if k not in ch:
                    ch[k] = [0] * prev_len
                while len(ch[k]) < prev_len:
                    ch[k].insert(0, 0)
                ch[k].append(val)

        # Retain 180d (0-35d raw, 35-180d 6h archive)
        return Storage.compact_history_archive(history)

    @staticmethod
    def save_companies_history(history: dict[str, Any]) -> None:
        Storage._write_json(config.HISTORY_COMPANIES_FILE, history)

    # =========================================================================
    # 4. FRONTEND STATIC DATA SLICES BUILDER (public/data/*.json)
    # =========================================================================

    @staticmethod
    def _normalize_orderbook_item(
        item_code: str, raw_item: dict[str, Any], sparkline_7d: dict[str, list[float]]
    ) -> dict[str, Any]:
        """
        Ensures unified order book schema whether loaded from new OrderBookAnalyzer
        or legacy latest_market_depth.json.
        """
        pp_per_unit = config.ALL_ITEMS_PP.get(item_code, 0)

        # Extract Sell block
        sell_src = raw_item.get("sell", raw_item)
        raw_sell_ladder = sell_src.get("ladder", [])
        sell_ladder = []
        for row in raw_sell_ladder:
            p = round(float(row.get("p", row.get("price", 0.0))), 3)
            q = int(row.get("q", row.get("quantity", 0)))
            m = round(p * q, 2)
            sell_ladder.append({"p": p, "q": q, "m": m})

        # Extract Buy block
        buy_src = raw_item.get("buy", raw_item.get("buy_depth", {}))
        raw_buy_ladder = buy_src.get("ladder", [])
        buy_ladder = []
        for row in raw_buy_ladder:
            p = round(float(row.get("p", row.get("price", 0.0))), 3)
            q = int(row.get("q", row.get("quantity", 0)))
            m = round(p * q, 2)
            buy_ladder.append({"p": p, "q": q, "m": m})

        best_bid = buy_ladder[0]["p"] if buy_ladder else 0.0
        best_ask = sell_ladder[0]["p"] if sell_ladder else 0.0

        # Outlier thresholds: 2x+ for ask, 2x- for bid
        s_ask_limit = (best_ask * 2.0) if best_ask > 0 else 0.0
        b_bid_limit = (best_bid * 0.5) if best_bid > 0 else 0.0

        reg_sell_units = int(
            sell_src.get(
                "total_units",
                sum(
                    r["q"]
                    for r in sell_ladder
                    if not (s_ask_limit > 0 and r["p"] >= s_ask_limit - 1e-9)
                ),
            )
        )
        sell_pp = int(sell_src.get("total_pp", reg_sell_units * pp_per_unit))
        reg_sell_btc = round(
            float(
                sell_src.get(
                    "total_value_btc",
                    sum(
                        r["m"]
                        for r in sell_ladder
                        if not (s_ask_limit > 0 and r["p"] >= s_ask_limit - 1e-9)
                    ),
                )
            ),
            2,
        )

        sell_top = sell_src.get("top_sellers", [])
        sell_top3_share = round(
            sum(float(s.get("share_pct", 0.0)) for s in sell_top[:3]), 1
        )

        reg_buy_units = int(
            buy_src.get(
                "total_units",
                sum(
                    r["q"]
                    for r in buy_ladder
                    if not (b_bid_limit > 0 and r["p"] < b_bid_limit - 1e-9)
                ),
            )
        )
        buy_pp = int(buy_src.get("total_pp", reg_buy_units * pp_per_unit))
        reg_buy_money = round(
            float(
                buy_src.get(
                    "total_money_btc",
                    buy_src.get(
                        "total_money_invested",
                        sum(
                            r["m"]
                            for r in buy_ladder
                            if not (b_bid_limit > 0 and r["p"] < b_bid_limit - 1e-9)
                        ),
                    ),
                )
            ),
            2,
        )
        buy_top = buy_src.get("top_buyers", [])
        buy_top3_share = round(
            sum(float(b.get("share_pct", 0.0)) for b in buy_top[:3]), 1
        )

        spread_btc = (
            round(best_ask - best_bid, 3)
            if (best_bid > 0 and best_ask > 0)
            else 0.0
        )
        spread_pct = (
            round((spread_btc / best_bid) * 100, 2)
            if (best_bid > 0 and best_ask > 0)
            else 0.0
        )

        return {
            "pp_per_unit": pp_per_unit,
            "best_bid": best_bid,
            "best_ask": best_ask,
            "spread_btc": spread_btc,
            "spread_pct": spread_pct,
            "buy": {
                "total_units": reg_buy_units,
                "total_pp": buy_pp,
                "total_money_btc": reg_buy_money,
                "top3_share_pct": buy_top3_share,
                "top_buyers": buy_top[:3],
                "ladder": buy_ladder,
            },
            "sell": {
                "total_units": reg_sell_units,
                "total_pp": sell_pp,
                "total_value_btc": reg_sell_btc,
                "top3_share_pct": sell_top3_share,
                "top_sellers": sell_top[:3],
                "ladder": sell_ladder,
            },
            "sparkline_7d": sparkline_7d,
        }

    @staticmethod
    def build_frontend_data() -> None:
        """
        Generates the 8 compact JSON files in `public/data/` for the modular static frontend.
        """
        Storage._ensure_dirs()
        now_ts = int(datetime.now(timezone.utc).timestamp())

        prof_snap, prof_ts = Storage.load_latest_profitability()
        prof_hist = Storage.clean_profitability_history(
            Storage.load_profitability_history()
        )

        ob_snap, ob_ts = Storage.load_latest_orderbook()
        ob_hist = Storage.load_orderbook_history()

        trades_snap, trades_ts = Storage.load_latest_trades()
        trades_hist = Storage.load_trades_history()

        leaderboards = Storage.load_market_leaderboards() or {}

        comp_snap, comp_ts = Storage.load_latest_companies()
        comp_hist = Storage.load_companies_history()
        sig_hist = Storage.load_signal_history()

        # Seamlessly upgrade post-cutoff orderbook_history Buy Pressure from H=2% -> H=1%
        # using exact bp_h1 already recorded in signal_history.json.gz.
        if Storage.backfill_orderbook_bp_h1(ob_hist, sig_hist):
            Storage.save_orderbook_history(ob_hist)

        # Build causal 6h / 24h price forecasts & Market Analytics (strictly isolated from ob_hist)
        from src.analyzers.analytics import AnalyticsAnalyzer

        analytics_payload = AnalyticsAnalyzer.build_analytics(
            signal_history=sig_hist,
            prof_history=prof_hist,
            comp_history=comp_hist,
            latest_orderbook=ob_snap,
            trace=research.current.trace if research.current else None,
        )
        analytics_ts = int(analytics_payload.get("timestamp") or 0)
        forecast_log = Storage.load_forecast_log()
        if analytics_ts > 0:
            forecast_log, log_changed = Storage.append_forecast_log(
                forecast_log, analytics_payload
            )
            if log_changed:
                Storage.save_forecast_log(forecast_log)
                if research.current:
                    research.current.archive(
                        forecast_log, analytics_payload, sig_hist, prof_snap, comp_snap, trades_snap,
                        dict(orderbook=ob_ts, trades=trades_ts, profitability=prof_ts, companies=comp_ts))
        analytics_history_payload = Storage.build_analytics_history_slice(
            forecast_log,
            analytics_payload,
            max_days=config.HISTORY_RETENTION_DAYS,
            raw_days=config.FE_ANALYTICS_RAW_DAYS,
            archive_bucket_sec=config.FE_ANALYTICS_ARCHIVE_BUCKET_SEC,
        )

        allowed_market_items = set(config.ALL_MARKET_ITEMS.keys())
        if isinstance(ob_hist.get("items"), dict) and any(
            k not in allowed_market_items for k in ob_hist["items"]
        ):
            ob_hist["items"] = {
                k: v for k, v in ob_hist["items"].items() if k in allowed_market_items
            }
            Storage.save_orderbook_history(ob_hist)

        if isinstance(trades_hist.get("items"), dict) and any(
            k not in allowed_market_items for k in trades_hist["items"]
        ):
            trades_hist["items"] = {
                k: v
                for k, v in trades_hist["items"].items()
                if k in allowed_market_items
            }
            Storage.save_trades_history(trades_hist)

        # Migrate legacy monolithic trade caches to gzip / sharded format before push
        if os.path.exists(config.LEGACY_DAILY_TRADER_STATS_FILE):
            Storage.save_daily_trader_stats(Storage.load_daily_trader_stats())
        if os.path.exists(config.LEGACY_LATEST_TRADES_FILE) and trades_snap is not None:
            Storage.save_latest_trades(trades_snap)

        # Compact legacy indented files in data_store if they exceed 45 MB
        if (
            os.path.exists(config.MARKET_LEADERBOARDS_FILE)
            and os.path.getsize(config.MARKET_LEADERBOARDS_FILE) > 45_000_000
        ):
            raw_data = Storage._read_json(config.MARKET_LEADERBOARDS_FILE)
            if raw_data is not None:
                Storage._write_json(
                    config.MARKET_LEADERBOARDS_FILE, raw_data, compact=True
                )

        # Determine line mapping per item
        item_to_line = {}
        for line_name, codes in config.PRODUCTION_LINES.items():
            for code in codes:
                item_to_line[code] = line_name

        # 1. Build meta.json
        items_meta = {}
        for code, pretty_name in config.ALL_MARKET_ITEMS.items():
            pp = config.ALL_ITEMS_PP.get(code, 0)
            needs = config.DEFAULT_RECIPES.get(code, {})
            if prof_snap and code in prof_snap and "needs" in prof_snap[code]:
                needs = prof_snap[code]["needs"]
            category = (
                "unmanufactured"
                if pp == 0
                else ("raw" if not needs else "manufactured")
            )
            items_meta[code] = {
                "code": code,
                "name": pretty_name,
                "short": config.ITEM_SHORT_NAMES.get(code, pretty_name),
                "pp": pp,
                "color": config.ITEM_COLORS.get(code, "#6366f1"),
                "category": category,
                "line": item_to_line.get(code, "Other"),
                "needs": needs,
            }

        meta_payload = {
            "generated_at": now_ts,
            "timestamps": {
                "profitability": prof_ts or now_ts,
                "orderbook": ob_ts or now_ts,
                "trades": trades_ts or now_ts,
                "leaderboards": leaderboards.get("timestamp", now_ts),
                "companies": comp_ts or now_ts,
                "analytics": analytics_ts or now_ts,
            },
            "items": items_meta,
            "production_lines": config.PRODUCTION_LINES,
        }
        Storage._write_json(config.FE_META_FILE, meta_payload, compact=True)
        Storage._write_json(config.FE_ANALYTICS_FILE, analytics_payload, compact=True)
        Storage._write_json(
            config.FE_ANALYTICS_HISTORY_FILE, analytics_history_payload, compact=True
        )

        # 2. Build profitability.json & profitability_history.json
        prof_items_out = {}
        prof_labels = prof_hist.get("labels", [])
        spark_labels_prof = prof_labels[-config.SPARKLINE_POINTS :]
        analytics_items = analytics_payload.get("items") or {}

        for code in config.ITEM_PRETTY_NAMES:
            it_data = (prof_snap or {}).get(code, {})
            it_hist = prof_hist.get("items", {}).get(code, {})
            min_series = (it_hist.get("min_pp") or [])[-config.SPARKLINE_POINTS :]
            max_series = (it_hist.get("max_pp") or [])[-config.SPARKLINE_POINTS :]

            # If history has fewer than 2 points, seed sparkline with current value
            cur_min = it_data.get("min_pp", 0.0)
            cur_max = it_data.get("max_pp", 0.0)
            if len([x for x in min_series if x is not None]) < 2 and cur_min:
                min_series = [cur_min, cur_min]
                max_series = [cur_max, cur_max]

            an_it = analytics_items.get(code)
            forecast_24h_compact = None
            if isinstance(an_it, dict) and isinstance(an_it.get("forecast_24h"), dict):
                f24 = an_it["forecast_24h"]
                if f24.get("score") is not None:
                    forecast_24h_compact = {
                        "tier": f24.get("tier", 0),
                        "label": f24.get("label", "Neutral"),
                        "score": f24.get("score"),
                        "model_type": f24.get("model_type", "book+macro"),
                        "components": f24.get("components") or {},
                        "vol_spike_x": an_it.get("vol_spike_x", 0.0),
                        "is_hot_anomaly": bool(an_it.get("is_hot_anomaly", False)),
                        "bp_h1": an_it.get("bp_h1"),
                        "bp_h1_z72": an_it.get("bp_h1_z72"),
                        "ofi_24h": an_it.get("ofi_24h"),
                        "dist_ma_7d_pct": an_it.get("dist_ma_7d_pct"),
                        "pp_chg_72h_pct": an_it.get("pp_chg_72h_pct"),
                        "rel_max_pp_pct": an_it.get("rel_max_pp_pct"),
                    }

            prof_entry = {
                **it_data,
                "sparkline_7d": {
                    "labels": spark_labels_prof if len(spark_labels_prof) >= 2 else [now_ts - 86400, now_ts],
                    "min_pp": min_series,
                    "max_pp": max_series,
                },
            }
            if forecast_24h_compact is not None:
                prof_entry["forecast_24h"] = forecast_24h_compact
            prof_items_out[code] = prof_entry

        Storage._write_json(
            config.FE_PROFITABILITY_FILE,
            {"timestamp": prof_ts or now_ts, "items": prof_items_out},
            compact=True,
        )
        Storage._write_json(
            config.FE_PROFITABILITY_HISTORY_FILE,
            Storage.export_frontend_history(prof_hist),
            compact=True,
        )

        # 3. Build orderbook.json & orderbook_history.json
        ob_items_out = {}
        ob_labels = ob_hist.get("labels", [])
        spark_labels_ob = ob_labels[-config.SPARKLINE_POINTS :]
        hist_len = len(ob_labels)

        for code in config.ALL_MARKET_ITEMS:
            raw_it = (ob_snap or {}).get(code, {})
            if "items" not in ob_hist:
                ob_hist["items"] = {}
            if code not in ob_hist["items"]:
                ob_hist["items"][code] = {}
            it_hist = ob_hist["items"][code]

            sell_pp_series = (it_hist.get("total_pp") or [])[-config.SPARKLINE_POINTS :]
            buy_pp_series = (it_hist.get("buy_total_pp") or [])[-config.SPARKLINE_POINTS :]
            sell_u_series = (it_hist.get("total_units") or [])[-config.SPARKLINE_POINTS :]
            buy_u_series = (it_hist.get("buy_total_units") or [])[-config.SPARKLINE_POINTS :]

            spark_ob = {
                "labels": spark_labels_ob,
                "sell_pp": sell_pp_series,
                "buy_pp": buy_pp_series,
                "sell_units": sell_u_series,
                "buy_units": buy_u_series,
            }
            norm_it = Storage._normalize_orderbook_item(code, raw_it, spark_ob)
            ob_items_out[code] = norm_it

            # Ensure sell_supply, buy_money_btc, and buy_pressure_pct exist in ob_hist
            pp_rate = config.ALL_ITEMS_PP.get(code, 0)
            if "sell_supply" not in it_hist or len(it_hist["sell_supply"]) < hist_len:
                base_src = it_hist.get("total_pp" if pp_rate > 0 else "total_units") or []
                it_hist["sell_supply"] = list(base_src)
                while len(it_hist["sell_supply"]) < hist_len:
                    it_hist["sell_supply"].insert(0, 0)

            cur_buy_money = round(float(norm_it.get("buy", {}).get("total_money_btc", 0.0)), 2)
            if "buy_money_btc" not in it_hist or len(it_hist["buy_money_btc"]) < hist_len:
                existing_bm = list(it_hist.get("buy_money_btc") or [])
                while len(existing_bm) < hist_len:
                    existing_bm.insert(0, 0)
                if hist_len > 0 and not existing_bm[-1] and cur_buy_money > 0:
                    existing_bm[-1] = cur_buy_money
                it_hist["buy_money_btc"] = existing_bm

            b_lad = norm_it.get("buy", {}).get("ladder", [])
            s_lad = norm_it.get("sell", {}).get("ladder", [])
            cur_bp_pct = Storage.compute_buy_pressure_pct(
                b_lad,
                float(norm_it.get("best_bid", 0.0)),
                s_lad,
                float(norm_it.get("best_ask", 0.0)),
            )
            if "liquidity_pct" in it_hist:
                legacy_bp = it_hist.pop("liquidity_pct")
                if "buy_pressure_pct" not in it_hist:
                    it_hist["buy_pressure_pct"] = legacy_bp
            if "buy_pressure_pct" not in it_hist or len(it_hist["buy_pressure_pct"]) < hist_len:
                existing_bp = list(it_hist.get("buy_pressure_pct") or [])
                while len(existing_bp) < hist_len:
                    existing_bp.insert(0, None)
                if hist_len > 0 and existing_bp[-1] is None:
                    existing_bp[-1] = cur_bp_pct
                it_hist["buy_pressure_pct"] = existing_bp

        Storage._write_json(
            config.FE_ORDERBOOK_FILE,
            {"timestamp": ob_ts or now_ts, "items": ob_items_out},
            compact=True,
        )
        Storage._write_json(
            config.FE_ORDERBOOK_HISTORY_FILE,
            Storage.export_frontend_history(ob_hist),
            compact=True,
        )

        # 4. Build trades.json & trades_history.json
        t_labels = trades_hist.get("labels", [])
        spark_labels_tr = t_labels[-config.SPARKLINE_POINTS :]
        frontend_trades = {
            k: v for k, v in (trades_snap or {}).items()
            if k not in {"raw_trades", "trade_checkpoints", "trade_scan_started_at"}
        }
        if isinstance(frontend_trades.get("items"), dict):
            frontend_trades["items"] = {
                c: v
                for c, v in frontend_trades["items"].items()
                if c in allowed_market_items
            }
        if isinstance(frontend_trades.get("periods"), dict):
            frontend_trades["periods"] = {
                p_key: (
                    {
                        **p_block,
                        "items": {
                            c: dict(v)
                            for c, v in p_block["items"].items()
                            if c in allowed_market_items and isinstance(v, dict)
                        },
                    }
                    if isinstance(p_block, dict)
                    and isinstance(p_block.get("items"), dict)
                    else p_block
                )
                for p_key, p_block in frontend_trades["periods"].items()
            }

        # Ensure period-specific Top-3 buyers/sellers in 7d/30d/all are populated
        lb_by_item = leaderboards.get("by_item", {}) if isinstance(leaderboards, dict) else {}
        periods_dict = frontend_trades.get("periods", {})
        for p_key in ("24h", "7d", "30d", "all"):
            p_block = periods_dict.get(p_key, {})
            p_items = p_block.get("items", {})
            for code, it_obj in p_items.items():
                lb_period = lb_by_item.get(code, {}).get("trades", {}).get(p_key, {})
                if not lb_period:
                    continue
                total_u = float(it_obj.get("total_units") or 0)
                for role_key in ("top_buyers", "top_sellers"):
                    lb_list = lb_period.get(role_key, [])
                    if lb_list:
                        converted = []
                        for entry in lb_list[:3]:
                            by_it = (entry.get("by_item") or [{}])[0]
                            u_val = int(by_it.get("units", entry.get("sub_value", 0)) or 0)
                            m_val = round(float(by_it.get("money", entry.get("value", 0.0)) or 0.0), 2)
                            orders_val = by_it.get("orders", [])
                            converted.append(
                                {
                                    "id": entry.get("id"),
                                    "name": entry.get("name"),
                                    "type": entry.get("type"),
                                    "code": entry.get("code"),
                                    "avatar_url": entry.get("avatar_url"),
                                    "profile_url": entry.get("profile_url"),
                                    "units": u_val,
                                    "money": m_val,
                                    "share_pct": round(u_val / total_u * 100, 1) if total_u > 0 else 0.0,
                                    "orders": orders_val,
                                }
                            )
                        it_obj[role_key] = converted

        # Inject 7d VWAP & volume sparklines per item into trades.json
        trades_sparklines = {}
        for code in config.ALL_MARKET_ITEMS:
            th_item = trades_hist.get("items", {}).get(code, {})
            trades_sparklines[code] = {
                "labels": spark_labels_tr,
                "vwap": (th_item.get("hourly_vwap") or [])[-config.SPARKLINE_POINTS :],
                "money": (th_item.get("hourly_money") or [])[-config.SPARKLINE_POINTS :],
                "units": (th_item.get("hourly_units") or [])[-config.SPARKLINE_POINTS :],
            }
        frontend_trades["sparklines_7d"] = trades_sparklines

        Storage._write_json(config.FE_TRADES_FILE, frontend_trades, compact=True)
        Storage._write_json(
            config.FE_TRADES_HISTORY_FILE,
            Storage.export_frontend_history(trades_hist),
            compact=True,
        )

        # 5. Build leaderboards.json
        fe_leaderboards = dict(leaderboards)
        if isinstance(fe_leaderboards.get("by_item"), dict):
            fe_leaderboards["by_item"] = {
                c: v
                for c, v in fe_leaderboards["by_item"].items()
                if c in allowed_market_items
            }
        Storage._write_json(config.FE_LEADERBOARDS_FILE, fe_leaderboards, compact=True)

        # 6. Build companies.json & companies_history.json
        comp_labels = comp_hist.get("labels", [])
        hist_len = len(comp_labels)
        spark_labels_comp = comp_labels[-config.SPARKLINE_POINTS :]
        if len(spark_labels_comp) < 2:
            spark_labels_comp = [now_ts - 86400, now_ts]

        trades_24h_items = (
            (trades_snap or {}).get("periods", {}).get("24h", {}).get("items", {})
        )

        comp_items_out: dict[str, Any] = {}
        raw_comp_items = (comp_snap or {}).get("by_items") or {}
        comp_snap_valid = (
            int(((comp_snap or {}).get("summary") or {}).get("total_companies", 0) or 0)
            >= Storage._COMPANIES_INCIDENT_MIN_VALID
        )
        for code in config.ITEM_PRETTY_NAMES:
            pp_unit = max(1, int(config.ITEM_PRODUCTION_POINTS.get(code, 1) or 1))
            it_src = raw_comp_items.get(code) or {
                "code": code,
                "pp_per_unit": pp_unit,
                "companies": 0,
                "companies_share_pct": 0.0,
                "pp_hr": 0.0,
                "pp_24h": 0.0,
                "pp_share_pct": 0.0,
                "ae_pp_hr": 0.0,
                "emp_pp_hr": 0.0,
                "units_hr": 0.0,
                "units_24h": 0.0,
                "wages_hr": 0.0,
                "wages_24h": 0.0,
                "emp_wages_hr": 0.0,
                "mgr_wages_hr": 0.0,
            }

            # 24h Market Traded Volume vs 24h Production (Supply vs Market Volume)
            tr_24h = trades_24h_items.get(code) or {}
            traded_units_24h = int(tr_24h.get("total_units", 0) or 0)
            traded_pp_24h = traded_units_24h * pp_unit
            units_24h_val = float(it_src.get("units_24h", 0.0) or 0.0)
            market_vs_prod_pct = (
                round((traded_units_24h / units_24h_val) * 100, 1)
                if units_24h_val > 0
                else 0.0
            )

            ih = comp_hist.get("items", {}).get(code, {})

            # Ensure traded_pct exists and matches hist_len in comp_hist
            if "traded_pct" not in ih or len(ih["traded_pct"]) < hist_len:
                existing_tp = list(ih.get("traded_pct") or [])
                while len(existing_tp) < hist_len:
                    existing_tp.insert(0, 0.0)
                if hist_len > 0 and not existing_tp[-1] and comp_snap_valid:
                    existing_tp[-1] = market_vs_prod_pct
                ih["traded_pct"] = existing_tp
            elif hist_len > 0 and comp_snap_valid:
                ih["traded_pct"][-1] = market_vs_prod_pct

            pp_series = [
                x
                for x in (ih.get("pp_hr") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]
            comp_series = [
                x
                for x in (ih.get("companies") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]
            wages_series = [
                x
                for x in (ih.get("wages_hr") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]
            traded_pct_series = [
                x
                for x in (ih.get("traded_pct") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]

            cur_pp = float(it_src.get("pp_hr", 0.0) or 0.0)
            cur_comp = int(it_src.get("companies", 0) or 0)
            cur_wages = float(it_src.get("wages_hr", 0.0) or 0.0)

            if len(pp_series) < 2:
                pp_series = [cur_pp, cur_pp]
            if len(comp_series) < 2:
                comp_series = [cur_comp, cur_comp]
            if len(wages_series) < 2:
                wages_series = [cur_wages, cur_wages]
            if len(traded_pct_series) < 2:
                traded_pct_series = [market_vs_prod_pct, market_vs_prod_pct]

            first_pp = next((x for x in pp_series if x and x > 0), cur_pp)
            first_comp = next((x for x in comp_series if x and x > 0), cur_comp)
            delta_pp_pct = (
                round(((cur_pp - first_pp) / first_pp) * 100, 1)
                if first_pp > 0
                else 0.0
            )
            delta_comp = cur_comp - int(first_comp)

            comp_items_out[code] = {
                **it_src,
                "traded_units_24h": traded_units_24h,
                "traded_pp_24h": traded_pp_24h,
                "market_vs_prod_pct": market_vs_prod_pct,
                "delta_pp_pct": delta_pp_pct,
                "delta_companies": delta_comp,
                "sparkline_7d": {
                    "labels": spark_labels_comp,
                    "pp_hr": pp_series,
                    "companies": comp_series,
                    "wages_hr": wages_series,
                    "traded_pct": traded_pct_series,
                },
            }

        comp_countries_out: dict[str, Any] = {}
        raw_comp_countries = (comp_snap or {}).get("by_countries") or {}
        for c_key, c_src in raw_comp_countries.items():
            ch = comp_hist.get("countries", {}).get(c_key, {})
            c_pp_series = [
                x
                for x in (ch.get("pp_hr") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]
            c_comp_series = [
                x
                for x in (ch.get("companies") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]
            c_wages_series = [
                x
                for x in (ch.get("wages_hr") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]
            c_tax_series = [
                x
                for x in (ch.get("tax_total_hr") or [])[-config.SPARKLINE_POINTS :]
                if x is not None
            ]

            cur_c_pp = float(c_src.get("pp_hr", 0.0) or 0.0)
            cur_c_comp = int(c_src.get("companies", 0) or 0)
            cur_c_wages = float(c_src.get("wages_hr", 0.0) or 0.0)
            cur_c_tax = float((c_src.get("income") or {}).get("total", 0.0) or 0.0)

            if len(c_pp_series) < 2:
                c_pp_series = [cur_c_pp, cur_c_pp]
            if len(c_comp_series) < 2:
                c_comp_series = [cur_c_comp, cur_c_comp]
            if len(c_wages_series) < 2:
                c_wages_series = [cur_c_wages, cur_c_wages]
            if len(c_tax_series) < 2:
                c_tax_series = [cur_c_tax, cur_c_tax]

            first_c_pp = next((x for x in c_pp_series if x and x > 0), cur_c_pp)
            first_c_comp = next((x for x in c_comp_series if x and x > 0), cur_c_comp)
            delta_c_pp_pct = (
                round(((cur_c_pp - first_c_pp) / first_c_pp) * 100, 1)
                if first_c_pp > 0
                else 0.0
            )
            delta_c_comp = cur_c_comp - int(first_c_comp)

            comp_countries_out[c_key] = {
                **c_src,
                "delta_pp_pct": delta_c_pp_pct,
                "delta_companies": delta_c_comp,
                "sparkline_7d": {
                    "labels": spark_labels_comp,
                    "pp_hr": c_pp_series,
                    "companies": c_comp_series,
                    "wages_hr": c_wages_series,
                    "tax_total_hr": c_tax_series,
                },
            }

        comp_summary = dict((comp_snap or {}).get("summary") or {})
        glob_hist = comp_hist.get("global", {})
        glob_pp_s = [
            x
            for x in (glob_hist.get("pp_hr") or [])[-config.SPARKLINE_POINTS :]
            if x is not None and x > 0
        ]
        glob_comp_s = [
            x
            for x in (glob_hist.get("companies") or [])[-config.SPARKLINE_POINTS :]
            if x is not None and x > 0
        ]
        cur_g_pp = float(comp_summary.get("total_pp_hr", 0.0) or 0.0)
        cur_g_comp = int(comp_summary.get("total_companies", 0) or 0)
        comp_summary["delta_pp_pct"] = (
            round(((cur_g_pp - glob_pp_s[0]) / glob_pp_s[0]) * 100, 1)
            if glob_pp_s and glob_pp_s[0] > 0
            else 0.0
        )
        comp_summary["delta_companies"] = (
            cur_g_comp - int(glob_comp_s[0]) if glob_comp_s else 0
        )

        Storage._write_json(
            config.FE_COMPANIES_FILE,
            {
                "timestamp": comp_ts or now_ts,
                "summary": comp_summary,
                "by_items": comp_items_out,
                "by_countries": comp_countries_out,
            },
            compact=True,
        )
        Storage._write_json(
            config.FE_COMPANIES_HISTORY_FILE,
            Storage.export_frontend_history(comp_hist),
            compact=True,
        )
        Storage.save_companies_history(comp_hist)

        if research.current:
            research.current.finish()
        logger.info(f"Exported 11 static frontend JSON slices to {config.PUBLIC_DATA_DIR}")

