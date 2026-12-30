import { useMemo } from "react";
import { RETIREMENT_SCHEMA_VERSION, WEIGHT_SUM_TOLERANCE } from "../../constants";
import { useReportFieldValidity } from "../../components/ui/FormValidity";

const MONTH_GRID_TOLERANCE = 1e-9;
const TICKER_PATTERN = /^[A-Z0-9.\-^]+$/;
const WITHDRAWAL_METHODS = new Set(["fixed_real", "pct_portfolio", "guyton_klinger"]);
const FIRE_YIELD_MODES = new Set(["portfolio", "fii", "reit", "custom"]);
const MORTGAGE_TYPES = new Set(["annuity", "german_annuitat", "sac", "price"]);
const REAL_ESTATE_COUNTRIES = new Set(["de", "br"]);
const REAL_ESTATE_USAGES = new Set(["primary", "investment"]);
const BR_EXEMPTIONS = new Set(["none", "unique_property", "residential_reinvestment"]);
const DEFAULT_SWEEP_PRICE_STEPS = 40;
const DEFAULT_SWEEP_MIN_MAX_PRICE = 1_000_000;
const BR_UNIQUE_PROPERTY_CAP_BRL = 440_000;

export const REAL_ESTATE_TAX_POLICY_YEAR = 2025;
export const MAX_PHASE_NAME_CODE_POINTS = 100;

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addError(errors, code, path, details = {}) {
  errors.push({ code, path, ...details });
}

function validateNumber(
  errors,
  path,
  value,
  { min = -Infinity, max = Infinity, exclusiveMin = false, integer = false, nullable = false } = {},
  code = "invalid_value"
) {
  if (nullable && value === null) return true;
  const valid =
    finiteNumber(value) &&
    (!integer || Number.isSafeInteger(value)) &&
    (exclusiveMin ? value > min : value >= min) &&
    value <= max;
  if (!valid) addError(errors, code, path);
  return valid;
}

function validateObject(errors, path, value, code = "invalid_shape") {
  if (plainObject(value)) return true;
  addError(errors, code, path);
  return false;
}

function valueOrDefault(value, fallback) {
  return value === undefined ? fallback : value;
}

function positiveMoneyMinorUnits(value) {
  const [whole, fractional] = value.toFixed(2).split(".");
  const minorUnits = Number(whole) * 100 + Number(fractional);
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0) {
    throw new RangeError("money value cannot be represented in minor units");
  }
  return minorUnits;
}

function moneyExceeds(left, right) {
  return positiveMoneyMinorUnits(left) > positiveMoneyMinorUnits(right);
}

function realEstateUpfrontCash(propertyPrice, mortgage, closing) {
  let upfrontPct = mortgage.down_payment_pct + closing.transfer_tax_pct;
  upfrontPct += closing.notary_pct;
  upfrontPct += closing.broker_pct;
  return propertyPrice * upfrontPct;
}

