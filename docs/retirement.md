# Retirement methodology

This document explains how the Retirement simulation and the rent-vs-buy
property-sale tax work. The engine is in
`server/features/retirement/engine.py`. The rent-vs-buy model is in
`server/features/retirement/realestate.py`.

## Circular block bootstrap

A simulation draws its monthly returns from history in contiguous blocks.
Independent monthly draws would destroy serial correlation, for example the
way that bad months cluster. Blocks keep that structure.

The bootstrap is circular. The history is treated as a ring, so a block that
starts near the end continues at the start:

```text
History: Jan 1990, Feb 1990, ..., Dec 2023
Block of 6 months that starts at Nov 2023:
  Nov 2023, Dec 2023, Jan 1990, Feb 1990, Mar 1990, Apr 1990
```

With the wrap, each historical month has the same probability of a draw. The
block length varies between `block_min_months` and `block_max_months`. A fixed
length, for example exactly 12 months, would keep seasonality as an
artifact.

One index matrix selects the rows of all return series and of CPI, so a
simulated month keeps the correlation between assets and inflation.
Retirement and Strategy share `generate_bootstrap_index_matrix`. A change to
its draw order changes the result of each seeded run.

A blank seed gives new random draws. A fixed seed gives the same paths for the
same data and inputs.

The draw order is fixed. For each simulation in turn, the generator draws one
block length and then one block start, until the row is full. A batched draw
rewinds the generator and draws again only the pairs that it used. Thus the next
draws of the caller do not change.

## Monthly step

The engine evolves nominal wealth and reports real wealth. Month 0 is the
opening wealth. Each month `t` from 1 first advances cumulative inflation with
that month's CPI draw. Then it
applies these steps in order:

```text
w = max(w × (1 + r_nominal[t] - dividend_drag), 0)
if t % 12 == 0:
    w = max(w - order_cost, 0) × (1 - order_cost_pct)
w = max(w + contribution_nominal - gross_withdrawal_nominal[t], 0)
wealth_real[t] = w / cumulative_inflation[t]
```

The first floor gives the portfolio limited liability: a market loss cannot
consume the contribution of the same month. The gross withdrawal is the
requested amount before the withdrawal tax. The final floor stops the
portfolio at zero, so less than the gross amount can leave it.

A contribution is a fixed nominal amount, so its purchasing power falls over
time. Fixed-real and Guyton-Klinger spending is a real amount. The engine
multiplies it by cumulative inflation, so it keeps its purchasing power.

Real values use U.S. CPI (`CPIAUCSL`) for USD and euro-area HICP
(`CP0000EZ19M086NEST`) for EUR. The U.S. value for October 2025 is an estimate,
because BLS published none. [strategy.md](strategy.md) gives the rule.

Each month applies the target weights of that month directly. This is the same
as a monthly rebalance to those weights. The engine charges the rebalance cost
once a year and does not track the drift of each asset between rebalances.

## Phases and withdrawal methods

A phase covers a half-open month interval `[start, end)`. It owns the
transitions from `start` through `end - 1`. So a one-year savings
phase contributes 12 times before the retirement-entry state at month 12.

Each phase uses only the inputs of its selected withdrawal method:

- Fixed-real uses its monthly amount.
- Percentage deducts current wealth times the annual rate divided by 12 each
  month.
