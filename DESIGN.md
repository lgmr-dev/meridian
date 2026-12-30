---
name: Meridian
description: Local-first personal finance instrument. Dense financial data on calm, themeable surfaces.
colors:
  bg: "#191724"
  panel: "#1f1d2e"
  input-bg: "#13111e"
  border: "#26233a"
  text: "#e0def4"
  text-dim: "#aaa4c2"
  muted: "#9993ac"
  accent: "#ebbcba"
  accent2: "#f6c177"
  accent3: "#9ccfd8"
  success: "#9ccfd8"
  danger: "#eb6f92"
  pine: "#6aa6ba"
  iris: "#c4a7e7"
  p50: "#ebbcba"
typography:
  stat-value:
    fontFamily: "Inter, sans-serif"
    fontSize: "22px"
    fontWeight: 590
    letterSpacing: "-0.288px"
    fontFeature: "'cv01', 'ss03'"
  section-title:
    fontFamily: "Inter, sans-serif"
    fontSize: "13px"
    fontWeight: 510
    letterSpacing: "-0.13px"
    fontFeature: "'cv01', 'ss03'"
  body:
    fontFamily: "Inter, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    fontFeature: "'cv01', 'ss03'"
  stat-label:
    fontFamily: "Inter, sans-serif"
    fontSize: "12px"
    fontWeight: 510
    fontFeature: "'cv01', 'ss03'"
  form-label:
    fontFamily: "Inter, sans-serif"
    fontSize: "14px"
    fontWeight: 510
    fontFeature: "'cv01', 'ss03'"
  data:
    fontFamily: "Inter, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    fontFeature: "'cv01', 'ss03'"
rounded:
  hairline: "2px"
  small: "4px"
  control: "6px"
  card: "8px"
  pill: "9999px"
components:
  button-run:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.bg}"
    rounded: "{rounded.control}"
    padding: "8px 24px"
  button-run-fixed-width:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.bg}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    width: "180px"
  button-extra-action:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "8px 16px"
  button-clear:
    backgroundColor: "transparent"
    textColor: "{colors.text-dim}"
    rounded: "{rounded.control}"
    padding: "8px 0"
    width: "80px"
  button-cancel:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "8px 0"
    width: "80px"
  input:
    backgroundColor: "{colors.input-bg}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "6px 10px"
  input-money:
    backgroundColor: "{colors.input-bg}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "4px 8px"
  stat-card:
    rounded: "{rounded.card}"
    padding: "16px"
  pill:
    rounded: "{rounded.pill}"
    padding: "2px 8px"
---

# Design System: Meridian

This file gives the design intent of the shipped system. The frontmatter holds
the values of the default theme, `rose-pine`. `src/theme.js` and
`src/components/ui/` are the source of truth. When this file and the code
disagree, the code is correct.

## Overview

Meridian is a financial instrument for focused work on real financial data.
The numbers are the main content. The interface stays quiet, dense and legible.

Hierarchy comes from weight, size, tint and full-width dividers, not from
decoration.

## Colors

`applyTheme` copies a palette into the mutable `C` object. A style that reads
`C` during render gets the new colors.

Token roles:

- `bg`: the app background, the active top tab and the tab action banner.
- `panel`: the header, sidebars, tooltips and the remote changes banner.
- `inputBg`: text, number and select inputs.
- `border`: dividers and control borders.
- `text`, `textDim` and `muted`: primary text, labels, and disabled controls.
- `accent`: interaction, such as the active tab, the run button, the focus ring
  and the selected state.
- `accent2`: warnings. `danger`: errors, losses and destructive actions.
  `success`: positive results.
- `accent3`, `pine`, `iris`: status messages and chart series. `pine` also
  gives the percentile bands, and `p50` is the median line.

A component makes a tint when it appends a two-digit hex alpha to a token, for
example `C.accent + "22"` for a selected background. This works only for a
six-digit hex token. The `meridian-pro` `border` is an `rgba()` value, so
`C.border + "22"` is not a valid color in that theme.

`applyTheme` and `applyLang` change `C` and `T` in place. A `useMemo` that reads
them, or `categoricalColors`, must not have an empty dependency list. For `T`,
include the translation revision.

## Typography

Inter is the only family. Use `sans` for UI text and `mono`, which adds
tabular figures, for data. There is no monospace font. The app root uses
`mono`, so text without a spread gets tabular figures. Use the `W` weights
for hierarchy: `read` for text, `ui` for labels and buttons, and `strong` for
stat values.

## Layout

A tab that runs a calculation starts its content with `TabActionBanner`. Rows
are compact. Numbers in tables are right-aligned, and column widths are stable.
Coarse pointers and narrow windows get 44 px touch targets. Period navigation
sizes its buttons by pointer type only. See [Period
navigation](docs/period-navigation.md).

The Run label of `TabActionBanner` is "▶ " plus an uppercase verb and object
from i18n. It stays the same after a run, and only a running operation changes
it. A disabled Run always shows a `runDisabledReason` that names the fix.

## Elevation & Depth

Depth comes from tonal layers: `bg` for the canvas, `panel` for the header and
sidebars, and `inputBg` for inputs. Borders separate the layers. Only floating
elements have a shadow: tooltips, menus, dialogs, drag previews and the remote
changes banner. The tab action banner, cards and sections have no shadow.

## Shapes

Corners are small, and the frontmatter `rounded` tokens give their sizes. The
header and the banners are square. A stat card has a 2 px top border in its
value color.

## Components

The shared components are in `src/components/ui/`. Category charts take their
colors from `categoricalColors`. Other charts give each token a fixed
meaning.

## Do's and Don'ts

- Do use the existing primitives (`StatCard`, `Pill`, `Section`, `InfoTip`,
  `Select`, the inputs) and the `ResizableSidebar` defaults. Look at three
  existing examples before you add a fourth.
- Do not use a left or right border wider than 1 px as a level marker.
- Do not use gradient text or decorative sparklines.
