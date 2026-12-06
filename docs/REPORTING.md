# Report output

```sh
node bin/loadstride.js run load-tests/api.js --report-dir reports/api
```

Each completed run creates a new directory:

```text
reports/
  api/run-<UTC timestamp>-<unique suffix>/report.json
                                       report.html
  arrival/run-.../
  ramp/run-.../
  scenarios/run-.../
  browser/run-.../
  transactions/run-.../
  benchmarks/accuracy-.../
             capacity-.../
  archive/root-.../       Reports previously generated at the project root
```

The random suffix prevents collisions even when runs finish at the same time.
The CLI prints absolute JSON and HTML paths. Open the HTML file directly in a
browser; it works offline. JSON provides machine-readable results. Threshold and
iteration failures still produce reports; configuration errors do not produce a
completed-run report. Interrupted runs produce reports when the engine can return
a partial result; forced termination cannot guarantee output.

`test:load`, `test:arrival`, `test:ramp`, `test:scenarios`, `test:transactions`, and `browser:demo` use
these directories automatically. `browser:run` accepts `--report-dir` explicitly.
Direct CLI runs remain terminal-only unless an output flag is supplied.

For exact filenames, use `--json reports/custom/result.json` and/or
`--html reports/custom/result.html`. Parent directories are created automatically;
explicit filenames overwrite earlier files at those paths. Do not combine these
flags with `--report-dir`. To replace an npm shortcut's output policy, invoke the
CLI directly rather than appending incompatible output flags.

Generated reports and recordings are ignored by Git and excluded from the npm
package. No automatic retention/deletion policy is applied; archive or remove old
results as needed. Browser metrics and HTTP helper metrics have distinct meanings;
see the README before comparing them. These are aggregate run reports, not a
time-series dashboard or Allure integration.

The console, JSON, and HTML include endpoint and transaction breakdowns; see
[metric breakdowns](METRIC-BREAKDOWNS.md) for labels, timing, failure rules, and limits.

Browse completed runs with `npm run report:serve` at `http://127.0.0.1:8080`.
See [report-server hosting](REPORT-SERVER.md) for company-network binding, limits,
and access policy, or [Jenkins](JENKINS.md) for build-page publication.

`--html-external-css` alongside `--html` or `--report-dir` writes
`<HTML filename>.css` and references that file from the report. Both files must stay
together. This is useful for Jenkins' same-origin stylesheet policy. It does not
alter JSON or create Allure results.
