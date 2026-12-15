# Batched market transaction collection

The market transaction collector is implemented entirely in Python, using
the existing `TRPCClient` and `requests.Session`. There is no Node process,
WarEra client package, or new dependency. The rest of the analytics pipeline
and the GitHub Actions environment are unchanged.

## Setup and tests

```sh
pip install -r requirements.txt
python -m unittest discover -s tests -p 'test_*.py'
```

Run locally with the existing Wealthrate API key configuration:

```sh
python main.py --task trades
```

## How it works

* Create one cursor chain for each configured market item (currently 23), plus
  any codes already represented in persisted trades/checkpoints.
* Send one page (up to 100 transactions) per ready chain in a single tRPC
  POST batch of at most 50 operations. The indexed inputs go in the request
  body, not the URL.
* Continue each chain with the server's actual cursor. Refill open chain slots
  as they finish. No synthetic cursors or guessed date offsets are generated.
* Reuse the existing client's API key rotation, HTTP session, rate limiter
  and retry policy. Other callers keep their previous GET transport.
* Persist a separate high-water mark consisting of the newest timestamp and
  all transaction IDs at that timestamp for each item. Scans include equal-time
  rows so timestamp ties do not cause missed or double-counted transactions.
* Deduplicate IDs before updating historical aggregates. A failed operation,
  incomplete batch, malformed page or repeated cursor fails the entire sync;
  no new checkpoint is returned for an incomplete fetch.
* Keep raw trades within the configured rolling window, even on an empty
  sync; retain per-item checkpoints outside that window for delayed runs.

## Migration and scope

A legacy snapshot is migrated using the timestamp of its saved
`last_tx_id`, with all IDs at that timestamp taken from the rolling cache.
If the marker is missing from the cache, fail rather than silently replay
history. A cold start uses the existing 24-hour lookback (or the bootstrap
script's requested lookback).

The partition covers all configured market item codes plus known historical
codes. Add new market items to the configuration; arbitrary unknown or
missing item codes cannot be discovered through these filtered queries.
A new lane starts at the preceding successful scan's start time. Verify
item coverage when the game's market schema changes. Keep a backup of the
existing data branch before deployment: reverting to the old global-ID-only
collector after independent scans is not guaranteed to resume without a gap.

The migration assumes the endpoint honors its item filter and returns
trades in descending creation-time order. It validates those assumptions
on every page and aborts on a mismatch. Like the old collector, it cannot
recover late inserts backdated before its checkpoint. Local analytics file
persistence still uses the existing Python pipeline.

## Performance

A full batch can contain up to 5,000 transactions across 50 independent
full pages; the first batch for 23 market items can contain at most 2,300.
Subsequent batches are smaller as lanes complete. The hottest item controls
the number of dependent rounds. This reduces HTTP round trips, not necessarily
the underlying count of server procedure executions. The collector logs
rows, page operations and batch rounds (excluding retries).

The Python client reference at https://github.com/WarEraProjects/api-client-py
confirms the POST batch wire format. Its historical time slicing creates
synthetic cursors, which this implementation deliberately does not rely on.
The package itself is not installed or imported.
