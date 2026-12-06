# Initial local baseline

Recorded October 11, 2026 (America/Chicago). Artifact timestamps use UTC.

Environment: loadstride 0.8.0, Node.js v20.10.0, Apple M2, 8 logical CPUs, 16 GiB memory,
macOS/Darwin arm64. Source SHA-256:
`1b6a36f6a7b88ba2129f666b55ecef3d48813a05e6f436f8cb83032161b6ae4f`.

These commands ran sequentially after regression tests and package checks completed.
Target and generator ran in separate processes on the same host. The capacity target
returned an uncompressed 1,024-byte body with zero configured response delay.
Native fetch managed pooling; 20 warmup requests were excluded per run. Max VUs: 256.
Capacity runs lasted two seconds with two repetitions per rate.

## Accuracy

All three fixtures passed: delayed responses, streamed-body delay, and predictable
HTTP 500 responses. Client/target counts, payload bytes, failure counts, latency sample
counts, iteration counts, controlled-delay floors, and HDR-compatible percentiles matched.

Artifact: [accuracy report](../reports/benchmarks/accuracy-2026-10-12T03-47-54-122Z/report.html)
and [JSON evidence](../reports/benchmarks/accuracy-2026-10-12T03-47-54-122Z/report.json).

## Capacity

| Requested starts/s | Median completed requests/s | Minimum delivery across repeats | Maximum drops per run | Within all criteria |
| --- | --- | --- | --- | --- |
| 100 | 99.92 | 100% | 0 | Yes |
| 500 | 498.45 | 99.6% | 4 | Yes |
| 1,000 | 716.54 | 71.45% | 571 | No |
| 2,000 | 927.45 | 45.975% | 2,161 | No |

All eight runs passed accounting checks with zero failed HTTP requests. All drops
were classified as scheduling drops, with zero exhausted-capacity drops. Generator
ELU ranged from approximately 16% to 34%; target ELU was approximately 4% to 7%.
Generator sampled peak RSS ranged from approximately 88 to 149 MiB.

The highest tested rate within every criterion in both repetitions was 500 starts/s.
This observation applies to the recorded host, timing policy, transport, payload,
and short-run profile. It does not establish a universal maximum or a maximum VU count.
See [README.md](README.md) for criteria and limitations.

Artifact: [capacity report](../reports/benchmarks/capacity-2026-10-12T03-48-05-723Z/report.html)
and [JSON evidence](../reports/benchmarks/capacity-2026-10-12T03-48-05-723Z/report.json).
Generated artifacts are local and git-ignored; preserve the JSON when sharing results.

## Next investigation

Profile deadline wakeups and timer rounding in `src/executors.js` at 1,000+ requested
starts/s. The observed drop classification and remaining ELU headroom suggest
scheduler timing deserves investigation before multi-core execution. Preserve the
policy of counting missed slots and avoiding delayed replay bursts. Use the same
benchmark configuration to assess any changes, then expand durations and workloads.

Earlier exploratory artifacts include a corrected reference-calculation mistake:
the first accuracy comparison used ceiling rank while HDR uses rounded rank. The
reports linked above use the corrected convention and passed all checks.
