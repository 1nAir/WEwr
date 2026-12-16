from collections import deque
from collections.abc import Callable, Iterable
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, as_completed, wait
import http.cookiejar
from itertools import cycle
import json
import logging
import math
import threading
import time
from typing import Any
from urllib.parse import quote

import requests
from requests.adapters import HTTPAdapter

logger = logging.getLogger(__name__)


class _BlockAllCookies(http.cookiejar.DefaultCookiePolicy):
    """Prevents cookie-jar mutation across concurrent worker threads."""

    def return_ok(self, cookie, request):  # type: ignore[override]
        return False

    def set_ok(self, cookie, request):  # type: ignore[override]
        return False


class TRPCClient:
    """
    Thread-safe client for interacting with the Warera tRPC API.
    - Uses POST ?batch=1 (capped at 50 operations per request) across all calls
      so zero GET requests are sent to the tRPC endpoint.
    - Executes multi-chunk batch_call() workloads concurrently via ThreadPoolExecutor
      while enforcing per-key pacing, a shared rolling rate limit and server
      ratelimit-* headers.
    """

    BATCH_SIZE = 50
    POST_BATCH_SIZE = 50
    DEFAULT_MAX_WORKERS = 8
    DEFAULT_RATE_LIMIT = 450
    DEFAULT_PER_KEY_RATE_LIMIT = 150
    RETRYABLE_STATUS_CODES = {408, 429, 500, 502, 503, 504}
    MAX_RETRIES = 4

    def __init__(
        self,
        api_keys: list[str],
        rate_limit: int = DEFAULT_RATE_LIMIT,
        max_workers: int = DEFAULT_MAX_WORKERS,
        *,
        per_key_rate_limit: int = DEFAULT_PER_KEY_RATE_LIMIT,
    ):
        if not api_keys:
            raise ValueError("No API keys provided.")
        # Duplicate secrets must not multiply the quota of the same key.
        self.api_keys = list(dict.fromkeys(api_keys))
        self.rate_limit = max(1, int(rate_limit))
        self.per_key_rate_limit = max(1, int(per_key_rate_limit))
        self.max_workers = max(1, int(max_workers))
        self._rate_lock = threading.Lock()
        self._request_times: deque[float] = deque()
        self._key_request_times: dict[str, deque[float]] = {
            key: deque() for key in self.api_keys
        }
        self._key_next_at = dict.fromkeys(self.api_keys, 0.0)
        self._key_pause_until = dict.fromkeys(self.api_keys, 0.0)
        self._key_cycle = cycle(self.api_keys)
        self.base_url = "https://api2.warera.io/trpc"
        self._game_config_cache = None

        self.session = requests.Session()
        self.session.cookies.set_policy(_BlockAllCookies())
        pool_size = max(16, self.max_workers * 2)
        adapter = HTTPAdapter(pool_connections=pool_size, pool_maxsize=pool_size)
        self.session.mount("https://", adapter)
        self.session.mount("http://", adapter)
        self.session.headers.update({"accept": "*/*"})

    def _get_valid_key(self) -> str:
        """Reserve one HTTP request slot, including retries, on a ready key.

        Each distinct key is paced at 150 requests/minute by default (400 ms
        between starts), with both per-key and aggregate rolling-window caps.
        The lock is released during sleeps and HTTP I/O.
        """
        while True:
            with self._rate_lock:
                now = time.monotonic()
                cutoff = now - 60.0
                while self._request_times and self._request_times[0] <= cutoff:
                    self._request_times.popleft()

                if len(self._request_times) >= self.rate_limit:
                    sleep_for = self._request_times[0] + 60.001 - now
                else:
                    sleep_for = math.inf
                    for _ in self.api_keys:
                        key = next(self._key_cycle)
                        times = self._key_request_times[key]
                        while times and times[0] <= cutoff:
                            times.popleft()
                        available_at = max(
                            self._key_next_at[key], self._key_pause_until[key],
                        )
                        if len(times) >= self.per_key_rate_limit:
                            available_at = max(available_at, times[0] + 60.001)
                        if available_at <= now:
                            times.append(now)
                            self._request_times.append(now)
                            self._key_next_at[key] = now + 60.0 / self.per_key_rate_limit
                            return key
                        sleep_for = min(sleep_for, available_at - now)

            time.sleep(max(0.001, sleep_for))

    def _observe_rate_limit_headers(self, key: str, resp: Any) -> float | None:
        """Respect server cooldowns on the key that made the request."""
        headers = getattr(resp, "headers", None) or {}

        def _parse_float(raw: Any) -> float | None:
            if raw is None or isinstance(raw, bool):
                return None
            try:
                val = float(str(raw).strip())
                return val if math.isfinite(val) and val >= 0 else None
            except (TypeError, ValueError):
                return None

        status = getattr(resp, "status_code", None)
        remaining = _parse_float(headers.get("ratelimit-remaining"))
        reset_sec = _parse_float(headers.get("ratelimit-reset"))
        retry_after = _parse_float(headers.get("retry-after"))

        if status == 429:
            wait_for = retry_after if retry_after is not None else (
                reset_sec if reset_sec is not None else 5.0
            )
            wait_for = max(wait_for, 1.0) + 0.25
            with self._rate_lock:
                self._key_pause_until[key] = max(
                    self._key_pause_until[key], time.monotonic() + wait_for
                )
            return wait_for

        if remaining is not None and remaining <= 5:
            wait_for = max(reset_sec if reset_sec is not None else 2.0, 0.5) + 0.25
            with self._rate_lock:
                self._key_pause_until[key] = max(
                    self._key_pause_until[key], time.monotonic() + wait_for
                )
        return None

    def call(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        raise_on_error: bool = True,
        max_retries: int | None = None,
    ) -> Any:
        """Executes a single tRPC procedure via POST ?batch=1 and unwraps element [0]."""
        params = params or {}
        url = f"{self.base_url}/{method}?batch=1"
        body = {"0": params}
        retries = self.MAX_RETRIES if max_retries is None else max_retries

        last_exc: Exception | None = None
        for attempt in range(retries + 1):
            key = self._get_valid_key()
            try:
                resp = self.session.post(
                    url, json=body, headers={"X-API-Key": key}, timeout=20
                )
                rate_wait = self._observe_rate_limit_headers(key, resp)
                if resp.status_code in self.RETRYABLE_STATUS_CODES:
                    last_exc = requests.HTTPError(
                        f"HTTP {resp.status_code} on {method}", response=resp
                    )
                    if attempt < retries:
                        # On 429 the key allocator enforces the cooldown. A
                        # different available key can retry immediately.
                        backoff = 0.0 if rate_wait is not None else min(2.0 * (2**attempt), 10.0)
                        logger.warning(
                            f"Transient HTTP {resp.status_code} on {method} "
                            f"(attempt {attempt + 1}/{retries + 1}); retrying in {backoff:.1f}s..."
                        )
                        if backoff:
                            time.sleep(backoff)
                        continue
                if raise_on_error:
                    resp.raise_for_status()
                data = resp.json() if resp.text else {}
                if isinstance(data, list):
                    return data[0] if data else {}
                return data
            except (requests.RequestException, ValueError) as exc:
                last_exc = exc
                if attempt < retries:
                    backoff = min(2.0 * (2**attempt), 10.0)
                    logger.warning(
                        f"Request error on {method} (attempt {attempt + 1}/{retries + 1}): {exc}; "
                        f"retrying in {backoff:.1f}s..."
                    )
                    time.sleep(backoff)
                    continue

        if raise_on_error and last_exc is not None:
            raise last_exc
        return {}

    def _execute_batch_chunk(
        self,
        chunk: list[tuple[str, dict[str, Any]]],
        retries: int,
        raise_on_error: bool,
        use_post: bool,
    ) -> list[Any]:
        methods = [c[0] for c in chunk]
        inputs = {str(idx): c[1] for idx, c in enumerate(chunk)}
        method_string = ",".join(methods)
        url = f"{self.base_url}/{method_string}?batch=1"
        if not use_post:
            url += f"&input={quote(json.dumps(inputs))}"

        last_exc: Exception | None = None
        for attempt in range(retries + 1):
            key = self._get_valid_key()
            try:
                if use_post:
                    resp = self.session.post(
                        url, json=inputs, headers={"X-API-Key": key}, timeout=25
                    )
                else:
                    resp = self.session.get(url, headers={"X-API-Key": key}, timeout=25)

                rate_wait = self._observe_rate_limit_headers(key, resp)
                if resp.status_code in self.RETRYABLE_STATUS_CODES:
                    last_exc = requests.HTTPError(
                        f"HTTP {resp.status_code} on batch ({methods[0]} x{len(chunk)})",
                        response=resp,
                    )
                    if attempt < retries:
                        # On 429 the key allocator enforces the cooldown. A
                        # different available key can retry immediately.
                        backoff = 0.0 if rate_wait is not None else min(2.0 * (2**attempt), 10.0)
                        logger.warning(
                            f"Transient HTTP {resp.status_code} on batch {methods[0]} x{len(chunk)} "
                            f"(attempt {attempt + 1}/{retries + 1}); retrying in {backoff:.1f}s..."
                        )
                        if backoff:
                            time.sleep(backoff)
                        continue
                if raise_on_error:
                    resp.raise_for_status()

                data = resp.json() if resp.text else []
                if isinstance(data, list) and len(data) == len(chunk):
                    return data

                last_exc = requests.RequestException(
                    f"Invalid batch response for {methods[0]} x{len(chunk)}: "
                    f"{type(data).__name__} (len={len(data) if isinstance(data, list) else 'n/a'})"
                )
                if attempt < retries:
                    backoff = min(2.0 * (2**attempt), 10.0)
                    logger.warning(
                        f"{last_exc} (attempt {attempt + 1}/{retries + 1}); retrying in {backoff:.1f}s..."
                    )
                    time.sleep(backoff)
                    continue
            except (requests.RequestException, ValueError) as exc:
                last_exc = exc
                if attempt < retries:
                    backoff = min(2.0 * (2**attempt), 10.0)
                    logger.warning(
                        f"Batch request error on {methods[0]} x{len(chunk)} "
                        f"(attempt {attempt + 1}/{retries + 1}): {exc}; retrying in {backoff:.1f}s..."
                    )
                    time.sleep(backoff)
                    continue

        if raise_on_error and last_exc is not None:
            raise last_exc
        logger.warning(
            f"Batch {methods[0]} x{len(chunk)} failed after {retries + 1} attempts: {last_exc}"
        )
        return [{} for _ in chunk]

    def batch_call(
        self,
        calls: list[tuple[str, dict[str, Any]]],
        raise_on_error: bool = True,
        batch_size: int | None = None,
        max_retries: int | None = None,
        *,
        use_post: bool = True,
    ) -> list[Any]:
        """Execute tRPC batches with transient retries and concurrent workers.

        Defaults to POST ?batch=1 capped at 50 operations per request, preserving
        exact response ordering across concurrent worker threads.
        """
        if not calls:
            return []

        actual_batch_size = batch_size if batch_size is not None else self.BATCH_SIZE
        if actual_batch_size < 1:
            raise ValueError("batch_size must be positive")
        if use_post:
            actual_batch_size = min(actual_batch_size, self.POST_BATCH_SIZE)
        retries = self.MAX_RETRIES if max_retries is None else max_retries

        chunks = [
            calls[i : i + actual_batch_size]
            for i in range(0, len(calls), actual_batch_size)
        ]

        if len(chunks) == 1 or self.max_workers <= 1:
            results: list[Any] = []
            for chunk in chunks:
                results.extend(
                    self._execute_batch_chunk(chunk, retries, raise_on_error, use_post)
                )
            return results

        chunk_outputs: list[list[Any] | None] = [None] * len(chunks)
        worker_count = min(self.max_workers, len(chunks))
        with ThreadPoolExecutor(max_workers=worker_count) as pool:
            future_to_idx = {
                pool.submit(
                    self._execute_batch_chunk, chunk, retries, raise_on_error, use_post
                ): idx
                for idx, chunk in enumerate(chunks)
            }
            for fut in as_completed(future_to_idx):
                idx = future_to_idx[fut]
                try:
                    chunk_outputs[idx] = fut.result()
                except Exception:
                    for pending_fut in future_to_idx:
                        pending_fut.cancel()
                    raise

        results = []
        for out in chunk_outputs:
            if out is not None:
                results.extend(out)
        return results

    def run_pipeline(
        self,
        initial_calls: Iterable[tuple[str, dict[str, Any]]],
        on_result: Callable[
            [tuple[str, dict[str, Any]], Any],
            Iterable[tuple[str, dict[str, Any]]],
        ],
        *,
        raise_on_error: bool = True,
        batch_size: int | None = None,
        max_retries: int | None = None,
    ) -> None:
        """Continuously execute ready POST batches and enqueue dependent calls.

        The callback runs on the coordinating thread, not in the HTTP workers,
        so it can safely update aggregate state and return follow-up operations.
        Keep at most max_workers HTTP batches in flight. Prefer newly unlocked
        work and full batches. Flush a partial batch only when no requests are
        in flight and no full batch is ready, so independent completions can
        fill it first. Shares the transport, retries and rate limiter.
        """
        size = self.POST_BATCH_SIZE if batch_size is None else min(
            batch_size, self.POST_BATCH_SIZE
        )
        if size < 1:
            raise ValueError("batch_size must be positive")
        retries = self.MAX_RETRIES if max_retries is None else max_retries
        ready = deque(initial_calls)

        with ThreadPoolExecutor(max_workers=self.max_workers) as pool:
            in_flight = {}
            try:
                while ready or in_flight:
                    while ready and len(in_flight) < self.max_workers:
                        if len(ready) < size and in_flight:
                            # Preserve rate-limit slots by letting completed
                            # requests fill the partial batch first.
                            break
                        chunk = [ready.popleft() for _ in range(min(size, len(ready)))]
                        future = pool.submit(
                            self._execute_batch_chunk, chunk, retries, raise_on_error, True
                        )
                        in_flight[future] = chunk
                    if not in_flight:
                        break

                    done, _ = wait(in_flight, return_when=FIRST_COMPLETED)
                    follow_up = []
                    for future in done:
                        chunk = in_flight.pop(future)
                        responses = future.result()
                        if not isinstance(responses, list) or len(responses) != len(chunk):
                            raise RuntimeError("Incomplete pipeline batch response")
                        for call, response in zip(chunk, responses):
                            follow_up.extend(on_result(call, response))

                    # Unlock downstream work without waiting for the other
                    # owner pages or company details already in flight.
                    ready.extendleft(reversed(follow_up))
            except BaseException:
                for future in in_flight:
                    future.cancel()
                raise

    def get_game_config(self) -> Any:
        if self._game_config_cache is None:
            self._game_config_cache = self.call("gameConfig.getGameConfig", {})
        return self._game_config_cache

    def get_item_prices(self) -> Any:
        return self.call("itemTrading.getPrices", {})

    def get_item_stats(
        self, item_codes: list[str], limit: int = 3
    ) -> dict[str, dict[str, Any]]:
        """
        Calculates bid (min), avg, and ask (max) prices for each item based on top orders.
        - bid: average of top 3 highest buy orders (if >=10 orders exist), else top buy order.
        - ask: average of top 3 lowest sell orders (if >=10 orders exist), else top sell order.
        """
        prices_resp = self.get_item_prices()
        prices_data = prices_resp.get("result", {}).get("data", {})

        exclude_items = {"case1", "case2", "scraps"}
        results = {}

        items_to_process = [
            code
            for code in item_codes
            if code in prices_data and code not in exclude_items
        ]

        calls = [
            ("tradingOrder.getTopOrders", {"itemCode": code, "limit": 10})
            for code in items_to_process
        ]

        batch_responses = self.batch_call(calls, raise_on_error=True)

        for i, item_code in enumerate(items_to_process):
            avg = round(float(prices_data[item_code]), 3)
            resp = batch_responses[i] if i < len(batch_responses) else {}

            orders_data = (
                resp.get("result", {}).get("data", {}) if isinstance(resp, dict) else {}
            )

            buy_prices = [
                float(o["price"])
                for o in orders_data.get("buyOrders", [])
                if "price" in o
            ]
            sell_prices = [
                float(o["price"])
                for o in orders_data.get("sellOrders", [])
                if "price" in o
            ]

            if len(buy_prices) >= 10:
                top_buy = buy_prices[:limit]
                bid_price = round(sum(top_buy) / len(top_buy), 3)
            else:
                bid_price = round(buy_prices[0], 3) if buy_prices else avg

            if len(sell_prices) >= 10:
                top_sell = sell_prices[:limit]
                ask_price = round(sum(top_sell) / len(top_sell), 3)
            else:
                ask_price = round(sell_prices[0], 3) if sell_prices else avg

            results[item_code] = {
                "bid": bid_price,
                "avg": avg,
                "ask": ask_price,
            }

        return results

    def get_item_production_info(self, item_code: str) -> dict[str, Any]:
        """Extracts productionPoints and productionNeeds from cached gameConfig."""
        cfg = self.get_game_config()
        items_config = cfg.get("result", {}).get("data", {}).get("items", {})
        item_info = items_config.get(item_code, {})
        return {
            "productionPoints": item_info.get("productionPoints", 0),
            "productionNeeds": item_info.get("productionNeeds", {}),
        }
