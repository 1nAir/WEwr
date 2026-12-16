"""Synthetic load benchmark, no live API requests or credentials required.

Run from project root: python -m scripts.benchmark_company_activity_cache
"""
from collections import Counter
from datetime import datetime, timezone
from time import perf_counter
from threading import Lock

from src.analyzers.companies import CompanyAnalyzer
from src.api_client import TRPCClient


def run_benchmark():
    owners = [f"u{i}" for i in range(10_000)]
    # 8,000 * 13 + 2,000 * 12 = 128,000 companies.
    companies = {
        uid: [f"{uid}-c{j}" for j in range(13 if i < 8000 else 12)]
        for i, uid in enumerate(owners)
    }
    cache = {}
    calls = Counter()
    requests = 0
    active_count = 0
    lock = Lock()
    now = datetime.now(timezone.utc).timestamp()
    online_at = datetime.fromtimestamp(now - 60, timezone.utc).isoformat()
    offline_at = datetime.fromtimestamp(now - 7200, timezone.utc).isoformat()
    client = TRPCClient(["mock"], max_workers=8)

    def execute(chunk, *_):
        nonlocal requests
        with lock:
            requests += 1
            calls.update(method for method, _ in chunk)
        replies = []
        for method, p in chunk:
            if method == "user.getUserLite":
                uid = p["userId"]
                # Pseudorandom, repeatable distribution across owners.
                online = (int(uid[1:]) * 7919) % len(owners) < active_count
                data = {"_id": uid, "dates": {
                    "lastConnectionAt": online_at if online else offline_at,
                }}
            elif method == "company.getCompanies":
                data = {"items": companies[p["userId"]]}
            elif method == "company.getById":
                cid = p["companyId"]
                data = {"_id": cid, "itemCode": "iron", "region": "region",
                        "activeUpgradeLevels": {
                            "automatedEngine": 1,
                            "breakRoom": int(int(cid.split("-c")[1]) % 4 != 0),
                        }}
            elif method == "employee.getCompanyRosters":
                data = [{"companyId": cid, "hourly": {
                    "production": 5, "wageCost": 2, "managerCost": 1,
                }} for cid in p["companyIds"]]
            else:
                raise AssertionError(method)
            replies.append({"result": {"data": data}})
        return replies

    client._execute_batch_chunk = execute
    baseline = None
    try:
        for label, count in [("cold", 0), ("10%", 1000), ("25%", 2500), ("50%", 5000), ("100%", 10000)]:
            active_count = count
            requests = 0
            calls.clear()
            started = perf_counter()
            active, disabled = CompanyAnalyzer(client, owner_cache=cache)._fetch_company_pipeline(owners, {})
            assert len(active) == 128000 and disabled == 0
            if baseline is None:
                baseline = active
                baseline_requests = requests
            else:
                assert active == baseline, "Cached scan differs from full scan"
            assert len(cache) == len(owners)
            print(
                f"{label:>4} | HTTP={requests:4} | profiles={calls['user.getUserLite']:5}"
                f" | pages={calls['company.getCompanies']:5} | details={calls['company.getById']:6}"
                f" | rosters={calls['employee.getCompanyRosters']:5}"
                f" | savings={100*(1-requests/baseline_requests):6.1f}%"
                f" | local={perf_counter()-started:.2f}s", flush=True,
            )
    finally:
        client.session.close()


if __name__ == "__main__":
    run_benchmark()
