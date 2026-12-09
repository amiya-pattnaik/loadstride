# Changelog

## Unreleased

## 0.3.0 — Report comparison and history — 2026-12-08

- Compare saved run reports in the terminal, in standalone HTML, or from the report server.
- Label runs by test name and environment, and browse the latest ten runs in each group with workload-change markers and links to individual reports.

## 0.2.0 — Browser capacity calibration — 2026-12-06

- Make the browser VU ceiling explicit and configurable (default 20), with CLI/script/environment controls and browser-process CLI/environment overrides.
- Add macOS/Linux browser capacity calibration, isolated trial workers, process-tree CPU/RSS and host headroom measurements, per-run HTML/JSON and a calibration summary. Stop increasing load after the first failed trial or resource limit.
- Add conditional CPU/RAM hardware planning estimates from repeated measured levels; estimates remain unvalidated and are withheld when the data does not support a linear model.
- Preserve HTTP transport error codes such as ECONNREFUSED in error samples and expose an optional response.errorCode for diagnosis.

## 0.1.0 — First public release

- Use `0.1.0` for the first npm release; earlier version numbers were internal development milestones.
- Fix test-file discovery on newer Node versions and protect LoadStride's env-file flag from Node's own parser in npm shortcuts and the installed executable.
- Pin Node 24-based GitHub Actions versions and verify installed configuration-error exit codes in the package check.
- Add a security policy with GitHub private vulnerability reporting and include it in the package.
- Prepare the first public preview with repository metadata, a focused first-run guide and bug/preview feedback templates.
- Read CLI version from package metadata and add a clean offline tarball installation check for HTTP, failing thresholds and hosted report assets.
- Expand CI definitions to Node 20/22/24 on Linux/macOS with read-only permissions and job timeouts; retain the separate Chromium job. Hosted Node 20/22/24 Linux/macOS and Chromium jobs passed before release preparation.
- Group saved reports by UTC date with expandable sections, saved-date/search filters and 50-run pagination; document custom script/output roots and shared storage.
- Add `report serve` and `report:serve` for a read-only run index, latest-report redirect and HTML/JSON/CSS access, with explicit network binding and bounded discovery.
- Add optional external report CSS and a Jenkins pipeline example that publishes reports and archives results after failures without swallowing test exit codes.
- Document shared report hosting, Jenkins content policy, access boundaries and remaining optional Allure export.
- Add structured endpoint/transaction scoped thresholds with preflight validation, missing-sample failures, scenario-local/merged evaluation, and CLI exit/report integration.
- Reserve configured target labels within existing memory bounds to preserve complete measurements through overflow and scenario merging.
- Add scoped rules to API/browser demos and document configuration, units, reporting and limits.
- Reuse and refresh one demo session per username instead of accumulating a new session per login; reclaim expired sessions without a full per-request scan while retaining the 10,000-active-user cap.
- Include HTTP status in API demo login errors and document sustained-load demo behavior.
- Add bounded HTTP/browser endpoint summaries with stable request names, status/byte accounting, and merged histogram percentiles.
- Add async transaction timing with isolated nested/concurrent check scopes, preserved returns/errors, and console/JSON/HTML breakdowns.
- Add API transaction demo, browser step transactions, npm shortcut, and metrics contract documentation.
- Adopt LoadStride as the sole brand, npm package and executable (`loadstride`); rename CLI entry point and configuration/input prefix to `LOADSTRIDE_`. No legacy aliases.

- Rename bundled examples to `starter-kit/`, add a sample index, and consolidate the duplicate basic workload.
- Archive root reports under `reports/archive/`; npm load/demo commands now create unique report directories.
- Add `--report-dir` for paired JSON/HTML output without overwriting previous runs; create explicit output parents automatically.
- Document reporting layout, factual tool comparisons, and remaining preview-publication blockers.
- Add browser npm shortcuts for Chromium installation, recording, replay, raw codegen import, and the bundled demo.
- Add optional Playwright browser execution with fixed VUs, isolated iteration/VU contexts, bounded browser pools, assertions, cancellation, and cleanup.
- Record browser actions through Playwright codegen and convert single-test JavaScript recordings into loadstride scripts using AST parsing and typed-input placeholders.
- Report browser network, document-navigation, DOMContentLoaded, and page-error metrics separately from HTTP helpers.
- Add a browser login demo, optional-dependency setup instructions, real Chromium coverage, and a browser CI job.
- Import filtered HAR recordings into editable sequential HTTP load tests with credential placeholders and non-overwriting output.
- Add isolated per-VU cookie sessions/state, cookie-aware redirects, and explicit session reset.
- Support recorded login on each iteration or once per VU, user data files, and explicit bearer-token extraction.
- Add a local browser recording/login demo and synthetic HAR fixture.
- Add opt-in experimental precision arrival scheduling through script options, --scheduling, and LOADSTRIDE_SCHEDULING.
- Report the policy in startup/console/HTML output and benchmark configurations; keep timer scheduling as the default.
- Round arrival timer waits down and recheck monotonic deadlines, including the end of the load window.
- Cover fractional timer waits, early dispatch prevention, and full-duration preservation with a deterministic regression test.
- Use the shared loadstride ASCII branding and styled console metric reports for benchmark commands.
- Distinguish accuracy, accounting, and capacity-limit assessments in per-run and suite summaries.

