const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const DEFAULT_WITHDRAWAL_MILESTONES = [3000, 5000, 7500, 10000];

const missingDefault = (value, fallback) => (value === undefined ? fallback : value);

const percentage = (value) => (typeof value === "number" ? value / 100 : value);

const canonicalTicker = (value) => (typeof value === "string" ? value.trim().toUpperCase() : value);

const mapWeights = (rows) => {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => ({
    ticker: canonicalTicker(row?.ticker),
    weight: row?.weight,
  }));
};

const buildGuardrails = (g) => {
  if (g === undefined) return null;
  if (!isPlainObject(g)) return g;
  const adj = missingDefault(
    missingDefault(missingDefault(g.cutPct, g.raisePct), g.adjustmentPct),
    10
  );
  return {
    initial_rate: percentage(missingDefault(g.initialRate, 3.5)),
    upper_guard_pct: percentage(missingDefault(g.upperGuardPct, 20)),
    lower_guard_pct: percentage(missingDefault(g.lowerGuardPct, 20)),
    cut_pct: percentage(adj),
    raise_pct: percentage(adj),
    no_cut_last_years: missingDefault(g.noCutLastYears, 10),
  };
};

const buildPhases = (phases) => {
  if (!Array.isArray(phases)) return phases;
  const mapped = phases.map((phase, index) => ({
    index,
    value: {
      name: missingDefault(phase?.name, ""),
      start_year: missingDefault(phase?.startYear, 0),
      end_year: missingDefault(phase?.endYear, null),
      monthly_contribution: missingDefault(phase?.monthlyContribution, 0),
      monthly_withdrawal: missingDefault(phase?.monthlyWithdrawal, 0),
      withdrawal_method: missingDefault(phase?.withdrawalMethod, "fixed_real"),
      withdrawal_rate: percentage(missingDefault(phase?.withdrawalRate, 4)),
      guardrails:
        phase?.withdrawalMethod === "guyton_klinger" ? buildGuardrails(phase.guardrails) : null,
      portfolio_weights:
        phase?.portfolioWeights === undefined ? null : mapWeights(phase.portfolioWeights),
    },
  }));

  if (
    mapped.every(
      ({ value }) => typeof value.start_year === "number" && Number.isFinite(value.start_year)
    )
  ) {
    mapped.sort(
      (left, right) => left.value.start_year - right.value.start_year || left.index - right.index
    );
  }
  return mapped.map(({ value }) => value);
};

export function buildSimulationPayload(cfg, opts = {}) {
  const { nSimsCap = null, dataSource = "yfinance" } = opts;

  const fiMultiple = missingDefault(cfg?.fire?.fiMultiple, 30);
  const monthlyExpenses = missingDefault(
    cfg?.fire?.monthlyExpenses,
    missingDefault(cfg?.retirement?.monthlyWithdrawal, 0)
  );
  const fiNumber =
    typeof monthlyExpenses === "number" && typeof fiMultiple === "number"
      ? Math.round(monthlyExpenses * 12 * fiMultiple)
      : typeof monthlyExpenses !== "number"
        ? monthlyExpenses
        : fiMultiple;
  const customMs = missingDefault(cfg?.customMilestones, [1_000_000, 2_000_000, 5_000_000]);
  const equityMilestones = Array.isArray(customMs)
    ? [...new Set([...customMs, fiNumber])]
    : customMs;
  if (Array.isArray(equityMilestones) && equityMilestones.every(Number.isFinite)) {
    equityMilestones.sort((a, b) => a - b);
  }
  const withdrawalMultiplier = typeof fiMultiple === "number" ? fiMultiple * 12 : fiMultiple;

  const nSimsRaw = missingDefault(cfg?.nSims, 2000);
  const nSims = nSimsCap && typeof nSimsRaw === "number" ? Math.min(nSimsRaw, nSimsCap) : nSimsRaw;
  const phases = missingDefault(cfg?.phases, []);
  const startWeights = cfg?.glide?.startWeights;
  const endWeights = cfg?.glide?.endWeights;
  const emittedStartWeights = mapWeights(missingDefault(startWeights, []));
  const emittedEndWeights = mapWeights(missingDefault(endWeights, []));
  const emittedPhases = buildPhases(phases);
  const emittedPhaseWeights = Array.isArray(emittedPhases)
    ? emittedPhases.flatMap((phase) =>
        Array.isArray(phase?.portfolio_weights) ? phase.portfolio_weights : []
      )
    : [];
  const tickerRows = [emittedStartWeights, emittedEndWeights]
    .filter(Array.isArray)
    .flat()
    .concat(emittedPhaseWeights);

  return {
    tickers: [...new Set(tickerRows.map((weight) => weight?.ticker))].filter(Boolean),
    initial_wealth: cfg?.initialWealth,
    simulation_years: cfg?.simulationYears,
    display_years: cfg?.displayYears,
    n_simulations: nSims,
    block_min_months: cfg?.blockMin,
    block_max_months: cfg?.blockMax,
    glide: {
      start_weights: emittedStartWeights,
      end_weights: emittedEndWeights,
      glide_years: missingDefault(cfg?.glide?.glideYears, 0),
    },
    savings: {
      monthly_contribution: missingDefault(cfg?.savings?.monthlyContribution, 0),
      start_year: missingDefault(cfg?.savings?.startYear, 0),
    },
    retirement: {
      withdrawal_method: missingDefault(cfg?.retirement?.method, "fixed_real"),
      monthly_withdrawal: missingDefault(cfg?.retirement?.monthlyWithdrawal, 0),
      withdrawal_rate: percentage(missingDefault(cfg?.retirement?.withdrawalRate, 4)),
      start_year: missingDefault(cfg?.retirement?.startYear, 10),
      guardrails:
        cfg.retirement?.method === "guyton_klinger"
          ? buildGuardrails(cfg.retirement.guardrails)
          : null,
    },
    tax: {
      capital_gains_rate: percentage(missingDefault(cfg?.tax?.capitalGains, 0)),
      dividend_rate: percentage(missingDefault(cfg?.tax?.dividend, 0)),
      dividend_yield_estimate: percentage(missingDefault(cfg?.tax?.divYield, 0)),
      withdrawal_gain_fraction: percentage(missingDefault(cfg?.tax?.gainFraction, 85)),
    },
    order_cost: missingDefault(cfg?.orderCost, 0),
    order_cost_pct: percentage(missingDefault(cfg?.orderCostPct, 0)),
    milestones_equity: equityMilestones,
    milestones_withdrawal: [...DEFAULT_WITHDRAWAL_MILESTONES],
    withdrawal_multiplier: withdrawalMultiplier,
    data_source: dataSource,
    denomination: missingDefault(cfg?.denomination, "USD"),
    seed: missingDefault(cfg?.seed, null),
    phases: emittedPhases,
  };
}
