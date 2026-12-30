# Dependency vulnerability scanning

This page explains how to fix, accept or renew a dependency vulnerability.

`osv-scanner` scans the Python, npm and Cargo locks. `tools/check_vulns.py`
compares the findings with `docs/security/vuln-allowlist.json`. The `_README`
key of that file lists each condition that fails the gate. An entry matches one
`id`, `ecosystem`, `package` and `version`. There is no way to ignore a finding
by severity.

## Run the gate locally

```bash
tools/security-gate.sh vulnerabilities
```

To update the allowlist, save the scan to a file first, because
`make audit-vulns-update` reads it from a file:

```bash
report="$(mktemp)"
osv-scanner scan --format json \
  --lockfile="requirements.txt:requirements.lock" \
  --lockfile="requirements.txt:requirements-dev.lock" \
  --lockfile="package-lock.json" \
  --lockfile="src-tauri/Cargo.lock" > "$report"
make audit-vulns-update OSV_JSON="$report"
```

## Fix a new finding

Update the dependency when a compatible fixed release exists. Do not add an
allowlist entry for a finding that a lock update can fix.

`tests/test_dependency_security_floor.py` keeps each lock at or above a reviewed
fixed release. Before you move a floor to a new major version, make sure that
the new major has the same fixes. For example, undici 8.0.0 is newer than 7.30.1
but does not have its fixes. The floors and their advisories:

- soupsieve 4.0: GHSA-gjv8-xp57-g29c, GHSA-j934-xhv5-fg8f, GHSA-4j63-6c4x-wfg4,
  GHSA-mmhr-3c5m-f64f.
- certifi 2026.10.19: GHSA-6q48-6c7w-9gw2, PYSEC-2026-4320.
- setuptools 84.1.0: GHSA-xmj3-9gf7-h52w.
- undici 7.30.1 or 8.12.2: GHSA-rfgv-xxqx-mfg5, GHSA-2m5v-pch6-74hx,
  GHSA-4w7w-5xrc-9h26.
- source-map-js 1.2.2: GHSA-68fv-2mgg-jv7q.
- vite 8.1.6, 8.2.4 or 8.3.3: GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22 and three
  launch-editor advisories.
- @vitest/mocker 4.1.12 or 5.0.3: GHSA-qxg6-89mg-rqv8, GHSA-xp26-3454-mjgp.
- zod 4.6.6: GHSA-mrhx-c7xc-m3w5.
- tokio 1.51.6 or 1.53.3, not 1.52: RUSTSEC-2026-0386.
- rustix below 1.0.0 or from 1.1.6: RUSTSEC-2026-0486.

## Accept a finding

Accept a finding only when no compatible fix exists. The owner approves each
acceptance.

1. Save the scan and run `make audit-vulns-update` as shown above.
2. In `docs/security/vuln-allowlist.json`, replace each `TODO` reason. Name the
   blocking upstream release and why the finding does not reach Meridian.
3. Set `review_by` from the time horizon of the blocker. Entries with the same
   blocker can share one date.
4. Commit the allowlist with the dependency change.

## Review dates

This section applies to `vuln-allowlist.json` and to
`docs/security/semgrep-allowlist.json`. The gate fails on the day after the
earliest `review_by` date. Each `ci` run then fails, including `main`.

Fourteen days before that date, open one `needs-owner` issue. List each entry
that expires on that date or in the 14 days after it.

A renewal needs new evidence:

- OSV entry: a scan of the current lock and the upstream release that still
  blocks the fix.
- Semgrep entry: a current Semgrep report and a review of the callers of the
  flagged code. Set `review_by` from the interval of that review.
