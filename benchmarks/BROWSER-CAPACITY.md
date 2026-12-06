# Initial browser capacity evidence

Measured December 5, 2026 America/Chicago (artifacts use December 6 UTC).
This is a small local fixture, not a production capacity certification.

- Apple M2, 8 available logical CPUs, 16 GiB RAM, macOS arm64, Node 20.10.0.
- Two headless Chromium instances, isolated contexts retained per VU.
- Each iteration navigated to a tiny loopback HTML page, asserted its heading,
  then slept 100ms. The page had a data-URL favicon and no other resources.
- A separate Node process from the generator served the target on the same host.
- Candidate steps: 1, 5, 10, 25, 30; two repeats; 5s measurement and 1s warmup.
- Current sampler includes worker/browser startup, warmup and cleanup; CPU is a
  whole-trial mean, RSS is the peak sampled sum and can double-count shared pages.

| VUs | Repeat | Browser requests | Request failure rate | Worker loop p99 (ms) | All calibration gates passed |
| --- | --- | --- | --- | --- | --- |
| 1 | 1 | 38 | 0 | 21.59 | Yes |
| 1 | 2 | 39 | 0 | 21.86 | Yes |
| 5 | 1 | 160 | 0 | 26.20 | Yes |
| 5 | 2 | 165 | 0 | 26.31 | Yes |
| 10 | 1 | 250 | 0 | 34.11 | Yes |
| 10 | 2 | 250 | 0 | 31.38 | Yes |
| 25 | 1 | 350 | 0 | 55.05 | No: loop p99 exceeded 50ms |

The 25-VU workload itself passed, with all 25 VUs started and no observed request
or page errors. Calibration stopped before repeating 25 or attempting 30.
The highest fully repeated level passing every gate was 10. This does not imply
that 11–24 fail: they were not measured. An additional integration smoke passed
25 browser VUs / 25 iterations using two browser instances and fresh iteration contexts.

Local ignored artifacts:
`reports/calibration/calibration-2026-12-06T05-54-38-537Z-Grs8l3/` contains
`calibration.json`, `calibration.html` and every completed repetition report.
The entry script was temporary; its hash is recorded in the JSON. The above
fixture description records its behavior, not a production application flow.

The three passing levels supported positive resource fits (CPU R² 0.964;
RSS R² 0.987). A 16-logical-CPU / 32-GiB resource-only projection returned 69 VUs.
**69 was not tested and is not a supported capacity claim.** The source run
already reached an event-loop gate at 25; adding CPU/RAM may not resolve it.
The projection command preserves that failed level and explicitly labels the
estimate unvalidated. Run representative application flows on independently
monitored targets, with longer measurements, before sizing real load generators.

See [browser calibration](../docs/BROWSER-CAPACITY.md) for commands and gates.
