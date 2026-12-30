# Budget data contract

Read this before you change how Budget stores, merges, deletes or totals data.
It lists the rules that one read of the code does not make clear. The
lower-level merge and validation invariants are in
[Budget invariants](budget-assumptions.md).

## Dataset and storage

Budget has one writable dataset. Its key and file name contain the word
"preview" for historical reasons. Do not rename them, because existing data
directories use them.

| Dataset                     | Key                               | File in the data directory            |
| --------------------------- | --------------------------------- | ------------------------------------- |
| Budget                      | `meridian:budget-catalog-preview` | `configs/budget-catalog-preview.json` |
| Retired Current (read-only) | `meridian:budget`                 | `configs/budget.json`                 |

- The dataset root has immutable `_budgetDataset` metadata: `schemaVersion: 1`,
  `kind: "catalog-preview"`, a UUID `id`, a SHA-256 `sourceFingerprint` and an
  ISO `createdAt`.
- The fingerprint covers the canonical validated source JSON without the
  top-level `_meta`. Array order is significant.
- `configs/budget-catalog-preview.identity.json` is the identity receipt. The
  backend creates it once with `O_EXCL`. It stays when the dataset file is
  deleted.
- Read and save reject a receipt that is missing, corrupt, a symbolic link, a
  hard link or a mismatch.
- When the dataset file is missing but evidence of it exists, the descriptor
  reports `canCreate: false`. The user must restore the same copy and select
  Retry. Never recreate the dataset automatically.
- The retired Current file is only a migration source for the dataset. It is
  never a fallback. Current changes never synchronize into the dataset.

The backend creates the receipt and the dataset file without hard links, because
some cloud storage providers do not support them. It reserves each name with
`O_EXCL` and then atomically replaces only its own reservation.

## API

`GET /api/config/user-configs` is read-only and never creates a file. It never
hydrates `meridian:budget`. It returns `retiredKeys: ["meridian:budget"]`, so
that clients archive their local Current data. A backend without
`retiredKeys` cannot authorize Budget editing.

`POST /api/config/budget-preview/create` is the only way to create the
dataset:

- A valid legacy Current file is normalized to schema version 2 under its
  lock. Its bytes do not change. An `initialConfig` is rejected when a legacy
  source exists.
- A directory with no Budget files gets `initialConfig` or an empty Budget in
  EUR, with no financial observations and no guessed FX rates.
- An existing dataset, receipt, retirement journal or retirement backup
  forbids a new identity. The endpoint never overwrites a file.
- A crash before publication can leave a corrupt reservation. Startup and Save
  do not repair it.

`POST /api/config/budget-preview` saves the dataset. It takes no destination
path or key.

The generic config route rejects the Budget key. It rejects each Current
write, also in `repairKeys`, with the code `budget_current_retired` before any
file operation. Current reset returns HTTP 410 with the same code.

## Browser state

- The Budget session is bound to the data-directory namespace and the dataset
  identity. It never rebinds a draft to another directory or dataset.
- An acknowledgement removes a queued intent only when the namespace, key,
  dataset identity and exact submitted intent match.
- Before Retry replaces a malformed local copy, it stores the rejected bytes in
  `meridian:budgetPreviewRejected:<namespace>:<dataset>:<recovery id>`. If
  that write fails, the local copy stays unchanged.
- Local Current caches, outboxes and version maps move to
  `meridian:retiredBudgetRecovery:<namespace>`. Entries are exact,
  append-only copies and never synchronize.
- The archive is written and read back under the namespace Web Lock before
  the Current entries are removed. A failed write, a quota error or an
  unavailable lock stops the removal.
- A malformed outbox is archived as it is. It stays blocked until the user
  chooses to keep the local copy or to use the saved data.
- If the namespace is revoked after load, editing stops. The screen offers a
  download of the exact unsaved draft. Revocation ends the session.
- To switch away after Save, wait for `awaitLocalPersistence(key)` after the
  draft is clean. A clean React render does not prove that the local copy is
  stored.
- Layout preferences, such as sidebar folders and collapse state, stay on the
  device. They never synchronize, never enter Budget JSON and never make the
  draft dirty. A recreated year does not inherit the collapse state of the
  old year.

## Category library

The default categories are code. `src/features/budget/catalogMessages.js` holds
their IDs, labels, descriptions and search aliases.

These rules keep category choice separate from accounting:

- A category says what the money was for. A planning group says where it sits
  in the household plan. Neither one changes whether an amount is income,
  spending or a transfer.
- Never remove a catalog ID from `BUDGET_COMPATIBLE_CATALOG`, because saved
  data can refer to it.
