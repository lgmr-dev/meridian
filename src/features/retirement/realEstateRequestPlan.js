import { resolveFireCashFlowAssumptions } from "./fireAssumptions";
import { formatFixed } from "../../utils/localeNumber";
import { immutableSnapshot, retirementIdentityKey } from "./resultProvenance";
import {
  validateRealEstateRequestRelationships,
  validateRealEstateSweepRequest,
} from "./inputValidation";
import { T } from "../../i18n";

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const REAL_ESTATE_RESULT_SCHEMA_VERSION = 1;
const SWEEP_SCENARIOS = ["annuity", "cash", "german_annuitat", "sac"];
const DEFAULT_SWEEP_PRICE_STEPS = 40;
const MONEY_TOLERANCE = 0.031;

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isNonNegativeFinite = (value) => isFiniteNumber(value) && value >= 0;
const isBoundedInteger = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const isNullableBoundedInteger = (value, max) => value === null || isBoundedInteger(value, 0, max);
const isCurrency = (value) => typeof value === "string" && /^[A-Z]{3}$/.test(value);
const isRequestId = (value) =>
  typeof value === "string" && value.length >= 1 && value.length <= 128;
const closeMoney = (left, right) =>
  isFiniteNumber(left) && isFiniteNumber(right) && Math.abs(left - right) <= MONEY_TOLERANCE;
const hasFiniteFields = (value, fields) =>
  isPlainObject(value) && fields.every((field) => isFiniteNumber(value[field]));
const hasExactKeys = (value, keys) =>
  isPlainObject(value) &&
  retirementIdentityKey(Object.keys(value).sort()) === retirementIdentityKey([...keys].sort());

