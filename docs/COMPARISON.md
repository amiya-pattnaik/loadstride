# Where LoadStride fits

External references reviewed November 26, 2026; LoadStride feature status updated
December 5, 2026. This is a capability guide, not a performance ranking.
LoadStride 0.2.0 is an early release for teams wanting editable Node.js workloads, local HTTP
load generation, optional Playwright flows, and offline reports in one repository.
Node's async I/O is an implementation choice, not evidence of higher throughput.

| Area | LoadStride today | Established alternatives |
| --- | --- | --- |
| Authoring | Native JavaScript async functions; env and CLI configuration | JMeter offers a test-plan GUI and scripting; k6 provides scripted workloads |
| HTTP workloads | Fixed, ramping, arrival-rate, named scenarios; checks and thresholds | JMeter and k6 have broader established tooling and integrations |
| Browser flows | Optional Playwright recorder/importer; Chromium; fixed VUs, one workload; configurable ceiling (default 20); macOS/Linux calibration and conditional resource estimates | k6 has a browser module with frontend metrics; LoadRunner has browser-oriented TruClient protocols |
| Recording and login | HAR import, cookies, user data, explicit token extraction; review correlation manually | JMeter provides recording and response extractors; complex sessions still require test design |
| Reporting | Console, offline HTML/JSON, scoped thresholds, endpoint/transaction summaries, shared read-only report server and Jenkins example | Other tools offer broader dashboards, plugins, and external integrations |
| Distributed execution | One Node process; no worker coordinator | JMeter supports remote engines; k6 Operator coordinates Kubernetes test jobs |
| Protocol breadth | HTTP/HTTPS and browser flows | JMeter also supports JDBC, JMS, FTP and other protocols; commercial suites offer additional protocol families |
| Maturity | Early 0.x release; hosted Linux/macOS/Chromium CI and local benchmark evidence | Established alternatives have much broader operational experience and ecosystems |

Primary references: [JMeter capabilities](https://jmeter.apache.org/),
[JMeter distributed testing](https://jmeter.apache.org/usermanual/jmeter_distributed_testing_step_by_step.html),
[k6 browser](https://grafana.com/docs/k6/latest/using-k6-browser/),
[k6 distributed tests](https://grafana.com/docs/k6/latest/testing-guides/running-distributed-tests/),
[LoadRunner TruClient](https://admhelp.microfocus.com/vugen/en/26.1/help/WebHelp/Content/TruClient/p_truclient_protocol.htm).
Commercial and hosted features have their own licensing and deployment conditions;
they are not all part of a standalone open-source installation.

Artillery is another direct alternative for JavaScript teams: its
[Playwright engine](https://www.artillery.io/docs/playwright) already provides
browser load testing. Native Node.js/Playwright support alone does not distinguish
LoadStride; the preview focuses on approachable local workflows and reports users
can host themselves. No comparative usability or performance advantage has yet
been established through external trials.

LoadStride currently lacks general metric tags and streaming exporters,
distributed workers, automatic correlation, Core Web Vitals, and DNS/TCP/TLS phase
timings. Browser process resource use is not included in generator resource metrics.
Use established tooling when those are requirements.

Before claiming a speed, accuracy, memory, or maximum-VU advantage, publish matched
scripts and independently hosted targets, workload/payload/connection settings,
hardware and versions, repeated runs, error and dropped-work counts, and generator
CPU/memory/event-loop pressure. The existing LoadStride capacity reports characterize this
engine under specific local conditions; they do not compare it with competitors.

Endpoint and transaction summaries are implemented; see [their guide](METRIC-BREAKDOWNS.md).
Scoped endpoint/transaction thresholds are implemented; see [their guide](SCOPED-THRESHOLDS.md).
Suggested next priorities: general tags; explicit reusable
response extraction; browser failure screenshots/traces; streaming time-series output;
then worker isolation and distributed execution backed by capacity evidence.