- Guyton-Klinger uses its guardrails (Guyton and Klinger, 2006, "Decision
  Rules and Maximum Initial Withdrawal Rates").

Values that stay saved for another method do not start retirement and do not
change any result.

A phase follows the global glide path, or it sets its own allocation, which
must sum to 100 %.

The UI defaults for Guyton-Klinger are a 3.5 % initial rate and a 10-year no-cut
window. They are tighter than the 4 % and 15 years of the paper, because
early-retirement horizons can be 50 years or more.

Guyton-Klinger applies only Decision Rule 2 (capital preservation) and Decision
Rule 3 (prosperity). Rule 1 (inflation skip) and Rule 4 (withdrawal source) are
not modeled.

At the start of a Guyton-Klinger phase, each path sets its real monthly anchor
to `initial_rate × real wealth / 12`. After each 12 transitions of the phase, a
withdrawal rate above `initial_rate × (1 + upper_guard_pct)` cuts the anchor by
`cut_pct`, except in the last `no_cut_last_years` of the horizon. A rate below
`initial_rate × (1 - lower_guard_pct)` raises the anchor by `raise_pct`. Payment
13 is the first payment that a decision changes.

## Glide path

The weights move linearly from `start_weights` to `end_weights` during the
`glide_years` before retirement:

```python
alpha = clamp((t - glide_start) / glide_months, 0, 1)
w(t) = start_w * (1 - alpha) + end_w * alpha
```

When `glide_years` is 0, the weights switch to `end_weights` at retirement.

## Tax model

The dividend drag applies each month:

```text
effective_return -= (dividend_yield / 12) * dividend_tax_rate
```

Total-return prices include reinvested dividends. The drag deducts the tax on
those dividends from the monthly portfolio return. Set the dividend yield to 0
for an accumulating fund.

The withdrawal tax is a FIFO approximation for long-held ETFs:

```text
tax_on_withdrawal   = gross × gain_fraction × capital_gains_rate
portfolio_deduction = gross
cash_received       = gross - tax_on_withdrawal
```

`gross` is the requested amount. When wealth is less than `gross`, the portfolio
stops at zero, and the formulas give the requested amounts, not the amounts
paid. The model does not report `cash_received`. The formula only explains the
gross-up.

For fixed-real and Guyton-Klinger spending, the engine solves for the gross
amount that gives the requested net spending:
`gross = spending / (1 - gain_fraction × capital_gains_rate)`. The product
`gain_fraction × capital_gains_rate` must be less than 0.99.

For the German Abgeltungssteuer, use 26.375 % for dividends and capital gains.
This is the 25 % tax plus a 5.5 % solidarity surcharge on that tax. For ETFs
held for 20 years or more, set **Withdrawal Gain Fraction**
(`withdrawal_gain_fraction`) to 85 % to 90 %, because nearly all of the value
is gain.

The request has no general income-tax rate. Without a defined taxable-income
base, such a rate would have no correct effect.

## Result metrics

- Ruin means real wealth below 1 unit of the denomination.
- The survival series is the share of paths with real wealth of 1 or more in
  each month. A path can recover, so this series can rise.
- Ruin tracking starts at retirement.
- The headline month is the earlier of retirement plus 360 months and the last
  displayed month. When retirement is outside the displayed horizon, there is
  no headline.
- The retirement-plus-30 headline is the share of paths whose real wealth
  stays at 1 or more in each month from retirement through the headline month.
- The vulnerability score is the share of paths whose real wealth 60 months
  after retirement entry is below their own real wealth at retirement entry
  (Kitces, 2008). When the displayed horizon ends earlier, the score uses its
  last month. When retirement entry is outside the displayed horizon, there is
  no score, and the progression is empty.
- The vulnerability progression compares each path with its own real wealth
  at retirement entry. It starts at 0 at retirement entry and ends at the
  published vulnerability score.
- `display_months` is the number of monthly transitions. `months`, each
  percentile series and `survival` have `display_months + 1` points: month 0
  and each transition.

## Property-sale tax in rent-vs-buy

Rent-vs-buy applies one calendar-2025 sale-tax policy to terminal wealth, to
the sale-adjusted break-even and to the FIRE price sweeps. The output is a
planning estimate, not filing advice. A missing fact that the run needs, or a
fact in an incompatible currency, stops the run.

The sources are § 23 EStG and BMF EStH 2025, Anhang 26, for Germany. For
Brazil, they are Lei 13.259/2016, Lei 9.250/1995 art. 23, Lei 11.196/2005
art. 39 and art. 40, and the Receita Federal IRPF 2026 guidance.

Germany:

- A primary residence is owner-occupied for the full holding period, so the
  sale has no tax.
- An investment property uses the § 23 EStG boundary of strictly more than ten
  years. A sale after more than 120 months has no tax.
- Each investment request needs a positive marginal tax rate and the annual
  depreciation already claimed, also when the sale is outside the ten years.

Brazil:

- The model buys the property in month 0. The gain is divided by 1.0035 for
  each calendar month from the purchase month through the sale month, and both
  months count (Lei 11.196/2005 art. 40 § 1 II, factor FR2).
- The reduced gain uses the statutory progressive brackets of 15 % to 22.5 %.
- The unique-property exemption and the residential reinvestment treatment
  apply only when the user confirms the qualifying facts.
- The unique-property exemption applies when the sale price is R$440,000 or
  less. With this exemption, the main rent-vs-buy request also rejects a
  purchase price above the converted cap. The sweeps have no purchase-price
  check. Each sweep point tests its sale price against the cap.
- Each request declares its analysis currency. A Brazilian run also needs an
  explicit positive BRL-to-analysis-currency rate. The engine converts the
  R$440,000 cap and the BRL bracket widths with this rate before it compares
  them.

For both countries, the basis is the purchase price plus the acquisition
costs. For a taxable German investment sale, the annual depreciation already
claimed, times the holding period in years, reduces the basis. The basis
cannot fall below zero. The gain is the sale price minus the selling costs
minus the basis. It cannot fall below zero. The German exemptions apply before
this calculation. The Brazilian reduction and exemptions apply to the gain.

Each terminal sale result records the tax year, the source, the policy
currency and the conversion rate that it used. The sweeps do not record them.

Other rent-vs-buy rules:

- The FIRE price sweeps grow the FI target, which is in today's money, with
  inflation. The target and the wealth are then both nominal.
- "Use Portfolio CAGR" is available only when the simulation result and the
  property analysis use the same denomination. A spot FX rate never converts
  a nominal return.
- The sweet spot is the first positive price that reaches FI in the fewest
  months. It is reported only when renting never reaches FI in the sweep, or
  when buying reaches FI strictly sooner than renting.
- The upfront cash is
  `price × (((down + transfer tax) + notary) + broker)`, evaluated from left to
  right. It is rounded to cents with the policy of JavaScript
  `Number.toFixed(2)`. Opening liquid wealth subtracts these cents.
- Sweep prices are rounded half-to-even to whole currency units before the
  engine evaluates the upfront cash.

In primary-residence mode, `monthly_savings` is the saving after the current
living costs, rent included. Each buy month adds the grown rent back and
subtracts the mortgage payment and the ownership costs. The FIRE price sweeps
use the same rule. The rent path invests `monthly_savings` without change.

For a German investment property, the FIRE price sweeps keep the ratio of annual
depreciation to purchase price, because § 7 EStG bases depreciation on the
acquisition cost.

Rental income tax in investment mode is a flat marginal rate. It applies to the
rent after vacancy and the management fee, minus a flat deductible share. The
deductible share is a proxy for itemized Werbungskosten or despesas dedutíveis.

The live Brazilian mortgage rate is the latest BCB SELIC rate (SGS series 432)
plus 2 percentage points. Germany has no live rate and uses the static preset.

The API rounds each monetary component of a rent-vs-buy result to cents. Thus
the browser accepts a difference of up to 0.031 between the sum of the rounded
components and their rounded aggregate.
