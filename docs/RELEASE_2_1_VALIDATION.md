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

## D. Acceptance checks

An additional replay used a new staging folder at every step and rebuilt trade periods from the saved raw executions and participant shards. Market, Companies and local Git compaction completed twice. The scanner and entity lookups were replaced with offline inputs. Seven complete UTC days compared with the previous seven gave +0.97% turnover, +4.48% PP and −1.32% count on both passes. The second rolling file weighed 1,031,564 bytes. Each of the three daily research files retained two records. A separate synthetic test covers a new UTC day, a correction to the preceding shard, archive confirmation before pruning, idempotent staging and survival of untouched files.

### Chrome and Playwright

The [acceptance script](../scripts/qa_release.cjs) runs installed Chrome headlessly. Local routes serve project assets and JSON. The general site snapshot is from December 16. Trades use the second offline replay. Signals, Results and Events use the archived December 20 forecast history and analytics to exercise a 405-event day. These fixtures span different dates and are for UI testing. Third-party fonts, avatars, insights and external data requests were intercepted. Screens use fallback fonts. Viewports simulate touch on mobile. This does not test real devices, live GitHub caching or production CDN latency.

| Scenario | Result across all three viewports |
|---|---|
| Navigation | Four primary tabs on one row, old Analytics query preserved, Companies and browser Back after Retry |
| Errors and clock | Both metadata sources disconnected, successful retry on the same page, current and +61s clocks on visibility change |
| Watchlist | 0, 1, 4 and 23 selections requested only meta and summary on cold start. One item fetched chart history on explicit action. |
| Forecast | Absolute-score ordering including a missing score, 405 events, 150 then 300 rows, favorite filtering, selected horizon and history link, both chart modes |
| Tables | Expansion across the five primary tables, Watch, 360 ↔ 1440 profitability colspan, seven-day comparison, 20 PP and 23 pcs series |
| Charts | 10 Trades window changes per viewport with no detached Chart.js instance, history jump, hover, Solo, Restore, fullscreen, focus containment and Escape |
| Layout | No unexpected console or script errors, no page-level horizontal overflow in captured states |

Run from the repository root with playwright-core available to Node, Chrome installed and QA_DIR pointing to a directory containing chart.js (Chart.js 4.4.3 UMD) and working/public/data containing exported fixtures. Screenshots go into QA_DIR/screens.

```sh
python -m unittest discover -s tests -q
node scripts/qa_release.cjs
```

### Screenshots

| Screen | 360 × 780 | 390 × 844 | 1440 × 900 |
|---|---|---|---|
| My Market | [360px](release-2.1/360-favorites.png) | [390px](release-2.1/390-favorites.png) | [1440px](release-2.1/1440-favorites.png) |
| Signals | [360px](release-2.1/360-signals.png) | [390px](release-2.1/390-signals.png) | [1440px](release-2.1/1440-signals.png) |
| Results | [360px](release-2.1/360-results.png) | [390px](release-2.1/390-results.png) | [1440px](release-2.1/1440-results.png) |
| Events | [360px](release-2.1/360-events.png) | [390px](release-2.1/390-events.png) | [1440px](release-2.1/1440-events.png) |
| Event to signal history | [360px](release-2.1/360-jump.png) | [390px](release-2.1/390-jump.png) | [1440px](release-2.1/1440-jump.png) |
| Fullscreen | [360px](release-2.1/360-full.png) | [390px](release-2.1/390-full.png) | [1440px](release-2.1/1440-full.png) |
| Previous seven days | [360px](release-2.1/360-trades-7d.png) | [390px](release-2.1/390-trades-7d.png) | [1440px](release-2.1/1440-trades-7d.png) |
| Countries | [360px](release-2.1/360-countries.png) | [390px](release-2.1/390-countries.png) | [1440px](release-2.1/1440-countries.png) |
