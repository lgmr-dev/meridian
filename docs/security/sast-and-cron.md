# Security Health and the security gates

This page explains the security checks that are not obvious from the workflow
files.

## Shared commands

`tools/security-gate.sh` holds the privacy, Gitleaks, OSV, Semgrep and zizmor
commands. `make pr-ready`, `ci.yml` and `security-health.yml` call that script.
Do not copy its commands into workflow YAML.

`security-health.yml` builds `Dockerfile.toolchain` from source with `--pull`
and runs `make ci` in that image, so a stale cached image cannot hide a
toolchain change. It runs on GitHub-hosted `ubuntu-26.04` runners.

## Gitleaks false positives

Gitleaks scans the full history. To accept a proven false positive, add an
`AND` allowlist to `.gitleaks.toml`: a narrow path pattern and a match or secret
pattern. Do not exclude a whole path, branch, rule or part of the history.

## Semgrep findings

`tools/check_semgrep.py` compares the Semgrep report with
`docs/security/semgrep-allowlist.json`. It fails on the same conditions as the
[vulnerability gate](vuln-scanning.md): a new finding, a missing finding, an
expired or missing `review_by`, or a missing or placeholder reason. It also
fails when the rule or the path of a matched finding changes.

Without a Semgrep login, the report has no usable fingerprint. The checker then
makes one from the rule, path, message and matched source, plus an anchor. The
anchor is the enclosing code block, or the position of the finding in that
block when the block has more than one equal finding. Otherwise it is the line
or the byte offset. With a block anchor, a line shift keeps the review, and a
move to another block needs a new review. With a line or offset anchor, a line
shift needs a new review. A re-baseline never copies the reason of a neighbor
finding. The exception is an entry without a fingerprint: its reason goes to
each finding with the same rule and path.

Re-baseline with `make audit-semgrep-update SEMGREP_JSON=<file>`, then write
each reason. The rules for review dates are in
[Dependency vulnerability scanning](vuln-scanning.md#review-dates).
