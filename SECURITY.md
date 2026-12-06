# Security policy

## Report a vulnerability privately

Use [GitHub private vulnerability reporting](https://github.com/amiya-pattnaik/loadstride/security/advisories/new)
to report a suspected security vulnerability in LoadStride. Sign in to GitHub and
submit the report through the repository's private reporting form.

Do not disclose vulnerability details, exploit code, credentials or sensitive
reports in public issues or pull requests. Ordinary bugs and preview feedback
belong in the public issue tracker with private data removed.

Include:

- The affected LoadStride version, Node.js version and operating system.
- The affected component, such as HTTP execution, imports or report hosting.
- Minimal reproduction steps using a local target and synthetic data.
- The expected security boundary, observed behavior and potential impact.
- Any suggested mitigation or fix, if available.

Maintainers will review reports privately and coordinate fixes and disclosure
through GitHub. There is no guaranteed response or resolution time during early
development. Avoid sharing real credentials or third-party customer data.

## Early-release support

LoadStride is under active development. Security fixes focus on the latest release;
older releases do not have a separate long-term support commitment. Check the
changelog and use the latest available release when reporting a problem.

## Deployment boundaries

Workload scripts execute JavaScript with the permissions of the Node.js process;
they are trusted code and are not sandboxed. Only run scripts you trust.

The report server is read-only and has no built-in authentication or TLS. When
sharing it over a network, use your organization's normal authenticated HTTPS
proxy and trusted report writers. Reports can contain endpoint names and error
samples. See [report hosting](docs/REPORT-SERVER.md) for access and discovery limits.
