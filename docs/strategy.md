# Strategy methodology

This document gives the data rules, the model decisions and the limits of the
Strategy tab: Backtest, Optimize and Explore. The code is in
`server/features/strategy/` and `server/platform/market_data/`.

## Market data

- The shared history starts on 1990-01-01. Sharadar prices start at the end of
  December 1997. A run uses only the months that all its tickers have. To
  compare the two sources, set the same start year, 1998 or later.
- A usable price CSV has both `Adj Close`, the official total-return price,
  and `Close`, the official price without dividends. A Yahoo CSV also needs a
  `Dividends` column, also when each month has zero distributions.
- Backtest derives the dividend income of a month from the difference between
  the `Adj Close` return and the `Close` return. A dividend and a Yahoo
  capital-gains distribution both count as a distribution. In a month that
  Yahoo marks with no distribution, the income is zero.
- In each other month, and in each Sharadar month, Backtest bounds the income
  by the precision of the published quotes. Income that the precision cannot
  resolve is zero. Income that is provably negative stops the run.
- Sharadar puts the value of a spin-off into `Adj Close` only, so Backtest and
  Optimize count that value as dividend income. Yahoo usually records a
  spin-off as a split, which changes both columns. The total return is not
  affected.
- The current calendar month is incomplete, so Strategy excludes it from the
  price history.
- A CPI refresh keeps the longest complete monthly prefix of the response. A
  valid prefix replaces the cache. The FRED download has a 30-second socket
  timeout. If the refresh fails, Meridian reuses a validated cache when one
  exists.
