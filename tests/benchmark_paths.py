"""Run manually with python tests/benchmark_paths.py. No network or archive required."""

import gc
import platform
import sys
from pathlib import Path
from statistics import median
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src import config, signal_paths
from src.storage import Storage


def fixture(span):
    labels = list(range(1700000000, 1700000000 + 25920 * 600, 600))
    items = {}
    for j, c in enumerate(config.ALL_MARKET_ITEMS):
        prices = [(1000 + j + ((i + j) % 100) // 3) / 1000 for i in range(len(labels))]
        row = items[c] = {"best_bid": prices, "best_ask": prices, "mid": prices}
        for h in ("6h", "24h"):
            stride = span if h == "6h" else 2 * span
            tier = [
                (0, 1, 2, 1, 0, -1, -2, -1)[((i + j) // stride) % 8]
                for i in range(len(labels))
            ]
            row["tier_" + h] = tier
            row["score_" + h] = [t * 0.8 for t in tier]
    return {"labels": labels, "items": items}


if __name__ == "__main__":
    print(platform.python_version(), platform.processor())
    for span in [16, 4]:
        log = fixture(span)
        times = []
        for _ in range(5):
            gc.collect()
            start = perf_counter()
            hist = Storage.build_analytics_history_slice(log)
            ww, perf = signal_paths.build(log, hist)
            times.append(round(perf_counter() - start, 3))
            records = sum(
                len(rows) for item in perf["items"].values() for rows in item.values()
            )
            del hist, ww, perf
        print(span, records, times, median(times), flush=True)
