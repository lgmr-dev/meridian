# Net Worth invariants

Read this before you change how Net Worth reads, writes, merges or shows its
data. Change a rule only after an owner decision.

A rule that names a validator, a merge or a migration applies to both
runtimes: the frontend (`src/features/networth/`, `src/utils/persistedMerge.js`)
and the backend (`server/features/networth/config.py`). The two runtimes must
accept and reject the same documents.

## Terms

- Tombstone: a kept record of a delete, with its own timestamp, so that a
  merge can order the delete against later writes.
- Logical tick: a merge timestamp of the form `nwts:<decimal>`. Each new write
  gets a tick later than each observed revision.
- TWR: time-weighted return. It removes the effect of deposits and
  withdrawals.
- XIRR: the annual rate that makes the net present value of dated cash flows
  zero.
- NAV: net asset value of a broker account.

## Unavailable values

The general rule is in `AGENTS.md`: missing financial input is unavailable.
Net Worth adds these rules:

- A value that depends on unavailable input is unavailable: totals, owner
  totals, allocation, returns, drift and rebalance actions. Do not show a
  partial sum.
- Check the result of each operation, not only its operands. A finite input
  can overflow.
- A running cashflow sum or a cumulative return product that becomes
  unavailable stays unavailable. A later finite value does not make it
  available again. A cumulative return chart does not bridge a missing period.
- JSON turns `NaN` and `Infinity` into `null`. Never use that as a repair.
- When return analytics are unavailable, the UI gives the reason and a
  recovery action.

## Persisted shape

- `schemaVersion: 1` is the current schema. Only an absent key means the
  legacy shape. Each other present value, also `null`, is malformed.
- A present field with a malformed type is rejected. It is never treated as
  absent.
- Legacy migration runs on the validated raw bytes, before defaults are added.
  In the browser, load, storage events, backend replacement and import all use
  `migrateNetWorthConfig`. The backend runs `_migrate_networth_config` before it
  validates a write. A default must not erase an absence that the migration
  needs.
- An unknown present value of `rebalanceMode` or `targetMode` goes to repair.
  It never selects a branch by fallthrough.
- A present `account.mode` is `manual` or `structured`. Any other value is
  rejected. An absent mode keeps the legacy derived-account behavior.
- `rebalanceThreshold` zero is an authored value.
- Currency codes are dynamic. Do not limit them to an allowlist. Derive the
  necessary FX pairs from the actual state.
- Display currencies are nonempty and unique, and they contain the base
  currency.
- The size limits are in `src/features/networth/limits.js` and
  `server/features/networth/config.py`. An input at the limit is accepted.
  The limit plus one fails before any financial change. The IBKR parser and
  Apply use the same holding limit.

## Identity

IDs, not labels or positions, decide which entities are the same.

- Account, asset class, holding, cashflow and snapshot IDs are the identity.
  Labels, array positions, ticker and currency pairs, and group or category
  names are not.
- User labels are arbitrary JSON strings. Use reads and writes that are safe
  for own properties. Labels such as `__proto__` and `constructor` are
  ordinary entries.
- Category identity is the pair of group and category.
- User labels never select an internal meaning. Residual ownership, system
  cash, the uncategorized fallback and the unfinished class placeholder use
  typed state. A user class named `Cash` is an ordinary class.
- Legacy collections get deterministic, idempotent IDs before a merge indexes
  them. A snapshot ID comes from its canonical day. A nested ID comes from
  the parent ID and the original position. A collision with a live ID or a
  tombstone fails.
- An explicit import gives a new ID to each imported entity whose ID
  collides with deletion history.
- In React, stable account IDs own the component and drag identity. A
  reorder moves the edit state and the draft with the account.

## Merge and sync

These rules make replicas converge without trust in client clocks.

- Merge timestamps are legacy millisecond UTC values or logical ticks. Both
  runtimes compare them in the same integer domain. Client wall clocks never
  decide the order.
- Nested merge metadata uses versioned JSON path segments. Never join
  arbitrary IDs into one key.
- Legacy delimiter metadata stays byte-identical and is still read. If one
  legacy key can mean more than one live entity, the merge goes to repair.
- Snapshot-local maps (`groupTags`, `categoryTags`, `categoryAssetClasses`,
  `groupTagWeights`, `fxRates`) merge per entry, with explicit deletion
  timestamps. A legacy timestamp of a whole map proves only the entries that
  are present.
- An absence with explicit metadata is a deletion. An absence without
  metadata is legacy state and cannot delete a present value.
