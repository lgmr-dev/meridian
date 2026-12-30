# Warning gate

`make ci` runs each surface (`check`, `smoke`, `test-be`, `test-fe` and
`build`) through `tools/check_warnings.py`. The gate fails on a warning that is
not in `docs/ci/warning-baseline.json`, on a count above the baseline, and on a
count below the baseline, also zero.

The baseline is debt, not permission. When you fix a warning, remove it from
the baseline in the same change.

## Change the baseline

```bash
.venv/bin/python tools/check_warnings.py --surface test-fe --prune -- make test-fe
```

`--update` instead adds new warnings. Use it only for a warning that you
accept.

A source edit can move an ESLint warning to a new line. Before you refresh only
the locations, compare the file, rule, message and count of each warning,
without line numbers and without the hook line references in the messages. The
old and new sets must be equal.

## Do not hide these warnings

- An unused-component warning from JSX means that the rule
  `meridian/jsx-uses-vars` (`tools/eslint/jsx-uses-vars.js`) missed a
  reference. Fix the rule or the config. Do not add the warning to the baseline.
- A chunk-size warning means that a chunk is above the 1500 KiB limit in
  `vite.config.js`.
- A warning with a host path in its fingerprint can mean that the container uses
  the host `.pyc` files. `compose.yaml` sets `PYTHONPYCACHEPREFIX` to prevent
  this. Keep it.
