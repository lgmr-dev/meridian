# GitHub Actions

This page explains the CI rules that the workflow files do not show.

## Runners

All jobs run on GitHub-hosted runners. Do not add a self-hosted runner: a pull
request from a fork can run its own code in a job.

| Check | Runner | Work |
| --- | --- | --- |
| `ci` | `ubuntu-26.04` | `make pr-ready` in the toolchain image that the job builds |
| `desktop-macos-app` | `macos-26` | The macOS ARM64 app build and its launch smoke |
| `desktop-linux-x64-app` | `ubuntu-26.04` | The Linux x64 `.deb` build and its launch smoke |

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
downloaded CLI in `desktop-macos.yml` and `desktop-linux.yml` too.

A manual start of a desktop workflow always builds. No workflow can publish a
release. See [Release path](../security/branch-protection.md#release-path).

`desktop-linux-x64-app` is not a required check. The owner can add it to
`.github/rulesets/main.json`.

The desktop jobs do not upload their packages. The repository is public, so each
signed-in GitHub user can download a run artifact. The
[installer policy](../security/branch-protection.md#installers) does not permit a
public installer yet.

The Linux launch smoke starts the app on a free port in its own session and
process group. It stops only that group.