- Equal field timestamps use the config delivery order to decide.
- Tombstones stay until a causally safe compaction protocol exists. Time
  alone does not prove that each replica saw a deletion.
- A holding has one live location for each account. For concurrent moves,
  the later timestamp wins. An equal-time result does not depend on order,
  and deletion wins. A merge never keeps two live copies.
- A move keeps the field timestamps of the holding. A newer field edit from
  the losing parent applies to the holding at the winning parent.
- Base and display currencies merge as one result: keep the winning display
  list and add the winning base currency.
- Save does a three-way rebase on stable IDs against the captured baseline.
  A conflict on the same field blocks Save. Changes to other fields and
  entities stay.
- Totals, owner totals, currency balances, availability and FX warnings are
  derived caches. Compute them again from raw accounts and dated FX after
  each load, replacement and merge. Outbox equality ignores only these
  caches.
- When an account has a `manualBalances` map, its top-level currency fields
  are derived caches. They do not cause a rebase conflict.

## Config storage and repair

A corrupt key must not stop the other keys, and a repair must not lose an
edit.

- A parse or schema failure is a recoverable error for that key only. Other
  keys still load and save.
- Before a repair replaces a corrupt key, the backend writes a byte-identical
  private `*.corrupt-*` sibling. An ordinary save cannot repair.
- A repair is a full replacement. It can install only the generation that it
  saw. A newer edit made during the repair stays in the outbox and syncs
  after it.
- Apply a POST acknowledgement only when no newer local version is pending.
- A malformed outbox envelope stays byte-identical and blocks loading until
  the user picks Keep local or Use saved.
- File import, server reload and draft reset are one serialized replacement
  intent. A newer one cancels each older one.
- A replacement cannot discard a dirty draft without an inline decision. It
  also cancels pending FX work and closes each open delete prompt.
- Each destructive prompt captures the target ID, the affected ID set and the
  replacement revision. The action fails when one of them changed.

## Data directory namespace

- The active data directory has one opaque namespace identity. Config GET
  returns it before loading. Each POST and acknowledgement echoes it exactly.
- A mismatch blocks rendering and writes. It keeps the outbox for the next
  load.
- Changing the data directory saves the next-start path only. The switch
  needs a restart.
- Each local config value, delivery version and outbox entry belongs to the
  namespace. One browser lock for the whole origin serializes switches and
  namespace storage work. Without the lock API, the switch is blocked.
- A key that is absent in the new directory is real absence.
- On the first bind, the app reads all local raw configs before it applies a
  saved key. A local copy that differs from the saved copy needs Keep local
  or Use saved. No write happens before that choice.

## Snapshots and dates

- A snapshot date is a calendar date in UTC. Each date has at most one
  snapshot. Legacy duplicate dates go to repair.
- `date` (ISO) and `label` (`DD/MM/YYYY`) describe the same day. A legacy day
  with only one form gets both. Import checks the present pair before it
  normalizes.
- "Latest snapshot" means the greatest valid date, not the last array item.
- A new snapshot and calendar YTD use the local civil date for today. Stored
  dates stay in UTC.
- A date change or a duplicate clears `fxRates`, `fxRatesFetchedAt` and
  `fxRatesPartial`. Dependent values are unavailable until dated quotes
  exist.
- Snapshot creation returns the new ID. Select the snapshot by that ID.

## FX

- A snapshot quote is trusted only when it is positive, its `requestedDate`
  equals the snapshot date, and its observation day is not after the request
  day.
- A cashflow quote is bound to the transaction day, the source currency and
  the current base currency.
- A change of the base currency clears all snapshot and cashflow quotes. The
  state is still valid and can be saved offline.
- A change of the day or the currency of a cashflow deletes its quote. Other
  edits keep it.
- Keep the provider precision. Round only for display.
- Route order: direct quote, then inverse quote, then the shortest path. When
  more than one shortest path exists, all must agree within a relative
  tolerance of `1e-12`. Otherwise the result is `ambiguous_fx`.
- An FX result commits only when the snapshot ID and date, the base currency,
  the pair set and the cashflow fingerprint still match the request.
- A new snapshot requests the rates of its own date once. It does not save
  the draft or refresh older snapshots.

## Account sources

Each account has exactly one source of its value. No consumer may guess it.

- `mode` selects the active source. `manual` uses `manualBalances`.
  `structured` uses holdings and explicit cash. The bytes of the inactive
  source stay but are not used.
- Holding, class or cash edits and an acknowledged IBKR Apply select
  `structured`. The user can switch back to a kept manual balance.