- BLS published no CPI for October 2025, because the federal government was
  shut down. Meridian uses the geometric mean of September and November 2025 for
  that month only, the
  [BLS method](https://www.bls.gov/cpi/factsheets/approximating-missing-data.htm).
  The CPI file marks the value as estimated, and each USD result that uses it
  shows a note. A published value replaces the estimate. Each other missing
  month still ends the CPI series.
- In USD, Backtest uses only the months where prices and CPI overlap.
- FX and HICP refresh failures reuse only a cache that passed validation.

Explore downloads Sharadar histories with 8 parallel workers. They make about 64
calls in 10 seconds, below the Nasdaq Data Link limit of 300 calls in 10
seconds. Yahoo downloads stay serial, because Yahoo limits the rate sooner.

Each price series needs a USD quote currency that the provider reports. Meridian
does not infer a currency from the ticker or its exchange suffix. A series in
another currency stops the run, because there is no historical conversion to
USD.

Each Strategy run reads a private snapshot of the price cache. The snapshot
keeps each file at its canonical provider path, so an engine never starts a
download while it reads the snapshot.

## EUR denomination

- From January 1999, the EUR rate is the last daily FRED `DEXUSEU`
  observation of each month. It aligns with month-end prices.
- Before 1999, the rate is the monthly average of FRED `EXGEUS`, converted
  with the fixed rate of 1.95583 DEM per EUR.
- Explore is nominal. EUR adds FX, but no CPI or HICP.
- Backtest and Optimize use HICP for real EUR values. So an older U.S. CPI
  cutoff cannot shorten their EUR history.

## Explore clustering

A cut is one choice of the cluster count in the correlation hierarchy. Auto
selects a cut only when it finds a validated elbow:

1. The candidate is the strongest positive bend above the endpoint chord in
   the observed log-dispersion curve.
2. A predetermined nested search bound is eligible when it leaves at least two
   cuts beyond the candidate. At least two bounds are eligible, and at each one
   the maximum bend stays within one cut of the candidate.
3. Each circular-block history recomputes the full correlation hierarchy.
   The support is the share of these histories whose candidate is within one
   cut of the observed candidate.
4. Auto accepts the candidate only when the exact one-sided 95 % lower
   confidence bound of the support is above 50 %.

Otherwise Auto reports an inconclusive result. More bootstrap samples reduce
the Monte Carlo error. They do not change the decision rule.

The gap statistic is no longer computed. Its uniform reference null did not
answer the hierarchy-elbow question. Saved gap results still load, but they
are not verified.

Backtest does not cluster. HRP uses a fixed recursive single-linkage order
without an automatic cluster count.

The requested cluster count is an upper bound. When merge heights tie, a cut can
have fewer clusters. Explore does not split tied or identical histories to reach
the requested count.

### Most traded

"Most traded" ranks each ETF by the median daily USD `Close × Volume` over the
last 60 reported cohort sessions up to the end of the analyzed history. This
measures trading activity, not fund size or full ETF liquidity. It uses only the
selected price provider. A missing or invalid volume removes the ETF from the
ranking. So does a missing row for one of the 60 sessions. Ties use ticker
order.

### Group statistics

Each group shows these statistics:

- The mean of the distinct Pearson correlations of the pairs in a group.
- The mean of the arithmetic annualized returns of the members,
  `12 × monthly mean`.
- The mean of the annualized sample volatilities of the members. This is not
  the volatility of a diversified portfolio.

Each stability block must be shorter than the observed history.

## Transaction costs

Backtest and Optimize use a hybrid cost model:

- Spread and slippage: default 0.10 %, range 0 % to 1 %.
- Fixed fee per order: range 0 to 100, in the result denomination. The UI
  default is 3. The API default is 0.

One order is one buy or sell of one asset with an intended notional of at
least one minor unit of the denomination. Costs apply to initial purchases,
scheduled and threshold rebalances, contributions, interest-funded sales and
forced liquidations. The engines do not sell at the horizon, so there is no
terminal fee. The fixed fees of an event are reserved before the
self-financing spread solve.

Taxes and nonlinear market impact are not modeled.

Without leverage, a threshold rebalance starts when an asset weight moves more
than the threshold, in absolute percentage points. With leverage, it starts when
`|actual leverage - target| / target` is more than the threshold.

## Risk-free rate

In the UI, each denomination has its own risk-free rate: 4 % for USD and 2 %
for EUR. The owner set these UI defaults, the fixed fee and the 5-point
threshold default on 2026-11-25. Saved settings keep their earlier values. An
API request without these fields uses a 4 % rate and a 10-point threshold.

An older desktop app has no separate EUR risk-free rate. If it saves Strategy
settings in a shared data directory, EUR runs use the single rate.
Update the desktop app before you edit Strategy settings in both apps.

## Leverage

Leverage is off by default. When it is on, the defaults are a 1.5x maximum, a
25 % maintenance margin, full deleveraging on a margin call and a 1.5x
intra-month proxy. The saved 3.5 % borrowing rate is only an example value.
Apply the current rate of the denomination before a live leveraged run.

- A partial margin call deleverages to the lower of 2x and the configured
  target.
- Ruin, a fall below one unit, is a reported event. Later maintenance calls
  still apply.
- The displayed maximum leverage is the highest of the opening leverage and
  each month-end leverage of the run, measured after contributions and
  rebalancing.

The 25 % maintenance margin default follows the IBKR Reg T rule for liquid ETFs.
The 3.5 % example borrowing rate is the ECB rate of 2.5 % plus an IBKR spread of
1.0 % for EUR balances above €100,000.

## Metrics and optimizers

- Sortino uses a minimum acceptable return of 0 %. It does not subtract the
  risk-free rate.
- An undefined Sharpe ratio is shown as unavailable.
- Optimize fails when a sample covariance is rank-deficient or numerically
  ill-conditioned.
- Bayes-Stein return shrinkage uses the finite-sample covariance correction of
  Jorion (1986). It fails when `T <= N + 2`, where `T` is the number of
  monthly return observations and `N` is the number of assets.
- Return-tilted HRP shows the tree of the full sample, not the tree of the
  first bootstrap sample.
- A zero-weight Backtest row stays in the configuration. It is excluded from
  data download, alignment, computation, comparisons and data hashes.

The Backtest XIRR in `server/features/strategy/returns.py` is a port of
`src/features/networth/returns.js`. No test compares the two. Make each change
in both files.

The p10, median and p90 weights are three complete bootstrap portfolios. Each
one is the feasible portfolio nearest to that percentile of the first
principal-component score. They are not the quantiles of each weight.
