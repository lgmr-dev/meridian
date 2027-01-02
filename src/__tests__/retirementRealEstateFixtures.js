const SWEEP_SCENARIOS = ["cash", "annuity", "sac", "german_annuitat"];

const roundMoney = (value) => Number(value.toFixed(2));

function progressiveBrazilTax(taxableGain, brlToAnalysisRate) {
  let remaining = Math.max(taxableGain, 0);
  let tax = 0;
  for (const [widthBrl, rate] of [
    [5_000_000, 0.15],
    [5_000_000, 0.175],
    [20_000_000, 0.2],
  ]) {
    const slice = Math.min(remaining, widthBrl * brlToAnalysisRate);
    tax += slice * rate;
    remaining -= slice;
    if (remaining <= 0) return tax;
  }
  return tax + remaining * 0.225;
}

function saleAdjustment(request, propertyValue, month) {
  const policy = request.tax_on_sale;
  const closingPct =
    request.closing_costs.transfer_tax_pct +
    request.closing_costs.notary_pct +
    request.closing_costs.broker_pct;
  const sellingCosts = propertyValue * policy.selling_cost_pct;
  const netProceeds = propertyValue - sellingCosts;
  const acquisitionBasis = request.property_price * (1 + closingPct);
  let taxableGain = 0;
  let tax = 0;
  let exemption = null;

  if (request.country === "de") {
    if (request.usage === "primary") {
      exemption = "owner_occupied";
    } else if (month > policy.holding_period_exempt_years * 12) {
      exemption = "holding_period_over_10_years";
    } else {
      const adjustedBasis = Math.max(
        acquisitionBasis - policy.depreciation_claimed_annual * (month / 12),
        0
      );
      taxableGain = Math.max(netProceeds - adjustedBasis, 0);
      tax = taxableGain * policy.capital_gains_pct;
    }
    return { sellingCosts, taxableGain, tax, exemption };
  }

  taxableGain = Math.max(netProceeds - acquisitionBasis, 0) / 1.0035 ** (month + 1);
  if (policy.br_exemption === "unique_property") {
    if (propertyValue <= 440_000 * request.brl_to_analysis_rate) {
      taxableGain = 0;
      exemption = "unique_property_up_to_440000";
    }
  } else if (policy.br_exemption === "residential_reinvestment") {
    taxableGain *= 1 - policy.br_reinvestment_pct;
    exemption = "residential_reinvestment";
  }
  tax = progressiveBrazilTax(taxableGain, request.brl_to_analysis_rate);
  return { sellingCosts, taxableGain, tax, exemption };
}

