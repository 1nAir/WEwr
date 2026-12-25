import unittest
from datetime import UTC, datetime

from src.storage import Storage


def trade(ts, money, item="steel"):
    created = datetime.fromtimestamp(ts, UTC).isoformat()
    return {"itemCode": item, "quantity": 1, "money": money, "createdAt": created}


BOOK = {"steel": {"buy": {"ladder": [{"p": 1.9, "q": 9}]}, "sell": {"ladder": [{"p": 2.1, "q": 9}]}}}
START = 1_798_000_000


class TradeWindows(unittest.TestCase):
    def run_scans(self, trades, runs):
        """runs are (time of the scan, time of the snapshot) after it."""
        history = {"labels": [START]}
        for scan, snap in runs:
            known = [t for t in trades if datetime.fromisoformat(t["createdAt"]).timestamp() <= START + scan]
            Storage.append_signal_snapshot(history, BOOK, {"raw_trades": known}, now_ts=START + snap)
        return history["items"]["steel"]["vol_15m_btc"][1:]

    def test_trade_between_the_scan_and_the_snapshot(self):
        trades = [trade(START + 100, 1), trade(START + 590, 10), trade(START + 700, 100)]
        runs = [(578, 600), (1178, 1200), (1778, 1800)]
        self.assertEqual(self.run_scans(trades, runs), [1, 110, 0], "Every trade is counted once")

    def test_quiet_item_and_a_missed_scan(self):
        trades = [trade(START + 590, 10), trade(START + 1300, 5)]
        # The second scan failed, so its trades come with the third one
        self.assertEqual(self.run_scans(trades, [(578, 600), (578, 1200), (1778, 1800)]), [0, 0, 15])

    def test_long_pause_starts_again(self):
        trades = [trade(START + 100, 1), trade(START + 5000, 10), trade(START + 9500, 100)]
        self.assertEqual(self.run_scans(trades, [(578, 600), (9578, 9600)]), [1, 100], "Last 15 minutes only")


if __name__ == "__main__":
    unittest.main()
