# Contributing to LoadStride

Use Node.js 20 or newer. Run `npm test` before submitting a change. This command
runs LoadStride regression tests in `tests/`. Put application load scripts in `load-tests/`
and keep reusable demonstrations in `starter-kit/`; engine implementation belongs in `src/`.

For installation/reporting changes, also run `npm run package:check`. It verifies
the shipped tarball in an empty project without optional browser dependencies,
including CLI version, HTTP success/failure exits and hosted JSON/HTML/CSS.
For browser changes, install the documented optional peers and matching Chromium,
then run `npm run test:browser`. CI defines Node 20/22/24 checks on Linux/macOS
and a separate Linux Chromium job; inspect actual CI results before claiming support.

Use the Bug report or Preview feedback issue template at
https://github.com/amiya-pattnaik/loadstride/issues. Share minimal reproductions
with credentials/private data removed. For security vulnerabilities, use the
private reporting channel in [SECURITY.md](SECURITY.md); do not submit vulnerability
details to public issues.

Keep execution, HTTP transport, metrics, and reporting independently testable.
Add integration coverage for scheduling or measurement changes. Benchmarks should
record Node version, hardware, target behavior, connection settings, payload size,
and generator utilization, and run the target in a separate process or machine.

Do not claim parity with another load-testing tool without a reproducible comparison.
For executor changes, explain how deadlines, cancellation, missed scheduling slots,
and generator saturation affect the reported metrics.

The constant-arrival-rate executor is implemented in `src/executors.js`, with
injected-clock coverage in `tests/executors.test.js`. Preserve monotonic deadlines,
bounded concurrency, separate capacity and scheduler drop accounting, and the
policy of skipping expired slots instead of replaying them in bursts.

Ramping profiles are implemented in `src/stages.js`, with interpolation, scheduling,
and retirement coverage in `tests/stages.test.js`. Keep configured load charts clearly
separate from measured throughput. Progress sampling and rendering live in `src/progress.js`. Preserve stdout summaries,
clean up progress timers on every exit path, and avoid retaining snapshots during long runs.
Scenario coordination lives in `src/scenarios.js`; declared metric types live in
`src/custom-metrics.js`. Preserve per-scenario accounting, preflight validation,
histogram merging, and one-time lifecycle hooks. The benchmark harness is in `benchmarks/`; run `bench:accuracy` and `bench:capacity`
sequentially after regression tests. Follow `benchmarks/README.md` when interpreting
results. Improve demonstrated scheduler limits before assuming extra cores will help.

Endpoint/transaction accumulators live in `src/breakdowns.js`. Preserve fixed label
limits, overflow accounting, histogram merging, and independent async transaction
scopes. HTTP and browser endpoint bytes/timing have different meanings. Changes
to outcomes must preserve the documented check/exception and run-threshold rules.
Regression coverage lives in `tests/breakdowns.test.js` and the browser integration.

Scoped rule compilation/evaluation lives in `src/scoped-thresholds.js`. Preserve
preflight validation, missing-sample failures, reserved-label accounting within
the existing caps, and global target reservations in every scenario before load.
Scoped results share the report's threshold array and affect the existing exit code.
See `tests/scoped-thresholds.test.js` for overflow and scenario regressions.

Report discovery/hosting lives in `src/report-server.js`; preserve read-only methods,
canonical-file access, symlink/path boundaries, bounded discovery, and honest
benchmark status labels. `tests/report-server.test.js` covers these contracts.
Keep standalone HTML as the default; verify external CSS under Jenkins' documented
content policy when changing report styles. Do not claim live Jenkins validation
from local shell/browser checks alone.
