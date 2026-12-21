# Wealthrate 2.1 validation

## A. Local data pipeline

Baseline code `34505da3`, local data snapshot `2c1fea01`, Windows, Python 3.15. The workflows target Python 3.12. No game API calls, production pushes or release uploads were made. These are local measurements, not GitHub network timings.

Two cycles used a temporary bare Git remote and a new shallow clone for each market, company and compaction job. The replay rebuilt the exports with the saved inputs. Each market cycle appended a synthetic ten-minute step using the previous snapshot's ladders, a distinct placeholder owner per level, and 1,000 saved trades as sample tape. Real ownership, cache hit rates, API latency and production data variability cannot be inferred from this replay. With identical inputs the unmodified and instrumented analytics builders returned identical payloads, including all 46 score/tier pairs.

| Cycle | Checkout market / companies / compact (s) | Push market / companies (s) | Increase in remote object bytes (market / companies) |
|---|---|---|---|
| 1 | 9.17 / 9.07 / 9.52 | 1.20 / 0.28 | 3,647,252 / 1,841 |
| 2 | 8.68 / 9.31 / 8.88 | 0.60 / 0.32 | 1,682,148 / 1,843 |

Tree sizes after compaction were 98,914,926 and 98,957,815 bytes. Object deltas exclude protocol overhead. A complete shallow checkout still transfers the current tree. Only the active segments are copied into the market builder, companies do not copy research segments.

Linear estimates below use 144 observations/day, decimal MB and the mean gzip size of two replayed samples. They are scenarios rather than measured retention totals. The last two rows use an intentionally conservative independent two-row serialization of all item arrays with field names repeated every other sample. Long column arrays typically compress better. Forecast and signal estimates exclude the small shared headers.

| Stream | Bytes per observation | 1 day | 30 days | 60 days | 180 days |
|---|---:|---:|---:|---:|---:|
| Depth | 20,176 | 2.91 | 87.16 | 174.32 | 522.95 |
| Trades | 8,875 | 1.28 | 38.34 | 76.68 | 230.04 |
| Traces | 12,878 | 1.85 | 55.63 | 111.26 | 333.78 |
| Signal log | 3,228 | 0.46 | 13.95 | 27.89 | 83.67 |
| Forecast log | 812 | 0.12 | 3.51 | 7.01 | 21.03 |

### Operational checks

Cold publication is disabled by default. Before enabling it, back up the data branch independently, confirm the repository's archive retention budget and verify a restore. Only sealed months older than the configured window are eligible. Allow up to an additional calendar month of hot files. Do not delete a file until the downloaded copy has passed its checksum check. The manifest records separate hashes for the asset and the individual gzip members. Keep release automation off in development.

On UI rollback, keep the collector and archives. To revert the collector, first revert the UI and preserve the archive tree outside the replaced data paths. Verify the last timestamps and daily totals before reactivation.

The approved hot retention minimum is 30 days for depth and trades and 180 days for traces. Exceeding the original 350 MB working-tree estimate is accepted. The 180-day trace projection is about 334 MB on its own. Full sealed months are archived separately for traces. Until release automation is explicitly enabled, local archive segments continue accumulating. The market workflow selects the manifest and two UTC days via sparse checkout. The company job excludes research segments.

### Export replay

A cold start with the December 16 snapshot produced 1,040,337 bytes of rolling contributions (one day available), 31,188 bytes of daily totals and a 16,206 byte uncompressed summary. Previous-window changes are unavailable until coverage is complete. A six-execution boundary fixture at 13:33:12.500 UTC produced 24 vs 6 and +300%.

The December 20 offline log yielded 405 combined 24h badge-change events. After fade counts (with / against / waiting) were 28 / 17 / 7 for 6h and 15 / 6 / 4 for 24h. Restarting at the model boundary would incorrectly give 16 / 6 / 5. Wood and limestone had open neutral episodes from before the switch. The first emission owns the move.
