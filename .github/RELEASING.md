# Automated GitHub releases

The owner authorized tag-triggered GitHub releases on December 5, 2026.
The workflow creates public releases; npm publication remains a separate,
deliberate maintainer action. No npm publishing credential is stored in Actions.

## Release process

1. Update `package.json` and the changelog for a stable version such as `0.1.1`.
   Add nonempty notes at `.github/releases/0.1.1.md`. Include features, limits,
   installation and any breaking changes. Commit and push to `main`.
2. Wait for the `Test` workflow on that exact commit: all six Node20/22/24
   Linux/macOS jobs and the Chromium job must pass. Follow the validation and npm
   publication checklist in [docs/RELEASING.md](../docs/RELEASING.md).
3. Publish the reviewed package to npm and verify its exact version, integrity,
   fresh installation and dist-tag. Do not change packaged files afterward.
4. Tag that exact commit and push only the intended tag:

   ```sh
   git tag -a v0.1.1 -m "LoadStride 0.1.1"
   git push origin v0.1.1
   ```

The `GitHub release` workflow waits up to 18 minutes for successful main-branch
CI on the tagged commit and requires all seven named jobs to pass. It requires
a stable `vX.Y.Z` matching `package.json` and corresponding notes. It compares
the files and permission modes in a local `npm pack` with the exact version
already on the public npm registry. It ignores archive compression metadata.
Only after those gates does it create a public release marked latest and attach
the registry's original `.tgz`. It cannot publish npm packages.

Use increasing stable versions: pushing an older version tag also marks that
release latest. Prerelease tags are rejected. Ordinary branch pushes never create
a release. Tags on commits without successful main-branch CI cannot release.
Keep the required job names in `.github/scripts/release.py` in sync with CI.
The main-branch `Test` workflow and its result are trusted release inputs.

## Permissions and failures

Only the release job receives `contents: write` (release creation) and
`actions: read` (CI verification), using GitHub's temporary `GITHUB_TOKEN`.
Checkout does not persist credentials. Tag pushes by maintainers trigger the
workflow; tags created using a workflow's `GITHUB_TOKEN` normally do not.

If CI fails, npm is unavailable, files differ, or notes/version validation fails,
no release is created. Correct the underlying issue and rerun the failed workflow
when it can succeed without modifying the existing tag. Version/source mistakes
require a new version; do not force-move published tags or overwrite npm versions.
An existing GitHub release is never overwritten: a rerun fails at creation.
If an upload fails after creation, inspect that release and repair its asset
manually rather than assuming a rerun can replace it.

These files live under `.github/` to keep automation out of the npm package.
Adding this workflow does not change the published `loadstride@0.1.0` archive.
