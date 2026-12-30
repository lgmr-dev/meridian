# Contributing to Meridian

## License and sign-off

- The application is under `AGPL-3.0-only` (`LICENSE`). The files in
  `contracts/` are under `Apache-2.0` (`contracts/LICENSE`). A contribution
  gets the license of the files that it changes.
- Each commit needs a sign-off under the [Developer Certificate of
  Origin](DCO). Use `git commit -s`. There is no contributor license agreement.
- To add a missing sign-off, run `git commit --amend -s` or
  `git rebase --signoff <pr-base-ref>`. The DCO check does not need a sign-off
  from a bot such as Renovate.
- Commit with your GitHub no-reply address. `make install` turns on the Git hooks
  that refuse other addresses. `ci` checks the commits of each pull request
  again.

## Pull requests

- Work in a fork. Open the pull request against `lgmr-dev/meridian:main`.
- Run `make pr-ready` before you ask for a review.
- A maintainer approves the workflow run of an external contributor. A merge
  needs `ci`, `desktop-macos-app` and `DCO` to pass on the latest commit.
- The publication gate needs a repository secret, so it does not run for a
  fork or for Dependabot. It runs on `main` after the merge.
- Do not ask for secrets, write tokens or `pull_request_target`.
- Update the docs that your change makes wrong in the same pull request.

## Data

- Use only the synthetic data from `make seed-demo-data`.
- Do not commit real names, account identifiers, financial values from a real
  user, statements, exports, reports, screenshots, private paths, browser
  profiles, cookies or local config.
- Do not anonymize real data for a fixture. Make fictional data from nothing.
- Do not run backend tests against the data of a seeded browser app, or as
  root in its running container.
- Give each Playwright run its own empty output directory. Playwright clears
  that directory before it starts.
- Keep walkthrough recordings local. Do not commit, attach or upload them.

## Dependencies

- `make license-check` applies the license policy. An exception needs written
  owner approval in `docs/security/dependency-license-allowlist.json`.
- Keep the hash-pinned Python locks, `package-lock.json` and `Cargo.lock`.
- When you copy third-party material into the tree, add its notice to
  `THIRD_PARTY_NOTICES.md`.

## Financial behavior

- A quantitative change cites the source of its method.
- A tax change cites the statute or guidance and the tax year.
- Persisted state is additive only. A migration needs explicit approval and a
  test against the legacy shapes.
- Add a regression test for each behavior change.
