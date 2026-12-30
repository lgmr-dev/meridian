# Patrol

Patrol runs coding agents on this repository. A daily T3 Code task follows
`tools/patrol/playbook.md`. It scans one area, and a council of models votes on
each defect. The run opens an issue for each confirmed defect and plans its fix.
`patrol-verify.yml` runs an agent that tests each pull request that is not a
draft, except pull requests from forks and bots.

## Current state

Patrol is paused:

- `tools/patrol/patrol.json` has `"mode": "paused"`.
- The daily task and the `patrol-verify` workflow are disabled in their
  settings.
- The repository has no `CLAUDE_CODE_OAUTH_TOKEN` secret. Make one with
  `claude setup-token` before the workflow runs again.

Do not use `full-send` mode here. A diff that touches a path in `owner_gates`
stops at `Ready for owner` for the owner live test.

## Change the mode

Change `mode` in a pull request to `main`. A run reads the config of
`origin/main` when it starts. A lower mode on `main` also stops a run in
progress at its next gate.

## Start patrol again

1. On the T3 server, write `~/.config/sentinel/seats.json`. It maps each seat
   name in `patrol.json` to a model. Give a `family` only for a model that you
   checked.
2. Run `node tools/patrol/patrol.mjs init` once. It makes the labels and the
   pinned `patrol:log` issue.
3. In T3 Code, open **Settings > Agents > Scheduled tasks**. Make a task for the
   project `meridian` on the always-on T3 server. Use the model of `lead`, a
   daily schedule at 06:00, and a new thread and worktree for each run. The
   prompt is `Follow tools/patrol/playbook.md.`

To change a limit for one run, add an override to the prompt, for example
`Override: plans_per_run=3.` An override cannot raise the mode.

## Risks

- The daily task acts with the GitHub login and the Git identity of its host. It
  can push branches, open pull requests and file issues.
- In `patrol-verify.yml`, the code of the pull request can read
  `CLAUDE_CODE_OAUTH_TOKEN`. This token is a long-lived credential with no spend
  limit. The job does not run for a fork and has no repository write token.

## Owner actions

The owner acts through labels. Each run reads them when it starts.

| Action | Result |
| --- | --- |
| Add `patrol:ready` | The newest plan counts as approved. The run adds `patrol:confirmed`, removes `patrol:needs-owner` and `patrol:stuck`, and sets the count of tries to zero. With no plan, the issue goes to Plan. The label does nothing on a `patrol:confirmed` issue without `patrol:needs-owner` or `patrol:stuck`. |
| Add `patrol:hold` | The run stops that issue at its next step. |
| Close a patrol pull request | The run adds `patrol:needs-owner`. |
| Set a severity label that differs from the score | The run uses the low end of that band. |