function realEstateSweepPrice(value) {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

function firstPositiveRealEstateSweepPrice(maxPrice, priceSteps) {
  for (let index = 1; index < priceSteps; index += 1) {
    const price = realEstateSweepPrice((maxPrice * index) / (priceSteps - 1));
    if (price > 0) return price;
  }
  return 0;
}

export function retirementYearToMonth(value) {
  if (!finiteNumber(value) || value < 0) return null;
  const rawMonth = value * 12;
  const month = Math.round(rawMonth);
  return Math.abs(rawMonth - month) <= MONTH_GRID_TOLERANCE ? month : null;
}

function validateYear(errors, path, value, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  const valid = validateNumber(errors, path, value, { min: 0, max: 200, nullable });
  if (!valid) return null;
  const month = retirementYearToMonth(value);
  if (month == null) addError(errors, "month_grid", path);
  return month;
}

function normalizedTicker(value) {
  if (typeof value !== "string") return null;
  const ticker = value.trim().toUpperCase();
  if (ticker.length < 1 || ticker.length > 20 || !TICKER_PATTERN.test(ticker)) return null;
  return ticker;
}

function validateWeightList(errors, path, rows, { nullable = false } = {}) {
  if (nullable && rows === null) return [];
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50) {
    addError(errors, "invalid_shape", path);
    return [];
  }

  const tickers = [];
  let total = 0;
  let allWeightsValid = true;
  rows.forEach((row, index) => {
    const rowPath = `${path}.${index}`;
    if (!validateObject(errors, rowPath, row)) {
      allWeightsValid = false;
      return;
    }
    const ticker = normalizedTicker(row.ticker);
    if (ticker == null) {
      addError(errors, "invalid_value", `${rowPath}.ticker`);
    } else {
      tickers.push({ raw: row.ticker, normalized: ticker, path: `${rowPath}.ticker` });
    }
    if (!validateNumber(errors, `${rowPath}.weight`, row.weight, { min: 0, max: 1 })) {
      allWeightsValid = false;
    } else {
      total += row.weight;
    }
  });

  const seen = new Set();
  for (const ticker of tickers) {
    if (seen.has(ticker.normalized)) addError(errors, "duplicate_ticker", ticker.path);
    seen.add(ticker.normalized);
  }
  if (allWeightsValid && Math.abs(total - 1) > WEIGHT_SUM_TOLERANCE) {
    addError(errors, "weight_sum", path);
  }
  return tickers;
}

function validateGuardrails(errors, path, value, required) {
  if (value == null) {
    if (required) addError(errors, "guardrails_required", path);
    return;
  }
  if (!validateObject(errors, path, value)) return;

  const fields = [
    ["initialRate", { min: 0, max: 20, exclusiveMin: true }],
    ["upperGuardPct", { min: 0, max: 100 }],
    ["lowerGuardPct", { min: 0, max: 100 }],
    ["noCutLastYears", { min: 0, max: 100, integer: true }],
  ];
  for (const [key, bounds] of fields) {
    if (value[key] !== undefined) validateNumber(errors, `${path}.${key}`, value[key], bounds);
  }
  for (const key of ["cutPct", "raisePct", "adjustmentPct"]) {
    if (value[key] !== undefined) {
      validateNumber(errors, `${path}.${key}`, value[key], { min: 0, max: 100 });
    }
  }
}

function validatePhases(errors, phases, simulationYears) {
  if (!Array.isArray(phases)) {
    addError(errors, "invalid_shape", "phases");
    return;
  }
  if (phases.length > 100) addError(errors, "invalid_shape", "phases");
  if (phases.length === 0) return;

  const normalizedPhases = [];
  const simulationMonths = Number.isSafeInteger(simulationYears) ? simulationYears * 12 : null;
  phases.forEach((phase, index) => {
    const path = `phases.${index}`;
    if (!validateObject(errors, path, phase)) return;

    const name = valueOrDefault(phase.name, "");
    if (typeof name !== "string" || Array.from(name).length > MAX_PHASE_NAME_CODE_POINTS) {
      addError(errors, "invalid_value", `${path}.name`);
    }

    const startYear = valueOrDefault(phase.startYear, 0);
    const endYear = valueOrDefault(phase.endYear, null);
    const startMonth = validateYear(errors, `${path}.startYear`, startYear);
    const endMonth = validateYear(errors, `${path}.endYear`, endYear, { nullable: true });
    if (startMonth != null && simulationMonths != null && startMonth >= simulationMonths) {
      addError(errors, "phase_outside_horizon", `${path}.startYear`);
    }
    if (startMonth != null && endMonth != null && endMonth <= startMonth) {
      addError(errors, "phase_end_order", `${path}.endYear`);
    }

    validateNumber(
      errors,
      `${path}.monthlyContribution`,
      valueOrDefault(phase.monthlyContribution, 0),
      { min: 0, max: 1e9 }
    );
    validateNumber(
      errors,
      `${path}.monthlyWithdrawal`,
      valueOrDefault(phase.monthlyWithdrawal, 0),
      { min: 0, max: 1e9 }
    );
    validateNumber(errors, `${path}.withdrawalRate`, valueOrDefault(phase.withdrawalRate, 4), {
      min: 0,
      max: 100,
    });
    const method = valueOrDefault(phase.withdrawalMethod, "fixed_real");
    if (!WITHDRAWAL_METHODS.has(method)) {
      addError(errors, "invalid_enum", `${path}.withdrawalMethod`);
    }
    if (method === "guyton_klinger") {
      validateGuardrails(errors, `${path}.guardrails`, phase.guardrails, true);
    }
    if (phase.portfolioWeights !== undefined) {
      validateWeightList(errors, `${path}.portfolioWeights`, phase.portfolioWeights, {
        nullable: true,
      });
    }

    if (startMonth != null && (endYear === null || endMonth != null)) {
      normalizedPhases.push({ index, startMonth, endMonth });
    }
  });

  normalizedPhases.sort((a, b) => a.startMonth - b.startMonth || a.index - b.index);
  let previousEnd = null;
  normalizedPhases.forEach((phase, index) => {
    if (index > 0 && (previousEnd == null || phase.startMonth < previousEnd)) {
      addError(errors, "phase_overlap", `phases.${phase.index}.startYear`);
    }
    previousEnd = phase.endMonth;
  });
}

