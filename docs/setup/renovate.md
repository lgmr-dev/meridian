# Renovate

This page explains the Renovate setup that `renovate.json` does not show.

## Bots

Renovate opens all dependency-update pull requests, including security fixes.
It runs as the hosted Mend Renovate GitHub App. There is no Renovate workflow
in the repository.

Keep Dependabot alerts on. Renovate reads them through `vulnerabilityAlerts`.
Keep Dependabot automated security fixes off, so that the two bots do not open
the same fix. `tools/apply-repo-safeguards.sh` turns them off only after
Renovate shows its Dependency Dashboard issue. In a new setup, run the script
again after that issue appears.

The app needs read access to Dependabot alerts.

## Rules that the config does not enforce

- The daily maintenance task in T3 Code reviews each Renovate pull request,
  approves major updates from the Dependency Dashboard a few at a time, and
  merges with the gate in `AGENTS.md`.
- Keep the `# vX` comment next to each pinned action SHA. Renovate uses it to
  update the digest. When you pin an action by hand, check the SHA against the
  upstream tag.
- A Python version update changes `.python-version`, the lock compile target,
  the toolchain image and the workflow versions in one pull request. The
  config blocks updates of the Python base image alone.
- When a Renovate pull request fails only because of a new advisory in the whole
  repository, fix the advisory on its own branch first. Then rebase the Renovate
  pull request. See [Dependency vulnerability
  scanning](../security/vuln-scanning.md).
- The `pip-compile` manager compiles the `requirements*.lock` files again with
  the command in their header. Renovate reads only some header options, and
  `tests/test_renovate_config.py` checks them. If the hosted app cannot
  refresh the lock files, refresh them with `make lock`.

## Validate the config

```bash
fnm exec --using "$(cat .nvmrc)" npx --yes --package renovate@44 renovate-config-validator --strict renovate.json
```

Use Renovate 44 or later. Earlier versions do not know the
`dependencyDashboard` object and report a false error. A local pass does not
prove that the hosted app uses the same version.
