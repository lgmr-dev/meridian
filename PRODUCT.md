# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users and purpose

Meridian is local-first personal finance software for people who plan for early
retirement. The users have high financial literacy and work for long, focused
sessions, mostly on a desktop, often in several tabs. The React interface also runs inside a Tauri
desktop shell. Correct numbers and recoverable saved data come before
presentation.

## Operating context

Each tab is a dense financial view: tables, time series, percentile bands and
allocation breakdowns, with precise amounts and English and Portuguese labels.
Budget has yearly records, a monthly bank CSV review, explicit Save and Reset,
and an all-years Overview.

## Capabilities and constraints

- A translation changes the presentation, never the financial identity of a
  record.
- A catalog remapping keeps the financial totals, the original records and the
  import evidence.
- Budget offers selectable default categories and custom entries, not a
  prefilled table of unused categories.
- Shared tests and demonstration recordings use synthetic data only.

## Evidence and authority

The owner asked to keep the established layout. `src/theme.js` and the shared
components in `src/components/ui/` are the visual authority. Design work
extends that system and does not start a new visual identity.