- An account without a provable source is unavailable. An empty source is not
  zero.
- When the active source is manual, a present `manualBalances` map is the
  only source, also when it is empty.
  Explicit zero entries are real values.
- When the map is absent, migrate from the legacy top-level fields. A finite
  nonzero `currency` and `currentValue` pair wins over injected zero caches.
  An all-zero account stays zero.
- A legacy holding proves the structured source only with a nonblank ticker
  or a nonzero quantity, cost basis or value. A blank all-zero holding is an
  editor placeholder and adds no FX pair.
- `cashKnown: true` makes cash a necessary input. Missing cash is then
  unavailable everywhere. An editor that opens and closes without a change
  does not write zero.
- Manual totals use each authored currency entry at cent precision. When a
  currency is missing, use the account base. When that is absent, use
  canonical currency order. Display order and JSON key order never select the
  source.

## Holdings and asset classes

- A live holding ID occurs at most once in each account, across all classes.
- A known zero cost basis shows zero. Only an unknown basis shows as
  unavailable.
- An unknown basis on a holding at exact zero value still needs a repair. A
  blank all-zero placeholder shows no warning.
- Holding weight needs a positive denominator.
- Holding P/L uses the same multi-hop FX graph as aggregation.
- An asset-class merge is one atomic change of the target graph. Cash child
  targets stay absolute. Percentage child targets change by the weight of the
  former parent, and the last child takes the floating-point residue. An
  invalid graph is not merged.
- Do not put class headings and holdings in one `tbody`. The drag library
  then drops a holding on the heading.
- Account cash has a cost basis equal to its value and no P/L. A top-level
  account `costBasis` of the direct-balance model does not apply to account
  cash.

## Ownership and tags

- Tag arrays are sets. Migration keeps the first of two duplicates. Each
  write needs unique members.
- General tags overlap. Do not add their members into a total or a
  percentage.
- Ownership weights sum to 100 % or less. Deleting a tag removes each global
  and snapshot-local weight of it.
- A legacy finite tag weight of 1 or more means full membership. Do not
  divide it by 100 or reject it. New UI input stays from 0 to 100 %.
- An explicit weight below 100 % stays visible, also when it is the only tag.
  An explicit 100 % removes the fractional override.
- Snapshot-scoped edits change only the metadata of that snapshot. They do
  not change the global fallback or older snapshots.
- Unassigned ownership keeps signed net, gross positive assets and negative
  liabilities as separate values. An exact zero net is a real result.

## Targets and rebalance

- Percentage targets are each from 0 to 100 and sum to 100 % within `1e-6`.
  Cash targets are nonnegative and add up to the parent within `0.01`. One
  validator owns the calculation, readiness, status color and status text.
- Finite legacy targets out of range stay readable and visible for repair.
  No boundary clamps them.
- A target-mode conversion is atomic and changes units only. Each class
  target uses the portfolio target total as its base. Each holding target
  uses its parent class target. The last row takes the residue. A failure
  keeps the old mode and targets.
- Percentage drift and percentage advice need a positive net denominator
  after cash. A book with zero or negative net has no percentage advice. An
  unavailable parent makes its children unavailable.
- Cash-target drift is a percentage only for a positive net class value.
- Full rebalance ends each child at its target, also when the parent is
  balanced. The child actions sum to the parent action. A full-rebalance
  class target of zero sells each child to zero. Invest-only never sells.
- Child targets that are all missing, `null` or zero are unconfigured. Group
  advice is still available. Partial nonzero child targets that do not match
  the parent block the plan. Example: children of 45,000 and 45,000 under a
  parent of 100,000.
- Parent targets are authored values, not sums of children. A mismatch does
  not block Save, cash edits or CSV import.

## Optional cash target

- An account can have an optional cash target: amount and currency as one
  atomic field. `null` turns it off. Legacy accounts have none.
- Targets never change the account value or the cashflows.
- Cash shortfall is the target minus the actual cash, in the valuation
  currency of the account. It does not count possible sales.
- Invest-only protects the cash buffer. Full mode can show an external
  transfer: the investment changes plus the cash gap equal the change from
  the current value to the total target.
- Percentage targets share the positive investment pool after the cash
  reserve. When the pool is not positive, there is no percentage advice. The
  cash gap stays visible.
- A return to the baseline value restores the exact old shape: missing,
  `null` or an object. Turning off a saved target writes `null`.

## Cashflows

- `amount` is a mandatory finite number. `null` is rejected. Zero is valid.
- A cashflow belongs to the interval after the previous snapshot day, up to
  and including the current snapshot day. The first snapshot has no interval
  and takes no cashflow.