export function validateRetirementConfig(cfg) {
  const errors = [];
  if (!validateObject(errors, "config", cfg)) return { valid: false, errors };

  const schemaVersion = cfg.schemaVersion;
  if (!Number.isSafeInteger(schemaVersion)) {
    addError(errors, "invalid_value", "schemaVersion");
  } else if (schemaVersion > RETIREMENT_SCHEMA_VERSION) {
    addError(errors, "future_schema", "schemaVersion");
  } else if (schemaVersion !== RETIREMENT_SCHEMA_VERSION) {
    addError(errors, "invalid_value", "schemaVersion");
  }

  const topLevelNumbers = [
    ["initialWealth", cfg.initialWealth, { min: 0, max: 1e12 }],
    ["simulationYears", cfg.simulationYears, { min: 1, max: 200, integer: true }],
    ["displayYears", cfg.displayYears, { min: 1, max: 200, integer: true }],
    ["nSims", cfg.nSims, { min: 1, max: 20_000, integer: true }],
    ["blockMin", cfg.blockMin, { min: 1, max: 120, integer: true }],
    ["blockMax", cfg.blockMax, { min: 1, max: 120, integer: true }],
    ["orderCost", cfg.orderCost, { min: 0, max: 1e6 }],
    ["orderCostPct", cfg.orderCostPct, { min: 0, max: 10 }],
  ];
  const topLevelValidity = new Map();
  for (const [path, value, bounds] of topLevelNumbers) {
    topLevelValidity.set(path, validateNumber(errors, path, value, bounds));
  }
  if (
    topLevelValidity.get("displayYears") &&
    topLevelValidity.get("simulationYears") &&
    cfg.displayYears > cfg.simulationYears
  ) {
    addError(errors, "display_after_simulation", "displayYears");
  }
  if (
    topLevelValidity.get("blockMin") &&
    topLevelValidity.get("blockMax") &&
    cfg.blockMin > cfg.blockMax
  ) {
    addError(errors, "block_order", "blockMin");
  }
  if (cfg.seed != null) {
    validateNumber(errors, "seed", cfg.seed, { min: 0, max: 2 ** 32 - 1, integer: true });
  }
  if (cfg.denomination !== undefined && !["USD", "EUR"].includes(cfg.denomination)) {
    addError(errors, "invalid_enum", "denomination");
  }

  let emittedTickers = [];
  if (validateObject(errors, "glide", cfg.glide)) {
    const startTickers = validateWeightList(errors, "glide.startWeights", cfg.glide.startWeights);
    const endTickers = validateWeightList(errors, "glide.endWeights", cfg.glide.endWeights);
    validateNumber(errors, "glide.glideYears", cfg.glide.glideYears, {
      min: 0,
      max: 200,
      integer: true,
    });
    const phaseTickers = Array.isArray(cfg.phases)
      ? cfg.phases.flatMap((phase, phaseIndex) =>
          Array.isArray(phase?.portfolioWeights)
            ? phase.portfolioWeights
                .map((row, rowIndex) => ({
                  raw: row?.ticker,
                  normalized: normalizedTicker(row?.ticker),
                  path: `phases.${phaseIndex}.portfolioWeights.${rowIndex}.ticker`,
                }))
                .filter((ticker) => ticker.normalized != null)
            : []
        )
      : [];
    emittedTickers = [
      ...new Set(
        [...startTickers, ...endTickers, ...phaseTickers].map((ticker) => ticker.normalized)
      ),
    ];
    if (emittedTickers.length < 1 || emittedTickers.length > 50) {
      addError(errors, "invalid_shape", "tickers");
    }
  }

  if (validateObject(errors, "savings", cfg.savings)) {
    validateNumber(errors, "savings.monthlyContribution", cfg.savings.monthlyContribution, {
      min: 0,
      max: 1e9,
    });
    validateYear(errors, "savings.startYear", cfg.savings.startYear);
  }

  if (validateObject(errors, "retirement", cfg.retirement)) {
    if (!WITHDRAWAL_METHODS.has(cfg.retirement.method)) {
      addError(errors, "invalid_enum", "retirement.method");
    }
    validateNumber(errors, "retirement.monthlyWithdrawal", cfg.retirement.monthlyWithdrawal, {
      min: 0,
      max: 1e9,
    });
    validateNumber(errors, "retirement.withdrawalRate", cfg.retirement.withdrawalRate, {
      min: 0,
      max: 100,
    });
    validateYear(errors, "retirement.startYear", cfg.retirement.startYear);
    if (cfg.retirement.method === "guyton_klinger") {
      validateGuardrails(errors, "retirement.guardrails", cfg.retirement.guardrails, true);
    }
  }

  if (validateObject(errors, "tax", cfg.tax)) {
    const taxFields = ["capitalGains", "dividend", "divYield", "gainFraction"];
    const taxValidity = new Map();
    for (const field of taxFields) {
      taxValidity.set(
        field,
        validateNumber(errors, `tax.${field}`, cfg.tax[field], { min: 0, max: 100 })
      );
    }
    if (taxValidity.get("capitalGains") && taxValidity.get("gainFraction")) {
      const effectiveTax = (cfg.tax.capitalGains / 100) * (cfg.tax.gainFraction / 100);
      if (effectiveTax >= 0.99) addError(errors, "effective_tax", "tax.gainFraction");
    }
  }

  let monthlyExpensesValid = false;
  let fiMultipleValid = false;
  if (validateObject(errors, "fire", cfg.fire)) {
    monthlyExpensesValid = validateNumber(
      errors,
      "fire.monthlyExpenses",
      cfg.fire.monthlyExpenses,
      { min: 0, max: 1e9 }
    );
    validateNumber(errors, "fire.monthlySavings", cfg.fire.monthlySavings, { min: 0, max: 1e9 });
    fiMultipleValid = validateNumber(errors, "fire.fiMultiple", cfg.fire.fiMultiple, {
      min: 0,
      max: 100,
      exclusiveMin: true,
    });
    if (!FIRE_YIELD_MODES.has(cfg.fire.yieldMode)) {
      addError(errors, "invalid_enum", "fire.yieldMode");
    }
    if (Object.prototype.hasOwnProperty.call(cfg.fire, "comparisonYieldModes")) {
      if (
        !Array.isArray(cfg.fire.comparisonYieldModes) ||
        cfg.fire.comparisonYieldModes.length > FIRE_YIELD_MODES.size
      ) {
        addError(errors, "invalid_shape", "fire.comparisonYieldModes");
      } else {
        const seenYieldModes = new Set();
        cfg.fire.comparisonYieldModes.forEach((mode, index) => {
          const path = `fire.comparisonYieldModes.${index}`;
          if (!FIRE_YIELD_MODES.has(mode)) {
            addError(errors, "invalid_enum", path);
          } else if (seenYieldModes.has(mode)) {
            addError(errors, "duplicate_value", path);
          } else {
            seenYieldModes.add(mode);
          }
        });
      }
    }
    validateNumber(errors, "fire.customYield", cfg.fire.customYield, { min: 0, max: 100 });
    validateNumber(errors, "fire.incomeAllocation", cfg.fire.incomeAllocation, {
      min: 0,
      max: 100,
    });
    if (Object.prototype.hasOwnProperty.call(cfg.fire, "targetExpenseCoverage")) {
      validateNumber(errors, "fire.targetExpenseCoverage", cfg.fire.targetExpenseCoverage, {
        min: 0,
        max: 100,
        exclusiveMin: true,
      });
    }
  }

  let customMilestonesValid = true;
  if (!Array.isArray(cfg.customMilestones) || cfg.customMilestones.length > 100) {
    addError(errors, "invalid_shape", "customMilestones");
    customMilestonesValid = false;
  } else {
    const seenMilestones = new Set();
    cfg.customMilestones.forEach((milestone, index) => {
      const path = `customMilestones.${index}`;
      if (
        !validateNumber(errors, path, milestone, {
          min: 0,
          max: 1e12,
          integer: true,
        })
      ) {
        customMilestonesValid = false;
      } else if (seenMilestones.has(milestone)) {
        addError(errors, "duplicate_value", path);
        customMilestonesValid = false;
      } else {
        seenMilestones.add(milestone);
      }
    });
  }
  if (monthlyExpensesValid && fiMultipleValid && customMilestonesValid) {
    const fiNumber = Math.round(cfg.fire.monthlyExpenses * 12 * cfg.fire.fiMultiple);
    if (!finiteNumber(fiNumber) || fiNumber > 1e12) {
      addError(errors, "invalid_value", "fire.fiMultiple");
    } else if (new Set([...cfg.customMilestones, fiNumber]).size > 100) {
      addError(errors, "invalid_shape", "customMilestones");
    }
  }

  validatePhases(errors, cfg.phases, cfg.simulationYears);
  if (Array.isArray(cfg.phases) && cfg.phases.length === 0) {
    const savingsMonth = retirementYearToMonth(cfg.savings?.startYear);
    const retirementMonth = retirementYearToMonth(cfg.retirement?.startYear);
    if (savingsMonth != null && retirementMonth != null && savingsMonth > retirementMonth) {
      addError(errors, "legacy_phase_order", "savings.startYear");
    }
  }

  if (
    topLevelValidity.get("nSims") &&
    topLevelValidity.get("simulationYears") &&
    emittedTickers.length > 0 &&
    cfg.nSims * cfg.simulationYears * 12 * emittedTickers.length > 2_000_000_000 / 8
  ) {
    addError(errors, "memory_budget", "nSims");
  }

  return { valid: errors.length === 0, errors };
}

