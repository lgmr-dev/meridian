# Meridian

## Commands

`make help` lists each target. `.python-version` and `.nvmrc` pin the Python
and Node versions. `make install` creates `.venv` with the `python3` on
`PATH`. If that is not the pinned version, create `.venv` with the pinned
Python first.

```sh
make install
make dev
make test       # make test-be or make test-fe runs one side
make lint       # make fmt formats
make ci
make pr-ready   # the full gate that CI runs
make release-prepare VERSION=x.y.z
```

Run one test:

```sh
.venv/bin/python -m pytest tests/test_api.py::test_cors_origins_are_loopback_only
npx vitest run src/__tests__/theme.test.js
```

- Use `make dev` to run the app. Vite alone has no config hydration.
- When `make ci` is your proof, do not pipe its output.
- The warning gate also fails on a fixed warning that stays in
  `docs/ci/warning-baseline.json`. See `docs/ci/warnings.md`.
- After you change a file that `desktop/strategy-source-manifest.json` lists,
  run `python desktop/generate-strategy-source-manifest.py`. The change makes
  saved Strategy results stale.
- `make dev-container` uses the owner's desktop app data. Use
  `make dev-container-synthetic`.
- Each Budget browser spec owns separate synthetic years. Do not relax a
  production check to repair test isolation.
- `ci` fails when the `publication-gate` job fails. Run that gate
  locally with `make publication-gate INPUTS=<file> BASE=origin/main`.

## Workflow

- Use a branch and a pull request. Do not push to `main`. The owner merges.
- After a "full send" request from the owner, merge the pull request of the
  task with a squash. Merge only when `ci`, `desktop-macos-app` and `DCO`
  pass on the latest commit, no `publication-gate` run is red, and the branch is
  up to date with `main`. A red `text` run needs a newer green run for the
  corrected text. `commits` must also pass, except for a fork, where it does not
  run.
- A change that can affect persisted data, tax, net worth, budget or financial
  calculations needs the owner's real-data live test before the merge. Ask for
  it with the question tool.
- The daily Renovate maintenance task in T3 Code has a standing "full send"
  grant for Renovate pull requests and the `maint/` pull requests that replace
  them. When a dependency change can affect the areas above, the task runs the
  live test itself on a scratch copy of the data directory. It never writes
  the original. A changed financial number stops the merge. The task then adds
  the `needs-owner` label and notifies the owner.
- Workflows call `tools/security-gate.sh`. Do not copy its commands into
  workflow YAML.
- Sign off each commit with `git commit -s` and a GitHub no-reply address.
- Read `docs/ci/github-actions.md` before you change a workflow.
- Pull request and CI work never stops or replaces an installed
  `Meridian.app`.

## Data and money

- Persisted config and localStorage shapes are additive only. A rename, a
  removal or a new meaning needs owner approval and an idempotent migration.
- A new persisted field needs a safe default, a legacy-shape load test and a
  server merge that accepts a missing field.
- Missing financial input is unavailable. Do not replace it with zero, a
  default or an estimate. A value that is not finite fails closed.
- Quantitative code cites a paper, a textbook or a documented requirement. Tax
  code cites the statute and the tax year.
- Each numerical API input has Pydantic bounds and rejects NaN and Infinity.
  Convert NumPy and pandas values to JSON primitives at the API boundary.
- `server/stock_selection_contract.py` and
  `src/features/stockselection/stockSelectionContract.js` publish fixed-decimal
  values with the same exact half-up rules. Do not compare them with a float
  tolerance.
- Retirement and Strategy share `generate_bootstrap_index_matrix` in
  `server/features/retirement/engine.py`. Correlated series and CPI use the same
  index matrix. Do not change its draw order without a reproducibility
  migration.
- Write config through `server/platform/config_store.py`. Read and write all
  JSON as explicit UTF-8. Keep a corrupt file.
- All localStorage keys start with `meridian:`. Unacknowledged config writes
  stay in the `meridian:pendingSync` outbox.
- Change an invariant in `docs/budget-assumptions.md` or
  `docs/networth-assumptions.md` only after an owner decision.

## Security and privacy

- The repository, tests, docs, CI logs and releases hold only generated
  synthetic data. Do not test on owner data, except in the live tests of the
  Workflow section.
- `make seed-demo-data` writes a `DEMO_DATA.md` sentinel. The synthetic spot-FX
  fixture applies only in a directory with that sentinel.
- The API has no authentication. Bind every port to loopback.
- Validate each ticker that becomes a file name with
  `server/platform/ticker_rules.py`, and keep the resolved path in the data
  directory.
- Child processes get an allowlisted environment.
- Do not use `eval`, `exec` or `pickle` on untrusted data. Do not pass user
  input to `shell=True`.
- Do not send provider exception text or secret-bearing URLs to API clients.

## Code

- Use inline styles. Take each color from `C` and the fonts from the `sans`
  and `mono` spreads in `src/theme.js`. Feature CSS is only for media queries,
  reduced motion and pseudo-selectors.
- Take the API base from `API` in `src/constants.js`. The desktop app sets its
  port at startup.
- Format each financial number before you render it, with tabular figures.
- Set `isAnimationActive={false}` on each Recharts component. Memoize chart
  data. Downsample Monte Carlo arrays before you render them.
- Use inline confirmations, not browser popups.
- Give each input and each result metric an `InfoTip`.
- Use Pydantic v2 only at the API boundary. Internal configs are dataclasses.
- Vectorize simulations with NumPy. In a simulation, the time-step loop is the
  only permitted Python loop. Give each function full type hints.