- An out-of-period cashflow keeps its date. After an explicit confirmation,
  the user can move it to one existing interval. There is no automatic
  migration or save.
- From 2026-12-31, a snapshot delete moves its cashflows to the next snapshot,
  because the interval of that snapshot now covers their days. A delete of the
  latest snapshot also deletes its cashflows. The confirmation shows the
  effect. Meridian blocks the delete when a cashflow of this or of the next
  snapshot is out of its period, or when the next snapshot already used the ID
  of a cashflow. It also blocks the delete of the first snapshot while the next
  one has cashflows.
- A summary adds amounts only within one currency.
- An incomplete edit, such as a lone sign or a decimal point, is not zero.
  Only a finite value commits.
- A stored cashflow `amount` is positive for a deposit into the portfolio and
  negative for a withdrawal. The returns code changes the sign to the Excel XIRR
  convention.

## Returns

`src/features/networth/returns.js` holds the formulas and their sources:
Modified Dietz TWR (CFA Institute, GIPS 2020 §IV.A.1) and XIRR with the Excel
365-day convention.

- The net-worth percentage change divides by the magnitude of the opening
  balance. A move toward zero from net debt is positive. A zero opening
  balance has no percentage.
- TWR needs a positive chained capital base at each step. When the product
  reaches zero or less, cumulative TWR, annualized TWR and each later chart
  point are unavailable.
- XIRR nets all flows of the same UTC day before root analysis. Row order
  cannot change the result.
- XIRR searches the inclusive domain `[-0.999, 10]`. Endpoint roots are
  valid. A root within the tolerance just outside an endpoint is reported as
  that endpoint.
- When the running-total certificate proves that zero is the only root, the
  rate is exactly 0. Otherwise a rate is reported only when certain NPV signs
  bracket it within `1e-10 * max(1, |r|)`.
- A failed XIRR has a typed reason, for example `no_root` or
  `ambiguous_xirr`. Next to an available TWR, the UI tells why XIRR is
  unavailable. It never guesses a rate.

## IBKR import

An IBKR statement changes Net Worth only after all of these checks pass:

- Account and date provenance.
- A complete parse.
- NAV reconciliation after the plan.
- The delivery identity and stable target IDs.

These rules also apply to an import:

- The statement day and the snapshot day can differ. The preview shows a
  warning. At Apply, the target day must still match the live snapshot.
- Import keeps the snapshot date and the snapshot FX. Reconciliation uses only
  the rates of the Base Currency Exchange Rate section of the statement. It
  never uses snapshot FX instead.
- The NAV reconciliation tolerance is one unit of the base currency. It is a
  precision limit, not a limit relative to size.
- Reconciliation needs a finite statement cash value and the base currency of
  the statement. Without them, the result is indeterminate and Apply is
  blocked.
- A multi-day statement binds positions, cash and NAV to the end of the
  period.
- One statement has one account, one base currency and one period. A second
  distinct value fails before the preview.
- One normalized `ticker|currency` occurs at most once. Each Open Positions
  row needs a nonblank symbol.
- The CSV parser rejects an unclosed quote at end of file and stray quotes.
  It accepts a BOM, CRLF, quoted commas, multiline fields and doubled quotes.
- Apply is one verified plan. It must match the preview digest, the broker
  binding, the target, the covered-position fingerprint and the
  duplicate-delivery guard.
- A provider account binding and a delivery belong to at most one account in
  each snapshot.
- The preview shows the complete plan. Mandatory deletions need an explicit
  acknowledgement. Unknown previous cash is not zero.
- The preview closes only after the target account records the delivery ID.
  A late rejection keeps the preview open and shows the outcome.
- A newer file selection cancels each older preview, error and apply.

## Privacy mode

Privacy mode covers detail views, cashflows and the import workflow, not only
the headline cards.

- It masks amounts, exact percentages, signs, sign colors, tooltips and
  accessible text.
- Return charts show the same shape for all values.
- Rebalance and target state look the same for all values and cannot be
  changed.
- It removes each protected input at once, also an editor that was open
  before privacy mode started.

## Interface

- The application language, not the OS locale, controls each number, date
  and string.
- The shared header keeps each section and utility reachable without page
  overflow at 320, 500 and 720 px and at desktop width.
- View state, such as expanded accounts, collapsed classes, sort order, columns
  and chart visibility, uses the device-local `meridian:networth:layout:*` keys.
  These keys are not in `PERSISTED_KEYS` and do not sync.
