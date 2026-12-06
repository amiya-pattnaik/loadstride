# Arrival scheduler investigation

Recorded November 25, 2026 (America/Chicago). Artifact directory timestamps use UTC.

The arrival executor rounded each remaining wait upward with `Math.ceil`. A
fractional wait could therefore intentionally oversleep its deadline. It now uses
`Math.floor`, retains the minimum 1 ms sleep, and rechecks monotonic deadlines.
The final load-window wait also rechecks until the configured duration has elapsed.
Both constant and ramping arrival executors share this code. Expired slots remain
scheduler drops; no catch-up burst or early iteration dispatch was introduced.

A deterministic timer-injection test covers fractional intervals, integer sleeps,
arrival boundaries, and a final fractional wait. Existing stall, concurrency-cap,
cancellation, and ramp-profile coverage still passes. All 62 regression tests pass,
the three standalone accuracy fixtures pass, and the package dry run succeeds.

## Local comparison

Node v20.10.0, Apple M2, 8 logical CPUs, 16 GiB, Darwin arm64. Defaults match the
initial baseline: separate local target/generator processes, zero target delay,
1,024-byte payload, 256 max VUs, 20 excluded warmup iterations, two seconds per run,
two repetitions per rate. Sweeps ran sequentially.

| Requested starts/s | Before median req/s | Final median req/s | Before minimum delivery | Final minimum delivery |
| --- | --- | --- | --- | --- |
| 100 | 99.91 | 99.72 | 100% | 99.5% |
| 500 | 497.33 | 499.44 | 99.2% | 99.8% |
| 1,000 | 726.86 | 737.96 | 68.6% | 68.85% |
| 2,000 | 904.57 | 865.80 | 45.075% | 43.15% |

All 16 before/final runs passed accounting checks. Both sweeps met delivery and
resource criteria at 100 and 500 starts/s; neither met them at 1,000 or 2,000.
The mixed changes do not establish a throughput improvement or a higher capacity.

An intermediate floor-only sweep (before adding the final-window recheck) showed
767.78 and 976.13 median req/s at the two higher rates, but one 500-starts/s repeat
delivered only 95%. Preserve it as exploratory evidence rather than choosing its
more favorable high-rate figures. Short runs show substantial variability.

Evidence:

- [Before JSON](../reports/benchmarks/capacity-2026-11-26T02-23-02-599Z/report.json)
- [Intermediate JSON](../reports/benchmarks/capacity-2026-11-26T02-23-29-615Z/report.json)
- [Final JSON](../reports/benchmarks/capacity-2026-11-26T02-25-25-948Z/report.json)
- [Final HTML](../reports/benchmarks/capacity-2026-11-26T02-25-25-948Z/report.html)
- [Standalone accuracy JSON](../reports/benchmarks/accuracy-2026-11-26T02-24-42-610Z/report.json)

Each JSON includes its source fingerprint. Standalone accuracy preceded the final
window recheck; the final full regression suite includes accuracy integration.
Reports are local and ignored by Git. No Git repository was present in this checkout.

## Opt-in precision policy

Implemented `scheduling: 'precision'`, `--scheduling precision`, and
`LOADSTRIDE_SCHEDULING=precision` for arrival executors. The default remains `timer`.
Precision mode sleeps toward distant deadlines with a 1 ms guard; within the last
2 ms it repeatedly awaits `setImmediate`, rechecking time between event-loop turns.
I/O and cancellation can run during those turns. Starts are never deliberately
early, and expired slots remain drops. Fixed-user executors reject the option;
named scenarios select it per scenario. The final load-window wait uses timers.

The policy is experimental: repeated yields keep the event loop active even when
there is little HTTP work. Event-loop utilization and CPU time are distinct
measurements; a near-100% ELU does not imply exactly 100% OS CPU usage.

### Matched longer sweeps

Same host/target/payload/cap/warmup as above, five seconds per run and three repeats
per rate. Timer and precision sweeps ran sequentially with identical source SHA
`4328a61c87d9465e1ceddbc5cddec2a80b93b368a9d058e922c6e082f5aaa3f8`.

| Starts/s | Timer median req/s | Precision median req/s | Timer minimum delivery | Precision minimum delivery | Timer median CPU (% of one core) | Precision median CPU (% of one core) |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | 99.98 | 99.97 | 99.6% | 99.8% | 22.87% | 19.10% |
| 500 | 496.97 | 499.70 | 97.56% | 99.96% | 41.32% | 50.62% |
| 1,000 | 845.79 | 996.27 | 83.48% | 99.02% | 51.20% | 60.81% |
| 2,000 | 893.36 | 1,943.30 | 44.57% | 95.81% | 54.48% | 79.60% |

All 24 runs passed accounting with no failed HTTP requests. Precision mode met
the delivery criterion at 500 and 1,000 starts/s, but failed generator headroom:
ELU was approximately 99.95–100% at 500–2,000 starts/s. Both policies met every
criterion only at 100 starts/s in these sweeps. Do not describe the higher delivery
as a higher sustainable rate under the existing criteria. Results apply to these
short local runs, not other machines or workloads. No comparison with k6 was made.

- [Timer JSON](../reports/benchmarks/capacity-2026-11-26T02-30-21-727Z/report.json)
- [Precision JSON](../reports/benchmarks/capacity-2026-11-26T02-31-33-042Z/report.json)
- [Precision HTML](../reports/benchmarks/capacity-2026-11-26T02-31-33-042Z/report.html)

Validation: 67 regression tests pass, including CLI selection, configuration
precedence/mode transitions, cancellation, stalls, fractional deadlines, ramping
zero-rate pauses, mixed named scenarios, HTML output, and accuracy integration.
The package dry run succeeds.

## Remaining work

Expand benchmark target delays, payloads, durations, and independently hosted
targets before capacity claims. Precision mode intentionally trades event-loop
idle time for delivery. Explore a bounded polling budget if reducing this cost
becomes a priority. Worker isolation remains separate; these results do not show
that more cores alone solve timer limitations. Metric tags and exporters remain
the next functional roadmap items.
