import bisect
import logging
import math
import statistics
from typing import Any

from src import config

logger = logging.getLogger(__name__)


class AnalyticsAnalyzer:
    """
    Pure-Python (stdlib-only), strictly causal price forecasting and trading
    analytics engine for WarEra markets.

    Reads strictly from clean cumulative histories (`signal_history.json.gz`,
    `history_profitability.json`, `history_companies.json`) and never touches
    `history_orderbook.json`.

    Audited model specification (Dec 2026, v2_smooth_45m_90m):
    - Calibration window: expanding 14 -> 30 days, then rolling 30 days by Unix timestamp.
    - Group calibration:
      * RAW (7 cheap 1-tick raw materials) -> calibrated on RAW
      * CRAFT (13 multi-tick/crafted goods) -> calibrated on CRAFT
      * CASES (case1, case2, scraps) -> calibrated explicitly on CRAFT (both 6h and 24h)
    - Anti-dust causal book smoothing (by timestamp, resilient to cron jitter):
      * 6h book inputs (`bp_h1`, `bp_h5`, `buy_w2`, `sell_w2`) smoothed over 45m (3 bars).
      * 24h book inputs (`bp_h1`, `buy_w2`, `sell_w2`) smoothed over 1.5h (6 bars).
      * Live displayed Order Book diagnostics (`best_bid/ask`, `bp_h1`, walls) remain unsmoothed.
    - 6h model (`NoTop1_A`, optimized for realistic t+15m execution lag):
        0.25*z(bp_h1) + 0.20*z(bp_h1 - bp_h5) + 0.30*z(bp_h1_z72) + 0.25*z(ofi_6h)
    - 24h model (`FINAL_24h`, 50% book + 50% macro production):
        20 manufactured items:
          0.32*z(bp_h1_z72) + 0.18*z(ofi_24h) + 0.20*z(-dist_MA_7d)
          + 0.18*z(-dPP_3d) + 0.12*z(-rel_max_pp)
        3 unmanufactured items (case1, case2, scraps):
          L2-norm-preserving 3-factor weights (~0.360, ~0.203, ~0.225) evaluated
          against CRAFT feature stats and CRAFT quantile thresholds.
    - Hot Volume Anomaly threshold: Vol 1h >= 3.0x 24h hourly avg AND >= 5,000 BTC.
    """

    RAW_ITEMS: tuple[str, ...] = (
        "coca",
        "grain",
        "iron",
        "lead",
        "limestone",
        "petroleum",
        "wood",
    )
    CRAFT_ITEMS: tuple[str, ...] = (
        "ammo",
        "bread",
        "cocain",
        "concrete",
        "cookedFish",
        "fish",
        "heavyAmmo",
        "lightAmmo",
        "livestock",
        "oil",
        "paper",
        "steak",
        "steel",
    )
    CASE_ITEMS: tuple[str, ...] = ("case1", "case2", "scraps")

    RAW_SET = frozenset(RAW_ITEMS)
    CRAFT_SET = frozenset(CRAFT_ITEMS)
    CASE_SET = frozenset(CASE_ITEMS)
    PROF_ITEMS: tuple[str, ...] = tuple(sorted(RAW_ITEMS + CRAFT_ITEMS))

    CAL_WINDOW_SEC = 30 * 86400
    Z_CLIP = 3.5
    STD_EPS = 1e-9

    # Timestamp-based causal smoothing cutoffs for order-book inputs:
    # At 15m (900s) cadence, (K - 0.5)*900 cleanly captures exactly K bars with ±7.5m jitter margin:
    #   45m (3 bars): 2250s  |  1.5h (6 bars): 4950s
    BOOK_SMOOTH_6H_SEC = 2250
    BOOK_SMOOTH_24H_SEC = 4950

    HOT_VOL_MIN_X = 3.0
    HOT_VOL_MIN_BTC = 5000.0

    # Audited 6h weights (NoTop1_A, 45m book-smoothed)
    WEIGHTS_6H: tuple[tuple[str, float], ...] = (
        ("bp_h1_6h", 0.25),
        ("slope_6h", 0.20),
        ("z72_6h", 0.30),
        ("ofi6_6h", 0.25),
    )

    # Audited 24h weights (FINAL_24h, 1.5h book-smoothed)
    WEIGHTS_24H_FULL: tuple[tuple[str, float], ...] = (
        ("z72_24h", 0.32),
        ("ofi24_24h", 0.18),
        ("neg_d7", 0.20),
        ("neg_pp3", 0.18),
        ("neg_rel", 0.12),
    )

    # L2-norm-preserving 3-factor weights for unmanufactured items (Cases & Scraps)
    _L2_FULL = math.sqrt(sum(w * w for _, w in WEIGHTS_24H_FULL))
    _L2_3F = math.sqrt(0.32 * 0.32 + 0.18 * 0.18 + 0.20 * 0.20)
    _L2_SCALE = _L2_FULL / _L2_3F
    WEIGHTS_24H_CASES: tuple[tuple[str, float], ...] = (
        ("z72_24h", 0.32 * _L2_SCALE),
        ("ofi24_24h", 0.18 * _L2_SCALE),
        ("neg_d7", 0.20 * _L2_SCALE),
    )

    # Public JSON component keys (preserve exact frontend contract)
    COMP_KEY_MAP: dict[str, str] = {
        "bp_h1_6h": "bp_h1",
        "slope_6h": "slope",
        "z72_6h": "z72",
        "ofi6_6h": "ofi6",
        "z72_24h": "z72",
        "ofi24_24h": "ofi24",
        "neg_d7": "neg_d7",
        "neg_pp3": "neg_pp3",
        "neg_rel": "neg_rel",
    }

    TIER_LABELS: dict[int, str] = {
        2: "Strong Bullish",
        1: "Bullish",
        0: "Neutral",
        -1: "Bearish",
        -2: "Strong Bearish",
    }

    QUANTILE_PROBS: tuple[float, float, float, float] = (0.07, 0.18, 0.82, 0.93)

    # =========================================================================
    # Low-level numeric & timestamp helpers (strictly pure stdlib)
    # =========================================================================

    @staticmethod
    def _to_float_list(series: Any, target_len: int) -> list[float | None]:
        out: list[float | None] = [None] * target_len
        if not isinstance(series, list):
            return out
        limit = min(len(series), target_len)
        for i in range(limit):
            v = series[i]
            if v is not None:
                try:
                    fv = float(v)
                    if math.isfinite(fv):
                        out[i] = fv
                except (TypeError, ValueError):
                    pass
        return out

    @staticmethod
    def _mean_std(values: list[float]) -> tuple[float, float]:
        n = len(values)
        if n == 0:
            return 0.0, 0.0
        mu = math.fsum(values) / n
        if n == 1:
            return mu, 0.0
        var = math.fsum((x - mu) * (x - mu) for x in values) / n
        sd = math.sqrt(var) if var > 0.0 else 0.0
        return mu, sd

    @classmethod
    def _z_clip(cls, val: float | None, mu: float, sd: float) -> float | None:
        if val is None or not math.isfinite(val):
            return None
        if sd <= cls.STD_EPS:
            return 0.0
        z = (val - mu) / sd
        if z > cls.Z_CLIP:
            return cls.Z_CLIP
        if z < -cls.Z_CLIP:
            return -cls.Z_CLIP
        return z

    @staticmethod
    def _quantiles(sorted_vals: list[float], probs: tuple[float, ...]) -> list[float]:
        """Linear-interpolated quantiles matching numpy.quantile default method."""
        n = len(sorted_vals)
        if n == 0:
            return [0.0 for _ in probs]
        if n == 1:
            return [sorted_vals[0] for _ in probs]
        res: list[float] = []
        last = n - 1
        for p in probs:
            pos = p * last
            lo = int(math.floor(pos))
            hi = int(math.ceil(pos))
            if lo == hi:
                res.append(sorted_vals[lo])
            else:
                frac = pos - lo
                res.append(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)
        return res

    @staticmethod
    def _asof_map(
        src_labels: list[int],
        src_vals: list[float | None],
        dst_labels: list[int],
        start_idx: int,
        max_age_sec: int,
    ) -> list[float | None]:
        """
        Causal as-of alignment: for each dst timestamp t at dst_labels[i]
        (i >= start_idx), finds the latest src point with src_ts <= t
        and (t - src_ts) <= max_age_sec.
        """
        n_dst = len(dst_labels)
        out: list[float | None] = [None] * n_dst
        m = min(len(src_labels), len(src_vals))
        if m == 0 or start_idx >= n_dst:
            return out

        for i in range(start_idx, n_dst):
            t = dst_labels[i]
            idx = bisect.bisect_right(src_labels, t, 0, m) - 1
            if idx >= 0 and (t - src_labels[idx]) <= max_age_sec:
                v = src_vals[idx]
                if v is not None:
                    out[i] = v
        return out

    @staticmethod
    def _find_past_index(
        labels: list[int],
        curr_idx: int,
        horizon_sec: int,
        max_older_tol_sec: int,
        max_newer_jitter_sec: int = 600,
    ) -> int:
        """
        Finds the closest historical bar strictly before curr_idx near
        (labels[curr_idx] - horizon_sec), resilient to cron jitter and outages.
        """
        target = labels[curr_idx] - horizon_sec
        idx = bisect.bisect_right(labels, target, 0, curr_idx) - 1
        best_idx = -1
        best_err = float("inf")

        if idx >= 0:
            err = target - labels[idx]
            if err <= max_older_tol_sec:
                best_idx = idx
                best_err = err

        nxt = idx + 1
        if 0 <= nxt < curr_idx:
            err_nxt = labels[nxt] - target
            if 0 <= err_nxt <= max_newer_jitter_sec and err_nxt < best_err:
                best_idx = nxt

        return best_idx

    @staticmethod
    def _rolling_mean_by_time(
        labels: list[int],
        vals: list[float | None],
        window_sec: int,
        start_idx: int = 0,
    ) -> list[float | None]:
        """
        Causal timestamp-based rolling mean over [t - window_sec, t].
        Uses exact math.fsum over the short window to avoid floating-point drift
        and smoothly handles occasional missing points or cron outages.
        """
        n = len(labels)
        out: list[float | None] = [None] * n
        if n == 0 or start_idx >= n:
            return out

        left = bisect.bisect_left(labels, labels[start_idx] - window_sec, 0, start_idx + 1)
        for i in range(start_idx, n):
            cutoff = labels[i] - window_sec
            while left < i and labels[left] < cutoff:
                left += 1
            valid = [vals[k] for k in range(left, i + 1) if vals[k] is not None]
            if valid:
                out[i] = math.fsum(valid) / len(valid)
        return out

    @classmethod
    def _rolling_z_by_time(
        cls,
        labels: list[int],
        vals: list[float | None],
        window_sec: int,
        min_pts: int,
        start_idx: int,
    ) -> list[float | None]:
        """
        Causal timestamp-based rolling z-score over [t - window_sec, t].
        Uses O(N) sliding sums with exact-variance safeguard when variance is tiny
        to prevent floating-point cancellation on flat 1-tick series (e.g. Lead).
        """
        n = len(labels)
        out: list[float | None] = [None] * n
        if n == 0 or start_idx >= n:
            return out

        left = bisect.bisect_left(labels, labels[start_idx] - window_sec, 0, start_idx + 1)
        cnt = 0
        sum_x = 0.0
        sum_x2 = 0.0

        # Seed window [left, start_idx - 1]
        for k in range(left, start_idx):
            v = vals[k]
            if v is not None:
                dx = v - 50.0
                cnt += 1
                sum_x += dx
                sum_x2 += dx * dx

        for i in range(start_idx, n):
            t = labels[i]
            v_cur = vals[i]
            if v_cur is not None:
                dx = v_cur - 50.0
                cnt += 1
                sum_x += dx
                sum_x2 += dx * dx

            cutoff = t - window_sec
            while left <= i and labels[left] < cutoff:
                v_old = vals[left]
                if v_old is not None:
                    dx_old = v_old - 50.0
                    cnt -= 1
                    sum_x -= dx_old
                    sum_x2 -= dx_old * dx_old
                left += 1

            if v_cur is None or cnt < min_pts:
                continue

            mu_dx = sum_x / cnt
            var = (sum_x2 / cnt) - (mu_dx * mu_dx)
            if var < 1e-6:
                # Exact recomputation on near-constant series (zero-variance guard)
                exact_vals = [vals[k] for k in range(left, i + 1) if vals[k] is not None]
                mu_exact, sd_exact = cls._mean_std(exact_vals)
                out[i] = 0.0 if sd_exact <= cls.STD_EPS else (v_cur - mu_exact) / sd_exact
            else:
                sd = math.sqrt(var)
                mu = 50.0 + mu_dx
                out[i] = 0.0 if sd <= cls.STD_EPS else (v_cur - mu) / sd

        return out

    @staticmethod
    def _rolling_dist_ma_by_time(
        labels: list[int],
        mids: list[float | None],
        window_sec: int,
        min_pts: int,
        start_idx: int,
    ) -> list[float | None]:
        """Causal timestamp-based % deviation from rolling mean over [t - window_sec, t]."""
        n = len(labels)
        out: list[float | None] = [None] * n
        if n == 0 or start_idx >= n:
            return out

        left = bisect.bisect_left(labels, labels[start_idx] - window_sec, 0, start_idx + 1)
        cnt = 0
        sum_m = 0.0

        for k in range(left, start_idx):
            v = mids[k]
            if v is not None and v > 0.0:
                cnt += 1
                sum_m += v

        for i in range(start_idx, n):
            t = labels[i]
            v_cur = mids[i]
            if v_cur is not None and v_cur > 0.0:
                cnt += 1
                sum_m += v_cur

            cutoff = t - window_sec
            while left <= i and labels[left] < cutoff:
                v_old = mids[left]
                if v_old is not None and v_old > 0.0:
                    cnt -= 1
                    sum_m -= v_old
                left += 1

            if v_cur is not None and v_cur > 0.0 and cnt >= min_pts:
                ma = sum_m / cnt
                if ma > 0.0:
                    out[i] = ((v_cur - ma) / ma) * 100.0

        return out

    @classmethod
    def _classify_tier(cls, score: float | None, thresholds: list[float]) -> tuple[int, str]:
        if score is None or not math.isfinite(score):
            return 0, cls.TIER_LABELS[0]
        q07, q18, q82, q93 = thresholds
        if score >= q93:
            tier = 2
        elif score >= q82:
            tier = 1
        elif score <= q07:
            tier = -2
        elif score <= q18:
            tier = -1
        else:
            tier = 0
        return tier, cls.TIER_LABELS[tier]

    @classmethod
    def _item_group(cls, code: str) -> str:
        if code in cls.RAW_SET:
            return "raw"
        if code in cls.CASE_SET:
            return "cases"
        return "craft"

    @classmethod
    def _cal_group(cls, code: str) -> str:
        # Explicitly lock Cases (3) to Craft calibration pool on BOTH 6h and 24h
        return "raw" if code in cls.RAW_SET else "craft"

    # =========================================================================
    # Main Analytics Builder
    # =========================================================================

    @classmethod
    def build_analytics(
        cls,
        signal_history: dict[str, Any] | None,
        prof_history: dict[str, Any] | None = None,
        comp_history: dict[str, Any] | None = None,
        latest_orderbook: dict[str, Any] | None = None,
        trace: dict | None = None,
    ) -> dict[str, Any]:
        """
        Builds the complete frontend `analytics.json` payload for all 23 market items
        plus global Market Pulse summary.
        """
        sig = signal_history if isinstance(signal_history, dict) else {}
        sig_labels_raw = sig.get("labels") or []
        sig_labels = [int(x) for x in sig_labels_raw if x is not None]
        n_sig = len(sig_labels)

        if n_sig == 0:
            return {
                "timestamp": 0,
                "calibration": {
                    "window_days": 0.0,
                    "points": 0,
                    "ready": False,
                    "thresholds": {},
                },
                "market_pulse": {
                    "active_battles": None,
                    "hits_1h": None,
                    "hits_24h_avg_hr": None,
                    "battle_intensity_x": None,
                    "active_bounty_pool": None,
                    "strong_bull_24h": 0,
                    "strong_bear_24h": 0,
                    "strong_bull_6h": 0,
                    "strong_bear_6h": 0,
                    "hot_anomalies": [],
                },
                "items": {},
            }

        now_ts = sig_labels[-1]
        cal_start_ts = now_ts - cls.CAL_WINDOW_SEC
        cal_start_idx = bisect.bisect_left(sig_labels, cal_start_ts)
        cal_points = n_sig - cal_start_idx
        cal_days = round((now_ts - sig_labels[cal_start_idx]) / 86400.0, 2) if cal_points > 1 else 0.0

        # ---------------------------------------------------------------------
        # 1. Precompute macro series from profitability_history & companies_history
        # ---------------------------------------------------------------------
        ph = prof_history if isinstance(prof_history, dict) else {}
        p_labels = [int(x) for x in (ph.get("labels") or []) if x is not None]
        n_p = len(p_labels)
        p_items = ph.get("items") or {}
        p_eval_start = bisect.bisect_left(p_labels, cal_start_ts - 7200) if n_p else 0

        # 1a. Relative max_pp vs 20-item cross-sectional median
        rel_map: dict[str, list[float | None]] = {}
        if n_p > 0:
            p_max_pp = {
                c: cls._to_float_list((p_items.get(c) or {}).get("max_pp"), n_p)
                for c in cls.PROF_ITEMS
            }
            rel_raw_by_item: dict[str, list[float | None]] = {c: [None] * n_p for c in cls.PROF_ITEMS}
            for idx in range(p_eval_start, n_p):
                vals_t = [p_max_pp[c][idx] for c in cls.PROF_ITEMS if p_max_pp[c][idx] is not None]
                if len(vals_t) < 5:
                    continue
                med = statistics.median(vals_t)
                if med <= 0.0:
                    continue
                for c in cls.PROF_ITEMS:
                    v = p_max_pp[c][idx]
                    if v is not None:
                        rel_raw_by_item[c][idx] = ((v - med) / med) * 100.0

            for c in cls.PROF_ITEMS:
                rel_map[c] = cls._asof_map(p_labels, rel_raw_by_item[c], sig_labels, cal_start_idx, 7200)
        else:
            for c in cls.PROF_ITEMS:
                rel_map[c] = [None] * n_sig

        # 1b. 7-day price distance from MA (dist_MA_7d) for 20 manufactured items
        d7_map: dict[str, list[float | None]] = {}
        if n_p > 0:
            for c in cls.PROF_ITEMS:
                pit = p_items.get(c) or {}
                bids = cls._to_float_list(pit.get("bid"), n_p)
                asks = cls._to_float_list(pit.get("ask"), n_p)
                mids = [
                    0.5 * (bids[i] + asks[i])
                    if (bids[i] is not None and asks[i] is not None and bids[i] > 0.0 and asks[i] > 0.0)
                    else None
                    for i in range(n_p)
                ]
                dist_p = cls._rolling_dist_ma_by_time(
                    p_labels, mids, window_sec=7 * 86400, min_pts=300, start_idx=p_eval_start
                )
                d7_map[c] = cls._asof_map(p_labels, dist_p, sig_labels, cal_start_idx, 7200)
        else:
            for c in cls.PROF_ITEMS:
                d7_map[c] = [None] * n_sig

        # 1c. 3-day (72h) production change (ΔPP/hr) from companies_history
        ch = comp_history if isinstance(comp_history, dict) else {}
        c_labels = [int(x) for x in (ch.get("labels") or []) if x is not None]
        n_c = len(c_labels)
        c_items = ch.get("items") or {}
        c_eval_start = bisect.bisect_left(c_labels, cal_start_ts - 86400) if n_c else 0

        pp3_map: dict[str, list[float | None]] = {}
        if n_c > 0:
            for c in cls.PROF_ITEMS:
                pp_s = cls._to_float_list((c_items.get(c) or {}).get("pp_hr"), n_c)
                chg_c: list[float | None] = [None] * n_c
                for i in range(c_eval_start, n_c):
                    cur_pp = pp_s[i]
                    if cur_pp is None or cur_pp <= 0.0:
                        continue
                    j = cls._find_past_index(
                        c_labels, i, horizon_sec=259200, max_older_tol_sec=43200, max_newer_jitter_sec=1800
                    )
                    if j >= 0:
                        prev_pp = pp_s[j]
                        if prev_pp is not None and prev_pp > 0.0:
                            chg_c[i] = ((cur_pp - prev_pp) / prev_pp) * 100.0
                pp3_map[c] = cls._asof_map(c_labels, chg_c, sig_labels, cal_start_idx, 86400)
        else:
            for c in cls.PROF_ITEMS:
                pp3_map[c] = [None] * n_sig

        # ---------------------------------------------------------------------
        # 2. Precompute per-item microstructure & flow series over [cal_start_idx, n_sig)
        # ---------------------------------------------------------------------
        sig_items = sig.get("items") or {}
        all_codes = list(config.ALL_MARKET_ITEMS.keys())

        # Precompute timestamp lookback indices for 6h and 24h OFI once (shared across items)
        idx_6h = [-1] * n_sig
        idx_24h = [-1] * n_sig
        for i in range(cal_start_idx, n_sig):
            idx_6h[i] = cls._find_past_index(sig_labels, i, horizon_sec=21600, max_older_tol_sec=3600)
            idx_24h[i] = cls._find_past_index(sig_labels, i, horizon_sec=86400, max_older_tol_sec=7200)

        features_by_item: dict[str, dict[str, list[float | None]]] = {}
        latest_raw: dict[str, dict[str, Any]] = {}

        # 1h / 24h trade windows at latest bar
        win_1h_start = bisect.bisect_right(sig_labels, now_ts - 3600)
        win_24h_start = bisect.bisect_right(sig_labels, now_ts - 86400)
        span_24h_hrs = (
            max(1.0, (now_ts - sig_labels[max(0, win_24h_start - 1)]) / 3600.0)
            if n_sig > 1
            else 1.0
        )
        span_24h_hrs = min(24.0, span_24h_hrs)

        for code in all_codes:
            it_sig = sig_items.get(code) or {}
            best_bid_s = cls._to_float_list(it_sig.get("best_bid"), n_sig)
            best_ask_s = cls._to_float_list(it_sig.get("best_ask"), n_sig)
            bp_h1_s = cls._to_float_list(it_sig.get("bp_h1"), n_sig)
            bp_h5_s = cls._to_float_list(it_sig.get("bp_h5"), n_sig)
            buy_w2_s = cls._to_float_list(it_sig.get("buy_w2"), n_sig)
            sell_w2_s = cls._to_float_list(it_sig.get("sell_w2"), n_sig)
            vol_15m_s = cls._to_float_list(it_sig.get("vol_15m_btc"), n_sig)
            taker_15m_s = cls._to_float_list(it_sig.get("taker_buy_pct_15m"), n_sig)

            # Causal anti-dust smoothing of order-book inputs:
            #   6h model uses 45m (3 bars); 24h model uses 1.5h (6 bars).
            #   Raw unsmoothed `bp_h1_s`, `buy_w2_s`, `sell_w2_s` are kept intact for live UI display.
            bp_h1_s6 = cls._rolling_mean_by_time(sig_labels, bp_h1_s, cls.BOOK_SMOOTH_6H_SEC)
            bp_h5_s6 = cls._rolling_mean_by_time(sig_labels, bp_h5_s, cls.BOOK_SMOOTH_6H_SEC)
            buy_w2_s6 = cls._rolling_mean_by_time(sig_labels, buy_w2_s, cls.BOOK_SMOOTH_6H_SEC)
            sell_w2_s6 = cls._rolling_mean_by_time(sig_labels, sell_w2_s, cls.BOOK_SMOOTH_6H_SEC)

            bp_h1_s24 = cls._rolling_mean_by_time(sig_labels, bp_h1_s, cls.BOOK_SMOOTH_24H_SEC)
            buy_w2_s24 = cls._rolling_mean_by_time(sig_labels, buy_w2_s, cls.BOOK_SMOOTH_24H_SEC)
            sell_w2_s24 = cls._rolling_mean_by_time(sig_labels, sell_w2_s, cls.BOOK_SMOOTH_24H_SEC)

            slope_s6: list[float | None] = [None] * n_sig
            ofi6_s6: list[float | None] = [None] * n_sig
            ofi24_s24: list[float | None] = [None] * n_sig

            for i in range(cal_start_idx, n_sig):
                if bp_h1_s6[i] is not None and bp_h5_s6[i] is not None:
                    slope_s6[i] = bp_h1_s6[i] - bp_h5_s6[i]

                bw6_i = buy_w2_s6[i]
                sw6_i = sell_w2_s6[i]
                if bw6_i is not None and sw6_i is not None:
                    tot6_i = bw6_i + sw6_i
                    if tot6_i > 0.0:
                        j6 = idx_6h[i]
                        if j6 >= 0 and buy_w2_s6[j6] is not None and sell_w2_s6[j6] is not None:
                            ofi6_s6[i] = ((bw6_i - buy_w2_s6[j6]) - (sw6_i - sell_w2_s6[j6])) / tot6_i

                bw24_i = buy_w2_s24[i]
                sw24_i = sell_w2_s24[i]
                if bw24_i is not None and sw24_i is not None:
                    tot24_i = bw24_i + sw24_i
                    if tot24_i > 0.0:
                        j24 = idx_24h[i]
                        if j24 >= 0 and buy_w2_s24[j24] is not None and sell_w2_s24[j24] is not None:
                            ofi24_s24[i] = ((bw24_i - buy_w2_s24[j24]) - (sw24_i - sell_w2_s24[j24])) / tot24_i

            z72_s6 = cls._rolling_z_by_time(
                sig_labels, bp_h1_s6, window_sec=72 * 3600, min_pts=96, start_idx=cal_start_idx
            )
            z72_s24 = cls._rolling_z_by_time(
                sig_labels, bp_h1_s24, window_sec=72 * 3600, min_pts=96, start_idx=cal_start_idx
            )

            # 7d MA distance: use prof_history for manufactured items (with signal_history fallback)
            # and signal_history directly for unmanufactured items (case1, case2, scraps).
            d7_s = d7_map.get(code)
            if d7_s is None or d7_s[-1] is None:
                mids_sig = [
                    0.5 * (best_bid_s[i] + best_ask_s[i])
                    if (
                        best_bid_s[i] is not None
                        and best_ask_s[i] is not None
                        and best_bid_s[i] > 0.0
                        and best_ask_s[i] > 0.0
                    )
                    else None
                    for i in range(n_sig)
                ]
                d7_sig = cls._rolling_dist_ma_by_time(
                    sig_labels, mids_sig, window_sec=7 * 86400, min_pts=150, start_idx=cal_start_idx
                )
                if d7_s is None:
                    d7_s = d7_sig
                else:
                    d7_s = [d7_s[i] if d7_s[i] is not None else d7_sig[i] for i in range(n_sig)]

            pp3_s = pp3_map.get(code) or [None] * n_sig
            rel_s = rel_map.get(code) or [None] * n_sig

            neg_d7_s = [(-v if v is not None else None) for v in d7_s]
            neg_pp3_s = [(-v if v is not None else None) for v in pp3_s]
            neg_rel_s = [(-v if v is not None else None) for v in rel_s]

            features_by_item[code] = {
                "bp_h1_6h": bp_h1_s6,
                "slope_6h": slope_s6,
                "z72_6h": z72_s6,
                "ofi6_6h": ofi6_s6,
                "z72_24h": z72_s24,
                "ofi24_24h": ofi24_s24,
                "neg_d7": neg_d7_s,
                "neg_pp3": neg_pp3_s,
                "neg_rel": neg_rel_s,
            }

            # Volume & Taker 1h / 24h diagnostics at latest bar
            vol_1h = 0.0
            taker_num = 0.0
            taker_den = 0.0
            for k in range(win_1h_start, n_sig):
                vk = vol_15m_s[k]
                if vk is not None and vk > 0.0:
                    vol_1h += vk
                    tk = taker_15m_s[k]
                    if tk is not None:
                        taker_num += tk * vk
                        taker_den += vk

            vol_24h = 0.0
            for k in range(win_24h_start, n_sig):
                vk = vol_15m_s[k]
                if vk is not None and vk > 0.0:
                    vol_24h += vk

            vol_24h_avg_hr = vol_24h / span_24h_hrs if span_24h_hrs > 0.0 else 0.0
            vol_spike_x = (
                round(vol_1h / vol_24h_avg_hr, 2) if vol_24h_avg_hr > 1e-6 else 0.0
            )
            taker_buy_pct_1h = (
                round(taker_num / taker_den, 1) if taker_den > 0.0 else None
            )

            best_bid = best_bid_s[-1]
            best_ask = best_ask_s[-1]
            if (best_bid is None or best_ask is None) and isinstance(latest_orderbook, dict):
                ob_it = latest_orderbook.get(code) or {}
                b_lad = (ob_it.get("buy") or {}).get("ladder") or []
                s_lad = (ob_it.get("sell") or {}).get("ladder") or []
                if best_bid is None and b_lad:
                    best_bid = float(b_lad[0].get("p", b_lad[0].get("price", 0.0))) or None
                if best_ask is None and s_lad:
                    best_ask = float(s_lad[0].get("p", s_lad[0].get("price", 0.0))) or None

            mid = (
                round(0.5 * (best_bid + best_ask), 4)
                if (best_bid is not None and best_ask is not None and best_bid > 0.0 and best_ask > 0.0)
                else None
            )
            spread_pct = (
                round(((best_ask - best_bid) / best_bid) * 100.0, 2)
                if (best_bid is not None and best_ask is not None and best_bid > 0.0 and best_ask > 0.0)
                else None
            )

            buy_w2_cur = round(buy_w2_s[-1], 2) if buy_w2_s[-1] is not None else 0.0
            sell_w2_cur = round(sell_w2_s[-1], 2) if sell_w2_s[-1] is not None else 0.0
            clear_sell_hrs = (
                round(sell_w2_cur / vol_24h_avg_hr, 1)
                if (vol_24h_avg_hr > 1e-6 and sell_w2_cur > 0.0)
                else None
            )
            clear_buy_hrs = (
                round(buy_w2_cur / vol_24h_avg_hr, 1)
                if (vol_24h_avg_hr > 1e-6 and buy_w2_cur > 0.0)
                else None
            )

            latest_raw[code] = {
                "best_bid": round(best_bid, 4) if best_bid is not None else None,
                "best_ask": round(best_ask, 4) if best_ask is not None else None,
                "mid": mid,
                "spread_pct": spread_pct,
                "bp_h1": round(bp_h1_s[-1], 1) if bp_h1_s[-1] is not None else None,
                "bp_h1_6h": round(bp_h1_s6[-1], 1) if bp_h1_s6[-1] is not None else None,
                "bp_slope": round(slope_s6[-1], 1) if slope_s6[-1] is not None else None,
                "bp_h1_z72_6h": round(z72_s6[-1], 2) if z72_s6[-1] is not None else None,
                "bp_h1_z72": round(z72_s24[-1], 2) if z72_s24[-1] is not None else None,
                "ofi_6h": round(ofi6_s6[-1], 3) if ofi6_s6[-1] is not None else None,
                "ofi_24h": round(ofi24_s24[-1], 3) if ofi24_s24[-1] is not None else None,
                "dist_ma_7d_pct": round(d7_s[-1], 2) if d7_s[-1] is not None else None,
                "pp_chg_72h_pct": round(pp3_s[-1], 2) if pp3_s[-1] is not None else None,
                "rel_max_pp_pct": round(rel_s[-1], 2) if rel_s[-1] is not None else None,
                "vol_1h_btc": round(vol_1h, 2),
                "vol_24h_btc": round(vol_24h, 2),
                "vol_24h_avg_hr": round(vol_24h_avg_hr, 2),
                "vol_spike_x": vol_spike_x,
                "taker_buy_pct_1h": taker_buy_pct_1h,
                "is_hot_anomaly": bool(
                    vol_spike_x >= cls.HOT_VOL_MIN_X and vol_1h >= cls.HOT_VOL_MIN_BTC
                ),
                "buy_w2_btc": buy_w2_cur,
                "sell_w2_btc": sell_w2_cur,
                "clear_sell_hrs": clear_sell_hrs,
                "clear_buy_hrs": clear_buy_hrs,
            }

        # ---------------------------------------------------------------------
        # 3. Per-Group Calibration: RAW (7) and CRAFT (13)
        #    (Cases explicitly inherit CRAFT stats & quantiles on BOTH 6h & 24h)
        # ---------------------------------------------------------------------
        pools: dict[str, tuple[str, ...]] = {
            "raw": cls.RAW_ITEMS,
            "craft": cls.CRAFT_ITEMS,
        }
        all_feat_keys = (
            "bp_h1_6h",
            "slope_6h",
            "z72_6h",
            "ofi6_6h",
            "z72_24h",
            "ofi24_24h",
            "neg_d7",
            "neg_pp3",
            "neg_rel",
        )

        pool_stats: dict[str, dict[str, tuple[float, float]]] = {}
        pool_thresholds: dict[str, dict[str, list[float]]] = {}

        if trace is not None:
            trace.update(items={}, calibration_snapshot={})
        for pool_name, pool_items in pools.items():
            f_stats: dict[str, tuple[float, float]] = {}
            for fk in all_feat_keys:
                collected: list[float] = []
                for c in pool_items:
                    series = features_by_item[c][fk]
                    for i in range(cal_start_idx, n_sig):
                        v = series[i]
                        if v is not None:
                            collected.append(v)
                f_stats[fk] = cls._mean_std(collected)
                if trace is not None:
                    pool = trace["calibration_snapshot"].setdefault(pool_name, {})
                    pool[fk] = dict(n_obs=len(collected), mean=f_stats[fk][0], std=f_stats[fk][1])
            pool_stats[pool_name] = f_stats

            # Historical score distributions for 6h and 24h within this pool
            hist_s6: list[float] = []
            hist_s24: list[float] = []
            for c in pool_items:
                fmap = features_by_item[c]
                for i in range(cal_start_idx, n_sig):
                    # 6h score
                    s6 = 0.0
                    ok6 = True
                    for fk, w in cls.WEIGHTS_6H:
                        mu, sd = f_stats[fk]
                        zv = cls._z_clip(fmap[fk][i], mu, sd)
                        if zv is None:
                            ok6 = False
                            break
                        s6 += w * zv
                    if ok6:
                        hist_s6.append(s6)

                    # 24h score
                    s24 = 0.0
                    ok24 = True
                    for fk, w in cls.WEIGHTS_24H_FULL:
                        mu, sd = f_stats[fk]
                        zv = cls._z_clip(fmap[fk][i], mu, sd)
                        if zv is None:
                            ok24 = False
                            break
                        s24 += w * zv
                    if ok24:
                        hist_s24.append(s24)

            hist_s6.sort()
            hist_s24.sort()
            pool_thresholds[pool_name] = {
                "h6": cls._quantiles(hist_s6, cls.QUANTILE_PROBS) if hist_s6 else [-1.0, -0.5, 0.5, 1.0],
                "h24": cls._quantiles(hist_s24, cls.QUANTILE_PROBS) if hist_s24 else [-1.0, -0.5, 0.5, 1.0],
            }

        # ---------------------------------------------------------------------
        # 4. Score latest bar for all 23 items with transparent factor breakdown
        # ---------------------------------------------------------------------
        items_out: dict[str, Any] = {}
        strong_bull_24h = 0
        strong_bear_24h = 0
        strong_bull_6h = 0
        strong_bear_6h = 0
        hot_list: list[tuple[float, str]] = []

        for code in all_codes:
            group = cls._item_group(code)
            cal_pool = cls._cal_group(code)  # "raw" for RAW_ITEMS; "craft" for CRAFT_ITEMS & CASE_ITEMS
            f_stats = pool_stats[cal_pool]
            th_6h = pool_thresholds[cal_pool]["h6"]
            th_24h = pool_thresholds[cal_pool]["h24"]
            fmap = features_by_item[code]
            raw_cur = latest_raw[code]
            last_i = n_sig - 1

            # --- 6h score ---
            c6: dict[str, float] = {}
            s6_val: float | None = 0.0
            for fk, w in cls.WEIGHTS_6H:
                mu, sd = f_stats[fk]
                zv = cls._z_clip(fmap[fk][last_i], mu, sd)
                if zv is None:
                    s6_val = None
                    c6 = {}
                    break
                contrib = w * zv
                c6[cls.COMP_KEY_MAP[fk]] = round(contrib, 3)
                s6_val += contrib

            score_6h = round(s6_val, 3) if s6_val is not None else None
            tier_6h, label_6h = cls._classify_tier(score_6h, th_6h)
            if tier_6h == 2:
                strong_bull_6h += 1
            elif tier_6h == -2:
                strong_bear_6h += 1

            # --- 24h score ---
            is_case = code in cls.CASE_SET
            use_3f = is_case or (
                fmap["neg_pp3"][last_i] is None or fmap["neg_rel"][last_i] is None
            )
            w24_spec = cls.WEIGHTS_24H_CASES if use_3f else cls.WEIGHTS_24H_FULL
            model_24h_type = "book+7d" if use_3f else "book+macro"

            c24: dict[str, float] = {}
            s24_val: float | None = 0.0
            for fk, w in w24_spec:
                mu, sd = f_stats[fk]
                zv = cls._z_clip(fmap[fk][last_i], mu, sd)
                if zv is None:
                    s24_val = None
                    c24 = {}
                    break
                contrib = w * zv
                c24[cls.COMP_KEY_MAP[fk]] = round(contrib, 3)
                s24_val += contrib

            score_24h = round(s24_val, 3) if s24_val is not None else None
            tier_24h, label_24h = cls._classify_tier(score_24h, th_24h)
            if tier_24h == 2:
                strong_bull_24h += 1
            elif tier_24h == -2:
                strong_bear_24h += 1

            if trace is not None:
                from src.research_archive import trace_item
                trace["calibration_snapshot"][cal_pool].update(
                    window_start_ts=sig_labels[cal_start_idx], window_end_ts=now_ts,
                    quantiles=pool_thresholds[cal_pool])
                trace["items"][code] = {
                    "pool": cal_pool, "model_24h_type": model_24h_type,
                    "fallback_sources": {"ma": "signal" if not d7_map.get(code) or
                                          d7_map[code][-1] is None else "profitability",
                                         "missing_macro": use_3f and not is_case},
                    "6h": trace_item(cls, fmap, f_stats, cls.WEIGHTS_6H, th_6h, s6_val),
                    "24h": trace_item(cls, fmap, f_stats, w24_spec, th_24h, s24_val),
                }

            if raw_cur["is_hot_anomaly"]:
                hot_list.append((float(raw_cur["vol_spike_x"]), code))

            items_out[code] = {
                "code": code,
                "group": group,
                "cal_group": cal_pool,
                "best_bid": raw_cur["best_bid"],
                "best_ask": raw_cur["best_ask"],
                "mid": raw_cur["mid"],
                "spread_pct": raw_cur["spread_pct"],
                "bp_h1": raw_cur["bp_h1"],
                "bp_h1_6h": raw_cur["bp_h1_6h"],
                "bp_slope": raw_cur["bp_slope"],
                "bp_h1_z72_6h": raw_cur["bp_h1_z72_6h"],
                "bp_h1_z72": raw_cur["bp_h1_z72"],
                "ofi_6h": raw_cur["ofi_6h"],
                "ofi_24h": raw_cur["ofi_24h"],
                "dist_ma_7d_pct": raw_cur["dist_ma_7d_pct"],
                "pp_chg_72h_pct": raw_cur["pp_chg_72h_pct"],
                "rel_max_pp_pct": raw_cur["rel_max_pp_pct"],
                "vol_1h_btc": raw_cur["vol_1h_btc"],
                "vol_24h_btc": raw_cur["vol_24h_btc"],
                "vol_24h_avg_hr": raw_cur["vol_24h_avg_hr"],
                "vol_spike_x": raw_cur["vol_spike_x"],
                "taker_buy_pct_1h": raw_cur["taker_buy_pct_1h"],
                "is_hot_anomaly": raw_cur["is_hot_anomaly"],
                "buy_w2_btc": raw_cur["buy_w2_btc"],
                "sell_w2_btc": raw_cur["sell_w2_btc"],
                "clear_sell_hrs": raw_cur["clear_sell_hrs"],
                "clear_buy_hrs": raw_cur["clear_buy_hrs"],
                "forecast_6h": {
                    "tier": tier_6h,
                    "label": label_6h,
                    "score": score_6h,
                    "components": c6,
                },
                "forecast_24h": {
                    "tier": tier_24h,
                    "label": label_24h,
                    "score": score_24h,
                    "model_type": model_24h_type,
                    "components": c24,
                },
            }

        # ---------------------------------------------------------------------
        # 5. Global Market / Battle Pulse
        # ---------------------------------------------------------------------
        battles = sig.get("battles") or {}
        ab_s = cls._to_float_list(battles.get("active_battles"), n_sig)
        hits_s = cls._to_float_list(battles.get("hits_15m"), n_sig)
        bounty_s = cls._to_float_list(battles.get("active_bounty_pool"), n_sig)

        active_battles = next(
            (int(ab_s[k]) for k in range(n_sig - 1, max(-1, n_sig - 6), -1) if ab_s[k] is not None),
            None,
        )
        active_bounty_pool = next(
            (round(bounty_s[k], 2) for k in range(n_sig - 1, max(-1, n_sig - 6), -1) if bounty_s[k] is not None),
            None,
        )

        hits_1h_vals = [hits_s[k] for k in range(win_1h_start, n_sig) if hits_s[k] is not None]
        hits_1h = int(round(sum(hits_1h_vals))) if hits_1h_vals else None

        hits_24h_pairs = [
            (sig_labels[k], hits_s[k])
            for k in range(win_24h_start, n_sig)
            if hits_s[k] is not None
        ]
        if hits_24h_pairs:
            hits_24h_sum = sum(v for _, v in hits_24h_pairs)
            b_span_hrs = max(
                1.0,
                min(24.0, (hits_24h_pairs[-1][0] - hits_24h_pairs[0][0]) / 3600.0 + 0.25),
            )
            hits_24h_avg_hr = round(hits_24h_sum / b_span_hrs, 1)
        else:
            hits_24h_avg_hr = None

        battle_intensity_x = (
            round(hits_1h / hits_24h_avg_hr, 2)
            if (hits_1h is not None and hits_24h_avg_hr is not None and hits_24h_avg_hr > 0.0)
            else None
        )

        hot_list.sort(key=lambda x: x[0], reverse=True)

        return {
            "timestamp": now_ts,
            "calibration": {
                "window_days": cal_days,
                "points": cal_points,
                "ready": cal_days >= 10.0,
                "thresholds": {
                    p_name: {
                        h_name: [round(v, 3) for v in q_vals]
                        for h_name, q_vals in h_dict.items()
                    }
                    for p_name, h_dict in pool_thresholds.items()
                },
            },
            "market_pulse": {
                "active_battles": active_battles,
                "hits_1h": hits_1h,
                "hits_24h_avg_hr": hits_24h_avg_hr,
                "battle_intensity_x": battle_intensity_x,
                "active_bounty_pool": active_bounty_pool,
                "strong_bull_24h": strong_bull_24h,
                "strong_bear_24h": strong_bear_24h,
                "strong_bull_6h": strong_bull_6h,
                "strong_bear_6h": strong_bear_6h,
                "hot_anomalies": [code for _, code in hot_list],
            },
            "items": items_out,
        }
