# Starter kit

These are reference workloads and local targets shipped with loadstride. Copy a workload
into `load-tests/` and edit its URL, checks, and thresholds for your application.
Scripts can be passed to the CLI from any directory. The old `examples/` directory
has been renamed to `starter-kit/`; update saved commands accordingly.

| File | Purpose |
| --- | --- |
| `basic.js` | Fixed concurrent users and latency/error thresholds |
| `arrival-rate.js` | Constant iteration starts per second with a concurrency cap |
| `ramp.js` | Ramping load profile |
| `scenarios.js` | Multiple named HTTP workloads |
| `browser-login.js` | Playwright login/profile/cart flow |
| `transactions.js` | API login/profile/cart with named endpoints and nested transactions |
| `server.js` | Minimal HTTP target on port 3000 |
| `auth-server.js` | Shopping/login demonstration UI and APIs on port 3001 |
| `demo-sessions.js` | Bounded, per-user demo sessions with expiry and token reuse |
| `login.har.json` | Synthetic HAR input for the HTTP importer |
| `ci/Jenkinsfile` | Jenkins pipeline: preserve test failures and publish HTML/JSON/CSS |

From the source checkout, start `npm run demo:server` in one terminal, then:

```sh
node bin/loadstride.js run starter-kit/basic.js --no-env --iterations 10 --report-dir reports/starter
```

For browser installation, recording, and execution, follow the
[browser guide in the README](../README.md#browser-recording-and-execution-optional).
The servers are development fixtures, not production applications.
