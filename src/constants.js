import { T } from "./i18n";

export const INFO = T.info;
export const OPT_INFO = T.optInfo;
export const RESULT_INFO = T.resultInfo;
export const VALUATION_INFO = T.valuationInfo;
export const QUALITY_INFO = T.qualityInfo;

export const RETIREMENT_SCHEMA_VERSION = 2;
export const WEIGHT_SUM_TOLERANCE = 1e-6;

export const DEFAULT_CFG = {
  schemaVersion: RETIREMENT_SCHEMA_VERSION,
  initialWealth: 600000,
  simulationYears: 40,
  displayYears: 40,
  nSims: 2000,
  seed: 42,
  blockMin: 6,
  blockMax: 24,
  glide: {
    startWeights: [
      { ticker: "SPY", weight: 0.6 },
      { ticker: "GLD", weight: 0.2 },
      { ticker: "EFA", weight: 0.2 },
    ],
    endWeights: [
      { ticker: "SPY", weight: 0.6 },
      { ticker: "GLD", weight: 0.2 },
      { ticker: "EFA", weight: 0.2 },
    ],
    glideYears: 0,
  },
  savings: { monthlyContribution: 1500, startYear: 0 },
  retirement: {
    method: "fixed_real",
    monthlyWithdrawal: 5000,
    withdrawalRate: 4,
    startYear: 10,
    /** Guyton and Klinger (2006), "Decision Rules and Maximum Initial Withdrawal Rates". */
    guardrails: {
      initialRate: 3.5,
      upperGuardPct: 20,
      lowerGuardPct: 20,
      adjustmentPct: 10,
      noCutLastYears: 10,
    },
  },
  phases: [],
  tax: {
    mode: "german",
    capitalGains: 26.375,
    dividend: 26.375,
    divYield: 2,
    gainFraction: 85,
  },
  orderCost: 25,
  orderCostPct: 0.02,
  customMilestones: [1000000, 2000000, 5000000],
  fire: {
    monthlyExpenses: 5000,
    monthlySavings: 1500,
    yieldMode: "portfolio",
    comparisonYieldModes: [],
    customYield: 5,
    incomeAllocation: 100,
    targetExpenseCoverage: 1.5,
    fiMultiple: 30,
    realEstate: {
      enabled: false,
      purchaseMode: "both",
      monthlyRent: 1500,
      mortgageRate: 3.5,
      mortgageTerm: 30,
      downPaymentPct: 20,
      purchaseYear: 0,
    },
  },
};

export const DEFAULT_OPT_TICKERS = [
  "SPY",
  "EFA",
  "GLD",
  "TIP",
  "EEM",
  "IEF",
  "TLT",
  "VTI",
  "IWN",
  "AGG",
  "DBC",
];

export const API = globalThis.__MERIDIAN_API_URL__ ?? import.meta.env.VITE_API_URL ?? "";
export const SHARADAR_PLUGIN_ID = "meridian-provider-sharadar";

export const DEFAULT_VALUATION_CFG = {
  watchlist: [
    { ticker: "SPY", model: "auto" },
    { ticker: "AAPL", model: "auto" },
    { ticker: "MSFT", model: "auto" },
    { ticker: "GOOGL", model: "auto" },
  ],
  starred: ["SPY", "AAPL", "MSFT", "GOOGL"],
  settings: {
    perpetualGrowth: 2,
    projectionYears: 5,
    brGrowthRate: 5,
    undervaluedBelow: 0.85,
    overvaluedAbove: 1.15,
  },
};

export const DEFAULT_STOCK_SELECTION_CFG = {
  watchlist: [
    { ticker: "AAPL", model: "auto" },
    { ticker: "MSFT", model: "auto" },
    { ticker: "GOOGL", model: "auto" },
  ],
  starred: ["AAPL", "MSFT", "GOOGL"],
  valuationSettings: {
    perpetualGrowth: 2,
    projectionYears: 5,
    brGrowthRate: 5,
    undervaluedBelow: 0.85,
    overvaluedAbove: 1.15,
  },
  qualitySettings: {},
};

export const NETWORTH_SCHEMA_VERSION = 1;

export const DEFAULT_NETWORTH_CFG = {
  schemaVersion: NETWORTH_SCHEMA_VERSION,
  baseCurrency: "EUR",
  displayCurrencies: ["EUR", "BRL"],
  snapshots: [],
  availableTags: [
    "Emergency Fund",
    "Cash",
    "Passive Income",
    "Fixed Income",
    "Variable Income",
    "Real Estate",
    "International",
  ],
  groupTagWeights: {},
  availableAssetClasses: [],
  rebalanceThreshold: 5,
};

export const F_SCORE_CRITERIA = {
  nonfinancial: [
    { group: "Profitability", key: "roa_positive", label: "ROA > 0" },
    { group: "Profitability", key: "cfo_positive", label: "CFO > 0" },
    { group: "Profitability", key: "delta_roa_positive", label: "\u0394ROA > 0" },
    { group: "Profitability", key: "accruals_quality", label: "CFO > ROA (accruals)" },
    { group: "Leverage", key: "delta_leverage_neg", label: "\u0394Leverage < 0" },
    { group: "Leverage", key: "current_ratio_above_thresh", label: "Current ratio > 1.2" },
    { group: "Leverage", key: "delta_current_ratio_pos", label: "\u0394Current ratio > 0" },
    { group: "Leverage", key: "no_dilution", label: "No share dilution" },
    { group: "Leverage", key: "net_debt_ebitda_ok", label: "Net debt/EBITDA \u2264 1" },
    { group: "Efficiency", key: "gross_margin_above_thresh", label: "Gross margin > 20%" },
    { group: "Efficiency", key: "delta_gross_margin_pos", label: "\u0394Gross margin > 0" },
    { group: "Efficiency", key: "delta_asset_turnover_pos", label: "\u0394Asset turnover > 0" },
    { group: "Shareholder", key: "equity_positive", label: "Equity > 0" },
    { group: "Shareholder", key: "delta_equity_pos", label: "\u0394Equity > 0" },
    { group: "Shareholder", key: "eps_positive", label: "EPS > 0" },
    { group: "Shareholder", key: "delta_eps_pos", label: "\u0394EPS > 0" },
    { group: "Shareholder", key: "net_income_positive", label: "Net income > 0" },
    { group: "Shareholder", key: "delta_net_income_pos", label: "\u0394Net income > 0" },
  ],
  financial: [
    { group: "Profitability", key: "roe_positive", label: "ROE > 0" },
    { group: "Profitability", key: "delta_roe_pos", label: "\u0394ROE > 0" },
    { group: "Capital", key: "no_dilution", label: "No share dilution" },
    { group: "Capital", key: "equity_positive", label: "Equity > 0" },
    { group: "Capital", key: "delta_equity_pos", label: "\u0394Equity > 0" },
    { group: "Earnings", key: "eps_positive", label: "EPS > 0" },
    { group: "Earnings", key: "delta_eps_pos", label: "\u0394EPS > 0" },
    { group: "Earnings", key: "net_income_positive", label: "Net income > 0" },
    { group: "Earnings", key: "delta_net_income_pos", label: "\u0394Net income > 0" },
  ],
  reit: [
    { group: "NI+D&A proxy", key: "ffo_per_share_positive", label: "NI+D&A/share > 0" },
    { group: "NI+D&A proxy", key: "delta_ffo_per_share_pos", label: "\u0394NI+D&A/share > 0" },
  ],
};
