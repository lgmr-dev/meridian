# Period navigation

Budget years, Net Worth snapshots and Tax years use the shared
`src/components/ui/PeriodNavigationButton.jsx`. These rules are owner decisions
that the component does not explain.

- Size the target by input type, not by viewport width. The button is 28 px for
  a fine pointer and 44 px for `any-pointer: coarse`. A zoomed desktop layout
  stays compact.
- Draw both arrows with the same SVG. Do not use Unicode triangles: their glyphs
  depend on font and emoji fallback.
- The shared button owns its colors. Callers do not override them.
- Keep `:focus-visible` scoped to `:enabled`. WebKit can keep focus on an arrow
  that becomes disabled at a boundary.
- Navigation selects a period. It does not change financial records or start a
  save.
- Budget and Tax move between available years, which are not always adjacent
  calendar years.
- Net Worth disables an arrow at the first or last snapshot, disables both for a
  single snapshot and hides both when there is no snapshot.

`tests/e2e/period-navigation.spec.js` covers these rules in the browser gate.
