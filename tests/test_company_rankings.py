import unittest
from collections import Counter
from datetime import datetime, timedelta, timezone

from src.analyzers.companies import CompanyAnalyzer


def page(items, cursor=None, updated_at=None):
    data = {"items": items, "ranking": {
        "updatedAt": updated_at or (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),
    }}
    if cursor is not None:
        data["nextCursor"] = cursor
    return {"result": {"data": data}}


def rank(uid, xp):
    return {"_id": "ranking-" + uid, "user": uid, "type": "userLevel", "value": xp}


def profile(uid, xp):
    return {"result": {"data": {"_id": uid, "leveling": {"totalXp": xp}}}}


class Client:
    def __init__(self, answers):
        self.answers = answers
        self.calls = []
        self.batches = []

    def batch_call(self, calls, **kwargs):
        self.batches.append((list(calls), kwargs))
        self.calls.extend(calls)
        return [
            self.answers.get((method, p.get("countryId", p.get("userId")), p.get("cursor")), {})
            for method, p in calls
        ]


class CompanyRankingTests(unittest.TestCase):
    def test_parallel_cursor_chains_and_inclusive_threshold(self):
        client = Client({
            ("ranking.getRankingPage", "a", None): page([rank("top", 8000), rank("tie1", 6300)], "a2"),
            ("ranking.getRankingPage", "b", None): page([rank("b1", 9000), rank("low", 6299)], "b2"),
            ("ranking.getRankingPage", "a", "a2"): page([rank("tie2", 6300), rank("near", 3950)]),
            ("ranking.getRankingPage", "b", "b2"): page([rank("below", 3949)]),
        })
        result = CompanyAnalyzer(client)._fetch_ranked_xp_users(["a", "b"])
        self.assertEqual(result, ({"top", "tie1", "tie2", "b1"}, {"below"}))
        self.assertEqual(len(client.batches), 2)
        self.assertEqual(len(client.batches[0][0]), 2)
        self.assertEqual(client.batches[0][1]["batch_size"], 50)
        self.assertTrue(client.batches[0][1]["use_post"])
        self.assertTrue(all(p["limit"] == 50 for _, p in client.calls))

    def test_only_active_users_and_current_xp_for_unconfirmed(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "qualified"}, {"_id": "newly-qualified"}], "next"),
            ("user.getUsersByCountry", "a", "next"): page([{"_id": "unranked"}, {"_id": "qualified"}]),
            ("user.getUsersByCountry", "b", None): page([{"_id": "low"}]),
            ("ranking.getRankingPage", "a", None): page([
                rank("inactive", 9000), rank("qualified", 8000), rank("newly-qualified", 6200),
            ]),
            ("ranking.getRankingPage", "b", None): page([rank("low", 1000)]),
            ("user.getUserLite", "newly-qualified", None): profile("newly-qualified", 6300),
            ("user.getUserLite", "unranked", None): profile("unranked", 7000),
            ("user.getUserLite", "low", None): profile("low", 1000),
        })
        eligible = CompanyAnalyzer(client)._fetch_eligible_level15_users(["a", "b"])
        self.assertEqual(eligible, ["qualified", "newly-qualified", "unranked"])
        lookups = [p["userId"] for method, p in client.calls if method == "user.getUserLite"]
        self.assertCountEqual(lookups, ["newly-qualified", "unranked"])

    def test_failed_country_ranking_falls_back_to_profiles(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "a1"}]),
            ("user.getUsersByCountry", "b", None): page([{"_id": "b1"}]),
            ("ranking.getRankingPage", "a", None): page([rank("a1", 9000)], "bad"),
            ("ranking.getRankingPage", "b", None): page([rank("b1", 7000)]),
            ("user.getUserLite", "a1", None): profile("a1", 8000),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_eligible_level15_users(["a", "b"]), ["a1", "b1"])
        self.assertEqual([p["userId"] for m, p in client.calls if m == "user.getUserLite"], ["a1"])

    def test_stale_or_missing_ranking_metadata_rechecks_low_scores(self):
        stale = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
        for ranking_page in [page([rank("u", 1000)], updated_at=stale),
                             {"result": {"data": {"items": [rank("u", 1000)]}}}]:
            with self.subTest(ranking_page=ranking_page):
                client = Client({
                    ("user.getUsersByCountry", "a", None): page([{"_id": "u"}]),
                    ("ranking.getRankingPage", "a", None): ranking_page,
                    ("user.getUserLite", "u", None): profile("u", 6300),
                })
                self.assertEqual(CompanyAnalyzer(client)._fetch_eligible_level15_users(["a"]), ["u"])

    def test_low_score_in_one_country_does_not_override_higher_score(self):
        client = Client({
            ("ranking.getRankingPage", "a", None): page([rank("moved", 1000)]),
            ("ranking.getRankingPage", "b", None): page([rank("moved", 3950)]),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_ranked_xp_users(["a", "b"]), (set(), set()))

    def test_ranking_failure_disables_low_score_exclusion(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "u"}]),
            ("user.getUsersByCountry", "b", None): page([{"_id": "v"}]),
            ("ranking.getRankingPage", "a", None): page([rank("u", 1000)]),
            ("user.getUserLite", "u", None): profile("u", 6300),
            ("user.getUserLite", "v", None): profile("v", 7000),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_eligible_level15_users(["a", "b"]), ["u", "v"])

    def test_repeated_cursor_falls_back(self):
        client = Client({
            ("ranking.getRankingPage", "a", None): page([rank("u", 8000)], "repeat"),
            ("ranking.getRankingPage", "a", "repeat"): page([rank("v", 7000)], "repeat"),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_ranked_xp_users(["a"]), (set(), set()))
        self.assertEqual(len(client.batches), 2)

    def test_unsorted_response_falls_back(self):
        client = Client({
            ("ranking.getRankingPage", "a", None): page([rank("low", 6000), rank("high", 9000)]),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_ranked_xp_users(["a"]), (set(), set()))

    def test_malformed_score_falls_back(self):
        for bad in [None, True, "8000", float("nan"), -2]:
            with self.subTest(score=bad):
                client = Client({("ranking.getRankingPage", "a", None): page([rank("u", bad)])})
                self.assertEqual(CompanyAnalyzer(client)._fetch_ranked_xp_users(["a"]), (set(), set()))

    def test_failed_unresolved_profile_aborts_snapshot(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "u"}, {"_id": "v"}]),
            ("ranking.getRankingPage", "a", None): page([rank("u", 8000)]),
        })
        with self.assertRaisesRegex(RuntimeError, "unresolved profiles failed"):
            CompanyAnalyzer(client)._fetch_eligible_level15_users(["a"])

    def test_incomplete_active_discovery_aborts_snapshot(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "u"}]),
        })
        with self.assertRaisesRegex(RuntimeError, "active user pages failed"):
            CompanyAnalyzer(client)._fetch_eligible_level15_users(["a", "b"])

    def test_all_rankings_unavailable_uses_original_live_xp_check(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "u"}, {"_id": "v"}]),
            ("user.getUserLite", "u", None): profile("u", 6300),
            ("user.getUserLite", "v", None): profile("v", 6299),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_eligible_level15_users(["a"]), ["u"])
        self.assertCountEqual(
            [p["userId"] for m, p in client.calls if m == "user.getUserLite"],
            ["u", "v"],
        )

    def test_all_ranked_users_need_no_profile_calls(self):
        client = Client({
            ("user.getUsersByCountry", "a", None): page([{"_id": "u"}]),
            ("ranking.getRankingPage", "a", None): page([rank("u", 6300)]),
        })
        self.assertEqual(CompanyAnalyzer(client)._fetch_eligible_level15_users(["a"]), ["u"])
        self.assertNotIn("user.getUserLite", Counter(m for m, _ in client.calls))

    def test_profile_failures_within_1pct_tolerance_warn_and_continue(self):
        users = [f"u{i}" for i in range(200)]
        answers = {
            ("user.getUsersByCountry", "a", None): page([{"_id": uid} for uid in users]),
            ("ranking.getRankingPage", "a", None): page([]),
        }
        # 199 valid profiles + 1 missing (0.5% <= 1% tolerance)
        for uid in users[:-1]:
            answers[("user.getUserLite", uid, None)] = profile(uid, 6500)
        client = Client(answers)
        with self.assertLogs("src.analyzers.companies", level="WARNING"):
            eligible = CompanyAnalyzer(client)._fetch_eligible_level15_users(["a"])
        self.assertEqual(len(eligible), 199)

    def test_profile_failures_above_1pct_tolerance_abort(self):
        users = [f"u{i}" for i in range(200)]
        answers = {
            ("user.getUsersByCountry", "a", None): page([{"_id": uid} for uid in users]),
            ("ranking.getRankingPage", "a", None): page([]),
        }
        # 197 valid profiles + 3 missing (1.5% > 1% tolerance)
        for uid in users[:-3]:
            answers[("user.getUserLite", uid, None)] = profile(uid, 6500)
        client = Client(answers)
        with self.assertRaisesRegex(RuntimeError, "unresolved profiles failed"):
            CompanyAnalyzer(client)._fetch_eligible_level15_users(["a"])


if __name__ == "__main__":
    unittest.main()
