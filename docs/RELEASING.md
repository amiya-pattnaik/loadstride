# Release readiness

Current candidate: **0.9.0-preview.1**, prepared locally and unpublished.
Suitable for an explicitly labeled technical preview once the remaining blockers
are resolved. It is not yet a validated replacement for established platforms.

The README covers installation from this checkout, workload configuration,
authentication/HAR import, browser recording/replay, metrics, and known limits.
The starter kit, report-output guide, comparison, and contributing instructions
provide entry points. The [first-run guide](FIRST-RUN.md) covers source and tarball
installation. The [preview plan](PREVIEW-PLAN.md) defines the audience, trial tasks
and feedback to collect. Published-registry installation still needs validation
after an actual release; the current guide intentionally uses a local archive.

## Current blockers

- The chosen package and executable name is `loadstride`. The public registry
  returned no package entry during the naming review on November 26, 2026.
  It has not been reserved; recheck registry availability and publishing eligibility
  before release. Publication and domain registration remain pending.
- The user selected https://github.com/amiya-pattnaik/loadstride. Package repository,
  homepage and issue links now use it. The owner authorized the initial source push;
  the empty remote was reachable during preparation. Verify the initial commit is
  visible on the default branch and review its hosted CI before releasing a package.
  Local notes, recordings and application scripts other than the default api.js
  and workspace README are ignored along with credentials and generated reports.
- Private vulnerability reporting is enabled, confirmed by the owner's GitHub
  screenshot on December 5, 2026. [SECURITY.md](../SECURITY.md) now documents the
  private reporting link and preview support policy. Push it to the default branch
  so GitHub displays the policy, verify that the reporting form opens, and confirm
  maintainer security notifications are configured.
- Run CI on the selected source repository and inspect its results.
  Local checks alone do not establish compatibility across supported Node/OS versions.

## Validation before a preview

```sh
npm test
npm run test:browser
npm run package:check
```

Browser tests require the optional Playwright/Acorn packages and matching Chromium;
see the README. `package:check` builds the actual archive, enforces a file allowlist,
installs it offline in an empty temporary project without optional peers and tests
the installed executable/version, HTTP checks, failing-threshold exit/report
preservation, JSON/HTML/CSS, and report hosting. Its local target and report server
use ephemeral ports; user servers are untouched. Temporary files are removed.
Optional browser setup/replay remains a separate test and fresh-user trial.
Repeat these checks after changing package identity, version or shipped files.

CI defines Node 20/22/24 on Linux/macOS plus a Linux Chromium job. HTTP/core checks
need no dependency installation; the browser job installs pinned optional peers.
The workflow has read-only repository permissions and job timeouts. It has no
publish step. Definitions are not evidence that those hosted runs have passed.

The package ships `bin/`, `src/`, `starter-kit/`, guides, contribution instructions,
license, changelog, and
configuration templates. `load-tests/`, engine tests, benchmark evidence, local
`.env` files, recordings, and reports remain source-workspace artifacts.

Publish only after the package identity, repository, preview version and validation
are settled, using a preview dist-tag rather than presenting it as a stable release.
Publication requires a separate explicit decision; this review does not publish.