function validateRealEstateNumber(errors, path, value, bounds) {
  return validateNumber(errors, path, value, bounds, "invalid_relationship_input");
}

function validateRealEstateRequest(request, { sweep = false } = {}) {
  const errors = [];
  if (!validateObject(errors, "request", request, "invalid_relationship_input")) {
    return { valid: false, errors, upfrontCash: null };
  }

  const scalarFields = [
    ...(sweep
      ? [
          [
            "monthly_expenses",
            valueOrDefault(request.monthly_expenses, 5000),
            { min: 0, max: 1e8 },
          ],
          [
            "fi_multiple",
            valueOrDefault(request.fi_multiple, 30),
            { min: 0, max: 1000, exclusiveMin: true },
          ],
          ["max_price", valueOrDefault(request.max_price, 0), { min: 0, max: 1e10 }],
          [
            "price_steps",
            valueOrDefault(request.price_steps, DEFAULT_SWEEP_PRICE_STEPS),
            { min: 10, max: 200, integer: true },
          ],
          [
            "max_months",
            valueOrDefault(request.max_months, 600),
            { min: 120, max: 1200, integer: true },
          ],
        ]
      : [
          ["property_price", request.property_price, { min: 0, max: 1e10, exclusiveMin: true }],
          ["holding_years", request.holding_years, { min: 1, max: 200, integer: true }],
        ]),
    ["monthly_rent", request.monthly_rent, { min: 0, max: 1e8 }],
    ["rent_growth_annual_pct", request.rent_growth_annual_pct, { min: -0.5, max: 0.5 }],
    ["investment_return_annual", request.investment_return_annual, { min: -0.5, max: 0.5 }],
    ["inflation_rate", request.inflation_rate, { min: -0.5, max: 0.5 }],
    ["fixed_appreciation_rate", request.fixed_appreciation_rate, { min: -0.5, max: 0.5 }],
    ["initial_wealth", request.initial_wealth, { min: 0, max: 1e12 }],
    ["monthly_savings", request.monthly_savings, { min: 0, max: 1e8 }],
    ["vacancy_rate", request.vacancy_rate, { min: 0, max: 1 }],
    ["property_mgmt_pct", request.property_mgmt_pct, { min: 0, max: 0.3 }],
  ];
  const validScalars = new Map();
  for (const [path, value, bounds] of scalarFields) {
    validScalars.set(path, validateRealEstateNumber(errors, path, value, bounds));
  }

  if (!REAL_ESTATE_COUNTRIES.has(request.country)) {
    addError(errors, "invalid_relationship_input", "country");
  }
  if (!REAL_ESTATE_USAGES.has(request.usage)) {
    addError(errors, "invalid_relationship_input", "usage");
  }
  if (!["inflation", "fixed"].includes(request.appreciation_mode)) {
    addError(errors, "invalid_relationship_input", "appreciation_mode");
  }
  if (
    typeof request.analysis_currency !== "string" ||
    !/^[A-Z]{3}$/.test(request.analysis_currency)
  ) {
    addError(errors, "invalid_relationship_input", "analysis_currency");
  }
  const brlRateValid =
    request.country === "br"
      ? validateRealEstateNumber(errors, "brl_to_analysis_rate", request.brl_to_analysis_rate, {
          min: 0,
          exclusiveMin: true,
        })
      : request.brl_to_analysis_rate == null;
  if (request.country === "de" && !brlRateValid) {
    addError(errors, "invalid_relationship_input", "brl_to_analysis_rate");
  }
  if (
    request.request_id !== undefined &&
    request.request_id !== null &&
    (typeof request.request_id !== "string" ||
      request.request_id.length < 1 ||
      request.request_id.length > 128)
  ) {
    addError(errors, "invalid_relationship_input", "request_id");
  }

  const mortgage = request.mortgage;
  const mortgageValidity = new Map();
  if (validateObject(errors, "mortgage", mortgage, "invalid_relationship_input")) {
    if (!MORTGAGE_TYPES.has(mortgage.type)) {
      addError(errors, "invalid_relationship_input", "mortgage.type");
    }
    const fields = [
      ["annual_rate", { min: 0, max: 0.5 }],
      ["term_years", { min: 1, max: 100, integer: true }],
      ["down_payment_pct", { min: 0, max: 1 }],
      ["initial_tilgung_pct", { min: 0, max: 1 }],
      ["sondertilgung_annual", { min: 0, max: 1e9 }],
    ];
    for (const [key, bounds] of fields) {
      mortgageValidity.set(
        key,
        validateRealEstateNumber(errors, `mortgage.${key}`, mortgage[key], bounds)
      );
    }
  }

  const closing = request.closing_costs;
  const closingValidity = new Map();
  if (validateObject(errors, "closing_costs", closing, "invalid_relationship_input")) {
    const fields = [
      ["transfer_tax_pct", { min: 0, max: 0.3 }],
      ["notary_pct", { min: 0, max: 0.1 }],
      ["broker_pct", { min: 0, max: 0.2 }],
    ];
    for (const [key, bounds] of fields) {
      closingValidity.set(
        key,
        validateRealEstateNumber(errors, `closing_costs.${key}`, closing[key], bounds)
      );
    }
  }

  const ongoing = request.ongoing;
  if (validateObject(errors, "ongoing", ongoing, "invalid_relationship_input")) {
    const fields = [
      ["property_tax_annual_pct", { min: 0, max: 0.1 }],
      ["insurance_annual", { min: 0, max: 1e7 }],
      ["maintenance_pct", { min: 0, max: 0.2 }],
      ["hoa_monthly", { min: 0, max: 1e6 }],
    ];
    for (const [key, bounds] of fields) {
      validateRealEstateNumber(errors, `ongoing.${key}`, ongoing[key], bounds);
    }
  }

  const rentalTax = request.rental_income_tax;
  if (validateObject(errors, "rental_income_tax", rentalTax, "invalid_relationship_input")) {
    validateRealEstateNumber(errors, "rental_income_tax.annual_rate", rentalTax.annual_rate, {
      min: 0,
      max: 0.6,
    });
    validateRealEstateNumber(
      errors,
      "rental_income_tax.deductible_expenses_pct",
      rentalTax.deductible_expenses_pct,
      { min: 0, max: 1 }
    );
  }

  let upfrontCash = null;
  const cashInputsValid =
    (sweep || validScalars.get("property_price")) &&
    validScalars.get("initial_wealth") &&
    mortgageValidity.get("down_payment_pct") &&
    closingValidity.get("transfer_tax_pct") &&
    closingValidity.get("notary_pct") &&
    closingValidity.get("broker_pct");
  if (cashInputsValid) {
    if (!sweep) {
      upfrontCash = realEstateUpfrontCash(request.property_price, mortgage, closing);
      if (moneyExceeds(upfrontCash, request.initial_wealth)) {
        addError(errors, "upfront_cash_exceeds_wealth", "initial_wealth", {
          upfrontCash,
          initialWealth: request.initial_wealth,
        });
      }
    }

    if (
      validScalars.get("monthly_rent") &&
      (!sweep || (validScalars.get("max_price") && validScalars.get("price_steps")))
    ) {
      const requestedMaxPrice = sweep ? valueOrDefault(request.max_price, 0) : 0;
      const priceSteps = sweep
        ? valueOrDefault(request.price_steps, DEFAULT_SWEEP_PRICE_STEPS)
        : DEFAULT_SWEEP_PRICE_STEPS;
      const maxPrice =
        requestedMaxPrice > 0
          ? requestedMaxPrice
          : Math.max(request.monthly_rent * 400, DEFAULT_SWEEP_MIN_MAX_PRICE);
      const firstPositivePrice = firstPositiveRealEstateSweepPrice(maxPrice, priceSteps);
      if (firstPositivePrice === 0) {
        addError(errors, "invalid_relationship_input", "max_price");
      } else {
        const firstPositiveUpfrontCash = realEstateUpfrontCash(
          firstPositivePrice,
          mortgage,
          closing
        );
        if (sweep) upfrontCash = firstPositiveUpfrontCash;
        if (moneyExceeds(firstPositiveUpfrontCash, request.initial_wealth)) {
          addError(errors, "upfront_cash_exceeds_wealth", "initial_wealth", {
            upfrontCash: firstPositiveUpfrontCash,
            initialWealth: request.initial_wealth,
          });
        }
      }
    }
  }

  const tax = request.tax_on_sale;
  let taxShapeValid = false;
  if (!plainObject(tax)) {
    addError(errors, "invalid_tax_policy", "tax_on_sale");
  } else {
    taxShapeValid = true;
    if (tax.tax_year !== REAL_ESTATE_TAX_POLICY_YEAR) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.tax_year");
      taxShapeValid = false;
    }
    const taxFields = [
      ["capital_gains_pct", { min: 0, max: 0.6 }],
      ["holding_period_exempt_years", { min: 0, max: 100, integer: true }],
      ["selling_cost_pct", { min: 0, max: 0.3 }],
      ["br_reinvestment_pct", { min: 0, max: 1 }],
    ];
    for (const [key, bounds] of taxFields) {
      if (!validateNumber(errors, `tax_on_sale.${key}`, tax[key], bounds, "invalid_tax_policy")) {
        taxShapeValid = false;
      }
    }
    if (tax.mortgage_interest_deductible !== false) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.mortgage_interest_deductible");
      taxShapeValid = false;
    }
    if (
      !validateNumber(
        errors,
        "tax_on_sale.depreciation_claimed_annual",
        tax.depreciation_claimed_annual,
        { min: 0, max: 1e9, nullable: true },
        "invalid_tax_policy"
      )
    ) {
      taxShapeValid = false;
    }
    if (!BR_EXEMPTIONS.has(tax.br_exemption)) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.br_exemption");
      taxShapeValid = false;
    }
  }

  if (taxShapeValid && request.country === "de") {
    if (tax.holding_period_exempt_years !== 10) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.holding_period_exempt_years");
    }
    if (tax.br_exemption !== "none") {
      addError(errors, "invalid_tax_policy", "tax_on_sale.br_exemption");
    }
    if (tax.br_reinvestment_pct !== 0) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.br_reinvestment_pct");
    }
    if (request.usage === "investment") {
      if (!(tax.capital_gains_pct > 0)) {
        addError(errors, "invalid_tax_policy", "tax_on_sale.capital_gains_pct");
      }
      if (tax.depreciation_claimed_annual === null) {
        addError(errors, "invalid_tax_policy", "tax_on_sale.depreciation_claimed_annual");
      }
      if (sweep) {
        validateRealEstateNumber(
          errors,
          "depreciation_reference_price",
          request.depreciation_reference_price,
          { min: 0, max: 1e10, exclusiveMin: true }
        );
      }
    }
  } else if (taxShapeValid && request.country === "br") {
    if (tax.capital_gains_pct !== 0) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.capital_gains_pct");
    }
    if (tax.holding_period_exempt_years !== 0) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.holding_period_exempt_years");
    }
    if (tax.depreciation_claimed_annual !== null) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.depreciation_claimed_annual");
    }
    if (
      tax.br_exemption === "residential_reinvestment"
        ? tax.br_reinvestment_pct <= 0
        : tax.br_reinvestment_pct !== 0
    ) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.br_reinvestment_pct");
    }
    if (
      !sweep &&
      tax.br_exemption === "unique_property" &&
      brlRateValid &&
      validScalars.get("property_price") &&
      request.property_price > BR_UNIQUE_PROPERTY_CAP_BRL * request.brl_to_analysis_rate
    ) {
      addError(errors, "invalid_tax_policy", "tax_on_sale.br_exemption");
    }
  }

  if (
    sweep &&
    !(request.country === "de" && request.usage === "investment") &&
    request.depreciation_reference_price != null
  ) {
    addError(errors, "invalid_relationship_input", "depreciation_reference_price");
  }

  return { valid: errors.length === 0, errors, upfrontCash };
}

export function validateRealEstateRequestRelationships(request) {
  return validateRealEstateRequest(request);
}

export function validateRealEstateSweepRequest(request) {
  return validateRealEstateRequest(request, { sweep: true });
}

const REAL_ESTATE_SHARED_CONFIG_PATHS = new Set([
  "schemaVersion",
  "denomination",
  "fire",
  "fire.monthlyExpenses",
  "fire.monthlySavings",
  "fire.fiMultiple",
]);

export function retirementConfigBlockingErrors(validation, { simulationMode = true } = {}) {
  if (!validation || !Array.isArray(validation.errors)) return [{ code: "invalid_shape" }];
  return simulationMode
    ? validation.errors
    : validation.errors.filter(
        (error) => error.code === "future_schema" || REAL_ESTATE_SHARED_CONFIG_PATHS.has(error.path)
      );
}

export function useReportRetirementConfigValidity(cfg, { simulationMode = true } = {}) {
  const validation = useMemo(() => validateRetirementConfig(cfg), [cfg]);
  const blockingErrors = retirementConfigBlockingErrors(validation, { simulationMode });
  useReportFieldValidity(blockingErrors.length === 0);
  return validation;
}
