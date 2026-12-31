# Budget invariants

Read this before you change Budget validation, merge, sync or totals. Each
rule is an owner decision that a change can break without a failing type
check. Change a rule only after a new owner decision, and update the tests
and this page in the same change. The data contract of the feature is in
[budget-contract.md](budget-contract.md).

## Terms

- Exact v2: a Budget payload that declares `schemaVersion` 2.
- Legacy: a payload with no version or with version 1.
- Clock: a timestamp with a time zone on one record. A merge compares clocks.
- Last-writer-wins (LWW): of two versions of one record, the version with the
  newer clock wins.
- Incarnation: the `incarnationId` of a year. A new year with the label of a
  deleted year gets a new incarnation.
- Tombstone: a record that marks a delete and has its own clock, so that a
  merge can order the delete against later writes.

## Validation

Validation protects the saved file from partial or guessed data.

- Validate the complete payload before import, save, backend persistence and
  statistics. Validate before you apply defaults.
- A JSON import must start with one plain object. Reject `null`, booleans,
  numbers, strings and arrays before any default, migration or merge. A
  rejected import changes no draft, no browser storage and no sync state.
- Validate exact v2 strictly at each boundary: browser storage, storage
  events, JSON import, the API and the backend merge. An explicit empty
  collection, such as `fxRates: {}`, stays empty.
- Exact v2 never infers a stable ID, a clock, a container shape or a
  currency. One exception: a v2 file that omits both `availableTagIds` and
  every `tagRefs` gets deterministic tag generation IDs. Reject partial or
  conflicting generation metadata.
- A static year owns `values`, `valueItemIds` and `staticValueMeta`, and has
  no `months` key. A dynamic year owns `months` and none of the static keys.
  A key of the wrong kind is invalid, also when it is empty.
