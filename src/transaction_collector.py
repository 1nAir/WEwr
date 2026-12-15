"""Native Python batched market transaction collector."""
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import logging
from typing import Any

from src import config
from src.api_client import TRPCClient

logger = logging.getLogger(__name__)


def trade_time(value: str) -> datetime:
    if not isinstance(value, str):
        raise ValueError("Transaction timestamp must be an ISO string")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Transaction timestamp must include a timezone")
    return parsed.astimezone(timezone.utc)


def build_checkpoints(cache: dict[str, Any], cold_cutoff: datetime) -> dict[str, Any]:
    """Migrate a legacy global checkpoint without replaying its aggregated rows."""
    raw = cache.get("raw_trades", [])
    stored = cache.get("trade_checkpoints") or {}
    codes = set(config.ALL_MARKET_ITEMS) | set(stored)
    for tx in raw:
        code = tx.get("itemCode")
        if not isinstance(code, str) or not code:
            raise ValueError("Cannot partition a cached trade without an itemCode")
        codes.add(code)

    if stored:
        if not cache.get("trade_scan_started_at"):
            raise ValueError("Missing transaction scan start time")
        # New market items begin from the last successful scan's start. Existing
        # item checkpoints are never truncated just because a job was delayed.
        fallback = cache["trade_scan_started_at"]
        return {code: stored.get(code, {"createdAt": fallback, "ids": []})
                for code in sorted(codes)}

    last_id = cache.get("last_tx_id")
    if last_id:
        head = next((tx for tx in raw if tx.get("_id") == last_id), None)
        if not head or not head.get("createdAt"):
            raise ValueError("Legacy last_tx_id is missing from raw trades; cannot migrate safely")
        boundary = trade_time(head["createdAt"])
    else:
        if raw:
            raise ValueError("Raw trades exist without a legacy transaction checkpoint")
        boundary = cold_cutoff

    ids_by_item: dict[str, list[str]] = {}
    if last_id:
        for tx in raw:
            if trade_time(tx["createdAt"]) == boundary:
                ids_by_item.setdefault(tx["itemCode"], []).append(tx["_id"])
    return {
        code: {"createdAt": boundary.isoformat(), "ids": ids_by_item.get(code, [])}
        for code in sorted(codes)
    }


BATCH_SIZE = 50
PAGE_SIZE = 100
PROCEDURE = "transaction.getPaginatedTransactions"
STALE_CHECKPOINT_AGE = timedelta(days=7)


@dataclass
class _Scan:
    item_code: str
    boundary: datetime
    known_ids: set[str]
    head_time: datetime
    head_ids: set[str]
    last_time: datetime | None = None
    cursor: str | None = None
    seen_cursors: set[str] = field(default_factory=set)
    reached_boundary: bool = False

    @classmethod
    def from_checkpoint(cls, item_code: str, checkpoint: dict[str, Any]) -> "_Scan":
        boundary = trade_time(checkpoint["createdAt"])
        ids = checkpoint["ids"]
        if not isinstance(ids, list) or any(not isinstance(tid, str) or not tid for tid in ids):
            raise ValueError(f"Invalid checkpoint IDs for {item_code}")
        return cls(item_code, boundary, set(ids), boundary, set(ids))

    def request(self) -> tuple[str, dict[str, Any]]:
        params = {"limit": PAGE_SIZE, "transactionType": "trading", "itemCode": self.item_code}
        if self.cursor:
            params["cursor"] = self.cursor
        return PROCEDURE, params

    def consume(self, response: Any, trades: list[dict[str, Any]]) -> bool:
        """Append new rows; return True if another page is needed."""
        if not isinstance(response, dict) or "error" in response:
            raise RuntimeError(f"Transaction procedure failed for {self.item_code}")
        result = response.get("result")
        page = result.get("data") if isinstance(result, dict) else None
        if not isinstance(page, dict) or not isinstance(page.get("items"), list):
            raise RuntimeError(f"Invalid transaction page for {self.item_code}")

        finished = False
        for tx in page["items"]:
            if (
                not isinstance(tx, dict) or tx.get("itemCode") != self.item_code
                or tx.get("transactionType") != "trading"
                or not isinstance(tx.get("_id"), str) or not tx["_id"]
            ):
                raise RuntimeError(f"Unexpected transaction in {self.item_code} scan")
            created = trade_time(tx.get("createdAt"))
            if self.last_time is not None and created > self.last_time:
                raise RuntimeError(f"Out-of-order transactions for {self.item_code}")
            self.last_time = created
            if created <= self.boundary:
                self.reached_boundary = True
            # Finish the entire boundary timestamp, including ties across pages.
            if created < self.boundary:
                finished = True
                break

            if created > self.head_time:
                self.head_time = created
                self.head_ids.clear()
            if created == self.head_time:
                self.head_ids.add(tx["_id"])
            if created != self.boundary or tx["_id"] not in self.known_ids:
                trades.append(tx)

        next_cursor = page.get("nextCursor")
        if not finished and next_cursor not in (None, ""):
            if (
                not isinstance(next_cursor, str)
                or "undefined" in next_cursor.split("|")
                or next_cursor in self.seen_cursors
                or not page["items"]
            ):
                raise RuntimeError(f"Invalid or repeated cursor for {self.item_code}")
            self.seen_cursors.add(next_cursor)
            self.cursor = next_cursor
            return True

        if self.known_ids and not self.reached_boundary:
            age = datetime.now(timezone.utc) - self.boundary
            if age > STALE_CHECKPOINT_AGE:
                logger.warning(
                    "Scan ended before stale checkpoint for %s (age %.1fd > %dd); "
                    "advancing checkpoint without aborting sync.",
                    self.item_code,
                    age.total_seconds() / 86400.0,
                    STALE_CHECKPOINT_AGE.days,
                )
                if self.head_time == self.boundary:
                    self.head_ids.clear()
                return False
            raise RuntimeError(f"Scan ended before the saved checkpoint for {self.item_code}")
        return False

    def checkpoint(self) -> dict[str, Any]:
        return {"createdAt": self.head_time.isoformat(), "ids": sorted(self.head_ids)}


def collect_trades(
    client: TRPCClient, checkpoints: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Batch independent item cursor chains using the existing HTTP session.

    One page per lane is ready at a time. When any lane finishes, refill its
    slot from the pending queue. Never return partial results or checkpoints.
    """
    pending = iter(_Scan.from_checkpoint(code, mark) for code, mark in checkpoints.items())
    active: list[_Scan] = []
    trades: list[dict[str, Any]] = []
    updated: dict[str, Any] = {}
    pages = rounds = 0
    while True:
        while len(active) < BATCH_SIZE:
            scan = next(pending, None)
            if scan is None:
                break
            active.append(scan)
        if not active:
            break

        calls = [scan.request() for scan in active]
        responses = client.batch_call(calls, batch_size=BATCH_SIZE, use_post=True)
        if not isinstance(responses, list) or len(responses) != len(active):
            raise RuntimeError("Incomplete transaction batch")
        rounds += 1
        pages += len(active)

        continuing = []
        for scan, response in zip(active, responses):
            if scan.consume(response, trades):
                continuing.append(scan)
            else:
                updated[scan.item_code] = scan.checkpoint()
        active = continuing

    if set(updated) != set(checkpoints):
        raise RuntimeError("Missing transaction checkpoints")
    logger.info(
        "Fetched %s transaction rows in %s page operations across %s POST batch rounds (excluding retries)",
        len(trades), pages, rounds,
    )
    return trades, updated
