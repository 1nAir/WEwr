import threading
import unittest
from collections import Counter
from unittest.mock import Mock

from src.api_client import TRPCClient
from src.analyzers.companies import CompanyAnalyzer


def result(data):
    return {"result": {"data": data}}


class CompanyPipelineTests(unittest.TestCase):
    def setUp(self):
        self.client = TRPCClient(["test"], max_workers=2)
        self.addCleanup(self.client.session.close)

    def test_followups_do_not_wait_for_unrelated_slow_batch(self):
        slow_started = threading.Event()
        estimate_reached = threading.Event()
        coordinator = threading.get_ident()
        observed = []

        def execute(chunk, retries, raise_on_error, use_post):
            self.assertTrue(use_post)
            method, params = chunk[0]
            if method == "owner" and params["id"] == "slow":
                slow_started.set()
                self.assertTrue(estimate_reached.wait(3),
                                "independent slow batch blocked the next stages")
            elif method == "owner":
                self.assertTrue(slow_started.wait(3))
            elif method == "estimate":
                estimate_reached.set()
            return [result(params) for _, params in chunk]

        def on_result(call, response):
            self.assertEqual(threading.get_ident(), coordinator)
            method, params = call
            observed.append(call)
            if params["id"].startswith("fast"):
                if method == "owner":
                    return [("detail", params)]
                if method == "detail":
                    return [("estimate", params)]
            return []

        self.client._execute_batch_chunk = execute
        # Full batches of downstream work must proceed while the first
        # unrelated HTTP request is still waiting.
        initial = [("owner", {"id": "slow"})] + [
            ("owner", {"id": str(i)}) for i in range(49)
        ] + [("owner", {"id": f"fast{i}"}) for i in range(50)]
        self.client.run_pipeline(initial, on_result)
        self.assertEqual(len(observed), 200)
        self.assertLess(
            observed.index(("detail", {"id": "fast0"})),
            observed.index(("owner", {"id": "slow"})),
        )

    def test_partial_batch_is_filled_by_independent_followups(self):
        sizes = []

        def execute(chunk, *_):
            sizes.append(len(chunk))
            return [result(p) for _, p in chunk]

        self.client._execute_batch_chunk = execute
        self.client.run_pipeline(
            [("owner", {"i": i}) for i in range(51)],
            lambda c, r: [("detail", c[1])] if c[0] == "owner" and c[1]["i"] < 49 else [],
        )
        self.assertEqual(sizes, [50, 50])

    def test_pipeline_preserves_batch_limit_and_no_dropped_calls(self):
        calls = [("owner", {"i": i}) for i in range(201)]
        executed = []
        active = 0
        peak = 0
        lock = threading.Lock()
        barrier = threading.Barrier(2)

        def execute(chunk, retries, raise_on_error, use_post):
            nonlocal active, peak
            self.assertTrue(use_post)
            self.assertLessEqual(len(chunk), 50)
            with lock:
                active += 1
                peak = max(peak, active)
                executed.extend(chunk)
            if chunk[0] in (calls[0], calls[50]):
                barrier.wait(3)
            with lock:
                active -= 1
            return [result(p) for _, p in chunk]

        self.client._execute_batch_chunk = execute
        self.client.run_pipeline(
            calls, lambda c, r: [("detail", c[1])] if c[0] == "owner" else [],
            batch_size=200,
        )
        self.assertEqual(peak, 2)
        self.assertCountEqual(
            [(m, p["i"]) for m, p in executed],
            [(m, i) for m in ("owner", "detail") for i in range(201)],
        )

    def test_company_pagination_filters_dedup_and_estimates(self):
        def details(cid, room=1, disabled=False, region="busy"):
            return result({
                "_id": cid, "itemCode": "iron", "region": region,
                "disabledAt": "date" if disabled else None,
                "activeUpgradeLevels": {"automatedEngine": 3, "breakRoom": room},
            })

        answers = {
            ("company.getCompanies", "a", None): result({
                "items": ["c1", "disabled", "no-room"], "nextCursor": "next",
            }),
            ("company.getCompanies", "a", "next"): result({
                "items": ["c1", "empty-region"],
            }),
            ("company.getCompanies", "b", None): result({"items": ["c1", "c2"]}),
            ("company.getById", "c1", None): details("c1"),
            ("company.getById", "c2", None): details("c2"),
            ("company.getById", "disabled", None): details("disabled", disabled=True),
            ("company.getById", "no-room", None): details("no-room", room=0),
            ("company.getById", "empty-region", None): details("empty-region", region="empty"),
            ("employee.getCompanyEstimate", "c1", None): result({
                "production": 5, "wageCost": 6, "managerCost": 7,
            }),
            ("employee.getCompanyEstimate", "c2", None): result({
                "production": 8, "wageCost": 9, "managerCost": 10,
            }),
        }
        calls = Counter()

        def fake_post(url, *, json, headers, timeout):
            methods = url.split("/")[-1].split("?")[0].split(",")
            payload = []
            for i, m in enumerate(methods):
                p = json[str(i)]
                key = (m, p.get("userId", p.get("companyId")), p.get("cursor"))
                calls[key] += 1
                payload.append(answers[key])
            response = Mock(status_code=200, text="ok", headers={})
            response.json.return_value = payload
            return response

        self.client.session.post = Mock(side_effect=fake_post)
        self.client.session.get = Mock(side_effect=AssertionError("unexpected GET"))
        active, disabled = CompanyAnalyzer(self.client)._fetch_company_pipeline(
            ["a", "b"], {"empty": {
                "raw_employee_count": 0, "income": {"employee_tax": 0, "manager_tax": 0},
            }},
        )
        self.assertEqual(disabled, 1)
        self.assertEqual(set(active), {"c1", "c2", "no-room", "empty-region"})
        self.assertEqual(active["c1"]["emp_pp_hr"], 5)
        self.assertEqual(active["c2"]["mgr_wages_hr"], 10)
        self.assertEqual(active["empty-region"]["emp_pp_hr"], 0)
        self.assertEqual(active["no-room"]["emp_pp_hr"], 0)
        self.assertEqual(active["c1"]["ae_pp_hr"], 3)
        self.assertEqual(calls, Counter({k: 1 for k in answers}))

    def test_failed_followup_pages_count_toward_completeness(self):
        def execute(chunk, *_):
            return [
                result({"items": ["c" + p["userId"]], "nextCursor": "next"})
                if "cursor" not in p and m == "company.getCompanies"
                else {}
                for m, p in chunk
            ]
        # A failed second page must be counted; details also fail but the
        # owner-stage completeness guard should trigger first.
        self.client._execute_batch_chunk = execute
        with self.assertRaisesRegex(RuntimeError, r"Step 3 .*100/200 failed"):
            CompanyAnalyzer(self.client)._fetch_company_pipeline(
                [str(i) for i in range(100)], {},
            )

    def test_bad_batch_shape_aborts_instead_of_silently_dropping_calls(self):
        self.client._execute_batch_chunk = Mock(return_value=[])
        with self.assertRaisesRegex(RuntimeError, "Incomplete pipeline batch"):
            self.client.run_pipeline([("owner", {})], lambda c, r: [])


if __name__ == "__main__":
    unittest.main()