export function findNonFiniteNumber(value, path = "payload") {
  if (typeof value === "number") return Number.isFinite(value) ? null : path;
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = findNonFiniteNumber(value[index], `${path}[${index}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    const hit = findNonFiniteNumber(child, `${path}.${key}`);
    if (hit) return hit;
  }
  return null;
}

export function findInvalidFxRate(rates, path = "fxRates") {
  if (!isPlainObject(rates)) return path;
  for (const [pair, rate] of Object.entries(rates)) {
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
      return `${path}.${pair}`;
    }
  }
  return null;
}

export function convertWithFxSnapshot(amount, fromCurrency, toCurrency, rates) {
  if (amount == null || Number.isNaN(amount)) return amount;
  if (!fromCurrency || !toCurrency || fromCurrency === toCurrency) return amount;
  const direct = rates?.[`${fromCurrency}/${toCurrency}`];
  if (isFiniteNumber(direct) && direct > 0) return amount * direct;
  const inverse = rates?.[`${toCurrency}/${fromCurrency}`];
  if (isFiniteNumber(inverse) && inverse > 0) return amount / inverse;
  return Number.NaN;
}

function relationshipErrorMessage(country, error, baseCurrency) {
  const errors = T.retirement.realEstate.errors;
  if (error.code === "upfront_cash_exceeds_wealth") {
    return errors.upfrontCashExceedsWealth
      .replace("{country}", country.toUpperCase())
      .replace("{required}", formatFixed(error.upfrontCash, 2))
      .replace("{available}", formatFixed(error.initialWealth, 2))
      .replaceAll("{currency}", baseCurrency);
  }
  if (error.code === "invalid_tax_policy") {
    return errors.invalidTaxPolicy
      .replace("{country}", country.toUpperCase())
      .replace("{path}", error.path);
  }
  return errors.invalidRelationship
    .replace("{country}", country.toUpperCase())
    .replace("{path}", error.path);
}

export function buildRealEstateRequestPlan({
  reCfg,
  simulationCfg,
  simulationResultKey,
  portfolioCagr,
  portfolioCagrDenomination,
  reToApi,
  convert,
  fxRates = {},
}) {
  const errors = T.retirement.realEstate.errors;
  if (!Array.isArray(reCfg?.countries) || reCfg.countries.length === 0) {
    throw new TypeError(errors.selectCountry);
  }
  const countries = [...reCfg.countries];
  if (new Set(countries).size !== countries.length) {
    throw new TypeError(errors.uniqueCountries);
  }
  const baseCurrency = reCfg?.baseCurrency || "EUR";
  if (!isCurrency(baseCurrency)) {
    throw new TypeError(errors.invalidRequest.replace("{country}", countries[0].toUpperCase()));
  }
  if (reCfg?.usePortfolioCagr && portfolioCagrDenomination !== baseCurrency) {
    throw new TypeError(errors.invalidRequest.replace("{country}", countries[0].toUpperCase()));
  }
  const invalidFxPath = findInvalidFxRate(fxRates);
  if (invalidFxPath) {
    throw new TypeError(errors.invalidFxRate.replace("{path}", invalidFxPath));
  }
  const { monthlyExpenses, monthlySavings } = resolveFireCashFlowAssumptions(simulationCfg);
  const fireCurrency = simulationCfg?.denomination || "USD";
  const convertFireAmount = (amount) => {
    if (fireCurrency === baseCurrency) return amount;
    if (!convert) {
      throw new TypeError(
        errors.missingFxPair.replace("{from}", fireCurrency).replace("{to}", baseCurrency)
      );
    }
    return convert(amount, fireCurrency, baseCurrency);
  };
  const monthlyExpensesInBase = convertFireAmount(monthlyExpenses);
  const monthlySavingsInBase = convertFireAmount(monthlySavings);
  const fiMultiple = simulationCfg?.fire?.fiMultiple ?? 30;
  const requests = countries.map((country) => {
    const rawMain = reToApi(country, portfolioCagr, monthlySavingsInBase, convert);
    if (!rawMain || typeof rawMain !== "object" || Array.isArray(rawMain)) {
      throw new TypeError(errors.invalidRequest.replace("{country}", country.toUpperCase()));
    }
    const brlToAnalysisRate =
      country === "br" ? (baseCurrency === "BRL" ? 1 : convert?.(1, "BRL", baseCurrency)) : null;
    if (country === "br" && !isNonNegativeFinite(brlToAnalysisRate)) {
      throw new TypeError(errors.missingFxValue.replace("{path}", "brl_to_analysis_rate"));
    }
    if (country === "br" && brlToAnalysisRate <= 0) {
      throw new TypeError(errors.missingFxValue.replace("{path}", "brl_to_analysis_rate"));
    }
    const main = {
      ...rawMain,
      analysis_currency: baseCurrency,
      brl_to_analysis_rate: brlToAnalysisRate,
    };
    const sweep = {
      mortgage: main.mortgage,
      closing_costs: main.closing_costs,
      ongoing: main.ongoing,
      tax_on_sale: main.tax_on_sale,
      monthly_rent: main.monthly_rent,
      rent_growth_annual_pct: main.rent_growth_annual_pct,
      investment_return_annual: main.investment_return_annual,
      inflation_rate: main.inflation_rate,
      appreciation_mode: main.appreciation_mode,
      fixed_appreciation_rate: main.fixed_appreciation_rate,
      initial_wealth: main.initial_wealth,
      monthly_savings: main.monthly_savings,
      country: main.country,
      usage: main.usage,
      vacancy_rate: main.vacancy_rate,
      property_mgmt_pct: main.property_mgmt_pct,
      rental_income_tax: main.rental_income_tax,
      depreciation_reference_price:
        country === "de" && main.usage === "investment" ? main.property_price : null,
      monthly_expenses: monthlyExpensesInBase,
      fi_multiple: fiMultiple,
      max_price: 0,
      price_steps: DEFAULT_SWEEP_PRICE_STEPS,
      max_months: 600,
      analysis_currency: baseCurrency,
      brl_to_analysis_rate: brlToAnalysisRate,
    };
    const badPath = findNonFiniteNumber({ main, sweep });
    if (badPath) throw new TypeError(errors.missingFxValue.replace("{path}", badPath));
    const relationshipValidation = validateRealEstateRequestRelationships(main);
    if (!relationshipValidation.valid) {
      throw new TypeError(
        relationshipErrorMessage(country, relationshipValidation.errors[0], baseCurrency)
      );
    }
    const sweepValidation = validateRealEstateSweepRequest(sweep);
    if (!sweepValidation.valid) {
      throw new TypeError(
        relationshipErrorMessage(country, sweepValidation.errors[0], baseCurrency)
      );
    }
    return { country, main: immutableSnapshot(main), sweep: immutableSnapshot(sweep) };
  });
  const displayConfig = immutableSnapshot(reCfg);
  const simulationConfig = immutableSnapshot(simulationCfg);
  const requestSnapshot = immutableSnapshot({
    requests,
    fx: { baseCurrency, fireCurrency, rates: fxRates },
    portfolioCagr: {
      enabled: Boolean(reCfg?.usePortfolioCagr),
      value: portfolioCagr,
      denomination: reCfg?.usePortfolioCagr ? portfolioCagrDenomination : null,
      simulationResultKey: reCfg?.usePortfolioCagr ? simulationResultKey : null,
    },
  });
  const key = retirementIdentityKey({
    request: requestSnapshot,
    display: {
      realEstateConfig: displayConfig,
      retirementConfig: simulationConfig,
      resultCurrency: baseCurrency,
    },
  });

  return {
    key,
    requests,
    requestSnapshot,
    displayConfig,
    simulationConfig,
    resultCurrency: baseCurrency,
  };
}

function hasValidResponseHeader(result, request, expectedRequestId) {
  if (!isPlainObject(result) || !isPlainObject(request)) return false;
  if (result.schema_version !== REAL_ESTATE_RESULT_SCHEMA_VERSION) return false;
  if (!isCurrency(request.analysis_currency)) return false;
  if (result.analysis_currency !== request.analysis_currency) return false;
  if (!isRequestId(result.request_id)) return false;
  if (expectedRequestId !== undefined && result.request_id !== expectedRequestId) return false;
  if (
    result.elapsed_seconds !== undefined &&
    (!isFiniteNumber(result.elapsed_seconds) || result.elapsed_seconds < 0)
  ) {
    return false;
  }
  if (request.country === "br") {
    if (!isFiniteNumber(request.brl_to_analysis_rate) || request.brl_to_analysis_rate <= 0) {
      return false;
    }
  } else if (request.country === "de" && request.brl_to_analysis_rate != null) {
    return false;
  }
  return true;
}

function progressiveBrazilTax(taxableGain, brlToAnalysisRate) {
  let remaining = Math.max(taxableGain, 0);
  let tax = 0;
  for (const [statutoryWidthBrl, rate] of [
    [5_000_000, 0.15],
    [5_000_000, 0.175],
    [20_000_000, 0.2],
  ]) {
    const slice = Math.min(remaining, statutoryWidthBrl * brlToAnalysisRate);
    tax += slice * rate;
    remaining -= slice;
    if (remaining <= 0) return tax;
  }
  return tax + remaining * 0.225;
}

function expectedSaleAdjustment(request, propertyValue, month) {
  const policy = request.tax_on_sale;
  const closingCosts = request.closing_costs;
  if (
    !isPlainObject(policy) ||
    !isPlainObject(closingCosts) ||
    !isFiniteNumber(request.property_price) ||
    !isFiniteNumber(propertyValue) ||
    !isBoundedInteger(month, 0, 2400) ||
    !isFiniteNumber(policy.selling_cost_pct) ||
    !isFiniteNumber(closingCosts.transfer_tax_pct) ||
    !isFiniteNumber(closingCosts.notary_pct) ||
    !isFiniteNumber(closingCosts.broker_pct)
  ) {
    return null;
  }
  const sellingCosts = propertyValue * policy.selling_cost_pct;
  const acquisitionBasis =
    request.property_price *
    (1 + closingCosts.transfer_tax_pct + closingCosts.notary_pct + closingCosts.broker_pct);
  const netProceeds = propertyValue - sellingCosts;
  const heldYears = month / 12;
  let taxableGain = 0;
  let tax = 0;
  let exemption = null;

  if (request.country === "de") {
    if (request.usage === "primary") {
      exemption = "owner_occupied";
    } else if (request.usage === "investment") {
      if (policy.holding_period_exempt_years !== 10) return null;
      if (month > policy.holding_period_exempt_years * 12) {
        exemption = "holding_period_over_10_years";
      } else {
        if (
          !isFiniteNumber(policy.depreciation_claimed_annual) ||
          !isFiniteNumber(policy.capital_gains_pct) ||
          policy.capital_gains_pct <= 0
        ) {
          return null;
        }
        const adjustedBasis = Math.max(
          acquisitionBasis - policy.depreciation_claimed_annual * heldYears,
          0
        );
        taxableGain = Math.max(netProceeds - adjustedBasis, 0);
        tax = taxableGain * policy.capital_gains_pct;
      }
    } else {
      return null;
    }
    return {
      sellingCosts,
      taxableGain,
      tax,
      exemption,
      policyCurrency: request.analysis_currency,
      policyToAnalysisRate: 1,
    };
  }

  if (request.country !== "br" || !isFiniteNumber(request.brl_to_analysis_rate)) return null;
  const calendarMonthsHeld = month + 1;
  taxableGain = Math.max(netProceeds - acquisitionBasis, 0) / 1.0035 ** calendarMonthsHeld;
  if (policy.br_exemption === "unique_property") {
    if (propertyValue <= 440_000 * request.brl_to_analysis_rate) {
      taxableGain = 0;
      exemption = "unique_property_up_to_440000";
    }
  } else if (policy.br_exemption === "residential_reinvestment") {
    if (!isFiniteNumber(policy.br_reinvestment_pct)) return null;
    taxableGain *= 1 - policy.br_reinvestment_pct;
    exemption = "residential_reinvestment";
  } else if (policy.br_exemption !== "none") {
    return null;
  }
  tax = progressiveBrazilTax(taxableGain, request.brl_to_analysis_rate);
  return {
    sellingCosts,
    taxableGain,
    tax,
    exemption,
    policyCurrency: "BRL",
    policyToAnalysisRate: request.brl_to_analysis_rate,
  };
}

function hasValidWealthPaths(result, request, holdingMonths) {
  if (
    !Array.isArray(result.buy_path) ||
    !Array.isArray(result.rent_path) ||
    result.buy_path.length !== holdingMonths + 1 ||
    result.rent_path.length !== holdingMonths + 1
  ) {
    return false;
  }
  const buyFields = [
    "property_value",
    "mortgage_balance",
    "property_equity",
    "investment_portfolio",
    "total_net_worth",
    "total_net_worth_after_sale",
  ];
  const rentFields = ["investment_portfolio", "total_net_worth"];
  const downPayment = request.property_price * request.mortgage?.down_payment_pct;
  const closingCosts =
    request.property_price *
    (request.closing_costs?.transfer_tax_pct +
      request.closing_costs?.notary_pct +
      request.closing_costs?.broker_pct);
  const openingBuy = result.buy_path[0];
  const openingRent = result.rent_path[0];
  if (
    !closeMoney(openingBuy?.property_value, request.property_price) ||
    !closeMoney(openingBuy?.mortgage_balance, request.property_price - downPayment) ||
    !closeMoney(openingBuy?.property_equity, downPayment) ||
    !closeMoney(
      openingBuy?.investment_portfolio,
      request.initial_wealth - downPayment - closingCosts
    ) ||
    !closeMoney(openingRent?.investment_portfolio, request.initial_wealth) ||
    !closeMoney(openingRent?.total_net_worth, request.initial_wealth)
  ) {
    return false;
  }
  for (let month = 0; month <= holdingMonths; month += 1) {
    const buy = result.buy_path[month];
    const rent = result.rent_path[month];
    const sale = expectedSaleAdjustment(request, buy?.property_value, month);
    if (
      !hasFiniteFields(buy, buyFields) ||
      !hasFiniteFields(rent, rentFields) ||
      !sale ||
      buy.month !== month ||
      rent.month !== month ||
      buy.property_value < 0 ||
      buy.mortgage_balance < 0 ||
      !closeMoney(buy.property_equity, buy.property_value - buy.mortgage_balance) ||
      !closeMoney(buy.total_net_worth, buy.property_equity + buy.investment_portfolio) ||
      !closeMoney(
        buy.total_net_worth_after_sale,
        buy.total_net_worth - sale.sellingCosts - sale.tax
      ) ||
      !closeMoney(rent.total_net_worth, rent.investment_portfolio)
    ) {
      return false;
    }
  }

  const terminal = result.buy_path.at(-1);
  const expectedTerminalSale = expectedSaleAdjustment(
    request,
    terminal.property_value,
    holdingMonths
  );
  if (
    !expectedTerminalSale ||
    !hasFiniteFields(terminal, [
      "selling_costs",
      "capital_gains_tax",
      "capital_gains_taxable_gain",
      "capital_gains_tax_policy_to_analysis_rate",
    ]) ||
    terminal.selling_costs < 0 ||
    terminal.capital_gains_tax < 0 ||
    terminal.capital_gains_taxable_gain < 0 ||
    !closeMoney(terminal.selling_costs, expectedTerminalSale.sellingCosts) ||
    !closeMoney(terminal.capital_gains_tax, expectedTerminalSale.tax) ||
    !closeMoney(terminal.capital_gains_taxable_gain, expectedTerminalSale.taxableGain) ||
    terminal.capital_gains_exemption !== expectedTerminalSale.exemption ||
    !isBoundedInteger(terminal.capital_gains_tax_year, 2000, 2200) ||
    terminal.capital_gains_tax_year !== request.tax_on_sale?.tax_year ||
    typeof terminal.capital_gains_tax_source !== "string" ||
    terminal.capital_gains_tax_source.length === 0 ||
    (terminal.capital_gains_exemption !== null &&
      (typeof terminal.capital_gains_exemption !== "string" ||
        terminal.capital_gains_exemption.length === 0)) ||
    !closeMoney(
      terminal.total_net_worth_after_sale,
      terminal.total_net_worth - terminal.selling_costs - terminal.capital_gains_tax
    )
  ) {
    return false;
  }
  return (
    terminal.capital_gains_tax_policy_currency === expectedTerminalSale.policyCurrency &&
    terminal.capital_gains_tax_policy_to_analysis_rate === expectedTerminalSale.policyToAnalysisRate
  );
}

function expectedMainBreakevenMonth(result, request) {
  for (let month = 0; month < result.buy_path.length; month += 1) {
    const buy = result.buy_path[month];
    const sale = expectedSaleAdjustment(request, buy.property_value, month);
    if (!sale) return undefined;
    if (
      buy.total_net_worth - sale.sellingCosts - sale.tax >=
      result.rent_path[month].total_net_worth
    ) {
      return month;
    }
  }
  return null;
}

function hasValidSummary(result, request, holdingMonths) {
  const summary = result.summary;
  const expectedBreakevenMonth = expectedMainBreakevenMonth(result, request);
  if (
    !hasFiniteFields(summary, [
      "net_worth_buy_final",
      "net_worth_rent_final",
      "buy_advantage",
      "closing_costs_total",
      "mortgage_interest_total",
      "monthly_payment_initial",
      "monthly_payment_final",
      "down_payment",
    ]) ||
    summary.usage !== request.usage ||
    !isNullableBoundedInteger(result.breakeven_month, holdingMonths) ||
    expectedBreakevenMonth === undefined ||
    result.breakeven_month !== expectedBreakevenMonth
  ) {
    return false;
  }
  const terminalBuy = result.buy_path.at(-1);
  const terminalRent = result.rent_path.at(-1);
  const expectedClosingCosts =
    request.property_price *
    (request.closing_costs?.transfer_tax_pct +
      request.closing_costs?.notary_pct +
      request.closing_costs?.broker_pct);
  if (
    !closeMoney(summary.net_worth_buy_final, terminalBuy.total_net_worth_after_sale) ||
    !closeMoney(summary.net_worth_rent_final, terminalRent.total_net_worth) ||
    !closeMoney(
      summary.buy_advantage,
      summary.net_worth_buy_final - summary.net_worth_rent_final
    ) ||
    !closeMoney(
      summary.down_payment,
      request.property_price * request.mortgage?.down_payment_pct
    ) ||
    !closeMoney(summary.closing_costs_total, expectedClosingCosts) ||
    !closeMoney(
      terminalBuy.selling_costs,
      terminalBuy.property_value * request.tax_on_sale?.selling_cost_pct
    )
  ) {
    return false;
  }
  if (result.breakeven_month === null) {
    if (summary.breakeven_year !== null) return false;
  } else if (
    !isFiniteNumber(summary.breakeven_year) ||
    Math.abs(summary.breakeven_year - result.breakeven_month / 12) > 0.051
  ) {
    return false;
  }

  const totalFields = [
    "total_cost_rent",
    "total_rental_income_gross",
    "total_rental_income_net",
    "total_rental_income_tax",
  ];
  if (!totalFields.every((field) => Object.prototype.hasOwnProperty.call(summary, field))) {
    return false;
  }
  if (request.usage === "investment") {
    return (
      summary.total_cost_rent === null &&
      totalFields.slice(1).every((field) => isNonNegativeFinite(summary[field]))
    );
  }
  return (
    isNonNegativeFinite(summary.total_cost_rent) &&
    totalFields.slice(1).every((field) => summary[field] === null)
  );
}

function hasValidMonthlyCashflows(result, request, holdingMonths) {
  if (
    !Array.isArray(result.monthly_cashflows) ||
    result.monthly_cashflows.length !== holdingMonths
  ) {
    return false;
  }
  const commonFields = [
    "mortgage_payment",
    "interest",
    "principal",
    "property_tax",
    "insurance",
    "maintenance",
    "hoa",
    "total_housing_cost",
    "rent_equivalent",
    "net_cashflow_diff",
    "cumulative_diff",
  ];
  const investmentFields = [
    "gross_rent",
    "effective_rent",
    "mgmt_fee",
    "taxable_rent",
    "rental_income_tax",
    "net_rent",
    "net_property_cf",
  ];
  let previousCumulative = 0;
  return result.monthly_cashflows.every((row, index) => {
    if (
      !hasFiniteFields(row, commonFields) ||
      row.month !== index + 1 ||
      !closeMoney(row.mortgage_payment, row.interest + row.principal) ||
      !closeMoney(
        row.total_housing_cost,
        row.mortgage_payment + row.property_tax + row.insurance + row.maintenance + row.hoa
      ) ||
      !closeMoney(row.cumulative_diff, previousCumulative + row.net_cashflow_diff)
    ) {
      return false;
    }
    previousCumulative = row.cumulative_diff;
    if (request.usage !== "investment") {
      return closeMoney(row.net_cashflow_diff, row.rent_equivalent - row.total_housing_cost);
    }
    return (
      hasFiniteFields(row, investmentFields) &&
      closeMoney(row.net_property_cf, row.net_rent - row.total_housing_cost) &&
      closeMoney(row.net_cashflow_diff, row.net_property_cf)
    );
  });
}

function roundHalfToEven(value) {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

function expectedSweepPrices(request, priceSteps) {
  const requestedMaxPrice = request.max_price ?? 0;
  if (
    !isFiniteNumber(requestedMaxPrice) ||
    requestedMaxPrice < 0 ||
    !isNonNegativeFinite(request.monthly_rent)
  ) {
    return null;
  }
  const maxPrice =
    requestedMaxPrice > 0 ? requestedMaxPrice : Math.max(request.monthly_rent * 400, 1_000_000);
  const prices = Array.from({ length: priceSteps }, (_, index) =>
    roundHalfToEven((maxPrice * index) / (priceSteps - 1))
  );
  prices[0] = 0;
  prices[prices.length - 1] = roundHalfToEven(maxPrice);
  return [...new Set(prices)].sort((left, right) => left - right);
}

function hasValidSensitivity(result, request, holdingMonths) {
  if (!Array.isArray(result.sensitivity) || result.sensitivity.length !== 27) return false;
  const expected = new Set();
  const thirdDeltas = request.usage === "investment" ? [-0.05, 0, 0.05] : [-0.01, 0, 0.01];
  for (const appreciation of [-0.01, 0, 0.01]) {
    for (const mortgage of [-0.01, 0, 0.01]) {
      for (const third of thirdDeltas) expected.add(`${appreciation}|${mortgage}|${third}`);
    }
  }
  const seen = new Set();
  let baseBreakevenMonth;
  for (const entry of result.sensitivity) {
    if (
      !hasFiniteFields(entry, [
        "appreciation_delta",
        "mortgage_rate_delta",
        "mortgage_rate_delta_applied",
        "investment_return_delta",
      ]) ||
      !isNullableBoundedInteger(entry.breakeven_month, holdingMonths)
    ) {
      return false;
    }
    const expectedMortgageApplied = Number(
      (
        Math.max(0, request.mortgage.annual_rate + entry.mortgage_rate_delta) -
        request.mortgage.annual_rate
      ).toFixed(4)
    );
    if (Math.abs(entry.mortgage_rate_delta_applied - expectedMortgageApplied) > 0.00005) {
      return false;
    }
    const third =
      request.usage === "investment" ? entry.vacancy_delta : entry.investment_return_delta;
    if (
      request.usage === "investment" &&
      (!hasFiniteFields(entry, [
        "vacancy_delta",
        "mgmt_delta",
        "vacancy_delta_applied",
        "mgmt_delta_applied",
      ]) ||
        entry.vacancy_delta !== entry.mgmt_delta ||
        entry.investment_return_delta !== 0)
    ) {
      return false;
    }
    if (request.usage === "investment") {
      const expectedVacancyApplied = Number(
        (
          Math.max(0, Math.min(1, request.vacancy_rate + entry.vacancy_delta)) -
          request.vacancy_rate
        ).toFixed(4)
      );
      const expectedMgmtApplied = Number(
        (
          Math.max(0, Math.min(1, request.property_mgmt_pct + entry.mgmt_delta)) -
          request.property_mgmt_pct
        ).toFixed(4)
      );
      if (
        Math.abs(entry.vacancy_delta_applied - expectedVacancyApplied) > 0.00005 ||
        Math.abs(entry.mgmt_delta_applied - expectedMgmtApplied) > 0.00005
      ) {
        return false;
      }
    }
    const key = `${entry.appreciation_delta}|${entry.mortgage_rate_delta}|${third}`;
    if (!expected.has(key) || seen.has(key)) return false;
    seen.add(key);
    if (entry.appreciation_delta === 0 && entry.mortgage_rate_delta === 0 && third === 0) {
      baseBreakevenMonth = entry.breakeven_month;
    }
  }
  return seen.size === expected.size && baseBreakevenMonth === result.breakeven_month;
}

export function isRealEstateMainResultForRequest(result, request, expectedRequestId) {
  if (!hasValidResponseHeader(result, request, expectedRequestId)) return false;
  if (!isBoundedInteger(request.holding_years, 1, 200)) return false;
  const holdingMonths = request.holding_years * 12;
  if (!hasValidWealthPaths(result, request, holdingMonths)) return false;
  if (!hasValidSummary(result, request, holdingMonths)) return false;
  if (!hasValidMonthlyCashflows(result, request, holdingMonths)) return false;
  if (!hasValidSensitivity(result, request, holdingMonths)) return false;
  const mortgage = result.mortgage_schedule_summary;
  const maximumPayoffMonth =
    Math.max(request.holding_years, request.mortgage?.term_years ?? request.holding_years) * 12;
  return (
    hasFiniteFields(mortgage, [
      "total_interest_paid",
      "total_payments",
      "payoff_month",
      "initial_payment",
      "final_payment",
    ]) &&
    mortgage.type === (request.mortgage?.type ?? "annuity") &&
    isBoundedInteger(mortgage.payoff_month, 0, maximumPayoffMonth) &&
    closeMoney(result.summary.monthly_payment_initial, mortgage.initial_payment) &&
    closeMoney(result.summary.monthly_payment_final, mortgage.final_payment)
  );
}

export function isRealEstateSweepResultForRequest(result, request, expectedRequestId) {
  if (!hasValidResponseHeader(result, request, expectedRequestId)) return false;
  const maxMonths = request.max_months ?? 600;
  const priceSteps = request.price_steps ?? 40;
  if (!isBoundedInteger(maxMonths, 120, 1200) || !isBoundedInteger(priceSteps, 10, 200)) {
    return false;
  }
  const expectedPrices = expectedSweepPrices(request, priceSteps);
  if (
    !expectedPrices ||
    !Array.isArray(result.prices) ||
    result.prices.length !== expectedPrices.length ||
    !result.prices.every((price, index) => price === expectedPrices[index]) ||
    !isNullableBoundedInteger(result.rent_fi_month, maxMonths) ||
    !hasExactKeys(result.scenarios, SWEEP_SCENARIOS) ||
    !hasExactKeys(result.sweet_spots, SWEEP_SCENARIOS) ||
    !hasExactKeys(result.breakeven_prices, SWEEP_SCENARIOS)
  ) {
    return false;
  }
  for (const scenario of SWEEP_SCENARIOS) {
    const values = result.scenarios[scenario];
    if (
      !Array.isArray(values) ||
      values.length !== result.prices.length ||
      !values.every((month) => isNullableBoundedInteger(month, maxMonths)) ||
      values[0] !== result.rent_fi_month
    ) {
      return false;
    }
    const sweetSpot = result.sweet_spots[scenario];
    let bestIndex = -1;
    for (let index = 1; index < values.length; index += 1) {
      if (values[index] !== null && (bestIndex === -1 || values[index] < values[bestIndex])) {
        bestIndex = index;
      }
    }
    const hasSweetSpot =
      bestIndex !== -1 &&
      (result.rent_fi_month === null || values[bestIndex] < result.rent_fi_month);
    if (hasSweetSpot) {
      if (
        !hasExactKeys(sweetSpot, ["price", "fi_month"]) ||
        sweetSpot.price !== result.prices[bestIndex] ||
        sweetSpot.fi_month !== values[bestIndex]
      ) {
        return false;
      }
    } else if (sweetSpot !== null) {
      return false;
    }
    const breakeven = result.breakeven_prices[scenario];
    let expectedBreakeven = null;
    if (result.rent_fi_month !== null) {
      for (let index = 1; index < values.length; index += 1) {
        const previous = values[index - 1];
        const current = values[index];
        if (
          (previous !== null &&
            current !== null &&
            previous <= result.rent_fi_month &&
            current > result.rent_fi_month) ||
          (previous !== null && current === null && previous <= result.rent_fi_month)
        ) {
          expectedBreakeven = result.prices[index];
          break;
        }
      }
    }
    if (breakeven !== expectedBreakeven) return false;
  }
  return true;
}

export function isCompleteRealEstateResultEnvelope(stored) {
  if (!isPlainObject(stored?.resultsByCountry) || !isPlainObject(stored?.sweepResults)) {
    return false;
  }
  if (!isPlainObject(stored?.realEstateRequestPlan)) return false;
  if (!isPlainObject(stored?.realEstateResultConfig)) return false;
  if (!isPlainObject(stored?.realEstateResultRetirementConfig)) return false;
  if (typeof stored.realEstateResultCurrency !== "string" || !stored.realEstateResultCurrency) {
    return false;
  }
  if (stored.resultCurrency !== stored.realEstateResultCurrency) return false;
  if (typeof stored.realEstateResultKey !== "string" || !stored.realEstateResultKey) return false;

  const requests = stored.realEstateRequestPlan.requests;
  if (!Array.isArray(requests) || requests.length === 0) return false;
  const countries = requests.map((request) => request?.country);
  if (countries.some((country) => typeof country !== "string" || !country)) return false;
  if (new Set(countries).size !== countries.length) return false;
  if (
    requests.some(
      (request) =>
        !isPlainObject(request?.main) ||
        !isPlainObject(request?.sweep) ||
        request.main.country !== request.country ||
        request.sweep.country !== request.country
    )
  ) {
    return false;
  }
  const mainCountries = Object.keys(stored.resultsByCountry).sort();
  const sweepCountries = Object.keys(stored.sweepResults).sort();
  const expectedCountries = [...countries].sort();
  if (retirementIdentityKey(mainCountries) !== retirementIdentityKey(expectedCountries))
    return false;
  if (retirementIdentityKey(sweepCountries) !== retirementIdentityKey(expectedCountries))
    return false;
  const responseRequestIds = new Set();
  for (const request of requests) {
    const mainResult = stored.resultsByCountry[request.country];
    const sweepResult = stored.sweepResults[request.country];
    if (
      !isRealEstateMainResultForRequest(mainResult, request.main) ||
      !isRealEstateSweepResultForRequest(sweepResult, request.sweep)
    ) {
      return false;
    }
    responseRequestIds.add(mainResult.request_id);
    responseRequestIds.add(sweepResult.request_id);
  }
  if (responseRequestIds.size !== 1) return false;
  if (stored.realEstateRequestPlan.fx?.baseCurrency !== stored.realEstateResultCurrency) {
    return false;
  }
  if (findInvalidFxRate(stored.realEstateRequestPlan.fx?.rates ?? {})) return false;
  try {
    const expectedKey = retirementIdentityKey({
      request: stored.realEstateRequestPlan,
      display: {
        realEstateConfig: stored.realEstateResultConfig,
        retirementConfig: stored.realEstateResultRetirementConfig,
        resultCurrency: stored.realEstateResultCurrency,
      },
    });
    return stored.realEstateResultKey === expectedKey;
  } catch {
    return false;
  }
}

export function realEstateResultMatchesPlan(stored, plan, formIsValid = true) {
  const expectedCountries = plan?.requests?.map(({ country }) => country) || [];
  const mainResults = stored?.resultsByCountry;
  const sweepResults = stored?.sweepResults;
  return Boolean(
    formIsValid &&
    isCompleteRealEstateResultEnvelope(stored) &&
    expectedCountries.length > 0 &&
    mainResults &&
    sweepResults &&
    expectedCountries.every(
      (country) =>
        Object.prototype.hasOwnProperty.call(mainResults, country) &&
        mainResults[country] != null &&
        Object.prototype.hasOwnProperty.call(sweepResults, country) &&
        sweepResults[country] != null
    ) &&
    stored?.realEstateResultKey &&
    stored?.realEstateResultConfig &&
    stored.realEstateResultKey === plan?.key
  );
}
