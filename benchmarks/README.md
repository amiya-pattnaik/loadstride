# loadstride accuracy and capacity benchmarks

Maintainer tooling, separate from application scripts in `load-tests/`. Run from a
source checkout with Node.js 20+. No demo server or `.env` configuration is needed.
The coordinator starts its own ephemeral loopback target and an independent generator
process. Run benchmarks sequentially, with other heavy tasks stopped.

```sh
npm run bench:accuracy
npm run bench:capacity
```

Both commands show the shared loadstride ASCII banner at startup, then the same aligned
console metric tables as load tests for every measured run. Benchmark checks and
process resources follow each table, and a styled suite summary lists JSON/HTML
output paths. Colors follow the usual TTY, TERM, and NO_COLOR rules. Accuracy
results use `ACCURACY PASS/FAIL`; capacity separates `ACCOUNTING PASS/FAIL` from
`WITHIN CRITERIA` or `LIMIT OBSERVED`.

Each creates a new `reports/benchmarks/<kind>-<UTC timestamp>/` directory with:

- `report.json`: full results, resources, environment, settings, and raw accuracy observations.
- `report.html`: offline chart/table and expandable run details.
- `partial.json`: completed cases preserved if a later case fails or the run is interrupted.

`--out` selects a directory that must not already exist; previous results are not overwritten.

## Accuracy

Fixed fixtures test delayed responses, body streaming with a delayed final chunk,
and a predictable HTTP 500 response every fifth request. Twenty warmup requests per
fixture are discarded before resetting target counters and starting the measured run.

Checks include:

- Client/target request totals, completed iterations, and latency sample counts.
- Exact decoded payload-byte totals and known HTTP failure counts.
- Inclusion of both header and body delay in measured request latency.
- p50/p95/p99 histogram values compared with sorted recorded request samples.
- An independent timer around each helper call to bound wrapper overhead.

The percentile reference follows HDR's rounded-rank convention:
`max(1, round(percent / 100 * count))`, rather than ceiling the rank. For example,
p99 of 60 ordered samples selects rank 59 before histogram quantization. This was
checked against the local Node runtime and the [HDR implementation](https://github.com/HdrHistogram/HdrHistogram_c/blob/main/src/hdr_histogram.c).

Tolerance is the larger of 0.05 ms or 0.2% of the sample percentile. Controlled-delay
floors allow 3 ms timer tolerance; maximum wrapper overhead allows 25 ms. Accuracy
fixtures are deliberately small and retain at most 10,000 reference samples. This
validates bookkeeping and timing behavior in the controlled cases, not all protocols
or every possible percentile definition.

Exit code 0 means checks passed, 1 means an accuracy check failed, 2 means configuration
or harness execution failed, and 130 means interrupted. The known-status fixture's
expected HTTP failures are part of a passing accuracy result.

## Capacity

Defaults: rates 100, 500, 1,000, and 2,000 iteration starts/s; 2 seconds per run;
2 repetitions per rate; 256 max VUs; zero target delay; 1,024 payload bytes.
Each iteration makes one request. Configurable sweep:

```sh
npm run bench:capacity -- --rates 100,250,500,1000 --duration 3s --repeats 3 \
  --max-vus 128 --delay 10 --payload 4096
```

Use `--delay` in milliseconds (0–1000), `--payload` in bytes (1–1,048,576),
`--duration` from 100 ms to 60 s per run, and 1–10 `--repeats`. Up to 20 distinct
rates are accepted, using the engine's configuration range. This range is not a
throughput guarantee.

Arrival timers use whole-millisecond sleeps rounded down, with a minimum of 1 ms.
The scheduler rechecks the monotonic deadline after each wakeup; early wakeups do
not start work early. Missed slots remain drops. At intervals below 1 ms this
timer policy can limit delivery even when event-loop utilization has headroom.
See [the scheduler investigation](SCHEDULER.md) for measured comparisons.

Opt-in precision scheduling uses timer sleeps away from the deadline, then repeated
event-loop yields within the final 2 ms. This can use a full CPU core and fail the
headroom criterion even when delivery improves. Policy is saved in each fixture's
configuration and engine report, and shown in the console and HTML. Compare policies
sequentially with the same settings:

```sh
npm run bench:capacity -- --duration 5s --repeats 3 --scheduling timer
npm run bench:capacity -- --duration 5s --repeats 3 --scheduling precision
```

The scheduling flag is for capacity sweeps; accuracy uses fixed-iteration fixtures.

A rate is labelled within criteria only if every repetition achieves:

- At least 99% of planned iteration starts delivered.
- No failed requests and consistent target/client accounting.
- Generator and target event-loop utilization at or below 85%.
- Generator and target p99 event-loop delay at or below 50 ms.

These explicit diagnostic criteria are recorded in the JSON. The highest tested
rate satisfying all criteria is an observation for this host/workload; it is not
an interpolated ceiling or a universal loadstride capacity limit. Repetition summaries
use the arithmetic midpoint for even-sample medians. Throughput includes drain
and can differ from the configured start rate.

Capacity saturation is expected. The command exits 0 when all accounting checks
pass even if some rates drop work or exceed headroom criteria. Accounting failures
exit 1; configuration/runtime errors exit 2; interruption exits 130.

## Reproducibility and interpretation

Reports record Node/loadstride versions, a source SHA-256, optional Git revision, platform,
architecture, CPU model/count, physical memory, target settings, warmup, and pooling
behavior. Generator and target CPU usage, memory, event-loop metrics, request totals,
latency, scheduling delay, and separate drop reasons remain available for every run.
A fresh generator process is used per repetition, with a pooled-connection warmup.

The target and generator have separate event loops but share the same machine's
CPU, memory, and loopback network. Native fetch chooses its connection pool;
this harness does not enforce a fixed connection count. Compression is disabled.
All response bytes are consumed, but body capture is disabled to isolate transport
and scheduling from retained application payloads. Memory sampling every 200 ms
can miss transient peaks. OS max RSS includes startup and warmup. CPU percentage
is relative to one core; resource measurement intervals include small IPC overhead.

Do not run accuracy and capacity sweeps concurrently or use them as background
work during other measurements. Keep the full JSON with any published figures.
Longer repetitions and an independently provisioned target are needed before
production-capacity claims or comparisons with other tools. k6 comparisons,
remote-target orchestration, leak detection, and confidence intervals are not
implemented in this first harness.
