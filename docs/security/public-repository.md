# Security boundary

This page states where the API may listen, how the privacy audit works, and
which rules apply to a pull request from a fork.

## Local API

The FastAPI service is a single-user companion of the desktop app. It has no
authentication. Bind it to loopback only, and do not put it behind a reverse
proxy. A CORS filter alone does not stop a side effect. For each mutation and
each GET with a side effect, the backend rejects an `Origin` outside the
configured set. Without an `Origin`, it rejects `Sec-Fetch-Site: cross-site`. A
request without both headers, such as `curl`, passes.

The desktop app has no Tauri dialog capability. Folder selection uses the
backend OS picker, because the Tauri `NSOpenPanel` path can hang or close the
macOS app ([tauri#13047](https://github.com/tauri-apps/tauri/issues/13047)).

## Privacy audit

Run the audit from the repository root:

```bash
python tools/privacy_audit.py --repo . --fail-on findings
```

The audit scans the tree, the index, untracked and ignored files that are not
build output, all reachable blobs and the commit metadata. A committed file
that is not UTF-8 text is a finding, because the audit cannot read it. The
exceptions are the reviewed icons in `REVIEWED_BINARY_BLOBS`. The baseline is
zero findings. There is no count-based allowlist.

The rules for bank rows and export names do not read the test folders, because the
fixtures there hold synthetic rows. Never put a real row in a fixture.

These checks keep a personal address or a local path out of the history:

- `make hooks` turns on the Git hooks of `tools/hooks`, and `make install` runs
  it. The pre-commit hook audits the staged files and the identities of the next
  commit. The pre-push hook audits each new commit, annotated tag and ref name. It
  also refuses a history with a different root commit than `main` of the remote.
- The publication gate also scans each new commit. To run it before each push, a
  maintainer who has the private inputs file sets its path:
  `git config meridian.publicationGateInputs <file>`.
- `ci` audits the commits of each pull request and each push to `main`.
- `privacy.yml` audits the name and the commits of each other pushed branch and of
  each pushed tag, and runs the publication gate on them. It also audits the text
  of pull requests, reviews, issues and comments that a person writes, but not the
  text of commit comments, labels, milestones and releases. It scans
  only the text of the owner for the private markers, because the result shows a
  stranger if a guess is correct. A review of a pull request from a fork gets no
  marker scan, because that run has no secret. The `text` mode of
  `publication_gate.py` scans such a text before you send it. The workflow runs
  after GitHub shows the text, so delete the text and its old revisions after a
  finding.
- `security-health.yml` audits the full history each week and scans each commit of
  `main` for the private markers. It also audits all texts above again, and the
  text of commit comments, labels, milestones and releases. It reads the reviews of
  the 100 pull requests with the newest change. It scans the texts for the private
  markers, except the texts of other people. The audit names the address of each
  text with a finding. The marker scan does not, because the log is public. Read the
  texts again on your machine and use the `text` mode to find it.
- No check reads an image or a file that a person attaches to a text. Look at each
  attachment of your own before you send it.

No hook and no pull request check sees a commit that GitHub creates in a squash
merge. The `ci` run on `main` finds a leak in it only after the merge. GitHub
writes the author and the sign-off of that commit. In the [email
settings](https://github.com/settings/emails) of your account, turn on **Keep my
email addresses private** and **Block command line pushes that expose my
email**.

To accept a false positive, narrow the scanner rule and add a regression test
that proves the false positive. Never silence a real path, identity, account
identifier, export, statement, screenshot, browser profile, credential or cloud
mount.

## Pull requests from a fork

- All jobs run on GitHub-hosted runners with a read-only token. A fork run gets
  no secret.
- A maintainer approves each workflow run of an external contributor.
- The publication gate needs a secret, so it does not run for a fork or for
  Dependabot. It runs on `main` after the merge.
- Never use `pull_request_target` to run code from a fork.
