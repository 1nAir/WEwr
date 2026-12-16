from datetime import datetime, timezone
import logging
import math
from typing import Any

from src import config
from src.api_client import TRPCClient

logger = logging.getLogger(__name__)


class CompanyAnalyzer:
    """
    Collects and aggregates global company production, wages (employees + managers),
    and country/regional tax revenues for players of Level 15+ (XP >= 6,300).
    Disabled companies (disabledAt != null) are excluded.
    """

    MAX_STEP_FAILURE_RATIO = 0.10
    STEP2_MAX_FAILURE_RATIO = 0.01  # 1% tolerance for deleted/transient single-profile errors
    XP_RECHECK_BUFFER = 100 + 50 + 200 + 1000 + 1000  # 2,350 XP; heuristic, not a hard cap
    RANKING_MAX_AGE_SECONDS = 86400
    ROSTER_COMPANY_LIMIT = 12  # Enforced by employee.getCompanyRosters

    def __init__(
        self, client: TRPCClient, owner_cache: dict[str, Any] | None = None,
    ):
        self.client = client
        self.owner_cache = owner_cache
        # In-run only: reuse profile calls from the XP verification step.
        self._owner_activity: dict[str, float | None] = {}

    @staticmethod
    def _last_connection(data: Any, uid: str) -> float | None:
        try:
            if data["_id"] != uid:
                return None
            stamp = datetime.fromisoformat(
                data["dates"]["lastConnectionAt"].replace("Z", "+00:00")
            )
            if stamp.tzinfo is None:
                return None
            return stamp.timestamp()
        except (KeyError, TypeError, AttributeError, ValueError, OverflowError, OSError):
            return None

    @staticmethod
    def _valid_cached_owner(entry: Any, now: float) -> bool:
        if not isinstance(entry, dict):
            return False
        refreshed = entry.get("refreshed_at")
        if (
            type(refreshed) not in (int, float)
            or not 0 <= now - refreshed < config.COMPANY_OWNER_CACHE_TTL_SECONDS
        ):
            return False
        rows = entry.get("companies")
        if not isinstance(rows, dict):
            return False
        return all(
            isinstance(cid, str) and cid
            and isinstance(row, dict)
            and type(row.get("disabled")) is bool
            and isinstance(row.get("item_code"), str)
            and isinstance(row.get("region_id"), str)
            and type(row.get("ae_level")) is int and row["ae_level"] >= 0
            and type(row.get("break_room")) is int and row["break_room"] >= 0
            for cid, row in rows.items()
        )

    @classmethod
    def _assert_step_completeness(
        cls, step_name: str, failed: int, total: int, min_total: int = 100
    ) -> None:
        if total >= min_total and failed > 0:
            ratio = failed / total
            if ratio > cls.MAX_STEP_FAILURE_RATIO:
                raise RuntimeError(
                    f"{step_name} had {failed}/{total} failed API calls ({ratio * 100:.1f}% > "
                    f"{cls.MAX_STEP_FAILURE_RATIO * 100:.0f}% limit); aborting incomplete companies snapshot."
                )

    def _fetch_ranked_xp_users(self, country_ids: list[str]) -> tuple[set[str], set[str]]:
        """Return confirmed eligible and estimated safely below-threshold IDs.

        The userLevel score is total XP. Walk every country leaderboard to
        distinguish low-ranked users from users absent from the ranking.
        Only apply the XP buffer to fresh, successfully fetched rankings.
        A player earning more than the buffer before refresh may be missed;
        the buffer is an estimate, not a guaranteed XP cap.
        """
        threshold = config.COMPANY_MIN_USER_XP
        cutoff = threshold - self.XP_RECHECK_BUFFER
        pending = [
            ("ranking.getRankingPage", {
                "rankingType": "userLevel", "countryId": cid, "limit": 50,
            })
            for cid in dict.fromkeys(country_ids)
        ]
        scores: dict[str, dict[str, float]] = {cid: {} for cid in country_ids}
        seen_cursors: dict[str, set[str]] = {cid: set() for cid in country_ids}
        last_scores: dict[str, float] = {}
        now = datetime.now(timezone.utc)
        fresh = True
        pages = 0
        failed = 0

        while pending:
            pages += len(pending)
            responses = self.client.batch_call(
                pending, raise_on_error=False, batch_size=50, use_post=True,
            )
            follow_up: list[tuple[str, dict[str, Any]]] = []
            for idx, (_, params) in enumerate(pending):
                cid = params["countryId"]
                resp = responses[idx] if idx < len(responses) else None
                try:
                    data = resp["result"]["data"]
                    items = data["items"]
                    cursor = data.get("nextCursor")
                    if not isinstance(items, list) or len(items) > 50:
                        raise ValueError("invalid ranking page")
                    if cursor is not None and not isinstance(cursor, str):
                        raise ValueError("invalid ranking cursor")
                    if cursor and (not items or cursor in seen_cursors[cid]):
                        raise ValueError("empty or repeated ranking cursor")

                    if "cursor" not in params and items:
                        # Metadata is supplied only on the first page.
                        try:
                            updated = datetime.fromisoformat(
                                data["ranking"]["updatedAt"].replace("Z", "+00:00")
                            )
                            age = (now - updated).total_seconds()
                            if not 0 <= age <= self.RANKING_MAX_AGE_SECONDS:
                                fresh = False
                        except (KeyError, TypeError, AttributeError, ValueError, OverflowError):
                            fresh = False

                    previous = last_scores.get(cid, math.inf)
                    for entry in items:
                        uid = entry["user"]
                        score = entry["value"]
                        if (
                            entry.get("type") != "userLevel"
                            or not isinstance(uid, str) or not uid
                            or isinstance(score, bool)
                            or not isinstance(score, (int, float))
                            or not math.isfinite(score)
                            or score < 0 or score > previous
                        ):
                            raise ValueError("invalid or unsorted ranking entry")
                        previous = score
                        scores[cid][uid] = max(score, scores[cid].get(uid, 0))
                    last_scores[cid] = previous

                    if cursor:
                        seen_cursors[cid].add(cursor)
                        follow_up.append((
                            "ranking.getRankingPage", {**params, "cursor": cursor},
                        ))
                except (KeyError, TypeError, AttributeError, ValueError, OverflowError):
                    # Invalid country rankings cannot establish eligibility.
                    scores[cid].clear()
                    failed += 1
            pending = follow_up

        # If a user occurs in more than one country, trust the highest score.
        combined: dict[str, float] = {}
        for country_scores in scores.values():
            for uid, score in country_scores.items():
                combined[uid] = max(score, combined.get(uid, 0))
        confirmed = {uid for uid, score in combined.items() if score >= threshold}
        excluded = (
            {uid for uid, score in combined.items() if score < cutoff}
            if fresh and not failed else set()
        )
        logger.info(
            "Level ranking: %d pages, %d failed partitions, %d qualifying IDs, "
            "%d below XP buffer (fresh=%s)",
            pages, failed, len(confirmed), len(excluded), fresh,
        )
        return confirmed, excluded

    def _fetch_eligible_level15_users(self, country_ids: list[str]) -> list[str]:
        """
        Fetches all active citizens across countries via `user.getUsersByCountry`
        and uses the userLevel XP rankings to avoid rechecking qualifying players.
        Directly checks active users within the XP buffer or missing from rankings.
        Falls back to checking all unconfirmed active users if ranks are stale or incomplete.
        """
        logger.info(
            f"Step 2/5: Fetching active players across {len(country_ids)} countries "
            f"(filtering totalXp >= {config.COMPANY_MIN_USER_XP}, Level 15+)..."
        )

        self._owner_activity.clear()
        all_user_ids: list[str] = []
        seen_users: set[str] = set()
        pending_calls: list[tuple[str, dict[str, Any]]] = [
            ("user.getUsersByCountry", {"countryId": cid, "limit": 100})
            for cid in country_ids
        ]
        pending_cids: list[str] = list(country_ids)
        seen_country_cursors: dict[str, set[str]] = {cid: set() for cid in country_ids}
        country_pages_total = 0
        country_pages_failed = 0

        while pending_calls:
            country_pages_total += len(pending_calls)
            resps = self.client.batch_call(pending_calls, raise_on_error=False)
            next_calls: list[tuple[str, dict[str, Any]]] = []
            next_cids: list[str] = []
            for idx, cid in enumerate(pending_cids):
                resp = resps[idx] if idx < len(resps) else None
                try:
                    d = resp["result"]["data"]
                    items = d["items"]
                    nxt = d.get("nextCursor")
                    if not isinstance(items, list):
                        raise ValueError("invalid active user page")
                    if nxt is not None and not isinstance(nxt, str):
                        raise ValueError("invalid active user cursor")
                    if nxt and (not items or nxt in seen_country_cursors[cid]):
                        raise ValueError("empty or repeated active user cursor")
                    for entry in items:
                        uid = entry.get("_id") if isinstance(entry, dict) else entry
                        if not isinstance(uid, str) or not uid:
                            raise ValueError("invalid active user ID")
                        if uid not in seen_users:
                            seen_users.add(uid)
                            all_user_ids.append(uid)
                except (KeyError, TypeError, AttributeError, ValueError):
                    country_pages_failed += 1
                    continue
                if nxt:
                    seen_country_cursors[cid].add(nxt)
                    next_calls.append(
                        (
                            "user.getUsersByCountry",
                            {"countryId": cid, "limit": 100, "cursor": nxt},
                        )
                    )
                    next_cids.append(cid)
            pending_calls = next_calls
            pending_cids = next_cids

        if country_pages_failed:
            ratio = country_pages_failed / max(1, country_pages_total)
            if ratio > self.STEP2_MAX_FAILURE_RATIO:
                raise RuntimeError(
                    f"Step 2a (user.getUsersByCountry): {country_pages_failed}/{country_pages_total} "
                    f"active user pages failed ({ratio * 100:.2f}% > {self.STEP2_MAX_FAILURE_RATIO * 100:.0f}% limit); "
                    "aborting incomplete companies snapshot."
                )
            logger.warning(
                "Step 2a (user.getUsersByCountry): %d/%d active user pages failed (%.2f%% <= %.0f%% tolerance); continuing.",
                country_pages_failed,
                country_pages_total,
                ratio * 100,
                self.STEP2_MAX_FAILURE_RATIO * 100,
            )
        logger.info(
            f"Collected {len(all_user_ids)} active players from user.getUsersByCountry; checking level rankings..."
        )
        if not all_user_ids:
            raise RuntimeError(
                "user.getUsersByCountry returned 0 users; aborting companies snapshot."
            )

        ranked_eligible, ranked_below_buffer = self._fetch_ranked_xp_users(country_ids)
        ranked_eligible &= seen_users
        ranked_below_buffer &= seen_users
        unresolved = [
            uid for uid in all_user_ids
            if uid not in ranked_eligible and uid not in ranked_below_buffer
        ]
        seen_eligible = set(ranked_eligible)
        logger.info(
            "Level ranking confirmed %d active users; skipping %d below XP buffer; "
            "directly verifying %d remaining users.",
            len(ranked_eligible), len(ranked_below_buffer), len(unresolved),
        )
        failed_user_lites = 0
        chunk_size = 5000
        for start in range(0, len(unresolved), chunk_size):
            sub_uids = unresolved[start : start + chunk_size]
            calls = [("user.getUserLite", {"userId": uid}) for uid in sub_uids]
            resps = self.client.batch_call(calls, raise_on_error=False)
            for idx, uid in enumerate(sub_uids):
                resp = resps[idx] if idx < len(resps) else None
                try:
                    u_data = resp["result"]["data"]
                    xp_val = u_data["leveling"]["totalXp"]
                    if (
                        str(u_data.get("_id") or uid) != uid
                        or isinstance(xp_val, bool)
                        or not isinstance(xp_val, (int, float))
                        or not math.isfinite(xp_val)
                        or xp_val < 0
                    ):
                        raise ValueError("invalid XP response")
                except (KeyError, TypeError, AttributeError, ValueError, OverflowError):
                    failed_user_lites += 1
                    continue
                if xp_val >= config.COMPANY_MIN_USER_XP:
                    seen_eligible.add(uid)
                    self._owner_activity[uid] = self._last_connection(u_data, uid)

            logger.info(
                f"  Checked {min(start + chunk_size, len(unresolved))}/{len(unresolved)} unresolved users "
                f"(Level 15+ eligible: {len(seen_eligible)})..."
            )

        # Allow up to 1% transient/deleted profile errors without aborting the entire hourly run.
        if failed_user_lites:
            ratio = failed_user_lites / max(1, len(unresolved))
            if ratio > self.STEP2_MAX_FAILURE_RATIO:
                raise RuntimeError(
                    f"Step 2b (user.getUserLite): {failed_user_lites}/{len(unresolved)} "
                    f"unresolved profiles failed ({ratio * 100:.2f}% > {self.STEP2_MAX_FAILURE_RATIO * 100:.0f}% limit); "
                    "aborting incomplete companies snapshot."
                )
            logger.warning(
                "Step 2b (user.getUserLite): %d/%d unresolved profiles failed (%.2f%% <= %.0f%% tolerance); continuing.",
                failed_user_lites,
                len(unresolved),
                ratio * 100,
                self.STEP2_MAX_FAILURE_RATIO * 100,
            )
        eligible_users = [uid for uid in all_user_ids if uid in seen_eligible]
        if not eligible_users:
            raise RuntimeError(
                "No Level 15+ players found after user.getUserLite checks; aborting companies snapshot."
            )

        logger.info(
            f"Found {len(eligible_users)} players at Level 15+ (out of {len(all_user_ids)} active users)."
        )
        return eligible_users

    def _fetch_company_pipeline(
        self, eligible_users: list[str], regions_by_id: dict[str, dict[str, Any]]
    ) -> tuple[dict[str, dict[str, Any]], int]:
        """Fetch owner pages, company details and estimates in a single work queue."""
        logger.info(
            "Steps 3-5: Streaming company IDs, details, and estimates for %d eligible players...",
            len(eligible_users),
        )
        scan_started = datetime.now(timezone.utc).timestamp()
        cache = self.owner_cache
        cached_owners: set[str] = set()
        owner_company_ids: dict[str, set[str]] = {}
        failed_owners: set[str] = set()
        fresh_details: dict[str, dict[str, Any]] = {}
        seen_companies: set[str] = set()
        active_companies: dict[str, dict[str, Any]] = {}
        seen_cursors: dict[str, set[str]] = {}
        totals = {
            "user.getUserLite": 0,
            "company.getCompanies": 0,
            "company.getById": 0,
            "employee.getCompanyRosters": 0,
            "employee.getCompanyEstimate": 0,
        }
        failures = dict.fromkeys(totals, 0)
        disabled_skipped = 0
        pending_estimates: list[str] = []
        estimate_candidates = 0
        completed_estimates = 0
        fallback_count = 0

        def apply_estimate(cid: str, data: Any) -> bool:
            """Only accept complete, finite hourly totals; never zero-fill a bad roster."""
            nonlocal completed_estimates
            if not isinstance(data, dict):
                return False
            values = [data.get(key) for key in ("production", "wageCost", "managerCost")]
            if any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in values):
                return False
            try:
                numeric = tuple(float(v) for v in values)
            except (OverflowError, ValueError):
                return False
            if not all(math.isfinite(v) for v in numeric):
                return False
            comp = active_companies[cid]
            comp["emp_pp_hr"], comp["emp_wages_hr"], comp["mgr_wages_hr"] = numeric
            completed_estimates += 1
            return True

        def register_company(cid: str, row: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
            nonlocal disabled_skipped, estimate_candidates
            if row["disabled"]:
                disabled_skipped += 1
                return []
            item_code = row["item_code"]
            if item_code not in config.ITEM_PRETTY_NAMES:
                return []
            region_id = row["region_id"]
            ae_level = row["ae_level"]
            break_room = row["break_room"]
            active_companies[cid] = {
                "id": cid,
                "item_code": item_code,
                "region_id": region_id,
                "ae_level": ae_level,
                "break_room": break_room,
                "ae_pp_hr": float(ae_level),
                "emp_pp_hr": 0.0,
                "emp_wages_hr": 0.0,
                "mgr_wages_hr": 0.0,
            }
            if break_room > 0:
                reg_info = regions_by_id.get(region_id)
                if (
                    not reg_info
                    or reg_info["raw_employee_count"] > 0
                    or reg_info["income"]["employee_tax"] > 0
                    or reg_info["income"]["manager_tax"] > 0
                ):
                    estimate_candidates += 1
                    pending_estimates.append(cid)
                    if len(pending_estimates) == self.ROSTER_COMPANY_LIMIT:
                        ids = pending_estimates.copy()
                        pending_estimates.clear()
                        return [("employee.getCompanyRosters", {"companyIds": ids})]
            return []

        def refresh_owner(uid: str) -> list[tuple[str, dict[str, Any]]]:
            owner_company_ids.setdefault(uid, set())
            return [("company.getCompanies", {"userId": uid, "perPage": 100})]

        def select_owner(uid: str, last_connection: float | None):
            # An invalid/future timestamp must never be interpreted as offline.
            # Use the previous scan start, not a fixed one-hour cutoff, so a
            # delayed or failed run cannot silently miss a player's activity.
            cutoff = min(
                cache[uid]["refreshed_at"],
                scan_started - config.COMPANY_OWNER_ACTIVITY_WINDOW_SECONDS,
            )
            if last_connection is None or not 0 <= last_connection < cutoff:
                return refresh_owner(uid)
            cached_owners.add(uid)
            return []

        def initial_calls():
            for uid in dict.fromkeys(eligible_users):
                if cache is None or not self._valid_cached_owner(cache.get(uid), scan_started):
                    yield from refresh_owner(uid)
                elif uid in self._owner_activity:
                    yield from select_owner(uid, self._owner_activity[uid])
                else:
                    yield ("user.getUserLite", {"userId": uid})

        def on_result(
            call: tuple[str, dict[str, Any]], response: Any,
        ) -> list[tuple[str, dict[str, Any]]]:
            nonlocal disabled_skipped, estimate_candidates, fallback_count
            method, params = call
            totals[method] += 1
            if totals[method] % 5000 == 0:
                logger.info(
                    "Company pipeline: %d owner pages, %d details, %d estimates completed "
                    "(%d active, %d disabled).",
                    totals["company.getCompanies"], totals["company.getById"],
                    completed_estimates, len(active_companies),
                    disabled_skipped,
                )
            if method == "user.getUserLite":
                uid = params["userId"]
                try:
                    data = response["result"]["data"]
                except (KeyError, TypeError):
                    data = None
                last_connection = self._last_connection(data, uid)
                if last_connection is None:
                    failures[method] += 1
                return select_owner(uid, last_connection)

            # Roster responses are lists keyed by companyId, not positional.
            # Retry only missing, duplicate or malformed entries individually.
            if method == "employee.getCompanyRosters":
                requested = params["companyIds"]
                rows_by_id = {}
                duplicates = set()
                try:
                    rows = response["result"]["data"]
                except (KeyError, TypeError):
                    rows = None
                if isinstance(rows, list):
                    expected_ids = set(requested)
                    for row in rows:
                        if not isinstance(row, dict):
                            continue
                        cid = row.get("companyId")
                        if not isinstance(cid, str) or cid not in expected_ids:
                            continue
                        if cid in rows_by_id:
                            duplicates.add(cid)
                        rows_by_id[cid] = row.get("hourly")
                retry = []
                for cid in requested:
                    if cid not in duplicates and apply_estimate(cid, rows_by_id.get(cid)):
                        continue
                    retry.append(("employee.getCompanyEstimate", {"companyId": cid}))
                if retry:
                    failures[method] += 1
                    fallback_count += len(retry)
                return retry

            try:
                data = response["result"]["data"]
                if not isinstance(data, dict):
                    raise ValueError("invalid response data")
            except (KeyError, TypeError, ValueError):
                failures[method] += 1
                if method == "company.getCompanies":
                    failed_owners.add(params["userId"])
                return []

            if method == "company.getCompanies":
                uid = params["userId"]
                items = data.get("items")
                cursor = data.get("nextCursor")
                cursors = seen_cursors.setdefault(uid, set())
                if (
                    not isinstance(items, list)
                    or any(not isinstance(cid, str) or not cid for cid in items)
                    or (cursor is not None and not isinstance(cursor, str))
                    or (cursor and (not items or cursor in cursors))
                ):
                    failures[method] += 1
                    failed_owners.add(uid)
                    return []
                follow_up = []
                owner_company_ids[uid].update(items)
                for cid in items:
                    if cid not in seen_companies:
                        seen_companies.add(cid)
                        follow_up.append(("company.getById", {"companyId": cid}))
                if cursor:
                    cursors.add(cursor)
                    follow_up.append(("company.getCompanies", {
                        "userId": uid, "perPage": 100, "cursor": cursor,
                    }))
                return follow_up

            cid = params["companyId"]
            if method == "company.getById":
                if data.get("_id") != cid:
                    failures[method] += 1
                    return []
                try:
                    upgrades = data.get("activeUpgradeLevels") or {}
                    row = {
                        "disabled": bool(data.get("disabledAt")),
                        "item_code": str(data.get("itemCode") or ""),
                        "region_id": str(data.get("region") or ""),
                        "ae_level": int(upgrades.get("automatedEngine", 0) or 0),
                        "break_room": int(upgrades.get("breakRoom", 0) or 0),
                    }
                    if min(row["ae_level"], row["break_room"]) < 0:
                        raise ValueError("negative company upgrade")
                except (AttributeError, TypeError, ValueError, OverflowError):
                    failures[method] += 1
                    return []
                fresh_details[cid] = row
                return register_company(cid, row)

            if not apply_estimate(cid, data):
                failures[method] += 1
            return []

        self.client.run_pipeline(initial_calls(), on_result, raise_on_error=False)

        # Merge cached companies after refreshed owners' results. A fresh
        # listing wins over duplicate/stale cached IDs, including a company
        # that now belongs to a different owner. Employee totals are never cached.
        cached_details_count = 0
        duplicate_cache_owners: set[str] = set()
        cached_roster_calls = []
        if cache is not None:
            for uid in sorted(cached_owners):
                for cid, row in cache[uid]["companies"].items():
                    if cid in seen_companies:
                        duplicate_cache_owners.add(uid)
                        continue
                    seen_companies.add(cid)
                    cached_details_count += 1
                    cached_roster_calls.extend(register_company(cid, row))
            if cached_roster_calls:
                self.client.run_pipeline(cached_roster_calls, on_result, raise_on_error=False)

        # Once all details have arrived, flush the last (at most 11) IDs
        # through the same scheduler, including any individual fallbacks.
        if pending_estimates:
            tail = pending_estimates.copy()
            pending_estimates.clear()
            self.client.run_pipeline(
                [("employee.getCompanyRosters", {"companyIds": tail})],
                on_result,
                raise_on_error=False,
            )

        # Preserve the existing per-step failure thresholds, including failures
        # on subsequent owner pages (previously these were silently ignored).
        for step, method in (
            (3, "company.getCompanies"),
            (4, "company.getById"),
        ):
            logger.info(
                "Step %d (%s): %d completed operations, %d failures",
                step, method, totals[method], failures[method],
            )
            self._assert_step_completeness(
                f"Step {step} ({method})", failures[method], totals[method]
            )

        failed_estimates = estimate_candidates - completed_estimates
        logger.info(
            "Step 5: %d/%d company estimates completed, %d roster procedures, "
            "%d roster procedures required fallback, %d individual fallbacks, %d failures.",
            completed_estimates, estimate_candidates, totals["employee.getCompanyRosters"],
            failures["employee.getCompanyRosters"], fallback_count, failed_estimates,
        )
        self._assert_step_completeness("Step 5 (company estimates)", failed_estimates, estimate_candidates)

        if cache is not None:
            # Keep only complete owner snapshots. A failed owner page or
            # detail invalidates that owner; next run must retry it. Cache
            # updates happen only after the existing completeness guards.
            next_cache = {
                uid: cache[uid] for uid in cached_owners - duplicate_cache_owners
            }
            for uid, ids in owner_company_ids.items():
                if uid not in failed_owners and ids <= fresh_details.keys():
                    next_cache[uid] = {
                        "refreshed_at": scan_started,
                        "companies": {cid: fresh_details[cid] for cid in sorted(ids)},
                    }
            cache.clear()
            cache.update(next_cache)
            logger.info(
                "Activity cache: %d eligible owners, %d activity checks (%d missing/invalid), "
                "%d owner refreshes, %d cache hits, %d cached company details reused; "
                "%d complete owners retained.",
                len(eligible_users), totals["user.getUserLite"], failures["user.getUserLite"],
                len(owner_company_ids), len(cached_owners), cached_details_count, len(cache),
            )

        logger.info(
            "Collected %d unique company IDs (%d active, %d disabled).",
            len(seen_companies), len(active_companies), disabled_skipped,
        )
        return active_companies, disabled_skipped

    def analyze(self) -> dict[str, Any]:
        # ---------------------------------------------------------------------
        # 1. Fetch Countries & Regions (Taxes & Real Treasury Income)
        # ---------------------------------------------------------------------
        logger.info("Step 1/5: Fetching countries and regions data...")
        meta_responses = self.client.batch_call(
            [
                ("country.getAllCountries", {}),
                ("region.getRegionsObject", {}),
            ],
            raise_on_error=False,
        )

        countries_raw = (
            meta_responses[0].get("result", {}).get("data", [])
            if len(meta_responses) > 0 and isinstance(meta_responses[0], dict)
            else []
        )
        regions_raw = (
            meta_responses[1].get("result", {}).get("data", {})
            if len(meta_responses) > 1 and isinstance(meta_responses[1], dict)
            else {}
        )

        countries_by_id: dict[str, dict[str, Any]] = {}
        if isinstance(countries_raw, list):
            for c in countries_raw:
                if not isinstance(c, dict) or not c.get("_id"):
                    continue
                cid = str(c["_id"])
                c_code = str(c.get("code") or cid[:6]).lower()
                taxes = c.get("taxes") or {}
                c_inc = c.get("income") or {}
                countries_by_id[cid] = {
                    "id": cid,
                    "code": c_code,
                    "name": str(c.get("name") or "Unknown"),
                    "taxes": {
                        "income": round(float(taxes.get("income", 0) or 0), 1),
                        "manager": round(float(taxes.get("manager", 0) or 0), 1),
                    },
                    "raw_income": {
                        "employee_tax": float(c_inc.get("employeeIncomeTax", 0.0) or 0.0),
                        "manager_tax": float(c_inc.get("managerIncomeTax", 0.0) or 0.0),
                        "development": float(c_inc.get("development", 0.0) or 0.0),
                        "total": float(c_inc.get("total", 0.0) or 0.0),
                    },
                }

        regions_by_id: dict[str, dict[str, Any]] = {}
        if isinstance(regions_raw, dict):
            for rid, r in regions_raw.items():
                if not isinstance(r, dict):
                    continue
                r_inc = r.get("income") or {}
                regions_by_id[str(rid)] = {
                    "id": str(rid),
                    "code": str(r.get("code") or ""),
                    "name": str(r.get("name") or "Unknown Region"),
                    "country_id": str(r.get("country") or ""),
                    "country_code": str(r.get("countryCode") or "").lower(),
                    "raw_company_count": int(r.get("companyCount", 0) or 0),
                    "raw_employee_count": int(r.get("employeeCount", 0) or 0),
                    "income": {
                        "employee_tax": float(r_inc.get("employeeIncomeTax", 0.0) or 0.0),
                        "manager_tax": float(r_inc.get("managerIncomeTax", 0.0) or 0.0),
                        "development": float(r_inc.get("development", 0.0) or 0.0),
                        "total": float(r_inc.get("total", 0.0) or 0.0),
                    },
                }

        logger.info(
            f"Loaded {len(countries_by_id)} countries and {len(regions_by_id)} regions."
        )
        if not countries_by_id:
            raise RuntimeError(
                "country.getAllCountries returned 0 countries; aborting companies snapshot."
            )

        # ---------------------------------------------------------------------
        # 2. Fetch Level 15+ Active Players (getUsersByCountry + getUserLite)
        # ---------------------------------------------------------------------
        eligible_users = self._fetch_eligible_level15_users(list(countries_by_id.keys()))

        # ---------------------------------------------------------------------
        # 3-5. Stream company pages, details and estimates through one queue
        # ---------------------------------------------------------------------
        active_companies, disabled_skipped = self._fetch_company_pipeline(
            eligible_users, regions_by_id
        )

        # ---------------------------------------------------------------------
        # 6. Aggregate Metrics by Items, Countries, and Regions
        # ---------------------------------------------------------------------
        return self._build_aggregated_snapshot(
            active_companies=active_companies,
            countries_by_id=countries_by_id,
            regions_by_id=regions_by_id,
            eligible_players_count=len(eligible_users),
            disabled_skipped=disabled_skipped,
        )

    def _build_aggregated_snapshot(
        self,
        active_companies: dict[str, dict[str, Any]],
        countries_by_id: dict[str, dict[str, Any]],
        regions_by_id: dict[str, dict[str, Any]],
        eligible_players_count: int,
        disabled_skipped: int,
    ) -> dict[str, Any]:
        # Initialize per-item accumulators
        item_acc: dict[str, dict[str, Any]] = {
            code: {
                "code": code,
                "companies": 0,
                "ae_pp_hr": 0.0,
                "emp_pp_hr": 0.0,
                "pp_hr": 0.0,
                "emp_wages_hr": 0.0,
                "mgr_wages_hr": 0.0,
                "wages_hr": 0.0,
            }
            for code in config.ITEM_PRETTY_NAMES
        }

        # Initialize per-region accumulators
        region_acc: dict[str, dict[str, Any]] = {}
        for rid, r_info in regions_by_id.items():
            region_acc[rid] = {
                "id": rid,
                "code": r_info["code"],
                "name": r_info["name"],
                "country_id": r_info["country_id"],
                "country_code": r_info["country_code"],
                "companies": 0,
                "ae_pp_hr": 0.0,
                "emp_pp_hr": 0.0,
                "pp_hr": 0.0,
                "emp_wages_hr": 0.0,
                "mgr_wages_hr": 0.0,
                "wages_hr": 0.0,
                "income": r_info["income"],
            }

        global_companies = 0
        global_ae_pp_hr = 0.0
        global_emp_pp_hr = 0.0
        global_pp_hr = 0.0
        global_emp_wages_hr = 0.0
        global_mgr_wages_hr = 0.0
        global_wages_hr = 0.0

        for comp in active_companies.values():
            code = comp["item_code"]
            rid = comp["region_id"]
            ae_pp = comp["ae_pp_hr"]
            emp_pp = comp["emp_pp_hr"]
            tot_pp = ae_pp + emp_pp
            emp_w = comp["emp_wages_hr"]
            mgr_w = comp["mgr_wages_hr"]
            tot_w = emp_w + mgr_w

            global_companies += 1
            global_ae_pp_hr += ae_pp
            global_emp_pp_hr += emp_pp
            global_pp_hr += tot_pp
            global_emp_wages_hr += emp_w
            global_mgr_wages_hr += mgr_w
            global_wages_hr += tot_w

            if code in item_acc:
                ia = item_acc[code]
                ia["companies"] += 1
                ia["ae_pp_hr"] += ae_pp
                ia["emp_pp_hr"] += emp_pp
                ia["pp_hr"] += tot_pp
                ia["emp_wages_hr"] += emp_w
                ia["mgr_wages_hr"] += mgr_w
                ia["wages_hr"] += tot_w

            if rid in region_acc:
                ra = region_acc[rid]
                ra["companies"] += 1
                ra["ae_pp_hr"] += ae_pp
                ra["emp_pp_hr"] += emp_pp
                ra["pp_hr"] += tot_pp
                ra["emp_wages_hr"] += emp_w
                ra["mgr_wages_hr"] += mgr_w
                ra["wages_hr"] += tot_w

        # Finalize By Items dictionary
        by_items: dict[str, dict[str, Any]] = {}
        for code, ia in item_acc.items():
            pp_unit = max(1, int(config.ITEM_PRODUCTION_POINTS.get(code, 1) or 1))
            c_cnt = ia["companies"]
            pp_h = round(ia["pp_hr"], 2)
            units_h = round(pp_h / pp_unit, 2)
            w_h = round(ia["wages_hr"], 4)

            by_items[code] = {
                "code": code,
                "pp_per_unit": pp_unit,
                "companies": c_cnt,
                "companies_share_pct": (
                    round((c_cnt / global_companies) * 100, 2)
                    if global_companies > 0
                    else 0.0
                ),
                "pp_hr": pp_h,
                "pp_24h": round(pp_h * 24, 1),
                "pp_share_pct": (
                    round((pp_h / global_pp_hr) * 100, 2)
                    if global_pp_hr > 0
                    else 0.0
                ),
                "ae_pp_hr": round(ia["ae_pp_hr"], 2),
                "emp_pp_hr": round(ia["emp_pp_hr"], 2),
                "units_hr": units_h,
                "units_24h": round(units_h * 24, 1),
                "wages_hr": w_h,
                "wages_24h": round(w_h * 24, 2),
                "emp_wages_hr": round(ia["emp_wages_hr"], 4),
                "mgr_wages_hr": round(ia["mgr_wages_hr"], 4),
            }

        # Group regions by owning country_id and finalize By Countries
        regions_by_country: dict[str, list[dict[str, Any]]] = {}
        for ra in region_acc.values():
            cid = ra["country_id"]
            if not cid:
                continue
            regions_by_country.setdefault(cid, []).append(ra)

        by_countries: dict[str, dict[str, Any]] = {}
        global_emp_tax = 0.0
        global_mgr_tax = 0.0
        global_dev_inc = 0.0
        global_tot_inc = 0.0

        all_country_ids = set(countries_by_id.keys()) | set(regions_by_country.keys())
        for cid in all_country_ids:
            c_meta = countries_by_id.get(
                cid,
                {
                    "id": cid,
                    "code": cid[:6].lower(),
                    "name": "Unknown Country",
                    "taxes": {"income": 0.0, "manager": 0.0},
                    "raw_income": {
                        "employee_tax": 0.0,
                        "manager_tax": 0.0,
                        "development": 0.0,
                        "total": 0.0,
                    },
                },
            )
            c_regs = regions_by_country.get(cid, [])
            c_comp = sum(r["companies"] for r in c_regs)
            c_pp_hr = sum(r["pp_hr"] for r in c_regs)
            c_ae_pp_hr = sum(r["ae_pp_hr"] for r in c_regs)
            c_emp_pp_hr = sum(r["emp_pp_hr"] for r in c_regs)
            c_wages_hr = sum(r["wages_hr"] for r in c_regs)
            c_emp_wages_hr = sum(r["emp_wages_hr"] for r in c_regs)
            c_mgr_wages_hr = sum(r["mgr_wages_hr"] for r in c_regs)

            if c_regs:
                c_emp_tax = sum(r["income"]["employee_tax"] for r in c_regs)
                c_mgr_tax = sum(r["income"]["manager_tax"] for r in c_regs)
                c_dev_inc = sum(r["income"]["development"] for r in c_regs)
                c_tot_inc = sum(r["income"]["total"] for r in c_regs)
            else:
                raw_inc = c_meta["raw_income"]
                c_emp_tax = raw_inc["employee_tax"]
                c_mgr_tax = raw_inc["manager_tax"]
                c_dev_inc = raw_inc["development"]
                c_tot_inc = raw_inc["total"]

            # Skip countries that have 0 regions and 0 companies and 0 income
            if not c_regs and c_comp == 0 and c_tot_inc <= 0:
                continue

            global_emp_tax += c_emp_tax
            global_mgr_tax += c_mgr_tax
            global_dev_inc += c_dev_inc
            global_tot_inc += c_tot_inc

            formatted_regions: list[dict[str, Any]] = []
            for r in sorted(
                c_regs,
                key=lambda x: (x["pp_hr"], x["companies"], x["income"]["total"]),
                reverse=True,
            ):
                r_comp = r["companies"]
                r_pp = round(r["pp_hr"], 2)
                r_w = round(r["wages_hr"], 4)
                r_inc = r["income"]
                formatted_regions.append(
                    {
                        "id": r["id"],
                        "code": r["code"],
                        "name": r["name"],
                        "companies": r_comp,
                        "companies_country_share_pct": (
                            round((r_comp / c_comp) * 100, 1) if c_comp > 0 else 0.0
                        ),
                        "pp_hr": r_pp,
                        "pp_24h": round(r_pp * 24, 1),
                        "pp_country_share_pct": (
                            round((r_pp / c_pp_hr) * 100, 1) if c_pp_hr > 0 else 0.0
                        ),
                        "wages_hr": r_w,
                        "wages_24h": round(r_w * 24, 2),
                        "emp_wages_hr": round(r["emp_wages_hr"], 4),
                        "mgr_wages_hr": round(r["mgr_wages_hr"], 4),
                        "income": {
                            "employee_tax": round(r_inc["employee_tax"], 4),
                            "manager_tax": round(r_inc["manager_tax"], 4),
                            "development": round(r_inc["development"], 4),
                            "total": round(r_inc["total"], 4),
                        },
                    }
                )

            c_key = c_meta["code"] or cid
            # Ensure unique key if two countries ever share a short code
            if c_key in by_countries:
                c_key = f"{c_key}_{cid[:4]}"

            c_pp_rounded = round(c_pp_hr, 2)
            c_w_rounded = round(c_wages_hr, 4)

            by_countries[c_key] = {
                "id": cid,
                "code": c_key,
                "name": c_meta["name"],
                "region_count": len(formatted_regions),
                "taxes": c_meta["taxes"],
                "companies": c_comp,
                "companies_share_pct": (
                    round((c_comp / global_companies) * 100, 2)
                    if global_companies > 0
                    else 0.0
                ),
                "pp_hr": c_pp_rounded,
                "pp_24h": round(c_pp_rounded * 24, 1),
                "pp_share_pct": (
                    round((c_pp_hr / global_pp_hr) * 100, 2)
                    if global_pp_hr > 0
                    else 0.0
                ),
                "ae_pp_hr": round(c_ae_pp_hr, 2),
                "emp_pp_hr": round(c_emp_pp_hr, 2),
                "wages_hr": c_w_rounded,
                "wages_24h": round(c_w_rounded * 24, 2),
                "emp_wages_hr": round(c_emp_wages_hr, 4),
                "mgr_wages_hr": round(c_mgr_wages_hr, 4),
                "income": {
                    "employee_tax": round(c_emp_tax, 4),
                    "manager_tax": round(c_mgr_tax, 4),
                    "development": round(c_dev_inc, 4),
                    "total": round(c_tot_inc, 4),
                },
                "regions": formatted_regions,
            }

        summary = {
            "eligible_players": eligible_players_count,
            "disabled_skipped": disabled_skipped,
            "total_companies": global_companies,
            "total_pp_hr": round(global_pp_hr, 2),
            "total_pp_24h": round(global_pp_hr * 24, 1),
            "total_ae_pp_hr": round(global_ae_pp_hr, 2),
            "total_emp_pp_hr": round(global_emp_pp_hr, 2),
            "total_wages_hr": round(global_wages_hr, 4),
            "total_wages_24h": round(global_wages_hr * 24, 2),
            "total_emp_wages_hr": round(global_emp_wages_hr, 4),
            "total_mgr_wages_hr": round(global_mgr_wages_hr, 4),
            "global_tax_income": {
                "employee_tax": round(global_emp_tax, 4),
                "manager_tax": round(global_mgr_tax, 4),
                "development": round(global_dev_inc, 4),
                "total": round(global_tot_inc, 4),
            },
        }

        now_ts = int(datetime.now(timezone.utc).timestamp())
        return {
            "timestamp": now_ts,
            "summary": summary,
            "by_items": by_items,
            "by_countries": by_countries,
        }
