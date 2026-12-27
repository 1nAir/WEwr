import unittest
from unittest.mock import Mock, patch

from src.analyzers.orderbook import OrderBookAnalyzer
from src.storage import Storage

# Orders of iron: price and quantity. Far ones start at twice the best ask and end below half of the best bid
SELLS = {"a": [(0.105, 40), (0.5, 1000)], "b": [(0.106, 30)], "c": [(0.11, 20)], "d": [(0.112, 10)], "edge": [(0.21, 60)], "far": [(0.3, 5000)]}
BUYS = {"a": [(0.1, 100)], "b": [(0.09, 100)], "edge": [(0.05, 100)], "d": [(0.08, 75)], "far": [(0.049, 10000)]}


def collect(sells, buys):
    owners = sorted({*sells, *buys})
    orders = lambda side, name, book: [
        {"_id": f"{side}{name}{i}", "itemCode": "iron", "price": p, "quantity": q} for i, (p, q) in enumerate(book.get(name, []))]
    client = Mock(BATCH_SIZE=50)
    client.batch_call.return_value = [
        {"result": {"data": {"sellOrders": orders("s", name, sells), "buyOrders": orders("b", name, buys)}}} for name in owners]
    units = {name: {"id": name, "name": name, "type": "mu"} for name in owners}
    with patch.object(OrderBookAnalyzer, "_discover_owners", return_value=({}, {}, units, set(), set())), \
            patch("src.analyzers.orderbook.EntityResolver"), \
            patch.object(Storage, "load_known_players", return_value={}), patch.object(Storage, "save_known_players"):
        return OrderBookAnalyzer(client).collect_orderbook()


class Top3Tests(unittest.TestCase):
    def test_same_orders_as_the_total(self):
        iron = collect(SELLS, BUYS)["iron"]
        self.assertEqual((iron["sell"]["total_units"], iron["sell"]["top3_share_pct"]), (100, 90.0))
        self.assertEqual((iron["buy"]["total_money_btc"], iron["buy"]["top3_share_pct"]), (30.0, 83.3))
        # Leaderboards say "of all" and count every order
        self.assertEqual([(s["id"], s["quantity"], s["share_pct"]) for s in iron["sell"]["top_sellers"][:2]], [("far", 5000, 81.2), ("a", 1040, 16.9)])
        self.assertEqual(iron["buy"]["top_buyers"][0]["id"], "far")

    def test_the_site_gets_it_as_it_is(self):
        iron = collect(SELLS, BUYS)["iron"]
        site = Storage._normalize_orderbook_item("iron", iron, {})
        for side in ("sell", "buy"):
            self.assertEqual(site[side]["top3_share_pct"], iron[side]["top3_share_pct"])
            self.assertEqual(site[side]["total_units"], iron[side]["total_units"])
        self.assertEqual([len(site["sell"]["top_sellers"]), len(site["buy"]["top_buyers"])], [3, 3])

    def test_a_few_owners_or_none(self):
        two = collect({"a": [(1.0, 5)], "b": [(1.1, 5)]}, {})["iron"]
        self.assertEqual((two["sell"]["top3_share_pct"], two["buy"]["top3_share_pct"]), (100.0, 0.0))
        self.assertEqual(Storage._normalize_orderbook_item("iron", {}, {})["sell"]["top3_share_pct"], 0.0)


if __name__ == "__main__":
    unittest.main()