function roundHalfToEven(value) {
  const floor = Math.floor(value);
  if (value - floor === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

function sweepPrices(request) {
  const priceSteps = request.price_steps ?? 40;
  const requestedMax = request.max_price ?? 0;
  const maxPrice =
    requestedMax > 0 ? requestedMax : Math.max(request.monthly_rent * 400, 1_000_000);
  const prices = Array.from({ length: priceSteps }, (_, index) =>
    roundHalfToEven((maxPrice * index) / (priceSteps - 1))
  );
  prices[0] = 0;
  prices[prices.length - 1] = roundHalfToEven(maxPrice);
  return [...new Set(prices)].sort((left, right) => left - right);
}

export function realEstateMainResult(
  request,
  requestId = "request-1",
  laterPropertyValue = request.property_price
) {
  const holdingMonths = request.holding_years * 12;
  const usage = request.usage ?? "primary";
  const downPayment = request.property_price * request.mortgage.down_payment_pct;
  const closingCosts =
    request.property_price *
    (request.closing_costs.transfer_tax_pct +
      request.closing_costs.notary_pct +
      request.closing_costs.broker_pct);
  const mortgageBalance = request.property_price - downPayment;
  const openingBuyPortfolio = request.initial_wealth - downPayment - closingCosts;
  const buyPath = Array.from({ length: holdingMonths + 1 }, (_, month) => {
    const propertyValue = roundMoney(month === 0 ? request.property_price : laterPropertyValue);
    const propertyEquity = roundMoney(propertyValue - mortgageBalance);
    const investmentPortfolio = roundMoney(openingBuyPortfolio + month);
    const totalNetWorth = roundMoney(propertyEquity + investmentPortfolio);
    const sale = saleAdjustment(request, propertyValue, month);
    return {
      month,
      property_value: propertyValue,
      mortgage_balance: roundMoney(mortgageBalance),
      property_equity: propertyEquity,
      investment_portfolio: investmentPortfolio,
      total_net_worth: totalNetWorth,
      total_net_worth_after_sale: roundMoney(totalNetWorth - sale.sellingCosts - sale.tax),
    };
  });
  const terminalSale = saleAdjustment(request, buyPath.at(-1).property_value, holdingMonths);
  Object.assign(buyPath.at(-1), {
    selling_costs: roundMoney(terminalSale.sellingCosts),
    capital_gains_tax: roundMoney(terminalSale.tax),
    capital_gains_taxable_gain: roundMoney(terminalSale.taxableGain),
    capital_gains_exemption: terminalSale.exemption,
    capital_gains_tax_year: request.tax_on_sale.tax_year,
    capital_gains_tax_source: "Synthetic 2025 tax source",
    capital_gains_tax_policy_currency: request.country === "br" ? "BRL" : request.analysis_currency,
    capital_gains_tax_policy_to_analysis_rate:
      request.country === "br" ? request.brl_to_analysis_rate : 1,
  });
  const rentPath = Array.from({ length: holdingMonths + 1 }, (_, month) => ({
    month,
    investment_portfolio: roundMoney(request.initial_wealth + month),
    total_net_worth: roundMoney(request.initial_wealth + month),
  }));
  const monthlyCashflows = Array.from({ length: holdingMonths }, (_, index) => {
    const common = {
      month: index + 1,
      mortgage_payment: 10,
      interest: 4,
      principal: 6,
      property_tax: 1,
      insurance: 1,
      maintenance: 1,
      hoa: 1,
      total_housing_cost: 14,
      rent_equivalent: 20,
      net_cashflow_diff: usage === "investment" ? 2 : 6,
      cumulative_diff: (index + 1) * (usage === "investment" ? 2 : 6),
    };
    return usage === "investment"
      ? {
          ...common,
          gross_rent: 20,
          effective_rent: 18,
          mgmt_fee: 1,
          taxable_rent: 17,
          rental_income_tax: 1,
          net_rent: 16,
          net_property_cf: 2,
        }
      : common;
  });
  const sensitivity = [];
  const thirdDeltas = usage === "investment" ? [-0.05, 0, 0.05] : [-0.01, 0, 0.01];
  for (const appreciation of [-0.01, 0, 0.01]) {
    for (const mortgage of [-0.01, 0, 0.01]) {
      for (const third of thirdDeltas) {
        const mortgageApplied =
          Math.max(0, request.mortgage.annual_rate + mortgage) - request.mortgage.annual_rate;
        const vacancyApplied =
          Math.max(0, Math.min(1, request.vacancy_rate + third)) - request.vacancy_rate;
        const mgmtApplied =
          Math.max(0, Math.min(1, request.property_mgmt_pct + third)) - request.property_mgmt_pct;
        sensitivity.push({
          appreciation_delta: appreciation,
          mortgage_rate_delta: mortgage,
          mortgage_rate_delta_applied: Number(mortgageApplied.toFixed(4)),
          investment_return_delta: usage === "investment" ? 0 : third,
          breakeven_month: null,
          ...(usage === "investment"
            ? {
                vacancy_delta: third,
                mgmt_delta: third,
                vacancy_delta_applied: Number(vacancyApplied.toFixed(4)),
                mgmt_delta_applied: Number(mgmtApplied.toFixed(4)),
              }
            : {}),
        });
      }
    }
  }
  const terminalBuy = buyPath.at(-1).total_net_worth_after_sale;
  const terminalRent = rentPath.at(-1).total_net_worth;
  const breakevenMonth = buyPath.findIndex((buy, month) => {
    const sale = saleAdjustment(request, buy.property_value, month);
    return buy.total_net_worth - sale.sellingCosts - sale.tax >= rentPath[month].total_net_worth;
  });
  return {
    schema_version: 1,
    analysis_currency: request.analysis_currency,
    request_id: requestId,
    elapsed_seconds: 0.01,
    buy_path: buyPath,
    rent_path: rentPath,
    monthly_cashflows: monthlyCashflows,
    breakeven_month: breakevenMonth === -1 ? null : breakevenMonth,
    sensitivity,
    summary: {
      usage,
      net_worth_buy_final: terminalBuy,
      net_worth_rent_final: terminalRent,
      buy_advantage: terminalBuy - terminalRent,
      breakeven_year: breakevenMonth === -1 ? null : roundMoney(breakevenMonth / 12),
      closing_costs_total:
        request.property_price *
        (request.closing_costs.transfer_tax_pct +
          request.closing_costs.notary_pct +
          request.closing_costs.broker_pct),
      mortgage_interest_total: 10,
      monthly_payment_initial: 10,
      monthly_payment_final: 10,
      down_payment: request.property_price * request.mortgage.down_payment_pct,
      total_cost_rent: usage === "investment" ? null : 100,
      total_rental_income_gross: usage === "investment" ? 100 : null,
      total_rental_income_net: usage === "investment" ? 80 : null,
      total_rental_income_tax: usage === "investment" ? 20 : null,
    },
    mortgage_schedule_summary: {
      type: request.mortgage.type ?? "annuity",
      total_interest_paid: 10,
      total_payments: 100,
      payoff_month: Math.min(holdingMonths, 360),
      initial_payment: 10,
      final_payment: 10,
    },
  };
}

export function realEstateSweepResult(request, requestId = "request-1") {
  const rentMonth = Math.min(request.max_months ?? 600, 24);
  const prices = sweepPrices(request);
  return {
    schema_version: 1,
    analysis_currency: request.analysis_currency,
    request_id: requestId,
    elapsed_seconds: 0.01,
    prices,
    rent_fi_month: rentMonth,
    scenarios: Object.fromEntries(
      SWEEP_SCENARIOS.map((scenario) => [scenario, prices.map(() => rentMonth)])
    ),
    sweet_spots: Object.fromEntries(SWEEP_SCENARIOS.map((scenario) => [scenario, null])),
    breakeven_prices: Object.fromEntries(SWEEP_SCENARIOS.map((scenario) => [scenario, null])),
  };
}
