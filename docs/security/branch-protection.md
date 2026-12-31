# Repository governance and releases

This page explains what protects `main` and the release tags, how to make a
release, and why no installer is published.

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

A release is a `v*` tag on `main` and a GitHub release with notes. GitHub adds
the source archives. A user builds the app from the tag.

1. Run `make release-prepare VERSION=x.y.z`, and merge that change in one pull
   request. It changes the version metadata only.
2. Wait until `ci` passes on the merge commit. Start the `Desktop macOS build
   gate` workflow on `main` by hand, and check that it passes on that commit.
3. Build the app on a Mac from a clean checkout of that commit. Set
   `SIGNED_MACOS_APP` to a test path that ends in `.app`, so that the build does
   not replace the installed app. Test it with synthetic data and the plug-ins.
   Install the plug-ins and start the app with `MERIDIAN_LAUNCH_SMOKE=1`, a
   scratch `HOME`, `DATA_DIR` and `MERIDIAN_PLUGIN_REGISTRY`, and the `PATH` that
   the Finder gives: `/usr/bin:/bin:/usr/sbin:/sbin`.
4. Check the release notes. `<inputs>` is the private input file of the gate:

   ```bash
   python3 tools/privacy_audit.py --text --fail-on findings < <notes>
   python3 tools/publication-gate/publication_gate.py text --inputs <inputs> < <notes>
   ```

5. As an organization admin with a GitHub no-reply address, tag that commit. Then
   wait until the privacy audit of the tag passes:

   ```bash
   git tag -a vx.y.z <commit> -m "Meridian x.y.z"
   git push origin vx.y.z
   ```

6. Create a draft with
   `gh release create vx.y.z --draft --verify-tag --title "Meridian x.y.z" --notes-file <notes>`.
   Read it, and publish it with `gh release edit vx.y.z --draft=false --latest`.
   A published release is immutable. Correct a fault with a new patch version.

### Installers

No release has an installer. The macOS package has an ad hoc signature, and the
Linux package has no signature. A public installer needs these items first:

- Apple Developer ID signing and notarization, and Linux package signing
- protected publication credentials and environments
- an SBOM and a provenance attestation that name the exact commit
- a verification of the signed package that installs and launches it
