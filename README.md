# LoadStride

API and browser performance testing for JavaScript teams, with reports you own.
Write native async JavaScript, test HTTP workflows or optional Playwright browser
flows, enforce performance thresholds, and share self-hosted HTML/JSON reports.
MIT licensed; HTTP mode has no third-party runtime dependencies.

LoadStride is an early release under active development. It does not implement the k6 API or claim equivalent
throughput or feature coverage. Start with the [first-run guide](docs/FIRST-RUN.md),
for npm installation, source checkout and your first report.

Guides: [starter kit](starter-kit/README.md) · [report output](docs/REPORTING.md) ·
[endpoint and transaction metrics](docs/METRIC-BREAKDOWNS.md) ·
[scoped thresholds](docs/SCOPED-THRESHOLDS.md) ·
[report server](docs/REPORT-SERVER.md) · [Jenkins](docs/JENKINS.md) ·
[tool comparison](docs/COMPARISON.md) · [release readiness](docs/RELEASING.md).

Report security vulnerabilities privately using [our security policy](SECURITY.md).

This guide describes LoadStride `0.3.0`. The npm package and executable are
both named `loadstride`.

## Install from npm

Requires Node.js 20 or newer. From your application's directory:

```sh
npm install --save-dev --omit=optional loadstride@0.3.0
npx --no-install loadstride --version
```

This installs the HTTP core. Follow the [first-run guide](docs/FIRST-RUN.md) to
create a script and generate reports. Browser recording/execution requires the
optional Playwright/Acorn dependencies and Chromium described below.

Configuration variables use the `LOADSTRIDE_` prefix, including in your local
`.env` and recorded input values. Update external scripts and user-data JSON keys
to match the new names. `TARGET_URL` keeps its existing name. The `p99` label in
metrics means the 99th percentile.

## See LoadStride in action

Watch the same shopping flow run against the local demo app over HTTP and through
Playwright. Each terminal walkthrough takes 20 seconds.

