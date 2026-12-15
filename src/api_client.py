import json
import logging
import time
from collections import deque
from itertools import cycle
from typing import Any
from urllib.parse import quote

import requests

logger = logging.getLogger(__name__)


class TRPCClient:
    """
    Client for interacting with the Warera tRPC API.
    Supports batching (batch=1) and automatic key rotation with rate limiting.
    """

    BATCH_SIZE = 100
    POST_BATCH_SIZE = 50
    RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}
    MAX_RETRIES = 3

    def __init__(self, api_keys: list[str], rate_limit: int = 150):
        if not api_keys:
            raise ValueError("No API keys provided.")
        self.api_keys = api_keys
        self.rate_limit = rate_limit
        self._key_usage = {k: deque(maxlen=self.rate_limit) for k in api_keys}
        self._key_cycle = cycle(api_keys)
        self.base_url = "https://api2.warera.io/trpc"
        self._game_config_cache = None
        self.session = requests.Session()
        self.session.headers.update({"accept": "*/*"})

    def _get_valid_key(self) -> str:
        """Rotates keys respecting the rate limit."""
        for _ in range(len(self.api_keys)):
            key = next(self._key_cycle)
            history = self._key_usage[key]

            if len(history) < self.rate_limit:
                history.append(time.time())
                return key

            if time.time() - history[0] > 60:
                history.append(time.time())
                return key

        wait_times = [
            max(0, 60 - (time.time() - self._key_usage[k][0])) for k in self.api_keys
        ]
        sleep_time = min(wait_times)
        if sleep_time > 0:
            time.sleep(sleep_time + 0.1)

        return self._get_valid_key()

    def call(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        raise_on_error: bool = True,
        max_retries: int | None = None,
    ) -> Any:
        params = params or {}
        encoded_input = quote(json.dumps(params))
        url = f"{self.base_url}/{method}?input={encoded_input}"
        retries = self.MAX_RETRIES if max_retries is None else max_retries

        last_exc: Exception | None = None
        for attempt in range(retries + 1):
            key = self._get_valid_key()
            try:
                resp = self.session.get(url, headers={"X-API-Key": key}, timeout=20)
                if resp.status_code in self.RETRYABLE_STATUS_CODES:
                    last_exc = requests.HTTPError(
                        f"HTTP {resp.status_code} on {method}", response=resp
                    )
                    if attempt < retries:
                        backoff = min(2.0 * (2**attempt), 10.0)
                        logger.warning(
                            f"Transient HTTP {resp.status_code} on {method} (attempt {attempt + 1}/{retries + 1}); retrying in {backoff:.1f}s..."
                        )
                        time.sleep(backoff)
                        continue
                if raise_on_error:
                    resp.raise_for_status()
                return resp.json() if resp.text else {}
            except (requests.RequestException, ValueError) as exc:
                last_exc = exc
                if attempt < retries:
                    backoff = min(2.0 * (2**attempt), 10.0)
                    logger.warning(
                        f"Request error on {method} (attempt {attempt + 1}/{retries + 1}): {exc}; retrying in {backoff:.1f}s..."
                    )
                    time.sleep(backoff)
                    continue

        if raise_on_error and last_exc is not None:
            raise last_exc
        return {}

    def batch_call(
        self,
        calls: list[tuple[str, dict[str, Any]]],
        raise_on_error: bool = True,
        batch_size: int | None = None,
        max_retries: int | None = None,
        *,
        use_post: bool = False,
    ) -> list[Any]:
        """Execute tRPC batches with transient retries.

        POST uses the server's 50-operation cap and sends inputs in the body.
        Existing callers retain the legacy GET transport unless they opt in.
        """
        if not calls:
            return []

        actual_batch_size = batch_size if batch_size is not None else self.BATCH_SIZE
        if actual_batch_size < 1:
            raise ValueError("batch_size must be positive")
        if use_post:
            actual_batch_size = min(actual_batch_size, self.POST_BATCH_SIZE)
        retries = self.MAX_RETRIES if max_retries is None else max_retries
        results = []

        for i in range(0, len(calls), actual_batch_size):
            chunk = calls[i : i + actual_batch_size]
            methods = [c[0] for c in chunk]
            inputs = {str(idx): c[1] for idx, c in enumerate(chunk)}

            method_string = ",".join(methods)
            url = f"{self.base_url}/{method_string}?batch=1"
            if not use_post:
                url += f"&input={quote(json.dumps(inputs))}"

            chunk_result: list[Any] | None = None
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
                    if resp.status_code in self.RETRYABLE_STATUS_CODES:
                        last_exc = requests.HTTPError(
                            f"HTTP {resp.status_code} on batch ({methods[0]} x{len(chunk)})",
                            response=resp,
                        )
                        if attempt < retries:
                            backoff = min(2.0 * (2**attempt), 10.0)
                            logger.warning(
                                f"Transient HTTP {resp.status_code} on batch {methods[0]} x{len(chunk)} "
                                f"(attempt {attempt + 1}/{retries + 1}); retrying in {backoff:.1f}s..."
                            )
                            time.sleep(backoff)
                            continue
                    if raise_on_error:
                        resp.raise_for_status()

                    data = resp.json() if resp.text else []
                    if isinstance(data, list) and len(data) == len(chunk):
                        chunk_result = data
                        break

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

            if chunk_result is not None:
                results.extend(chunk_result)
            else:
                if raise_on_error and last_exc is not None:
                    raise last_exc
                logger.warning(
                    f"Batch {methods[0]} x{len(chunk)} failed after {retries + 1} attempts: {last_exc}"
                )
                results.extend([{} for _ in chunk])

        return results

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

