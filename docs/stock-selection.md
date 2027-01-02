# Stock Selection correctness contract

Read this before you change a Stock Selection screen, rank or valuation. It
lists the rules that the results must obey and the sources of each model.
Stock Selection is decision support, not a recommendation engine. The server
and the browser check most rules independently.

## Terms

- CoE: cost of equity, the discount rate of a valuation.
- ERP and CRP: the equity risk premium and the country risk premium.
- FCFE: free cash flow to equity.
- D0: the base dividend per share or per quota. See
  [FIIs and REITs: H-Model](#fiis-and-reits-h-model) for the window of each
  provider.
- P/FV: price divided by fair value.
- P/VP: price divided by book value per quota of an FII.
- P/PV: price divided by the present value of a dividend model.
- Competition rank: equal values share a rank, and the next rank skips the
  tied positions. For example, 1, 2, 2, 4.
- FII: a Brazilian real estate investment fund.

## Requests and identity

- One limit of 1,000 tickers covers the union of all selected sources. A
  larger cohort fails. It is not truncated.
- `.SA` is one terminal exchange suffix. An embedded or repeated `.SA` fails.
  Sharadar accepts a terminal `.SA` only for a B3 `11`, `11B` or `11F` fund
  candidate.
- US class shares use the dotted form (`BRK.B`) everywhere. Only the yfinance
  adapter translates `.A` and `.B` to the Yahoo hyphen form. Other Yahoo
  suffixes, such as `7203.T` or `VOD.L`, stay unchanged.
- The cohort order is: normalized watchlist, then index members in source
  order, then FII manager members in source order. The first occurrence wins.
  A saved result must equal this union exactly.
- Meridian accepts 500 to 550 securities for the [S&P
  500](https://www.spglobal.com/spdji/en/indices/equity/sp-500/) and 100 to 110
  for the [Nasdaq-100](https://indexes.nasdaqomx.com/docs/methodology_NDX.pdf).
  Both indexes allow more than one share class per company.

## Asset type

- Provider metadata, not a ticker list, decides the type of a B3 `11`, `11B`
  or `11F` candidate. Only an equity with provider REIT industry evidence is an
  FII. Generic `quoteType=EQUITY` leaves the type unknown.
- The Sharadar TICKERS table is authoritative fund evidence. SFP means a fund.
  `category=ETF` with `table=SEP`, or an equity category with SFP, fails. The
  SFP offering covers ETFs, CEFs and ETNs
  ([Sharadar](https://blog.sharadar.com/2019/01/latest-updates.html)).
- A model override does not change the asset type or the provider. An ETF
  ignores every override.

## Providers

- Sharadar mode uses Sharadar for every supported US asset. Brazilian FIIs are
  the only exception: their row provider is yfinance, and FundsExplorer appears
  only as labeled auxiliary data.
- `max_age_hours` is 24 for Valuation and 168 for screening, engine downloads
  and `/api/validate-ticker`. The plug-in never uses a raw price older than 24
  hours.
- The host never replaces a named provider with another one.
- A `source_unavailable` problem gives the normal outage result of each
  operation: empty statements and dividends, empty metadata, `{valid: false,
  name: null}` for validation, an empty screening price history, and an error in
  the engine download.
- `source_invalid`, a malformed answer or a plug-in failure raises
  `MarketDataFault`. A broad `except` around
  a provider read must let `MarketDataFault` reach the row handler.
- yfinance has no raw file cache. One backend process shares raw statement,
  dividend and history responses for one hour, with at most 8,192 entries.
- The `meridian-provider-fii` plug-in serves FundsExplorer fields with a
  24-hour cache. When its answer fails, the dividend valuation continues and
  the screening cache does not keep the row.
- In Sharadar mode, up to 8 tickers run at the same time. Rows and cache
  writes stay in request order. Brazilian FII candidates run serially.

Meridian reads the S&P 500 and Nasdaq-100 members from Wikipedia and keeps them
for 24 hours. Each request sends a User-Agent header, because Wikipedia refuses
a request without one.

Do not make the one-hour yfinance memo longer. The browser expires a Valuation
result 24 hours after its oldest retrieval, so a longer reuse makes a new result
expire sooner.

## Freshness

- Current price history must be unique, chronological, not in the future, and
  at most 7 days old. The 24-hour result TTL cannot extend this limit.
- After a market closes, Yahoo can return a last row without a close. Meridian
  then uses the close before it. The result records the date of that close. A
  gap in an earlier row fails.
- An annual report is current through 17 months after its fiscal period end: 12
  months to the next period end, 4 months to file and 1 month of grace. A
  period that ends on the last day of a month expires on the last day of a
  month. Meridian checks the age when it reads the statements, so a 24-hour
  result can show an expired report for at most one day.
- The 4 months are the longest deadline of these rules:
  [SEC Form 10-K](https://www.sec.gov/files/form10-k.pdf) (60, 75 or 90 days),
  [SEC Form 20-F](https://www.sec.gov/files/form20-f.pdf) (4 months),
  [Directive 2004/109/EC, article 4](https://eur-lex.europa.eu/eli/dir/2004/109/oj)
  (4 months) and
  [CVM Resolution 80, article 30](https://conteudo.cvm.gov.br/legislacao/resolucoes/resol080.html)
  (3 months, or 4 for a foreign issuer).
  [AIM rule 19](https://docs.londonstockexchange.com/sites/default/files/documents/aim-rules-for-companies.pdf)
  allows 6 months, so the annual data of an AIM company can be unavailable for
  up to one month of a year.
- When the newest SF1 period is too old, the Sharadar row is an error. When the
  newest Yahoo period is too old, that statement is unavailable. A Yahoo REIT
  or FII keeps its price and its DDM on cash dividends.
- The annual data of one Sharadar row comes from one SF1 snapshot. Two
  snapshots make the row an error.
- Raw Sharadar prices allow at most 5 minutes of future clock skew.
- Unordered or duplicate observations fail. They are not sorted.
- The market-data `fetched_at` and the Valuation `source_fetched_at` are the
  oldest source acquisition, not the time of a cache read. ETF-only Valuation
  results also expire after 24 hours.

## Caches and saved results

- Cache reuse is a 24-hour point-in-time policy. It does not claim that the
  provider data is unchanged. Transient failures are not cached.
- A change to a Quality or Valuation calculation rule bumps
  `screening_algorithm_version` in `server/stock_selection_identity.json`.
  Saved results of the old rule then show as stale.
- A saved Valuation result with a missing or different `algorithm_version`
  loads as stale. The Value pillar ignores its P/FV.
- Legacy saved rows without their evidence are not migrated. The user runs
  them again.
- A saved value of the wrong JSON type, or invalid JSON, stays unchanged and
  blocks writes until the user resets or retries.
- A watchlist item without `model` migrates to `auto`.

## Failures, streaming and cancellation

- One bad ticker becomes one diagnostic row. It does not stop the batch.
- Provider and exception text never crosses the API. Error rows carry a
  diagnostic ID.
- A stream succeeds only after exactly one `done` frame whose counts match the
  cohort. Any failed, cancelled or truncated run clears the partial rows.
- After cancellation, a running ticker can finish its provider read. It cannot
  write a derived row.

## Currency and precision

- Prices and fair values stay in the provider quote currency. Stock Selection
  does no FX conversion.
- FCFE and excess-return valuation need equal price and statement currencies.
  Otherwise the result is unavailable.
- A DDM on quote-currency dividends stays available when the statement currency
  differs. P/B and NI+D&A diagnostics are then hidden.
- Quality keeps statement-only ratios, deltas, F-Score, F-SMA and EPS
  momentum when the currencies differ. P/E, PEG, FCF yield and NI+D&A per share
  need equal currencies.
- Prices keep full provider precision. Meridian never rounds a quote to cents
  before ratios or ranking.
- Published decimals use exact half-up rounding on the shortest decimal form
  of each JSON number, in Python and JavaScript.

## Quality score

The original Piotroski score has nine accounting signals
([Piotroski, 2000](https://doi.org/10.2307/2672906)). Meridian defines an
18-signal variant for non-financial stocks and a nine-signal variant for
financials.

- Each score needs two complete, finite annual periods for each needed field.
- The stock score needs income statement, balance sheet and cash flow. The
  financial score needs income statement and balance sheet only.
- Statement columns must be unique, newest first, aligned on fiscal dates
  and consecutive. Consecutive means 360 to 375 days between adjacent fiscal
  period ends. This covers civil years and 52 or 53 week years.
  Calendar-year labels are not evidence.
- Each consumed window uses one complete alias for net income, EPS, shares and
  D&A. Values from different alias rows are never mixed across years.
- A reported zero is an observed input, not a missing value. A zero
  denominator still makes its ratio unavailable.
- A zero weighted-average share count never falls back to point-in-time
  shares. The fallback applies only when the preferred value is absent or not
  finite.
- A zero or invalid denominator fails each criterion that uses it. The
  exception is net debt to EBITDA: with EBITDA zero or below, it passes when
  net debt is zero or below. Other criteria stay scoreable.
- When the income statement has no EBITDA row, EBITDA is EBIT plus reconciled
  depreciation of the same fiscal period. When one of them is absent, EBITDA is
  unavailable.
- A three-year revenue CAGR needs four consecutive fiscal periods.
- EPS growth, PEG, revenue YoY and margin trends need the newest two fiscal
  years to be consecutive. PEG comes only from that EPS comparison, never from
  a provider PEG.
- Sharadar mode does not copy provider P/E or PEG values.
- A row that uses Sharadar has no market capitalization and no FCF yield. The
  plug-in calculates the market capitalization from the price at the fiscal
  period end, which is not a current price.

### Analysis periods

The request field `sma_periods` appears in the UI as Analysis Periods. It sets
each Quality time-series horizon `N`.

- F-SMA needs exactly `N` complete annual pairs, so `N+1` aligned statements.
  A missing pair makes F-SMA unavailable. It is never averaged over fewer
  pairs.
- The default `N` is 10 for Sharadar and 3 for yfinance.
- `N=2` stays accepted for saved state. Annual momentum needs at least three
  points, so it is unavailable at `N=2`.

### REIT and FII proxy

- The REIT and FII growth metric is `(net income + total D&A) / shares`. It is a
  named proxy, not Nareit FFO. Provider statements do not supply each adjustment
  in the [Nareit definition](https://www.reit.com/glossary/funds-operation-ffo).
- Weighted-average basic shares come first. A complete aligned ordinary-share
  row is the only fallback. Current `sharesOutstanding` never divides annual
  NI+D&A.
- The proxy is not an F-Score. The F-Score and the quality pillar apply only
  to Stock and Financial.

## Momentum

- Momentum is `100 × slope × R²` of an ordinary least-squares regression of
  `log(value)`. The factor 100 only scales the display.
- EPS and NI+D&A momentum use exactly `N` annual observations. Price momentum
  uses exactly `12 × N` completed monthly observations.
- Price momentum uses provider-adjusted closes, never dividend-exclusive
  `Close`. The current month is excluded.
- Yahoo omits the month of the start date, unless that date is the first day of
  the month. The monthly query thus starts on the first day of a month. It asks
  for one more month, because the exchange can still be in the previous month.
- Month identity comes from the provider wall-clock date, not from UTC.
- Each observation must be finite and positive. A missing or non-positive
  observation makes the metric unavailable. The window is never shortened.

## Ranking

- Within Stock and Financial, each enabled pillar (quality, growth, momentum,
  value) gets a competition rank.
- The sum of pillar ranks is ranked again with the same rule. A row is ranked
  only if it has a value for each enabled pillar.
- This composite is Meridian policy. It is not the portfolio construction of
  [Asness, Moskowitz and Pedersen (2013)](https://onlinelibrary.wiley.com/doi/10.1111/jofi.12021).
- REIT ranking omits the quality pillar.
- P/E and PEG are diagnostic columns. They do not enter any rank.
- The Value pillar uses P/FV only from a current Valuation result of the same
  provider. When Value is on and no such result exists, the affected ranks are
  unavailable. The Value control stays enabled.
- ETFs are not ranked. Quality shows them in an unranked group.

### Brazilian FII ranking

- The FII Score is the sum of the P/VP competition rank and the Damodaran
  P/PV competition rank. The Rank column orders the cohort by that Score.
- A user beta in the Quality request field `fii_params.beta_re` applies to
  each FII row.
- Unsourced 5-year and 10-year CDS estimates are not shown as methods.
- P/VP order uses exact rational comparison of the shortest decimal inputs, so
  proportional inputs tie.
- FundsExplorer book value per quota is the P/VP input. A bad display yield is
  published as null with a warning. A bad book value makes P/VP unavailable.
- FundsExplorer 12-month yield is display-only. D0 comes from the selected
  provider dividends. The yield has no reference price. A yield times the
  current price would make P/PV independent of the price.

## Valuation

### Cost of equity

```text
US asset:        CoE = US 10Y Treasury + beta * US ERP
Brazilian asset: CoE = US 10Y Treasury + beta * US ERP + Brazil CRP
```

- Valuation publishes this CoE as `cost_of_equity` with four decimals, exact
  half-up. The API and the browser recompute it from the market envelope, the
  row beta and the `.SA` suffix.
- The ERP and the Brazil country risk premium come from Damodaran's [implied
  premium](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/implpr.html)
  and [country
  risk](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/ctryprem.html)
  data. The parser binds exact row and column labels. It must not take the
  adjacent adjusted default spread.
- BCB SELIC is optional display data. It is never a discount-rate fallback.
- Each Valuation row uses its provider beta.

### Beta for Sharadar equities

Beta is the sample covariance of the monthly total returns of the equity and
SPY, divided by the sample variance of SPY returns.

- It uses Sharadar `closeadj`: SEP for the equity and SFP for SPY.
- The window is the last five years of completed calendar months.
- It needs at least 24 unique consecutive monthly return pairs.
- A gap, zero variance or an out-of-range result makes beta unavailable. No
  Yahoo value or other provider is a fallback.

### Non-financial stocks: FCFE

```text
FCFE = NI + D&A - CapEx + cash-flow change in working capital + net debt issued
```

- Statements pair only by exact aligned fiscal periods.
- Earnings CAGR uses elapsed fiscal years, not the observation count.
- Growth is retention times ROIC, or times ROE when ROIC is unavailable. A
  negative ROIC stays the growth input.
- ROIC needs finite equity, debt and cash in each period it averages. NOPAT
  needs operating income, tax provision and pretax income.
- The tax ratio must be in `[0, 1]`. It is never set to zero or capped.
- Missing debt, cash or tax is not zero. Growth is not capped.
- The two-stage DCF fades growth linearly to the perpetual rate. It rejects an
  unsafe terminal denominator.
- Reverse DCF searches implied growth in `[-50%, +500%]`, implied CoE in
  `[1%, 50%]`, and an implied competitive-advantage period of 1 to 30 years
  within 15 % of market capitalization. A failed search publishes a warning
  that names the range.

### Financials: excess return

```text
value = book value + discounted explicit excess returns
excess return = (ROE - CoE) * opening book equity
```

- Stable ROE equals CoE, so the model assumes no perpetual excess return. This
  follows Damodaran: a stable excess return needs a defensible stable ROE
  ([terminal excess
  returns](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/valquestions/termvalueexreturns.htm),
  [financial
  services](https://pages.stern.nyu.edu/~adamodar/pdfiles/eqnotes/finsvc.pdf)).
- Each finite income observation with positive equity enters normalized ROE,
  an observed zero included.
- Book equity and its growth factor must stay finite and positive in each
  forecast year. Otherwise the model ends with an error. A later sign change
  cannot restore it.
- The retention ratio is in `[0, 1]`.
- The published spread is normalized ROE minus the published CoE, at four
  decimals half-up.

### FIIs and REITs: H-Model

```text
H-premium = D0 * H * (g_short - g_long) / (CoE - g_long)
```

- `H` is half the fade horizon in years.
- This is the signed Fuller-Hsia H-Model ([Fuller and Hsia,
  1984](https://rpc.cfainstitute.org/research/financial-analysts-journal/1984/a-simplified-common-stock-valuation-model)).
  Short growth below `g_long` reduces value.
- When short dividend CAGR is unavailable, the model uses the Gordon value at
  `g_long`. It never assumes zero short growth.
- The FII H-Model in Quality uses a fixed five-year fade horizon. Each row
  publishes D0, perpetual growth, short growth at four decimals half-up or
  null for Gordon, and each method CoE at six decimals half-up.
- Valuation uses the requested horizon and the four-decimal `cost_of_equity`.
- yfinance dividends: D0 is the sum of the payments in the trailing 365 days.
  The CAGR window is the completed calendar years `Y-5` to `Y-1`, where `Y` is
  the current UTC year. A year without a payment totals 0.
  The window starts later only at its first year with a payment. Meridian
  requests six years of dividends.
- The CAGR needs at least two years and a positive total in each year of the
  window. Otherwise D0 stays and the Gordon path applies.
- Year grouping uses the provider wall-calendar date.
- Sharadar SF1 dividends are fiscal-year DPS totals. D0 is the latest fiscal
  total. Growth uses only consecutive fiscal periods.
- Point-in-time `sharesOutstanding` is not a DDM input.
- Each method PV and P/PV are both absent or both finite and positive. The
  P/PV of a method is `price / PV` at four decimals half-up.
- The average P/PV is the half-up mean of the published method ratios. It
  sums the four-decimal ratios as scaled integers before it divides.

The default perpetual growth of a Brazilian asset and of the FII H-Model is 5 %
in nominal BRL: about 2 % real GDP growth plus the 3 % IPCA inflation target.

### ETFs

- ETFs show price and currency only. Model, fair value, P/FV, scenarios and
  signal are unavailable.
- When the discount-rate inputs are unavailable, ETF rows still show a price.
  Each ETF row still needs a provider quote.

Server publication and browser hydration rebuild each fair value from the
published inputs. A row without these inputs is unavailable.

## Scenarios, P/FV and signal

- Bear and bull values are deterministic sensitivity scenarios, not confidence
  intervals:

  ```text
  growth: bear = g - abs(g) * delta      bull = g + abs(g) * delta
  CoE:    bear = CoE + abs(CoE) * delta  bull = CoE - abs(CoE) * delta
  ```

- The fade horizon depends on the perturbed growth. Bear keeps below-terminal
  growth longer and above-terminal growth shorter. Bull does the opposite.
- Fair value is rounded to cents, half-up. P/FV is `price / fair value` at three
  decimals, half-up. The signal comes from that published P/FV and the
  submitted thresholds.
- Fair value, P/FV and signal are all available or all unavailable.
- An unsafe H-Model denominator makes only the affected base or scenario pair
  unavailable.
- Thresholds are one pair. An inverted or equal pair, or an endpoint of `0` or
  `2`, shows an alert and blocks Run.

## Historical P/E band

- The band needs at least three positive P/E values in `(0, 1000]`. It keeps
  up to the latest five from a six-year price query.
- Each P/E pairs fiscal net income and weighted-average shares with the latest
  positive close at or before the fiscal period end, at most 7 days earlier.
  A December close does not replace a non-December period end.
- A period without its own weighted-average shares is omitted. Current shares
  never replace them.
- One net-income alias and one share alias cover the whole band.
- Quartiles, current P/E and percentile use two decimals, half-up. The
  percentile is in `[0, 1]`.
- The band is stock-only.