## Internal development history (not public releases)

### Internal milestone 0.8.0 — 2026-10-11

- Add source-checkout accuracy and capacity benchmark commands with separate target/generator processes.
- Verify counts, bytes, expected failures, full-body timing, and HDR-compatible percentile references.
- Record environment/source fingerprint, warmup, CPU, sampled memory, latency, scheduling pressure, and drops.
- Sweep rates and repetitions with explicit delivery/headroom criteria.
- Write timestamped JSON/HTML benchmark reports without overwriting previous results.
- Add benchmark analysis, CLI, and separate-process integration coverage.


- Rename engine regression tests from `test/` to `tests/` and scope `npm test` to that directory.
- Add `load-tests/api.js` as the editable application starter and route `npm run test:load` to it.
- Document the separation between engine source, regression tests, examples, and application workloads.

### Internal milestone 0.7.0 — 2026-10-11

- Run concurrent named scenarios with separate executors, delayed starts, metrics, and thresholds.
- Execute setup/teardown once and expose scenario names in iteration context.
- Add declared custom counters, boolean rates, and timing trends with thresholds.
- Merge histograms for aggregate percentile reporting and measure simultaneous peak VUs.
- Add scenario and custom-metric sections to console, JSON, and HTML reports.
- Add `npm run test:scenarios`, a dedicated env template, and business-workflow example.
- Validate all scenarios before traffic and cover cancellation, isolation, merging, and HTTP 200 business failures.

### Internal milestone 0.6.0 — 2026-10-11

- Add aligned, colored console metric summaries and a completed/interrupted bar.
- Retain bounded named-check outcomes in console and JSON reports.
- Measure full iteration duration and observed peak active VUs.
- Support iteration-duration thresholds and missing-observation handling.
- Show only measured metrics; transport-phase timings remain unimplemented.

### Internal milestone 0.5.0 — 2026-10-11

- Add single-line live terminal progress with recent throughput, active users, targets, stages, failures, and drops.
- Show drain status after scheduling completes while in-flight work finishes.
- Add `--progress auto|plain|off` and `LOADSTRIDE_PROGRESS` configuration.
- Keep auto mode quiet in CI; plain mode produces newline updates on stderr.
- Add synchronous engine progress callbacks with validated update intervals and cleanup.
- Cover progress snapshots, cancellation, observer errors, terminal output, and CLI modes.

### Internal milestone 0.4.0 — 2026-10-11

- Add ramping user and arrival-rate executors with linear ramp, hold, and zero-load stages.
- Integrate staged arrival demand with capacity and scheduler drop accounting.
- Add stage, initial-target, and executor settings in `.env` and CLI flags.
- Add `npm run test:ramp`, a dedicated env template, and an example script.
- Include the configured stage chart and table in HTML reports.
- Cover interpolation, stage boundaries, zero-rate pauses, retirement, and cancellation.

### Internal milestone 0.3.0 — 2026-10-11

- Load `.env` configuration with shell and CLI overrides before test-script import.
- Add a shareable `.env.example` with URL, arrival, concurrency, and iteration settings.
- Add `--env-file`, `--no-env`, `--url`, and `--graceful-stop` CLI options.
- Generate standalone HTML reports with latency charts, thresholds, failures, and workload diagnostics.
- Add `npm run test:load`; both load-test shortcuts now write JSON and HTML.
- Add configuration precedence and report escaping tests.

### Internal milestone 0.2.0 — 2026-10-11

- Add constant-arrival-rate scheduling with `rate` and `maxVUs` options.
- Add CLI `--rate` and `--max-vus` flags and an arrival-rate example.
- Track started iterations, dropped iterations, and scheduling-delay percentiles.
- Report capacity and scheduler drops separately, plus planned slots and peak VUs.
- Allow CI thresholds on the new metrics.
- Add deterministic scheduler tests and HTTP/CLI integration coverage.
- Preserve fixed-user duration and iteration execution.

### Internal milestone 0.1.0 — 2026-10-07

- Initial Node.js HTTP engine, JavaScript test scripts, and CLI.
- Concurrent virtual users, checks, timeouts, and cancellation.
- Latency histograms, CI thresholds, JSON reports, and generator diagnostics.
- MIT license, examples, and test workflow.
