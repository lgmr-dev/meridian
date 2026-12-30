# GitHub Actions

This page explains the CI rules that the workflow files do not show.

## Runners

All jobs run on GitHub-hosted runners. Do not add a self-hosted runner: a pull
request from a fork can run its own code in a job.

| Check | Runner | Work |
| --- | --- | --- |
| `ci` | `ubuntu-26.04` | `make pr-ready` in the toolchain image that the job builds |
| `desktop-macos-app` | `macos-26` | The macOS ARM64 app build and its launch smoke |

In a private repository, one macOS minute uses 10 minutes of the plan quota.

Do not add a workflow-level `paths:` filter to a workflow that the merge needs.
A skipped workflow reports no check, so the merge waits. The desktop jobs filter
the diff in the job and report success. The filter builds when the base commit
is not available or the changed list is empty. It uses a here-string, because
`printf | grep -q` can return 141 under `pipefail` and skip a relevant pull
request.

The launch smoke of the macOS app needs the job user to be the active console
user. The hosted macOS image satisfies this, and the preflight step checks it.

The desktop jobs do not build a `.dmg` or an AppImage. The Tauri `bundle_dmg.sh`
script is not reliable on a headless runner, and the AppImage bundler downloads
tools from GitHub during the build.

When you change `desktop/tauri-cli.version`, change the SHA-256 of the
downloaded CLI in `desktop-macos.yml` too.

## Disabled jobs

- `desktop-macos-main` and `desktop-linux-x64-main` publish an installer on a
  push to `main`. They stay disabled until the installers have trusted
  signatures and provenance. See [Release
  path](../security/branch-protection.md#release-path).
- `desktop-linux-x64-app` has no proven run on a hosted runner. Before you
  enable it, replace its preflight with setup steps. The packages that it needs
  are in `tools/provision-desktop-runner.sh`. Then add its asset names to both
  publishers and its check to `.github/rulesets/main.json`.

The Linux launch smoke starts the app on a free port in its own session and
process group. It stops only that group.
