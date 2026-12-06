# Release readiness

First public package version: **0.1.0**, an early release under active development.
Use this checklist for publishing and verifying a release. LoadStride is not yet a
validated replacement for established platforms.

The README covers installation from this checkout, workload configuration,
authentication/HAR import, browser recording/replay, metrics, and known limits.
The starter kit, report-output guide, comparison, and contributing instructions
provide entry points. The [first-run guide](FIRST-RUN.md) covers source and tarball
installation. The [preview plan](PREVIEW-PLAN.md) defines the audience, trial tasks
and feedback to collect. After publishing, verify the exact version from the public
registry in a fresh project before announcing it.

## Release checks

- The package and executable name is `loadstride`. Verify npm login with
  `npm whoami --registry=https://registry.npmjs.org`, check package ownership/name
  eligibility and ensure the selected version has not already been published.
- The user selected https://github.com/amiya-pattnaik/loadstride. Package repository,
  homepage and issue links now use it. Source is published on the public repository's
  default `main` branch. The owner authorized the initial upload and CI fixes.
  Local notes, recordings and application scripts other than the default api.js
  and workspace README are ignored along with credentials and generated reports.
- Private vulnerability reporting is enabled, confirmed by the owner's GitHub
  screenshot on December 5, 2026. [SECURITY.md](../SECURITY.md) now documents the
  private reporting link and preview support policy and is published on `main`.
  Confirm maintainer security notifications are configured and the reporting form
  opens when signed in.
- Hosted CI passed all seven jobs for `3049576`: Node20/22/24 tests and clean package
  checks on Linux/macOS, plus Linux Chromium. Evidence:
  https://github.com/amiya-pattnaik/loadstride/actions/runs/47595480968.
  Recheck CI for the exact commit selected for a release.

## Validation before release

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
publish step. The verified hosted run above provides environment-specific regression
evidence; it does not validate other operating systems or comparative performance.

The package ships `bin/`, `src/`, `starter-kit/`, guides, contribution instructions,
license, changelog, and
configuration templates. `load-tests/`, engine tests, benchmark evidence, local
`.env` files, recordings, and reports remain source-workspace artifacts.

Publish only after the package identity, repository, version and validation
are settled. The chosen first public version is `0.1.0`, without a prerelease
suffix, intended for npm's default `latest` tag. It remains an early 0.x release;
the public API can evolve and breaking changes must be documented.
Publication requires explicit authorization. After publishing, verify registry
metadata/integrity, install the exact version in an empty project, run HTTP and
report-server checks, and confirm the npm dist-tag. Never replace an existing
published version's contents; fixes require a new version.