- A clock matches `YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 6
  digits, and `Z` or `±HH:MM`. Reject a clock more than 5 minutes after the
  trusted time. Do not clamp a bad clock.
- Compare stable IDs exactly. Do not trim them. An exact-v2 ID with outer
  whitespace fails at the frontend and backend boundary.
- A label or an ID can also be an inherited JavaScript name such as
  `constructor`. Use the safe own-key record helpers for each read and
  write.

## Legacy data

Legacy data comes from the earlier UI. It is not corruption.

- Only legacy input gets migration. The migration is deterministic and
  idempotent. Validate its result again before you use it.
- Migration puts a transaction in the year and month of its date. It
  reinterprets static values with the current group type. It keeps incomplete
  labels and types as visible pending repair. It never guesses a label and
  never drops a record.
- Only an explicit array of 12 numbers becomes a static series. Do not pad,
  truncate or coerce another value.
- Pending-repair data is accepted only when Meridian restores its own saved
  data. JSON import and API writes stay strict.
- A legacy transaction without `currency` takes the base currency of that
  time. Hash its ID from the original fields before you fill in the currency.
- The browser and the backend compute legacy IDs with the same
  serialization: JSON scalars, ECMAScript number spelling and UTF-16 code
  units. Shared golden vectors test this. Never compute an existing ID again.
- Legacy data uses one `legacy` incarnation until migration writes exact v2
  incarnation metadata.

### Legacy `savings` groups

- `savings` is a supported legacy group type. Its signed amounts count as
  outflows that are not income, and as reserve that is not discretionary. It
  is not a transfer and not the savings-rate metric.
- Migration changes `savings` to `expense` only when no amount changes: a
  dynamic group, or a static group with no positive value. Names, IDs,
  amounts, order and clocks stay the same.
- A static `savings` group with a positive credit stays `savings` with its
  sign. If a merge would make it an expense, reject the save. Never flip the
  sign.
- New groups and repair choices offer only `income`, `expense` and
  `discretionary`.

## Identity

Stable IDs, not labels, decide which records are the same.

- Stable IDs identify groups, categories, items, transactions and import
  batches for sync. Labels are display text and legacy keys.
- Schema IDs are unique in one year. Transaction IDs and import batch IDs are
  unique in the whole Budget, because records can move between years.
- Each static value, manual value and transaction tag has an explicit item
  reference. An explicit `null` means deliberately unbound. Never bind a
  `null` or a deleted ID again by its label.
- An item label is unique in one year. A rename moves each value keyed by
  that label in one write and keeps the original record clocks.
- A deleted ID cannot hide behind a live label with the same name.
- `availableTags` is a preference list. A tag control offers a label only
  when the selected year has a live item with that label. Each tag label has
  a generation ID. Removal retires the generation. When the label comes back,
  it gets a new generation, and old assignments stay inactive.
- When two schema nodes have the same position, order them by the canonical
  ASCII key of their stable ID. The browser and the backend use the same key.

## Clocks and merge

- A clock belongs to one record, not to its year or month. An edit to
  another record in the same year does not change it.
- A local write uses `max(trusted now, newest observed Budget clock + 1 ms)`.
- Compare clocks as exact integer microseconds. A local write uses
  milliseconds. After a clock with more precision, write the first
  millisecond after it.
- When two clocks are equal, compare the canonical JSON content key. A delete
  wins over an update with an equal clock.
- LWW applies only to the same key or schema node. Writes to different keys
  or nodes are independent.
- The year type is one unit. When replicas disagree on the type, the winning
  year clock supplies the complete `months` or static container.
- Records merge only within one incarnation. Different incarnations select
  one complete winner.
- A static cell keeps its magnitude and the group type at edit time. If the
  live group type differs after the merge, apply the live sign to the
  magnitude. Zero stays zero. Dynamic transactions do not use this rule.
- Two valid exact v2 replicas must not merge into an invalid result.
  Validate the merge result before you use it.
- Top-level preferences and `tagHealthWarnings` have their own field clocks.
  An unrelated year save cannot overwrite them.
- A Budget with a nonzero amount in its base currency cannot merge with a
  Budget in another base currency. Block the save and show the reason.
- FX entries merge by `updatedAt`. A legacy entry without `updatedAt` merges
  by `fetchedAt`.
- Budget tombstones use exact microseconds, not the millisecond selector of
  Net Worth.

## Deletion and replacement

A delete must win over older writes and lose to newer ones, and a
replacement must not merge with the state that it replaces.

- A year tombstone deletes the year only when it is at least as new as each
  record in that year, also unsaved draft records. A newer live write retires
  an older tombstone in each merge layer and in each order.
- A new year with the label of a deleted year gets a clock newer than the
  tombstone.
- A transaction tombstone works the same way. A newer write with the same ID
  retires an older tombstone.
- The metadata record of a manual entry has exactly one of `updatedAt` and
  `deletedAt`.
- Clear Month is one ordered bulk delete. Each cleared label keeps its item
  ID and gets `{deletedAt: clearedAt}` with the exact `clearedAt` string. It
  deletes each transaction that was created at or before the clear. A later
  edit does not bring back a cleared transaction.
- Exception, from 2026-12-31: a moved transaction stays in its new month when
  the device that cleared this month had not received the move. The move can be
  older or newer than the clear. The move tombstone in the source month shows
  which moves a device received. An explicit delete in the source month also
  counts as this evidence. A merge keeps this tombstone while the
  transaction stays in its new month. The clear deletes the transaction only if
  its state holds the transaction in no month. This applies also when no state
  has the tombstone.
- A removed item, category or group keeps its static and manual records. They
  are out of the totals but still fix the currency until the user confirms
  the repair. The repair writes 12 zero clocks or a manual tombstone.
- A key deletion in a storage event, a reset, a quarantine recovery and an
  explicit replacement replace the state. They are not merge input. Each
  draft based on the old state becomes invalid.
- A clean JSON restore replaces the whole config, also the import rules. Its
  replacement ID and clock go through the cache, the outbox, the backend
  merge and the acknowledgement. Its clock is newer than each observed clock.
- A dirty draft merges a valid JSON import and keeps its own edits. A clean
  draft is replaced. Merge metadata, inactive tombstones, applied hashes and
  the FX cache do not make a draft dirty.
- JSON import and server reload share one latest-intent generation. The
  newest operation wins. Unmount ends the generation.

## Save, sync and recovery

A save must be durable before Meridian reports it, and an unreadable file
must never become an empty Budget.

- A config write lock covers read, validate, merge and write. A timeout means
  no write. Never continue without the lock.
- The lock is a POSIX advisory lock on a kept file. The kernel releases the
  lock of a crashed writer. Elapsed time never removes a live writer.
- A config write reports success only after it flushes the file, the
  replacement and the directory. A flush failure is an error.
- Sync acknowledges and retries each key separately. A rejected Budget does
  not block another key.
- An acknowledgement owns only its sent generation and value. A conflict
  choice owns the generation that the user saw.
- Save reconciles the local cache and the durable queue under the same
  storage lease that guards the enqueue.
- A save acknowledgement updates the saved baseline. It does not reset a
  newer unsaved draft. Only Use saved, repair, recovery and replacement reset
  it.
- A browser storage or size failure keeps the draft dirty and retryable.
- `syncReady` is true only after each saved config reaches browser storage
  and its consumer.
- Keep the bytes of unreadable saved Budget data. Only a file that the
  backend confirms as unreadable or invalid can be reset, and the backend
  then quarantines it. A local parse failure reloads the saved state and
  sends no repair request.
- A GET isolates a corrupt key. A programming exception does not prove that a
  file is corrupt.
- A blur without a value change is not a write and does not move a clock.
  Clearing an existing value is a delete. An untouched empty field is not.
- Budget and Net Worth register unsaved drafts with the app shell. While a
  draft is dirty, a reload after a remote change needs an inline
  confirmation, and the browser asks before unload.
- A revoked namespace makes the open draft read-only. The user can still
  download it before reload.

## Data directory change

- The data directory does not change while the process runs. A new choice
  applies after a restart.
- Until the restart, each API call except health and the data-directory
  routes fails with `data_directory_restart_required`.
- The browser records the change first. It clears its synced storage,
  versions and outbox only after the restarted backend reports the new
  directory. An empty new directory does not inherit the old one.
- Apply is unavailable while a Budget or Net Worth draft is dirty or sync is
  not settled.

## Money and arithmetic

These rules decide the sign, the period and the currency of each amount.

- A dated transaction belongs to the year and month of its date. No flow
  moves it to another period.
- `baseCurrency` is the currency of totals and of the display. New manual
  transactions start in it.
- A transaction amount stays in its own ISO currency. An FX change never
  changes the stored amount.
- Static values take their sign from the group type: income is positive,
  expense and discretionary are negative, and zero is neutral. A change of
  group type gives each nonzero value the new sign.
- Dynamic transactions keep their explicit sign. A refund increases the
  balance and reduces the annual expense and the expense-to-income ratio. A
  reserve requirement clamps a refund to zero outflow.
- Each percentage with income as divisor needs income greater than zero.
  Otherwise it is unavailable, not zero.
- The year Total of a table uses all 12 months for its sum and its ratio.
  Current-year cards can use year-to-date values.
- Historical years show recorded values. Future years show planned values. A
  current year with 1 to 11 populated months gets a year-end projection.
  Other years get none.
- Untagged transactions are out of the annual totals. Each annual view shows
  the count and the months of these exclusions.
- Use checked arithmetic for FX, sums, averages, ratios, projections, charts
  and migration. An overflow makes the result unavailable.
- An unavailable value stays `null` and shows as `—`. Do not write
  `null || 0`. A real zero shows as zero. Signed zero becomes zero at display
  and write.
- Meridian writes a number only when the complete draft parses as one finite
  decimal, without an exponent, in the locale of the edit. A focused draft
  keeps the locale that was active when the edit started.
- Display rounding never changes a stored value or an FX rate.
- The transaction-currency help names the active base currency. Do not
  hardcode EUR.

## Exchange rates

A total in the base currency needs a dated FX rate for each foreign
transaction. These rules keep a guessed or early rate out of the totals.

- Missing dated FX makes the cards, the table, the projection and the charts
  of that year unavailable together. Do not show a partial total. Never use
  a flat or guessed rate.
- Missing FX blocks the totals only for a transaction that resolves to a live
  item. An orphan, `null` or untagged transaction cannot block the totals.
  Meridian can still fetch its rate for repair.
- Keep the full positive precision of the provider rate. A small valid rate
  never shows as zero.
- The observation date must be on or before the requested date. An earlier
  market close is valid. The route, the fetch and the consumers reject a later
  observation.
- `fetchedAt` is the time of the fetch. It decides the provisional state and
  the maturity. `updatedAt` is the merge clock.
- A rate fetched before its requested date is provisional. At UTC maturity it
  becomes unavailable, and Meridian fetches it again.
- A rate is final only with evidence: a same-day observed close, or a
  `fetchedAt` on or after the requested date. Without either, exact v2
  rejects `provisional: false`. A legacy entry without the flag is a
  provisional planning rate.
- Do not decide finality from the distance between dates.
- For each currency pair and date, automatic fetches stop after 3 failures in a
  row. Retry clears the count. The maturity clock refreshes all derived
  totals, also when the fetch fails.
- Overview uses the same valuation time as FX resolution. Do not make a noon
  time from a date string.

## CSV import and review

- Each nonempty supported CSV row becomes a transaction or a row-numbered
  warning. A blank, zero or signed-zero amount gives a warning and counts in
  the review.
- A C6 row with both `Entrada` and `Saída` nonzero is rejected with a
  warning. Do not net or split it.
- A fingerprint is evidence of similarity, not identity. Each collision needs
  an explicit same or different decision from the user, also when all the
  text matches.
- The candidate pool covers all live dynamic years and months. A selected
  existing row resolves at its actual period and live item.
- The user assigns collision rows one to one. Each existing candidate goes to
  at most one parsed row. Row order does not decide.
- An existing row has three tag outcomes: keep, set or clear. Accept all
  never overwrites a manual decision.
- Import review keeps its generation and content hash until success or
  cancel. A failed apply keeps the choices for a retry.
- History separates additions from changes to existing rows. Batch removal
  deletes only its own additions.
- The original bank evidence merges apart from the effective amount. Merge
  the snapshots and aliases as a union. Keep conflicting observations and
  show the conflict.
- Review edits only names, signed amounts and notes. Review rejects a share
  patch from the retired split feature.
- Suppression hides automatic suggestions. It does not hide the kept category
  of an explicitly matched row.
- An invalid group type in another year can block a save. Keep the draft and
  offer an explicit repair. Never infer the type.

## Library and catalog

- Catalog names and translations are not financial identities. Original
  aliases and posting IDs stay. Custom labels stay exactly as typed.
- Consolidation happens only in report headers. It never splits a
  transaction or merges its source records.
- For the addition order and the display moves, see
  [Calculation order](budget-contract.md#calculation-order).
- Archived and hidden rows stay in the totals.
- Topics organize search only. Custom identities never join because their
  labels match.
- Zero activity is not a reason to delete or merge a category.

## Pending actions

An action that waits for a confirmation must apply to the record that the
user selected, or not at all.

- A pending rename, delete, child creation, value edit or reorder targets the
  stable ID that the user selected, not an array position.
- A pending action also keeps the year incarnation, the year and month, and
  the target IDs. Delete Year, Clear Month, import removal, manual values,
  transaction amounts and CSV review cancel if any of these change before
  the commit.
- The mutation checks the identity again. A stale action writes no clock,
  tombstone, batch, rule or hash.
- A new group, category or item stays local until it has a name and a type.
- A focused number input keeps its target and baseline. An untouched input
  cannot overwrite a newer value from a peer.
- Delete Year keeps the last year in the UI. A valid empty Budget can still
  be saved or reset.

## Layout decisions

- The group type is a row action beside Delete. Hover or focus shows it.
  Coarse pointers and repair cases always show it.
- Do not widen the yearly name or number columns. Do not add permanent type
  selects. The owner reported both as density regressions.
- A collapse state follows the stable node ID.
- The color of a Total cell follows the value in that cell.
