# Repository governance and releases

This page explains what protects `main` and the release tags, and why no
installer is published.

## Rulesets and settings

`.github/rulesets/` holds the two rulesets:

- `main.json`: a change to `main` needs a pull request with a squash merge. The
  branch must be up to date, and `ci`, `desktop-macos-app` and `DCO` must pass.
  Nobody can bypass it.
- `release-tags.json`: only an organization admin can create, change or delete a
  `v*` tag.

This command applies the rulesets and the repository settings, and reads them
back:

```bash
tools/apply-repo-safeguards.sh lgmr-dev/meridian
```

Run it after each change of owner, visibility, plan or repository name. GitHub
Free has no rulesets for a private repository. While the repository is private,
the script skips the rulesets, secret scanning, private vulnerability reporting,
the fork approval policy and the CodeQL default setup. The checks are then the
gate by convention.

Two items are not in the script:

- The [DCO app](https://github.com/apps/dco-2) must have access to the
  repository. It reports the `DCO` check and reads `.github/dco.yml`.
- The Renovate app must have access to the repository. See
  [Renovate](../setup/renovate.md).

The `main` ruleset does not require an approval, because the repository has one
maintainer. A maintainer cannot approve their own pull request.

## Release path

No workflow publishes an installer now. The macOS package has an ad hoc
signature, and the Linux package has no signature. A public installer needs
these items first:

- Apple Developer ID signing and notarization, and Linux package signing
- protected publication credentials and environments
- an SBOM and a provenance attestation that name the exact commit
- a verification of the signed package that installs and launches it

`desktop-macos-main`, `promote-stable.yml`, `tools/publish_private_release.py`
and `tools/promote_stable_release.py` hold the release steps for a private
repository. The job is disabled, and the promotion refuses a public repository.
Change them together with the items above.

`make release-prepare VERSION=x.y.z` changes the version metadata only.