[![Watch LoadStride run the API shopping journey in the terminal](https://dqdigitals.com/assets/media/loadstride/api.png)](https://dqdigitals.com/assets/media/loadstride/api.mp4)

[Watch the API demo (MP4)](https://dqdigitals.com/assets/media/loadstride/api.mp4) ·
[Watch the browser UI demo (MP4)](https://dqdigitals.com/assets/media/loadstride/ui.mp4) ·
[Follow the walkthroughs](https://dqdigitals.com/open-source/loadstride/docs/)

### HTML report

Inspect request counts, latency percentiles, failures, and endpoint timings
from a single run.

![LoadStride HTML report showing request totals, latency percentiles, generator metrics, and endpoint timings](https://raw.githubusercontent.com/amiya-pattnaik/loadstride/main/.github/media/html-report.png)

### Run trends

Track p95 latency, throughput, and failure rate across saved runs for a test
and environment. The dashed segments in this local demo mark a change from
one to two virtual users.

![LoadStride trend dashboard with p95 latency, requests per second, failure rate, and a workload-change marker](https://raw.githubusercontent.com/amiya-pattnaik/loadstride/main/.github/media/run-trends.png)

## Project layout

```text
src/          Tool implementation
tests/        Tests that verify LoadStride
scripts/      Maintainer package validation (not shipped)
starter-kit/  Reference scripts, demo servers, and HAR fixture
load-tests/   Your application's load-test scripts
benchmarks/   Engine accuracy and capacity harness
reports/      Generated results, grouped by run (ignored by Git)
docs/         Reporting, comparison, and release guides
```

`tests/` contains LoadStride's development and regression tests. Run them with `npm test`.
`starter-kit/` contains demonstrations of the available load models and APIs.
`load-tests/` is the workspace for your application workloads: start by editing
`load-tests/api.js`, which is run by `npm run test:load`.

The CLI accepts scripts from any directory:

```sh
node bin/loadstride.js run load-tests/checkout.js --report-dir reports/manual
```

Create `checkout.js` with your application's workflow before using that command.
User workloads are separate from the npm package's shipped engine/starter kit; `npm test`
is scoped to `tests/` so application load scripts are not discovered as engine tests.

## Quick start

Requires Node.js 20 or newer. No installation is required for HTTP mode when
running from this source checkout. Start the included local target:

```sh
npm run demo:server
```

In a second terminal:

```sh
node bin/loadstride.js run starter-kit/basic.js --no-env --url http://127.0.0.1:3000 --vus 2 --iterations 10 --report-dir reports/first-run
npm run report:serve
```

Open `http://127.0.0.1:8080` and follow the newest run's HTML link. This run makes
ten requests with at most two concurrent users and saves JSON/HTML under
`reports/first-run/run-<timestamp>-<unique>/`. The console prints exact file paths.

To configure your application workload, copy `.env.example` to `.env`, edit its
URL/workload and customize `load-tests/api.js`, then use `npm run test:load`.
That command reads `.env` and saves results under `reports/api/`. See
[Configuration](#configuration) for precedence and workload settings.

To try another URL and override workload settings:

```sh
npm run test:load -- --url https://your-app.example/api/health --rate 50 --max-vus 20 --duration 10s
```

Your starter script `load-tests/api.js` checks HTTP 200. Change its checks or write a
custom script to test application-specific behavior.

For a fixed amount of work:

```sh
node bin/loadstride.js run starter-kit/basic.js --vus 5 --iterations 100
```

For a fixed arrival rate (with the demo server still running):

```sh
node bin/loadstride.js run starter-kit/arrival-rate.js --rate 50 --max-vus 20 --duration 10s --report-dir reports/arrival
```

Or use the npm shortcut, which uses the example's defaults of 50 iterations per
second, 20 maximum VUs, and 10 seconds (unless overridden by `.env` or the shell),
and writes JSON and HTML into a new run directory under `reports/arrival/`:

```sh
npm run test:arrival
```

Override the defaults by passing flags after `--`:

```sh
npm run test:arrival -- --rate 100 --max-vus 40 --duration 30s
```

`--rate` is **iteration starts per second**, not requests per second. One iteration
may contain several requests. `--max-vus` caps concurrently active iterations.
The report distinguishes capacity drops from scheduler drops and shows scheduling
latency. See [Scheduling and cancellation](#scheduling-and-cancellation).

For experiments with short arrival intervals, opt in to precision scheduling:

```sh
npm run test:arrival -- --rate 1000 --max-vus 100 --duration 10s --scheduling precision
```

The default `timer` policy sleeps between arrivals. Experimental `precision`
scheduling sleeps until near a deadline, then repeatedly yields through the event
loop to check it. It can consume a full CPU core, even with a fast target. It does
not guarantee the requested rate. Compare delivered starts, scheduler drops, CPU,
and event-loop utilization before choosing it for a workload. Missed slots are
still counted and skipped; work never starts before its scheduled deadline.

Use `scheduling: 'precision'` in an arrival script's options or
`LOADSTRIDE_SCHEDULING=precision` in its env file. Both constant and ramping arrival modes
support it. Named scenarios select the policy inside each scenario; global
`--scheduling`/`LOADSTRIDE_SCHEDULING` settings are rejected for multiple scenarios.
Fixed-user executors do not accept this option. Revert with `--scheduling timer`.

`iterations` is the total across all virtual users, not iterations per user.
CLI flags override environment and script options. Specifying `--iterations` replaces a script's
duration, and `--duration` replaces its iteration count. `--rate` selects the
arrival-rate executor and removes the script's iteration limit. `--iterations`
selects the fixed-user executor and removes the script's arrival options.

To test your own target:

```sh
TARGET_URL=http://localhost:8080 node bin/loadstride.js run starter-kit/basic.js
```

The example expects `{ "ok": true }`; change its checks for your application.
The npm package provides the `loadstride` executable. Installed users run
`npx --no-install loadstride` from their application's directory.

## Browser recording and execution (optional)

The HTTP engine has no third-party runtime dependencies. Browser recording and
execution use optional Playwright and Acorn packages. Install them from this
checkout, followed by Chromium:

```sh
npm install --no-save playwright@1.65.1 acorn@8.15.0
npm run browser:install
```

These are optional peer dependencies; HTTP users do not need them. Browser
binaries are an additional download. Playwright 1.65.1/Chromium was validated
locally; Firefox/WebKit need their own browser installation and are not yet
validated here. Core tests run without these packages; `npm run test:browser`
runs the optional tests, including real Chromium. CI has a separate browser job.

Browser npm shortcuts (pass additional arguments after `--`):

| Command | Purpose |
| --- | --- |
| `npm run browser:install` | Install Chromium after the optional npm packages |
| `npm run browser:record -- <url> --out <flow.js>` | Record and generate a LoadStride browser script |
| `npm run browser:run -- <flow.js> [options]` | Execute a browser script |
| `npm run browser:import -- <recording.spec.js> --out <flow.js>` | Convert raw Playwright codegen output |
| `npm run browser:demo` | Run the bundled browser login example; save a new run under `reports/browser/` |
| `npm run test:browser` | Verify LoadStride's browser implementation; this is the regression suite |

`browser:run` accepts any script path and selects the browser engine explicitly.
It uses the regular env/config precedence; pass `--env-file .env.browser` or
`--no-env` as shown below. `browser:demo` skips env-file loading and uses the
example's dummy credentials, with shell variables and CLI overrides still available.

Start the included application in another terminal:

```sh
npm run demo:auth-server
```

Record directly from the command line; no editor extension is needed:

```sh
npm run browser:record -- http://127.0.0.1:3001 --out load-tests/browser-flow.js
```

The browser and Playwright Inspector open. Log in using `demo-user` /
`demo-password`, view the profile, and add a demo item. Add assertions in the
Inspector, then close the recording browser normally to finish. LoadStride converts the
recording and prints input variable names. Typed text is replaced with placeholders
in encounter order, such as `LOADSTRIDE_INPUT_1` and `LOADSTRIDE_INPUT_2`; other recorded values,
including URLs, selectors, assertions, selections, and file paths need review.
Do not assume the output is fully sanitized.

The file created by `loadstride record` is already a runnable LoadStride browser script; it does
not need another conversion. Review its actions, URLs, and assertions, then validate
one iteration with a visible browser. Configure the printed inputs (this example
assumes username and password were the first two typed inputs):

```sh
LOADSTRIDE_INPUT_1=demo-user LOADSTRIDE_INPUT_2=demo-password npm run browser:run -- \
  load-tests/browser-flow.js --no-env --vus 1 --iterations 1 --headed
```

After that passes, run a small headless load test and generate both reports:

```sh
LOADSTRIDE_INPUT_1=demo-user LOADSTRIDE_INPUT_2=demo-password npm run browser:run -- \
  load-tests/browser-flow.js --no-env --vus 2 --iterations 4 \
  --report-dir reports/manual
```

Open the HTML path printed by the CLI in your browser. Its neighboring JSON file
contains machine-readable results. Each `--report-dir` invocation creates a new
run directory, preserving earlier results. See [report output](docs/REPORTING.md).

To avoid entering inputs on every command, create a local `.env.browser` file:

```dotenv
LOADSTRIDE_ENGINE=browser
LOADSTRIDE_EXECUTOR=constant-vus
LOADSTRIDE_VUS=1
LOADSTRIDE_ITERATIONS=1
LOADSTRIDE_INPUT_1=demo-user
LOADSTRIDE_INPUT_2=demo-password
```

Run with that file and omit `--no-env`:

```sh
npm run browser:run -- load-tests/browser-flow.js --env-file .env.browser --headed
npm run browser:run -- load-tests/browser-flow.js --env-file .env.browser \
  --vus 2 --iterations 4 --report-dir reports/manual
```

Use fixed-user settings for browser mode. An existing API `.env` containing
arrival-rate/stage/scenario settings is incompatible; a dedicated `.env.browser`
keeps those settings separate. Shell environment values still take precedence over
env files. The local `.env.browser` file is covered by the existing `.env.*` ignore rule.

Each input can have a per-VU override, e.g. `LOADSTRIDE_INPUT_1_VU_2=demo-user-2`.
`TARGET_URL` or `--url` replaces the first recorded navigation; later explicit
navigation URLs remain recorded and must be reviewed before targeting another host.
The recorder does not overwrite an existing script. If recording is interrupted or
conversion fails, the incomplete destination is removed and the private raw
recording path is printed for recovery. Raw recordings can contain credentials.

Existing JavaScript from `playwright codegen --target playwright-test` can also be
converted without executing it:

```sh
npm run browser:import -- recordings/flow.spec.js --out load-tests/browser-flow.js
```

Conversion uses AST parsing and accepts a single generated async test with
`page`/`context` fixtures, `test`/`expect` imports, and optional service-worker
blocking configuration. Suites, hooks, custom imports/fixtures, device configuration,
and TypeScript require manual adaptation. Raw recordings are limited to 5 MiB.

For a ready-to-run flow without recording:

```sh
npm run browser:demo -- --vus 2 --iterations 4
```

This creates a new run directory under `reports/browser/` with JSON and HTML.
The example uses public dummy
credentials and selects `demo-user-<vu>` automatically. `LOADSTRIDE_DEMO_PORT=0 npm run
demo:auth-server` can start the demo on an available port; use the printed URL
with `--url`. An existing server on port 3001 is never stopped automatically.

Browser scripts export `options.engine = 'browser'` and an async default function:

```js
export const options = {
  engine: 'browser', vus: 1, iterations: 1, timeout: '15s',
  browser: { type: 'chromium', headless: true, processes: 1, session: 'iteration' },
  thresholds: { browser_req_failed: ['rate==0'], browser_page_errors: ['count==0'] },
};

export default async function ({ page, context, expect }) {
  await page.goto(process.env.TARGET_URL ?? 'http://127.0.0.1:3001');
  await expect(page.getByRole('heading', { name: 'LoadStride login recording demo' })).toBeVisible();
}
```

`expect` assertions throw on failure and fail the iteration. LoadStride `check`, `sleep`,
`metrics`, `session`, and the existing HTTP helper are also available. Browser
cookies/storage belong to Playwright contexts and are separate from the Node HTTP
cookie jar. Default `session: 'iteration'` creates a fresh browser context and
resets LoadStride session state each iteration. `session: 'vu'` retains the page, cookies,
storage, and LoadStride state for that VU; use explicit script logic to skip repeated login.
Failed iterations discard the browser context and reset that VU's LoadStride state.

Browser execution supports the fixed-user executor only, one workload, a default
ceiling of 20 VUs and 1–4 managed browser instances (default 1). Increase the
ceiling explicitly with `--browser-max-vus`, script `browser.maxVUs`, or
`LOADSTRIDE_BROWSER_MAX_VUS`; select instances with `--browser-processes`,
`browser.processes`, or `LOADSTRIDE_BROWSER_PROCESSES`. Each VU has its own context, while contexts
can share a browser instance. Browser instances may spawn multiple OS processes.
These caps are guardrails, not capacity claims. Arrival/ramping executors and
multiple scenarios are rejected for browser mode. Use `--headed` for visible replay.
`--engine browser` and `LOADSTRIDE_ENGINE=browser` select the engine explicitly.

For example, after measuring your workload on the generator machine:

```sh
node bin/loadstride.js run load-tests/browser-flow.js --no-env \
  --vus 50 --browser-max-vus 50 --browser-processes 2 --duration 30s \
  --report-dir reports/browser
```

The `calibrate` command measures browser workloads at increasing VU
levels and saves CPU/RAM evidence. `capacity` offers conditional hardware planning
estimates when repeated measurements support a resource model. See
[Browser capacity calibration](docs/BROWSER-CAPACITY.md) for commands, acceptance
criteria and limits. These controls were added in 0.2.0; 0.1.0 retains its original 20-VU cap.

Browser network metrics are distinct from `http_*` helper measurements:

| Metric | Meaning |
| --- | --- |
| `browser_reqs` | Observed completed/failed HTTP(S) browser requests |
| `browser_req_failed` | Fraction of observed requests with transport errors or statuses outside 200–399 |
| `browser_req_duration` | Request start to response end; monotonic observation fallback if browser timing is unavailable |
| `browser_data_received` | Encoded response body bytes reported by the browser; unavailable sizes contribute zero |
| `browser_navigation_duration` | Successful document-navigation request duration; excludes rendering completion |
| `browser_dom_content_loaded` | Navigation Timing DOMContentLoaded event end, relative to navigation start |
| `browser_page_errors` | Unhandled page JavaScript exceptions |

These metrics appear in console/JSON/HTML and can have thresholds. Browser assertions
are not automatically individual LoadStride checks; generated flows add one completion
check. Contexts close on iteration completion, failures, cancellation, and final
cleanup. Unfinished requests at context closure count as failed. Await the response
or visible application state that defines completion before returning. Service
workers are blocked; offline/service-worker behavior is outside this mode. Network
metrics do not include WebSockets, external APIRequestContext traffic, or Core Web
Vitals such as LCP/INP/CLS. DOMContentLoaded samples may be unavailable if a page is
closed before timing collection completes.

Generator event-loop diagnostics measure the Node process and exclude browser
process CPU/RSS. Browser VUs use substantially more resources than HTTP VUs; measure
the host and target before scaling. Browser startup is outside measured load time;
context creation and iteration-level closure are included in iteration time. Final
cleanup of retained VU contexts contributes to total elapsed load time. Arbitrary blocking user JS
still cannot be forcibly stopped in this shared Node process.

## Import a recorded login flow

Record a journey using the browser Network panel: enable Preserve log, clear old
requests, perform the flow, and export HAR. The importer runs locally and does not
visit the recorded URLs. Select one exact application host (include a nonstandard
port), then generate a script:

```sh
node bin/loadstride.js import har recordings/checkout.har --host shop.example.com \
  --out load-tests/checkout.js --login once-per-vu --login-steps 1
```

`--login-steps` counts the first **imported requests**, after filtering. Set it to
the whole login sequence (for example, a CSRF page plus the login POST). The
default `--login iteration` runs every request each iteration. `once-per-vu` skips
those initial steps after that VU's successful login. Failed flows clear their
session; a subsequent iteration logs in again. Automatic token refresh and retries
within a failed iteration are not implemented.

Captured cookies and response bodies are excluded. Recognized sensitive header,
query, JSON, and form fields become environment placeholders such as
`LOADSTRIDE_USERNAME` and `LOADSTRIDE_PASSWORD`. Raw text bodies become `LOADSTRIDE_BODY_<step>`.
Authorization headers use `LOADSTRIDE_AUTHORIZATION` unless explicit token extraction is
configured. This is heuristic redaction: review generated scripts for application
data and unrecognized secrets before sharing them. Import prints required variable
names and skipped-request counts. It refuses to overwrite an existing script.

Cookie login works through per-VU cookie storage. For bearer-token login, add
`--token-path access_token` (or a dotted path like `data.accessToken`); the last
login step must return that JSON field. Subsequent requests use the fresh bearer
token. LoadStride does not infer SSO, MFA, CAPTCHA, CSRF, or dynamic cart/order IDs.
Edit the generated `afterResponse(response, stepNumber, session)` hook and request
builders for those correlations. `session.state.values.LOADSTRIDE_CSRF_TOKEN`, for example,
can satisfy a generated placeholder on a later request.

Iteration `http` now stores response cookies separately for each VU and scenario.
`session.state` persists between that VU's iterations; `session.reset()` clears
both state and cookies. Setup/teardown HTTP contexts do not seed VU cookie sessions.
Cookies respect path, Secure, expiry, and deletion, but are restricted to the exact
response host even with a parent Domain attribute. Sibling-subdomain cookie sharing,
browser SameSite enforcement, and full browser cookie semantics are not emulated.
Each jar retains at most 300 cookies of at most 4 KiB each. Normal automatic
redirects capture cookies along the chain and strip explicit authorization/cookie
headers across origins; one helper call remains one measured request, with final
response bytes/status and full elapsed time. Imported flows instead use manual
redirects so every retained HAR step is measured separately.

Set credentials in your env file, then validate one iteration before increasing load:

```sh
node bin/loadstride.js run load-tests/checkout.js --vus 1 --iterations 1
node bin/loadstride.js run load-tests/checkout.js --rate 50 --max-vus 20 --duration 10s \
  --json reports/checkout.json --html reports/checkout.html
```

For distinct users, set `LOADSTRIDE_USERS_FILE=recordings/users.json`. Each JSON row uses
the placeholder names printed at import:

```json
[
  { "LOADSTRIDE_USERNAME": "test-user-1", "LOADSTRIDE_PASSWORD": "replace-me" },
  { "LOADSTRIDE_USERNAME": "test-user-2", "LOADSTRIDE_PASSWORD": "replace-me" }
]
```

VU 1 selects row 1, VU 2 row 2; supply enough rows for active VUs. Missing rows fail
rather than sharing credentials. Without this file, credentials come from env
variables and can be shared by VUs. `LOADSTRIDE_BASE_URL=https://staging.example.com`
replaces the original origin; it must not contain credentials, a path, or a query.

The first importer supports one host/origin per script and sequential HTTP(S)
requests, JSON and URL-encoded forms. It filters known static/non-API resources,
other hosts, and browser preflights; binary/multipart uploads are skipped. Redirects
are imported as individual steps and replayed with automatic following disabled.
Recorded timing, parallelism, browser rendering, WebSockets, and automatic dynamic
value extraction are not reproduced. Files are limited to 20 MiB/10,000 entries.
Review skipped requests: omitting a required step can invalidate the journey.

Try the included demo without your own recording:

```sh
npm run demo:auth-server
# In a second terminal:
node bin/loadstride.js import har starter-kit/login.har.json --host 127.0.0.1:3001 \
  --out load-tests/demo-login.js --login once-per-vu --login-steps 1
LOADSTRIDE_USERNAME=demo-user LOADSTRIDE_PASSWORD=demo-password node bin/loadstride.js run \
  load-tests/demo-login.js --no-env --vus 1 --iterations 2
```

You can also open `http://127.0.0.1:3001` to record login, profile, and add-item actions
in the browser. Dummy users `demo-user`, `demo-user-1`, etc. all use `demo-password`.
The demo is loopback-only and is not production authentication.
Repeated logins reuse one session per username with a sliding five-minute expiry,
so repeated iterations do not fill the store. The cap is 10,000 active distinct
users; extra users receive HTTP 503. Restart the demo server after a code update.

`recordings/` and `*.har` are ignored by Git. Keep recordings and real user data local.

## Configuration

The CLI automatically reads `.env` from your current working directory **before**
importing the test script. Precedence is CLI flags > shell environment > `.env` >
script options. Existing shell variables are preserved when loading the file.
The programmatic `run()` API takes explicit options and does not load `.env`.

```dotenv
TARGET_URL=https://your-app.example/api/health
LOADSTRIDE_EXECUTOR=constant-arrival-rate
LOADSTRIDE_RATE=50
LOADSTRIDE_MAX_VUS=20
LOADSTRIDE_DURATION=10s
LOADSTRIDE_TIMEOUT=10s
LOADSTRIDE_GRACEFUL_STOP=5s
```

For **10 concurrent virtual users** over 30 seconds, replace the workload settings
with these (remove or comment out `LOADSTRIDE_RATE`, `LOADSTRIDE_MAX_VUS`, and `LOADSTRIDE_ITERATIONS`):

```dotenv
TARGET_URL=https://your-app.example/api/health
LOADSTRIDE_EXECUTOR=constant-vus
LOADSTRIDE_VUS=10
LOADSTRIDE_DURATION=30s
```

For **100 total iterations** across 10 virtual users, replace the workload settings
with these (remove or comment out `LOADSTRIDE_DURATION`, `LOADSTRIDE_RATE`, and `LOADSTRIDE_MAX_VUS`):

```dotenv
TARGET_URL=https://your-app.example/api/health
LOADSTRIDE_EXECUTOR=constant-vus
LOADSTRIDE_VUS=10
LOADSTRIDE_ITERATIONS=100
```

`VUs` means concurrent users, not users per second. `LOADSTRIDE_RATE` is iteration starts
per second. `LOADSTRIDE_MAX_VUS` caps active iterations in arrival mode; `LOADSTRIDE_VUS` sets the
fixed-user count. These modes are alternatives; avoid mixing their settings.

| Environment variable | CLI flag | Meaning |
| --- | --- | --- |
| `TARGET_URL` | `--url` | Target URL used by the included example scripts |
| `LOADSTRIDE_EXECUTOR` | `--executor` | Fixed or ramping user/arrival executor |
| `LOADSTRIDE_ENGINE` | `--engine` | `http` (default) or optional `browser` |
| `LOADSTRIDE_STAGES` | `--stages` | JSON array of duration/target stages |
| `LOADSTRIDE_START_VUS` | `--start-vus` | Initial ramping user count (default 0) |
| `LOADSTRIDE_START_RATE` | `--start-rate` | Initial ramping arrival rate (default 0) |
| `LOADSTRIDE_VUS` | `--vus` | Fixed concurrent users; fallback cap in arrival mode |
| `LOADSTRIDE_RATE` | `--rate` | Arrival-mode iteration starts per second |
| `LOADSTRIDE_MAX_VUS` | `--max-vus` | Arrival-mode concurrency cap |
| `LOADSTRIDE_SCHEDULING` | `--scheduling` | Arrival policy: `timer` (default) or experimental `precision` |
| `LOADSTRIDE_DURATION` | `--duration` | Scheduling duration, such as `30s` |
| `LOADSTRIDE_ITERATIONS` | `--iterations` | Total iterations in fixed-user mode |
| `LOADSTRIDE_TIMEOUT` | `--timeout` | HTTP request timeout |
| `LOADSTRIDE_GRACEFUL_STOP` | `--graceful-stop` | Allowed drain period after the duration |

Select another file with `--env-file staging.env`. Missing `.env` is allowed;
a missing explicit file is an error. Use `--no-env` to skip file loading (shell
variables still apply). A blank `LOADSTRIDE_` value is ignored. The file format supports
single-line values, comments, optional `export`, and single or double quotes;
shell commands and variable interpolation are not executed. `.env` is git-ignored;
`.env.example` is included as the shareable template.

When invoking the source directly with an explicit env file, put `--` before the
script path so Node's own `--env-file` parser leaves the option to LoadStride:

```sh
node -- bin/loadstride.js run starter-kit/basic.js --env-file staging.env
```

The npm shortcuts and installed executable include this argument boundary
automatically.

URLs remain part of script logic: custom scripts must use `process.env.TARGET_URL`
if they should honor `.env` or `--url`. Thresholds, request bodies, authentication,
and multi-request workflows remain in the JavaScript test file.

## HTML reports

The npm load-test shortcuts generate JSON and a standalone HTML report. The HTML
contains summary cards, latency percentile bars, threshold results, HTTP status
counts, drop reasons, check and iteration failures, generator diagnostics,
per-endpoint breakdowns, and named transaction timing/results.
It works offline, adapts to screen width and system dark mode, and can be printed.
It is a built-in LoadStride report; Allure integration is not implemented.

Compare two saved JSON run reports from a source checkout:

```sh
npm run report:compare -- reports/baseline/report.json reports/current/report.json --html reports/comparison.html
```

The optional `--html` flag saves the same comparison as a standalone page you can open offline or archive in Jenkins. Console output is available with either form.

The installed CLI accepts `loadstride compare <baseline.json> <current.json> [--html comparison.html]`. The
table shows overall p95 and p99 request latency, requests per second, and request
failure rate. Change is current minus baseline. Failure-rate changes use
percentage points (pp). Runs with no requests show latency and failure rate as
`n/a`. The command flags differences in recorded workload settings. Use the same
script, target and test environment for a meaningful performance comparison.
A successful comparison exits 0 regardless of the direction of change.

In this checkout, label runs you want to track over time. With the demo auth server running:

```sh
npm run test:transactions -- --test-name checkout-api --environment staging
```

Repeat the run, then use **Compare runs** or **Run trends** in the report server.
Trends group the ten most recently saved runs by test name and environment, with links to individual reports. See [report history](docs/REPORT-SERVER.md#comparison-and-trends).

To browse completed reports locally:

```sh
npm run report:serve
```

Open `http://127.0.0.1:8080`. For company-network access:

```sh
npm run report:serve -- --host 0.0.0.0 --port 8080
```

Teammates use the report machine's reachable hostname/IP. The default is
loopback-only; persistent shared hosting can use your company's authenticated
reverse proxy. The server groups saved runs by UTC date, newest first, with
expandable date sections, search/date filters, and 50 runs per page. It serves
report files read-only. Script location is independent of output location: use
`--report-dir` to save runs beneath the directory selected by `report serve`.
See [report-server setup](docs/REPORT-SERVER.md).

For Jenkins, use the [pipeline example](starter-kit/ci/Jenkinsfile) and
[integration guide](docs/JENKINS.md). `--html-external-css` creates a CSS sidecar
for Jenkins' content policy; default HTML output remains self-contained.

For a custom script:

```sh
node bin/loadstride.js run my-test.js --json results.json --html results.html
```

Reports are written for completed runs, including failed thresholds and interrupted
runs that return a summary. Configuration and hook errors do not produce a report.
Charts show aggregate results, not time-series history or individual request traces.
Reports do not embed `.env`, request headers, or response bodies. Endpoint labels
include URL origins and paths by default, excluding query strings, fragments, and
URL credentials. Set a request `name` when a path contains sensitive or dynamic
values. Explicit names, script titles, and retained error messages are displayed
with HTML escaping; review them before sharing a report.

## Endpoint and transaction metrics

Requests automatically appear under **HTTP endpoints** or **Browser endpoints**.
Use a stable HTTP request name to combine dynamic paths:

```js
await http.get(`${base}/products/${id}`, { name: '/products/:id' });
```

Measure a business step with the iteration context's `transaction` helper:

```js
await transaction('checkout', async () => {
  const response = await http.post(`${base}/cart`, body, { name: '/cart' });
  check(response, { 'cart updated': r => r.status === 201 });
});
```

For a complete API example, run `npm run demo:auth-server`, then
`npm run test:transactions` in another terminal. The browser demo includes the
same login/profile/cart transaction steps. Both JSON and HTML show counts,
failure rates, and latency distributions. A transaction fails on thrown errors or
failed checks; request statuses need assertions. Nested timing is inclusive.
See [metrics breakdowns](docs/METRIC-BREAKDOWNS.md) for the complete contract,
JSON fields and bounded-label behavior.

Use `options.scopedThresholds` to enforce individual endpoint or transaction limits:

```js
scopedThresholds: [
  { scope: 'endpoint', source: 'http', method: 'POST', name: '/api/login',
    thresholds: { duration: ['p(95)<500'], failures: ['rate==0'] } },
  { scope: 'transaction', name: 'checkout',
    thresholds: { duration: ['p(99)<2000'], failures: ['count==0'] } },
]
```

All configured rules must pass. Missing names fail with `No matching samples`;
scoped checks without observations also fail. Names used by rules reserve slots
within the existing label limits so their measurements remain complete. See the
[scoped threshold guide](docs/SCOPED-THRESHOLDS.md) for metric fields, matching,
scenario behavior, and runnable examples.

## Write a test

```js
export const options = {
  vus: 10,
  duration: '30s',
  timeout: '5s',
  gracefulStop: '5s',
  thresholds: {
    http_req_duration: ['p(95)<200', 'p(99)<500'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate==1'],
    iteration_errors: ['count==0'],
  },
};

export async function setup({ http, signal }) {
  // Obtain shared test data before the measured load phase.
  return { baseURL: process.env.TARGET_URL ?? 'http://127.0.0.1:3000' };
}

export default async function ({ http, check, sleep, vu, iteration, data, signal }) {
  const response = await http.get(data.baseURL);
  check(response, {
    'status is 200': r => r.status === 200 && !r.error,
    'response is valid': r => r.json().ok === true,
  });
  await sleep(0.1); // Seconds, like k6.
}

export async function teardown(data, { http, signal }) {
  // Optional cleanup after the load phase.
}
```

Await every request and sleep. Check predicates are synchronous. `vu` is a
one-based worker ID; `iteration` is a zero-based, globally unique iteration index.
In arrival mode it is the scheduled slot index, so dropped slots leave gaps.
Setup returns data shared by all workers. Setup and teardown requests are excluded
from the report. Hooks receive `http` and `signal`, run once, and hook failures
surface as runtime errors. After cancellation their signal is already aborted.

Virtual users share the Node.js process and module state. They are concurrent
async workers, not isolated JavaScript runtimes. Use the `vu` ID to manage separate
user data. CPU-intensive or blocking scripts reduce everyone's scheduling capacity.

## HTTP API

- `await http.get(url, options)`
- `await http.post(url, body, options)`
- `await http.put(url, body, options)`
- `await http.patch(url, body, options)`
- `await http.del(url, options)`
- `await http.request(method, url, options)`

Options include `name` (endpoint grouping label), `headers`, `body`, `timeout` (milliseconds), `signal`,
`redirect` (native fetch policy), and `maxBodyBytes` (default 1 MiB).
Serialize JSON explicitly and supply its content type:

```js
const response = await http.post(url, JSON.stringify({ name: 'loadstride' }), {
  headers: { 'content-type': 'application/json' },
  timeout: 2000,
});
```

Responses expose `status`, `headers`, `body`, `bytes`, `duration` (milliseconds),
`bodyTruncated`, `error`, and `json()`. Network failures and timeouts return a
response with an error rather than throwing. A partial response can have a
nonzero status and an error; include `!r.error` when checking success.

All response bytes are consumed and timed, but only the configured body limit
is retained. `json()` rejects truncated bodies. `maxBodyBytes: 0` disables body
capture. Bytes represent decoded response payload, not network wire bytes.
Native fetch handles redirects and connection pooling; intermediate redirect
responses are not separate request samples. Automatic cookie jars and per-user
connection pools are not yet provided.

## Metrics and pass/fail

| Metric | Fields | Meaning |
| --- | --- | --- |
| `http_reqs` | `count`, `rate` | Requests and requests per second |
| `http_req_duration` | `min`, `avg`, `max`, `p(50)`, `p(95)`, `p(99)` | Full request latency in milliseconds |
| `http_req_failed` | `count`, `rate` | Transport errors or final HTTP status outside 200–399 |
| `iterations_started` | `count`, `rate` | Iteration functions started, including errors or cancellations |
| `dropped_iterations` | `count`, `rate` | Arrival slots skipped due to capacity or scheduling delays |
| `scheduling_delay` | `min`, `avg`, `max`, `p(50)`, `p(95)`, `p(99)` | Delay from scheduled slot to dispatch, in milliseconds; arrival mode only |
| `iteration_duration` | `min`, `avg`, `max`, `p(50)`, `p(95)`, `p(99)` | Whole iteration duration, including sleeps, exceptions, and cancellation, in milliseconds |
| `iterations` | `count`, `rate` | Successfully completed iteration functions |
| `iteration_errors` | `count` | Iteration exceptions, excluding cancellation |
| `checks` | `passed`, `failed`, `rate` | Predicate results and fraction passing |
| `data_received` | `bytes`, `rate` | Decoded response bytes and bytes per second |

Rates use elapsed load time, including the drain period. Failed and timed-out
requests are included in latency statistics. Percentiles come from Node's bounded
HDR histogram and have quantization error; they are not exact stored-sample
percentiles. No requests means no latency observations, so latency thresholds fail.
A request can satisfy a custom check and still count as an HTTP failure.
Scheduling-delay thresholds also fail when there are no dispatch observations.

Thresholds accept `<`, `<=`, `>`, `>=`, and `==` against nonnegative numeric values.
All configured thresholds must pass. Without thresholds, request/check failures
and dropped iterations are reported but do not independently fail a run. Uncaught iteration errors
always fail a run. Include `checks: ['rate==1']` and a request failure threshold
when these should gate CI. In arrival mode, add `dropped_iterations: ['count==0']`
to fail CI when the requested workload could not be delivered.

The report also includes a status-code breakdown, up to ten error messages,
event-loop utilization, and p99 event-loop delay. These generator diagnostics
help assess saturation; they do not guarantee that the generated load is accurate.

CLI exit codes: `0` passed, `1` threshold or iteration failure, `2` configuration,
hook, or runtime error, `130` cancellation or expired graceful stop.

## Scheduling and cancellation

Four executors are available:

- `constant-vus` (default): a **closed model**. Each of `vus` workers starts its
  next iteration after the previous one finishes. Slower responses lower the
  achieved iteration rate. Supports a duration or a total iteration count.
- `constant-arrival-rate`: an **open model**. Attempts `rate` iteration starts per
  second independently of iteration completion, for `duration`. At most `maxVUs`
  iterations are active. The cap defaults to `vus` (which defaults to one).
- `ramping-vus`: changes the concurrent-user target linearly through configured stages.
- `ramping-arrival-rate`: changes iteration starts per second linearly through stages,
  independently of completion, with a fixed `maxVUs` cap.

Supplying `rate` in script options selects arrival mode unless `executor` is
explicit. An explicit `constant-vus` with arrival options is a configuration error.
Arrival mode requires an integer rate from 1 to 1,000,000 and a duration; the
validation ceiling is not a throughput guarantee. `maxVUs` accepts 1 to 100,000.

```js
export const options = {
  executor: 'constant-arrival-rate',
  rate: 50,
  maxVUs: 20,
  duration: '10s',
  thresholds: { dropped_iterations: ['count==0'] },
};
```

Slot zero is due at the start. Slots occur every `1000 / rate` milliseconds
strictly before the duration deadline, giving `ceil(duration_ms * rate / 1000)`
planned slots. If no VU is free, the slot is a **capacity drop**. When the scheduler
is late by one or more complete slots, it counts older slots as **scheduler drops**
and considers only the latest due slot. It never queues dropped work for replay.
The latest slot can itself be a capacity drop.

Scheduling-delay samples cover dispatched iterations only; missed slots appear
in drop counters. Latency metrics do not include dropped iterations or their waiting
time, so assess latency alongside drops and achieved throughput. Node timer
precision limits high rates; this implementation deliberately avoids busy-waiting.

The JSON `scheduler` object contains `plannedIterations`, `consideredIterations`,
`peakVUs`, and `droppedByReason` (`capacity`, `scheduler`). For a completed arrival
window, `iterations_started.count + dropped_iterations.count` equals planned
iterations. On cancellation, future unconsidered slots are not counted as drops.
Arrival runs keep the full duration window and then drain active work; completed
iteration rates therefore need not equal the configured start rate.

Duration-based runs stop starting iterations at the deadline, allow in-flight
work to finish for `gracefulStop`, then abort built-in HTTP requests and sleeps.
Fixed-iteration runs finish after the total scheduled work completes. Ctrl+C and
SIGTERM abort immediately. Cancellation is cooperative: custom async work must
observe `signal`, and blocking or never-settling user functions cannot be forcibly
stopped in this single-process engine. Request timeouts default to ten seconds.

## Ramp-up stages

Start the demo target if using localhost, then run:

```sh
npm run test:ramp
```

This reads `.env.ramp.example` (instead of `.env`) and generates JSON and HTML
reports. It ramps from 0 to 10 VUs over 10 seconds, holds 10 for 10 seconds, then
ramps down to 0 over 10 seconds. Edit the target URL and stages in that file, or
copy it to a separate file and use `npm run test:ramp -- --env-file staging.env`.
The HTML report includes a chart and table of configured stages.

```dotenv
LOADSTRIDE_EXECUTOR=ramping-vus
LOADSTRIDE_START_VUS=0
LOADSTRIDE_STAGES='[{"duration":"10s","target":10},{"duration":"10s","target":10},{"duration":"10s","target":0}]'
```

For iteration starts per second, replace these settings with:

```dotenv
LOADSTRIDE_EXECUTOR=ramping-arrival-rate
LOADSTRIDE_START_RATE=0
LOADSTRIDE_MAX_VUS=20
LOADSTRIDE_STAGES='[{"duration":"10s","target":50},{"duration":"10s","target":50},{"duration":"10s","target":0}]'
```

Remove fixed-mode `LOADSTRIDE_RATE`, `LOADSTRIDE_DURATION`, and `LOADSTRIDE_ITERATIONS` settings when
using stages, and remove `LOADSTRIDE_START_VUS` when selecting arrival-rate ramps.
Stage durations sum to the scheduling duration; targets are nonnegative integers.
A stage with the same target as the previous stage holds that load. Target zero
can pause load, and a later stage can resume it. The previous target is the next
stage's starting point. Up to 1,000 stages are accepted.

In user ramps, the linear target is rounded to the nearest integer. New workers
are activated on a controller tick (at most once every 20 ms under normal scheduling).
Each worker checks the current target before beginning its next iteration. During
ramp-down, in-flight iterations finish, so active users may temporarily exceed the
reduced target. VU IDs are reused without overlapping iterations for the same ID.

Arrival ramps integrate the piecewise linear rate to derive scheduled starts across
all stages. They use the same no-replay and drop-accounting policy as constant arrivals.
If integrated demand is `A` iterations, there are `ceil(A)` planned slots, indexed
from zero; slot zero is due at the onset of the first positive-rate segment. All-zero
profiles schedule no iterations. Zero-rate plateaus schedule no new work. Drops still
occur if generator scheduling or the concurrency cap cannot deliver the target.

CLI `--stages` accepts the same JSON array; `--executor` selects its units. For example:

```sh
npm run test:ramp -- --stages '[{"duration":"2s","target":5},{"duration":"2s","target":5},{"duration":"2s","target":0}]'
```

Use stages instead of `--duration` in ramping mode. `--rate` or `--iterations` switches
back to a fixed workload and removes the inherited stages. The report's stage chart
is the configured plan, not observed history; run metrics remain aggregate.

## Multiple scenarios and custom metrics

With the demo server running:

```sh
npm run test:scenarios
```

This reads `.env.scenarios.example` and runs concurrent browsing, login, and delayed
checkout workloads defined in `starter-kit/scenarios.js`. JSON and HTML include each
scenario plus an overall result; HTML scenario panels can be expanded for their
metrics, stages, custom metrics, checks, and thresholds.

Each scenario chooses an exported function with `exec`. Its workload uses any of the
four existing executors. `startTime` delays its start relative to the load phase
(default zero). A default function is optional when every scenario specifies a
named function. Programmatic callers can also pass a function as `exec`.

```js
export const options = {
  customMetrics: {
    checkout_failures: 'counter',
    checkout_success: 'rate',
    checkout_time: 'trend',
  },
  thresholds: { checkout_failures: ['count==0'] }, // Overall thresholds.
  scenarios: {
    browsing: { exec: 'browse', rate: 50, maxVUs: 20, duration: '30s' },
    checkout: {
      exec: 'checkout', vus: 5, iterations: 100, startTime: '2s',
      thresholds: { checkout_success: ['rate==1'], checkout_time: ['p(99)<500'] },
    },
  },
};

export async function browse({ http }) {
  await http.get(process.env.TARGET_URL);
}

export async function checkout({ http, metrics, scenario, vu, iteration, data }) {
  const response = await http.get(process.env.TARGET_URL);
  let success = false;
  try { success = !response.error && response.status === 200 && response.json().ok === true; } catch {}
  metrics.checkout_success.add(success);
  metrics.checkout_failures.add(success ? 0 : 1);
  metrics.checkout_time.add(response.duration);
}
```

Top-level `thresholds` evaluate the merged result. Thresholds inside a scenario
apply only to that scenario. Any scenario interruption, iteration error, or failing
scenario/overall threshold fails the run. Other scenarios continue through a local
failure; a scenario's expired graceful stop cancels its own work. External cancellation
stops active work and prevents delayed scenarios from starting. All scenario
configuration and execution functions are validated before setup or traffic.

`setup` and `teardown` execute once for the whole test. Setup data is shared by all
scenarios, and hook requests stay outside measured load. Iteration context includes
`scenario` (its name) and scoped `metrics`. VU IDs and iteration indices are local to
each scenario; use `(scenario, vu)` when identifying a user. All scenarios still
share one process, module state, and fetch connection pooling.

Common `timeout`, `gracefulStop`, and `customMetrics` may be declared at the top level.
Scenario values override these defaults. Global workload settings (`rate`, `vus`,
`duration`, etc.) are rejected when using `scenarios`; declare them inside each
scenario instead. The dedicated env file avoids the single-workload `.env` defaults.
Use `--url` to override its target, and optionally `LOADSTRIDE_SCENARIOS` containing a JSON
object to replace the scenario map. Function names in that JSON must match script
exports. Per-scenario `customMetrics` can add definitions; a shared name must have
the same type in every scenario. Limits: 50 scenarios and 100 distinct custom metrics.

| Custom type | Recording API | Summary and threshold fields |
| --- | --- | --- |
| `counter` | `.add(nonnegativeSafeInteger)` | `count` (sum), `rate` (sum per second) |
| `rate` | `.add(boolean)` | `count`, `passed`, `failed`, `rate` (fraction true) |
| `trend` | `.add(nonnegativeMilliseconds)` | `min`, `avg`, `max`, `p(50)`, `p(95)`, `p(99)` |

Names must begin with a lowercase letter and contain lowercase letters, digits, or
underscores, up to 64 characters. Built-in metric names are reserved. Record through
`metrics.<name>.add(value)`; invalid values throw an iteration error. Trend values
use bounded histograms with nanosecond quantization and support values up to
`Number.MAX_SAFE_INTEGER / 1e6` milliseconds. Rate/trend thresholds fail without
observations; a counter threshold can pass at zero. Custom metrics also work in
ordinary single-workload scripts.

Aggregate latency and trend percentiles use merged histograms, not averages of
scenario percentiles. Aggregate counter/throughput rates use total elapsed load time,
including delays and drain; scenario rates use their own elapsed load time. Boolean
rates pool observations. Overall peak VUs is measured concurrently, not the sum of
per-scenario peaks. Generator diagnostics describe the shared process, so scenario
measurement intervals can include work from other scenarios.

Live progress summarizes overall counts and active scenarios. Programmatic progress
snapshots also include a `scenarios` array with each workload's status and counters.
When iteration-based scenarios are present, aggregate percentage averages scenario
progress because no fixed total duration is known. JSON scenario result `startTime`
is in seconds; normalized options use milliseconds like other engine durations.

## Console summary

After each run, LoadStride prints an aligned metric table with named check outcomes, total
received payload, request latency, iteration duration, counts/rates, observed peak
active VUs, configured concurrency, arrival drops, and generator diagnostics.
Latency and iteration rows show avg/min/median/max/p95/p99 in milliseconds. Iteration
duration includes the full function, including sleeps and failed or aborted attempts.
The `iterations` counter still counts successful completions only.

Named checks are included in JSON as `checkResults`. The first 100 distinct names
are retained; additional names are combined into one overflow row while all checks
continue contributing to aggregate totals. `peakVUs` records the highest observed
number of in-flight iteration functions, independently of the configured cap.

Values use cyan in interactive terminals, successful checks use green, and failed
checks or thresholds use red. Logs stay plain text, and `NO_COLOR=1` disables color.
The final done/interrupted bar reflects elapsed load time or started iteration count;
it is separate from the pass/fail result. Network-phase timings (DNS, connection,
TLS, send, wait, receive) and transmitted bytes are not currently instrumented and
are omitted. Received bytes remain decoded response payload rather than wire bytes.

## Live terminal progress

Every test run starts with a LoadStride ASCII banner and the script, executor, duration or
iteration count, concurrency settings, and report destinations. The banner uses
cyan in interactive terminals and plain text in logs. Set `NO_COLOR=1` to disable
color. Help and version commands keep their compact output.

The npm load-test commands automatically show live progress in interactive terminals.
Updates are written to stderr once per second and refresh a single line, showing
elapsed time, percentage, active VUs, request counts, recent request rate, failures,
drops, the current target, and the stage where applicable. Long lines are shortened
to the terminal width. Fixed-iteration progress uses started iterations; 100% does
not imply that all work has finished or that thresholds passed.

Duration-based runs show **draining** after the scheduling deadline while active
iterations finish. The final summary and reports still determine pass/fail. For
ramping workloads, targets are the configured values while active VUs are measured
in-flight iteration functions. Requests per second is calculated since the preceding
update, rather than averaged over the entire run. Progress is best effort: a blocked
event loop can delay display updates as well as load scheduling.

```sh
npm run test:load -- --progress plain # Newline updates for logs / CI
npm run test:ramp -- --progress off  # Final summary only
```

`--progress auto` is the default and suppresses progress when stderr is redirected
or piped. `plain` prints newline updates without terminal escape sequences; `off`
disables updates. Set `LOADSTRIDE_PROGRESS=plain` or `off` in `.env` or the shell to choose
a default; a CLI flag takes priority. Stdout retains the final summary. If test
scripts print frequently, use plain mode or disable live progress.

The engine also supports synchronous progress callbacks:

```js
import { run } from 'loadstride';
const result = await run(scenario, {}, {
  progressInterval: 1000, // Milliseconds; minimum 100.
  onProgress(snapshot) {
    console.log(snapshot.phase, snapshot.activeVUs, snapshot.requests);
  },
});
```

Callbacks receive setup, running/draining, optional teardown, and final
finished/interrupted snapshots. A callback exception aborts cooperative work and
surfaces as a runtime error. No timer is created when no callback is configured;
progress snapshots are not retained in reports and are not time-series history.

## Accuracy and capacity benchmarks

Run from a source checkout, one command at a time:

```sh
npm run bench:accuracy
npm run bench:capacity
```

Each starts separate local target and generator processes, excludes warmup traffic,
and writes a new JSON/HTML report under `reports/benchmarks/`. No `.env` or demo server
is needed. Accuracy validates counts, bytes, known failures, streamed response timing,
and histogram percentiles. Capacity sweeps requested rates and records delivery,
latency, drops, CPU, memory, and event-loop pressure for both processes.

```sh
npm run bench:capacity -- --rates 100,250,500,1000 --duration 3s --repeats 3 --max-vus 128 --delay 10 --payload 4096
```

The highest rate meeting the recorded delivery/headroom criteria across every repeat
is an observation for that host and workload, not a universal maximum. Capacity
saturation itself does not fail the command; accounting mismatches do. Keep other
heavy tasks stopped during measurement. Benchmark scripts are maintainer tooling
in the source checkout and are not shipped as part of the runtime npm package.
See [benchmarks/README.md](benchmarks/README.md) for exact criteria, percentile
conventions, resource sampling, exit codes, and limitations.

## Development

```sh
npm test
npm run package:check
```

Tests use a real localhost HTTP target to verify concurrency, iteration accounting,
request timeouts, errors, response capture, cancellation, thresholds, and CLI reports.
Deterministic clock tests cover arrival slots, missed deadlines, caps, and drop
accounting without depending on machine speed.
Hosted CI passed Node.js 20, 22, and 24 tests/package checks on Linux/macOS and a
separate Linux Chromium job for commit `3049576`; see the
[verified run](https://github.com/amiya-pattnaik/loadstride/actions/runs/47595480968).
This is regression evidence for those tested environments, not a throughput
comparison. See the [preview plan](docs/PREVIEW-PLAN.md) for external trials.

## Roadmap

Completed: fixed and ramping user/arrival executors, drop accounting, HTML/JSON and
console reports, live progress, multiple scenarios, custom metrics, HAR import with
authenticated replay, optional Playwright recording/browser execution, and a
separate-process accuracy/capacity benchmark harness. Endpoint summaries and
isolated, nested transaction timing with scoped pass/fail rules are also implemented.
Read-only report hosting and a Jenkins publication example are available.

1. Improve measured scheduler limits and expand benchmark workloads and repeat durations.
2. General metric tags and exporters; report comparisons and historical time-series data.
3. Worker-thread/process execution with isolated user state and merged measurements.
4. Reproducible comparisons against other tools with equivalent workload and transport settings.
5. Additional protocols, distributed workers, and expanded browser workloads/metrics.

Contributions should prioritize measurement correctness and reproducible tests
before throughput claims. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). No hosted service is required; execution and reports stay local.
