# LoadStride first public release plan

**Positioning:** API and browser performance testing for JavaScript teams, with
reports you own.

The initial audience is developers and QA engineers who already use JavaScript,
want readable performance tests in their repository, and prefer local/company
report hosting. The first release, `0.1.0`, is a way to validate that workflow with external users.
It is not a claim of feature or capacity parity with established tools.

## Scope for the first release

- Native async JavaScript HTTP workflows, fixed/ramping/arrival-rate execution,
  named scenarios, checks and aggregate/scoped performance thresholds.
- Optional Playwright recording/replay with the documented fixed-VU/browser limits.
- Endpoint and business-transaction summaries; offline JSON/HTML, saved-date report
  browsing and a Jenkins publication example.
- MIT license, no required hosted account, and a dependency-free HTTP core.

Keep the [comparison](COMPARISON.md) and documented limits visible. General tags,
automatic correlation, browser traces, streaming time series and distributed workers
remain outside this release. Avoid promising a launch date or performance advantage
without evidence.

## Before sharing

1. Finish the [release checklist](RELEASING.md), including a working repository,
   private security contact, inspected CI results and registry identity checks.
2. Verify the release artifact matches the locally tested tarball. Publish `0.1.0`
   with npm's default `latest` tag when publication is explicitly authorized.
3. Once published, test registry installation from a fresh directory and replace
   the unpublished status/installation instructions with the exact observed version.

No registry publication or external announcement is performed by this plan.

## Small external trial

Invite three to five willing teams to try the same tasks on authorized local or
development targets. Start with the [first-run guide](FIRST-RUN.md), then ask them to:

1. Install and produce their first useful report without maintainer intervention.
2. Adapt a script to one authenticated application flow and add a meaningful check.
3. Add a performance threshold, make it fail deliberately, and find the cause.
4. Share a report or publish a result from CI; browser users can also record/replay
   a short flow and report any conversion limitations.

Collect installation success, approximate time to a useful report, confusing steps,
metric misunderstandings and blockers. Use the Preview feedback issue template;
request sanitized evidence only. Stars/downloads alone do not show repeat usefulness.

## Decide the next release from evidence

First fix onboarding failures, measurement errors and missing-work accounting bugs.
Then prioritize the workflow that blocked several trial users. Likely candidates:

| Candidate | User question it should answer |
| --- | --- |
| Run comparison and CI regression detection | Did this release make checkout slower under comparable conditions? |
| Reusable extraction and datasets | Can I replay my login/token/customer flow without repetitive scripting? |
| Browser screenshots/traces on failure | Why did the recorded flow fail under load? |
| Tags and streaming exporters | Can our existing monitoring tools investigate results during a run? |

Any regression comparison must identify matching workloads/settings, show request
errors and dropped work alongside latency, and avoid treating different generator
pressure as an application regression. Publish reproducible accuracy/capacity
evidence before pursuing throughput or scale claims.