- A many-to-one merge of categories needs a reviewed mapping. A one-to-many
  split of historical rows needs separate owner approval in advance. Until
  the owner approves it, the original aggregate stays a custom category.
- `transport.transport` keeps its broad meaning. Only an approved split of
  the source rows can divide it into Car and Other transport.
- Use `getCanonicalBudgetCatalogId(id)` only for library search and approved
  migrations. Never use it to rename, merge or match saved rows.
- There is no mortgage or loan default. A loan payment, its interest and its
  principal are different accounting facts. Do not count a payment together
  with its parts, and do not guess a principal and interest split.
- There is no cash withdrawal default. A withdrawal does not prove that the
  user bought something.
- Taxes (`services.taxes`) infers no tax treatment. It never infers or
  duplicates monthly payroll withholding. By the owner's decision of
  2026-09-20, existing annual or periodic tax rows sit under non-monthly
  essentials. A year without a tax row gets no empty Taxes category.
- A language change or a catalog release never renames a row, changes an
  amount or selects another row.

### Custom definitions

Root `catalogLibrary` holds the custom definitions. Each one has a `custom:`
ID, a `kind`, a `name` and an `updatedAt` clock. A group also has a financial
`type`.

- `builtin:` IDs resolve only against the code catalog. A saved record cannot
  override or retire them.
- `catalogId` and `catalogLabelMode` change the display only. An unknown
  future ID shows the stored name.
- `planningGroup` `fixed_essentials`, `variable_essentials` and
  `non_monthly_essentials` need group type `expense`. `discretionary` and
  `income` need their matching type. Legacy `savings` stays custom.

### Placements and years

- Each year's rows are separate. An add, rename, move or delete in one year
  leaves the other years byte-identical.
- `libraryDefinitionId` links a row at any level to a definition.
- A rename in the table creates a new custom definition and rebinds only that
  row. The posting alias, item ID, tags, values and clocks of the item stay.
- A move cannot cross the income and expense boundary. Only an explicit type
  edit reclassifies.
- `archived`, `retired`, `tableHidden` and legacy `schemaTombstones` change
  the display only. They never delete money.
- An implicit definition from a legacy tree keeps an epoch clock until a real
  edit. Otherwise an unrelated action could overwrite a peer's rename.

### Merging definitions

- The browser and the backend merge definitions by ID. The later
  `updatedAt`, compared to the microsecond, wins. Equal clocks use the
  canonical content as the tie key.
- A missing library or definition never deletes a peer's record.
- `deletedAt` wins over each version that is not deleted. A deleted ID cannot
  come back or be used again.
- Different `kind`, group `type`, `financialType` or `originKey` values for
  one ID fail the merge.

## Deletion

- A confirmed row delete removes the row, its descendants and their financial
  entries in that year. The definition stays in the library.
- Deleting a used custom definition from the library needs two
  confirmations. It removes all its placements and their entries in all
  years. Defaults cannot be deleted.
- The impact helpers return a `signature` that covers the dataset, the year
  incarnations, the affected rows and their financial records. The caller
  passes it back as `expectedImpact`. A stale or absent signature fails and
  changes nothing.
- The cascade removes whole transactions with their notes and import
  evidence, matched manual values and static cells. Import receipts,
  duplicate-file hashes, merchant rules, shared definitions and catalog
  lineage stay.
- Only per-year `rowDeletionTombstones`, a definition `deletedAt` and a
  `deletionEvents` record can start a cascade.

### Deletion causality

A replica must apply a deletion to the same rows that the user saw when they
confirmed it. So each confirmed deletion is an immutable `deletionEvents`
record. It has a UUID, a clock, a row or definition scope and one observation
of each affected year. A definition deletion observes each year that exists.

An observation of a row holds `id`, `kind`, `parentId`, `definitionId`,
`updatedAt` and `alias`. An observation of a transaction holds `id`, `itemId`
and `updatedAt`. The alias is the raw posting label of an item, or `null`.
Warnings use raw posting labels as keys, so the alias lets a deletion remove
the warnings of a renamed item. Observations never hold an amount, a note or
an import source.

Merge rules:

- Compute the closure of each event alone. Then combine only the deleted row
  and transaction IDs.
- The same event UUID with different content is a conflict.
- Select the whole-config replacement and the year incarnation before you
  combine evidence.
- A choice between a static and a dynamic year keeps the structural history.
  It keeps only the transaction evidence of the selected type.
- Find the current year of a transaction before you apply a year-local
  deletion. A transaction that moved to another year is out of scope.
- If history shows a move, retag or definition fork but no observation
  exists, reject the merge. Do not guess what the old confirmation covered.
- Read-only loading never writes history.

## Calculation order

Budget totals are binary64 sums, so the order of addition changes cents. Each
year stores its original order:

