## Summary

-

## Verification

- [ ] `make pr-ready` passes.
- [ ] The native desktop checks pass when desktop files changed.
- [ ] The owner ran the real-data live test, if the change can affect persisted
      data, tax, net worth, budget or financial calculations. The Renovate
      maintenance task runs this test itself, as `AGENTS.md` says.

## Contributor checklist

- [ ] Each commit has a DCO sign-off (`git commit -s`).
- [ ] No real personal data, private paths, secrets, screenshots or browser
      profiles.
- [ ] New persisted fields are additive and have a legacy-shape test.
- [ ] New dependencies pass `make license-check`.
- [ ] The docs that the change makes wrong are updated.
