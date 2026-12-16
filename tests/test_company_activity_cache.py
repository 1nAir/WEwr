import copy
import tempfile
import unittest
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from src import config
from src.analyzers.companies import CompanyAnalyzer
from src.api_client import TRPCClient
from src.storage import Storage


def result(data):
    return {"result": {"data": data}}


class CompanyActivityCacheTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc).timestamp()
        self.client = TRPCClient(["test"], max_workers=2)
        self.addCleanup(self.client.session.close)
        self.cache = {}
        self.company_ids = {"offline": ["c1", "disabled"], "online": ["c2"], "empty": []}
        self.activity = {uid: self.now - 7200 for uid in self.company_ids}
        self.details = {
            "c1": self.detail("c1"),
            "disabled": self.detail("disabled", disabled=True),
            "c2": self.detail("c2"),
        }
        self.wage = 1
        self.failed_pages = set()
        self.calls = Counter()
        self.estimated = Counter()
        self.client._execute_batch_chunk = self.execute

    @staticmethod
    def detail(cid, disabled=False, room=1, engine=2):
        return {"_id": cid, "itemCode": "iron", "region": "r",
                "activeUpgradeLevels": {"breakRoom": room, "automatedEngine": engine},
                "disabledAt": "2026-01-01" if disabled else None}

    def execute(self, chunk, *_):
        replies = []
        for method, p in chunk:
            self.calls[(method, p.get("userId", p.get("companyId")))] += 1
            if method == "user.getUserLite":
                uid = p["userId"]
                stamp = self.activity.get(uid)
                if stamp is None:
                    replies.append({})
                else:
                    replies.append(result({"_id": uid, "dates": {
                        "lastConnectionAt": datetime.fromtimestamp(stamp, timezone.utc).isoformat(),
                    }}))
            elif method == "company.getCompanies":
                uid = p["userId"]
                replies.append({} if uid in self.failed_pages
                               else result({"items": self.company_ids[uid]}))
            elif method == "company.getById":
                data = self.details.get(p["companyId"])
                replies.append(result(data) if data is not None else {})
            elif method == "employee.getCompanyRosters":
                self.estimated.update(p["companyIds"])
                replies.append(result([{"companyId": cid, "hourly": {
                    "production": 5, "wageCost": self.wage, "managerCost": 1,
                }} for cid in p["companyIds"]]))
            else:
                self.fail(f"Unexpected procedure {method}")
        return replies

    def run_scan(self, users=None, profiles=None):
        self.calls.clear()
        self.estimated.clear()
        analyzer = CompanyAnalyzer(self.client, owner_cache=self.cache)
        if profiles:
            analyzer._owner_activity.update(profiles)
        return analyzer._fetch_company_pipeline(
            list(self.company_ids) if users is None else users, {},
        )

    def test_warm_scan_preserves_coverage_and_fetches_live_employee_totals(self):
        cold, disabled = self.run_scan()
        self.assertEqual(set(cold), {"c1", "c2"})
        self.assertEqual(disabled, 1)
        self.assertEqual(set(self.cache), set(self.company_ids))
        self.assertEqual(self.cache["empty"]["companies"], {})
        self.assertFalse(any(m == "user.getUserLite" for m, _ in self.calls))

        self.wage = 3
        self.activity["online"] = self.now - 30
        self.details["c2"] = self.detail("c2", engine=7)
        warm, disabled = self.run_scan()
        self.assertEqual(set(warm), set(cold))
        self.assertEqual(disabled, 1)
        self.assertEqual(warm["c1"]["emp_wages_hr"], 3)
        self.assertEqual(warm["c2"]["ae_pp_hr"], 7)
        self.assertEqual(self.estimated, Counter({"c1": 1, "c2": 1}))
        self.assertEqual(self.calls[("company.getCompanies", "offline")], 0)
        self.assertEqual(self.calls[("company.getById", "c1")], 0)
        self.assertEqual(self.calls[("company.getCompanies", "online")], 1)
        self.assertEqual(self.calls[("company.getById", "c2")], 1)
        self.assertEqual(self.calls[("company.getCompanies", "empty")], 0)
        self.assertNotIn("emp_wages_hr", self.cache["offline"]["companies"]["c1"])

    def test_expired_new_and_invalid_activity_owners_refresh(self):
        self.run_scan()
        self.cache["offline"]["refreshed_at"] -= 86401
        self.activity["online"] = None
        self.company_ids["new"] = ["c3"]
        self.details["c3"] = self.detail("c3")
        companies, _ = self.run_scan()
        self.assertEqual(set(companies), {"c1", "c2", "c3"})
        for uid in ("offline", "online", "new"):
            self.assertEqual(self.calls[("company.getCompanies", uid)], 1)
        self.assertEqual(self.calls[("user.getUserLite", "offline")], 0)
        self.assertEqual(self.calls[("user.getUserLite", "new")], 0)
        self.assertEqual(self.calls[("user.getUserLite", "online")], 1)

    def test_failed_previous_run_cannot_hide_older_activity(self):
        self.run_scan()
        self.cache["offline"]["refreshed_at"] = self.now - 4 * 3600
        self.activity["offline"] = self.now - 2 * 3600
        self.run_scan()
        self.assertEqual(self.calls[("company.getCompanies", "offline")], 1)

    def test_reuses_xp_profile_and_prunes_no_longer_eligible_owners(self):
        self.run_scan()
        active, disabled = self.run_scan(["offline"], profiles={"offline": self.now - 7200})
        self.assertEqual(set(active), {"c1"})
        self.assertEqual(disabled, 1)
        self.assertEqual(set(self.cache), {"offline"})
        self.assertEqual(self.calls[("user.getUserLite", "offline")], 0)
        self.assertEqual(self.calls[("company.getCompanies", "offline")], 0)

    def test_refreshed_list_replaces_deleted_companies(self):
        self.run_scan()
        self.activity["online"] = self.now - 10
        self.company_ids["online"] = []
        companies, _ = self.run_scan()
        self.assertNotIn("c2", companies)
        self.assertEqual(self.cache["online"]["companies"], {})

    def test_failed_owner_page_or_detail_not_saved_as_complete(self):
        self.run_scan()
        self.activity["online"] = self.now - 10
        self.failed_pages.add("online")
        self.run_scan()
        self.assertNotIn("online", self.cache)
        self.failed_pages.clear()
        self.details.pop("c2")
        self.run_scan()
        self.assertNotIn("online", self.cache)
        self.details["c2"] = self.detail("c2")
        self.run_scan()
        self.assertIn("online", self.cache)

    def test_fresh_owner_details_override_duplicate_cached_id(self):
        self.run_scan()
        self.activity["online"] = self.now - 10
        self.company_ids["online"] = ["c1", "c2"]
        self.details["c1"] = self.detail("c1", engine=12)
        companies, _ = self.run_scan()
        self.assertEqual(companies["c1"]["ae_pp_hr"], 12)
        self.assertEqual(self.estimated["c1"], 1)
        self.assertNotIn("offline", self.cache)

    def test_corrupt_cache_and_future_activity_trigger_refresh(self):
        self.run_scan()
        self.cache["offline"]["companies"]["c1"]["ae_level"] = "bad"
        self.activity["online"] = self.now + 3600
        self.run_scan()
        self.assertEqual(self.calls[("company.getCompanies", "offline")], 1)
        self.assertEqual(self.calls[("company.getCompanies", "online")], 1)

    def test_cache_round_trip_and_corrupt_file_recovery(self):
        self.run_scan()
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "cache.json.gz")
            with patch.object(config, "COMPANY_OWNER_CACHE_FILE", path):
                Storage.save_company_owner_cache(self.cache)
                self.assertEqual(Storage.load_company_owner_cache(), self.cache)
                with open(path, "wb") as f:
                    f.write(b"invalid gzip")
                self.assertEqual(Storage.load_company_owner_cache(), {})

    def test_no_partial_cache_update_on_pipeline_failure(self):
        self.run_scan()
        before = copy.deepcopy(self.cache)
        self.client._execute_batch_chunk = lambda *_: []
        with self.assertRaisesRegex(RuntimeError, "Incomplete pipeline batch"):
            self.run_scan()
        self.assertEqual(self.cache, before)


if __name__ == "__main__":
    unittest.main()