- `financialOrder` is the original order of the leaf IDs. It does not change
  after mapping. New leaves share one trailing block in canonical ID order.
- `catalogLineage` is the original schema tree without financial values.
  Later edits never rewrite it.

Example: Overview computes `[-10] + [-0.001, -0.004]` as `-10.005`, shown as
`-10.01`. The flat sum is `-10.004999999999999`, shown as `-10.00`.
`src/__tests__/budget_catalog_analytics.test.js` pins both results.

- Headline income, spending, discretionary and balance series use
  `getBudgetFinancialItems(yearData)`, not the displayed tree.
- Overview rebuilds the addition blocks of the source categories from
  `catalogLineage.sourceGroups`. A merged category sums the monthly subtotals
  of its sources first and then calls `computeStats`.
- Never add medians, and never average precomputed means.
- A catalog remapping or a display move within one financial type changes
  only the displayed group membership, so group subtotals follow their rows.
  The annual and classification totals, means, medians and rounded values stay
  exact. Use no tolerance, no rounding adjustment and no balancing entry. A
  change of financial type can change the totals.
- New years and accepted JSON imports record the missing baseline before
  editing starts. Conflicting baselines are rejected without a change.
- `mergeBudgetCatalogYearMetadata` runs only after the replacement, the
  incarnation and the year type select a compatible year.

### Reviewed mapping

`applyBudgetCatalogMapping` applies a reviewed mapping. `reconcileBudgetCatalog`
calls it with one selected year at a time.

- Each year in the input of `applyBudgetCatalogMapping` and each live leaf
  needs exactly one mapping. Do not infer a
  mapping from translated or similar names, or from another year.
- Leaves move only inside their group. Their IDs, names, amounts, currencies,
  dates, evidence, notes and financial clocks stay.
- A tagged category can change its label only when its member set stays the
  same.
- The same mapping can run again with the same result. A different mapping
  cannot overwrite the lineage.
- Reconciliation never runs at mount and never writes `deletedAt`.
- Owner-specific mappings stay in a private manifest outside the repository.

## Overview figures

- Each measure is the recorded total, the monthly mean or the monthly median.
  The mean and the median exclude their own zero months.
- Savings rate is the annual recorded balance divided by positive recorded
  income. It is not an average of monthly rates. With zero or negative income
  it is unavailable.
- Totals are not extrapolated and not adjusted for inflation.
- A percentage change needs two adjacent historical years with twelve recorded
  months each, and both years must be dynamic. A static year has unknown
  coverage.
- Coverage shows recorded activity. It does not prove that all statements are
  imported.
- In Total mode, the share of an income node uses annual income. The share of
  a spending node uses annual net spending. A denominator that is not
  positive makes the share unavailable. Refunds keep their sign, so a share
  can be negative or above 100 %.
- Group and category columns compare exact name paths across years, not
  linked identities.
- An all-years total is unavailable when one year is unavailable. It never
  shows a partial sum.
- Excluded records show outside the classified totals. Their sum is
  unavailable when one conversion is missing.
- A dated FX rate that is still loading is not an error. The warning appears
  after the third failed fetch, or at once when the transaction has no date.
  Pending and failed conversions withhold the totals.

## Import review and corrections

- `amount`, `payee` and `note` are the effective Budget record.
  `importSource` keeps the original bank fields.
- A manual correction records the exact amount. The bank record keeps its
  original amount.
- The household split feature is removed. `householdShare` and
  `householdShareIntent` stay for compatibility only. A real manual amount
  change clears the intent. Existing split amounts do not change.
- `importSourceEvidence` keeps conflicting source snapshots and all
  fingerprint aliases. Duplicate detection uses all of them and counts each
  transaction once. An oversized union is rejected, never truncated.
- A currency change during review needs a new review.
- Opening an editor, cancelling it or submitting unchanged values is not an
  edit. It makes no evidence and does not make the draft dirty.

## Retire the Current file

`retire_legacy_budget(configs_dir, expected_fingerprints)` in
`server/features/budget/promotion.py` removes `configs/budget.json`. No route
or startup path calls it. Run it only when all these conditions are true:

1. The owner merged, released, installed and verified the release that made
   the catalog dataset the only Budget.
2. All Meridian processes are stopped.
3. The owner approved the SHA-256 values of `budget.json`,
   `budget-catalog-preview.json` and `budget-catalog-preview.identity.json`.
   Keep these values out of Git and logs.

The function backs up the three files to `budget-retirement-backup/` and
writes the `budget-retirement.json` journal before it removes `budget.json`.
A repeat call with the same values resumes or confirms the job. Do not delete
the journal or the backup to force a retry. To recover, find the cause, then
restore the backup by hand.
