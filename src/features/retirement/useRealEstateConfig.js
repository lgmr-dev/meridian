import { useCallback, useMemo } from "react";
import usePersistedState from "../../hooks/usePersistedState";

const EMPTY_REAL_ESTATE_CONFIG = Object.freeze({});

export const COUNTRY_DEFAULT_CURRENCY = { de: "EUR", br: "BRL" };
export const SUPPORTED_REAL_ESTATE_COUNTRIES = Object.freeze(["de", "br"]);
const SUPPORTED_REAL_ESTATE_COUNTRY_SET = new Set(SUPPORTED_REAL_ESTATE_COUNTRIES);

const MONETARY_FIELDS = [
  "propertyPrice",
  "monthlyRent",
  "insuranceAnnual",
  "hoaMonthly",
  "sondertilgungAnnual",
];

function defaultCurrencies(country) {
  const ccy = COUNTRY_DEFAULT_CURRENCY[country] || "EUR";
  const out = {};
  for (const f of MONETARY_FIELDS) out[f] = ccy;
  return out;
}

export const COUNTRY_DEFAULTS = {
  de: {
    propertyPrice: 500000,
    monthlyRent: 1500,
    mortgage: {
      type: "german_annuitat",
      annualRate: 3.5,
      termYears: 15,
      downPaymentPct: 20,
      initialTilgungPct: 2,
      sondertilgungAnnual: 0,
    },
    closingCosts: { transferTaxPct: 6, notaryPct: 1.5, brokerPct: 3.57 },
    ongoing: {
      propertyTaxAnnualPct: 0.2,
      insuranceAnnual: 600,
      maintenancePct: 1,
      hoaMonthly: 250,
    },
    taxOnSale: {
      capitalGainsPct: 0,
      holdingPeriodExemptYears: 10,
      mortgageInterestDeductible: false,
      sellingCostPct: 2,
      taxYear: 2025,
      depreciationClaimedAnnual: null,
      brExemption: "none",
      brReinvestmentPct: 0,
    },
    rentGrowthAnnualPct: 2,
    appreciationMode: "inflation",
    fixedAppreciationRate: 0,
    inflationRate: 2,
    currencies: defaultCurrencies("de"),
  },
  br: {
    propertyPrice: 800000,
    monthlyRent: 3500,
    mortgage: {
      type: "sac",
      annualRate: 10,
      termYears: 30,
      downPaymentPct: 20,
      initialTilgungPct: 2,
      sondertilgungAnnual: 0,
    },
    closingCosts: { transferTaxPct: 3, notaryPct: 1, brokerPct: 0 },
    ongoing: {
      propertyTaxAnnualPct: 1,
      insuranceAnnual: 300,
      maintenancePct: 1,
      hoaMonthly: 400,
    },
    taxOnSale: {
      capitalGainsPct: 0,
      holdingPeriodExemptYears: 0,
      mortgageInterestDeductible: false,
      sellingCostPct: 6,
      taxYear: 2025,
      depreciationClaimedAnnual: null,
      brExemption: "none",
      brReinvestmentPct: 0,
    },
    rentGrowthAnnualPct: 4,
    appreciationMode: "inflation",
    fixedAppreciationRate: 0,
    inflationRate: 5,
    currencies: defaultCurrencies("br"),
  },
};

export const DEFAULT_RE_CFG = {
  countries: ["de"],
  initialEquity: 600000,
  holdingYears: 30,
  usePortfolioCagr: true,
  investmentReturnOverride: 7,
  baseCurrency: "EUR",
  initialEquityCcy: "EUR",
  usage: "primary",
  vacancyRate: 5,
  propertyMgmtPct: 0,
  rentalIncomeTaxRate: 0,
  rentalIncomeDeductiblePct: 0,
  de: { ...COUNTRY_DEFAULTS.de },
  br: { ...COUNTRY_DEFAULTS.br },
};

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function findWrongTypedValue(defaults, saved, path) {
  if (saved === undefined) return null;
  if (defaults === null) {
    return saved === null || (typeof saved === "number" && Number.isFinite(saved)) ? null : path;
  }
  if (Array.isArray(defaults)) return Array.isArray(saved) ? null : path;
  if (isPlainObject(defaults)) {
    if (!isPlainObject(saved)) return path;
    for (const [key, defaultValue] of Object.entries(defaults)) {
      if (!Object.prototype.hasOwnProperty.call(saved, key)) continue;
      const invalidPath = findWrongTypedValue(
        defaultValue,
        saved[key],
        path ? `${path}.${key}` : key
      );
      if (invalidPath) return invalidPath;
    }
    return null;
  }
  if (typeof saved !== typeof defaults) return path;
  if (typeof defaults === "number" && !Number.isFinite(saved)) return path;
  return null;
}

export function findInvalidRealEstatePersistedPath(stored) {
  if (!isPlainObject(stored)) return "config";
  const comparable = { ...stored };
  delete comparable.countries;
  return findWrongTypedValue(DEFAULT_RE_CFG, comparable, "");
}

export function normalizeRealEstateCountries(value) {
  if (value === undefined) return [...DEFAULT_RE_CFG.countries];
  if (!Array.isArray(value) || value.length === 0) return [];
  if (value.some((country) => !SUPPORTED_REAL_ESTATE_COUNTRY_SET.has(country))) return [];
  if (new Set(value).size !== value.length) return [];
  return [...value];
}

const SAVED_BR_BROKER_PCT_BEFORE_2026_11 = 6;

function lacksBrBrokerPct(record) {
  const br = record.br === undefined ? {} : record.br;
  if (!isPlainObject(br)) return false;
  const closingCosts = br.closingCosts === undefined ? {} : br.closingCosts;
  return isPlainObject(closingCosts) && !Object.hasOwn(closingCosts, "brokerPct");
}

function isSavedRecordWithoutBrBrokerPct(stored) {
  return isPlainObject(stored) && Object.keys(stored).length > 0 && lacksBrBrokerPct(stored);
}

function withExplicitBrBrokerPct(prev, next) {
  if (!lacksBrBrokerPct(next)) return next;
  next.br = {
    ...next.br,
    closingCosts: {
      ...next.br?.closingCosts,
      brokerPct: normalizeRealEstateConfig(prev).br.closingCosts.brokerPct,
    },
  };
  return next;
}

function normalizeCountryConfig(country, stored, legacyClosingCosts = {}) {
  const defaults = COUNTRY_DEFAULTS[country];
  const safeStored = isPlainObject(stored) ? stored : {};
  const storedTaxOnSale = isPlainObject(safeStored.taxOnSale) ? safeStored.taxOnSale : {};
  const taxOnSale = {
    ...defaults.taxOnSale,
    ...storedTaxOnSale,
    taxYear: 2025,
  };
  if (country === "de") {
    taxOnSale.holdingPeriodExemptYears = 10;
    taxOnSale.brExemption = "none";
    taxOnSale.brReinvestmentPct = 0;
  } else {
    taxOnSale.capitalGainsPct = 0;
    taxOnSale.holdingPeriodExemptYears = 0;
    taxOnSale.depreciationClaimedAnnual = null;
  }
  return {
    ...defaults,
    ...safeStored,
    mortgage: {
      ...defaults.mortgage,
      ...(isPlainObject(safeStored.mortgage) ? safeStored.mortgage : {}),
    },
    closingCosts: {
      ...defaults.closingCosts,
      ...legacyClosingCosts,
      ...(isPlainObject(safeStored.closingCosts) ? safeStored.closingCosts : {}),
    },
    ongoing: {
      ...defaults.ongoing,
      ...(isPlainObject(safeStored.ongoing) ? safeStored.ongoing : {}),
    },
    taxOnSale,
    currencies: {
      ...defaults.currencies,
      ...(isPlainObject(safeStored.currencies) ? safeStored.currencies : {}),
    },
  };
}

export function normalizeRealEstateConfig(stored = {}) {
  const safeStored = isPlainObject(stored) ? stored : {};
  return {
    ...DEFAULT_RE_CFG,
    ...safeStored,
    countries: normalizeRealEstateCountries(safeStored.countries),
    de: normalizeCountryConfig("de", safeStored.de),
    br: normalizeCountryConfig(
      "br",
      safeStored.br,
      isSavedRecordWithoutBrBrokerPct(stored)
        ? { brokerPct: SAVED_BR_BROKER_PCT_BEFORE_2026_11 }
        : {}
    ),
  };
}

export function useRealEstateConfig() {
  const [storedCfg, setCfg, persistence] = usePersistedState(
    "meridian:realestate",
    EMPTY_REAL_ESTATE_CONFIG,
    {
      mergeDefaultsOnHydrate: false,
    }
  );
  const persistedConfigErrorPath = useMemo(
    () =>
      persistence?.persistenceIssue === "hydrate"
        ? "config"
        : findInvalidRealEstatePersistedPath(storedCfg),
    [persistence?.persistenceIssue, storedCfg]
  );
  const cfg = useMemo(() => normalizeRealEstateConfig(storedCfg), [storedCfg]);

  const upd = useCallback(
    (path, val) => {
      setCfg((prev) => {
        const next = isPlainObject(prev) ? JSON.parse(JSON.stringify(prev)) : {};
        const parts = path.split(".");
        let obj = next;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!isPlainObject(obj[parts[i]])) obj[parts[i]] = {};
          obj = obj[parts[i]];
        }
        obj[parts[parts.length - 1]] = val;
        return withExplicitBrBrokerPct(prev, next);
      });
    },
    [setCfg]
  );

  const batchUpd = useCallback(
    (updates) => {
      setCfg((prev) => {
        const next = isPlainObject(prev) ? JSON.parse(JSON.stringify(prev)) : {};
        for (const [path, val] of Object.entries(updates)) {
          const parts = path.split(".");
          let obj = next;
          for (let i = 0; i < parts.length - 1; i++) {
            if (!isPlainObject(obj[parts[i]])) obj[parts[i]] = {};
            obj = obj[parts[i]];
          }
          obj[parts[parts.length - 1]] = val;
        }
        return withExplicitBrBrokerPct(prev, next);
      });
    },
    [setCfg]
  );

  const resetCountry = useCallback(
    (country) => {
      if (!COUNTRY_DEFAULTS[country]) return;
      setCfg((prev) =>
        withExplicitBrBrokerPct(prev, {
          ...(isPlainObject(prev) ? JSON.parse(JSON.stringify(prev)) : {}),
          [country]: JSON.parse(JSON.stringify(COUNTRY_DEFAULTS[country])),
        })
      );
    },
    [setCfg]
  );

  const allFieldCurrencies = useMemo(() => {
    const ccys = [cfg.baseCurrency || "EUR", cfg.initialEquityCcy || "EUR"];
    for (const country of cfg.countries || ["de"]) {
      const params = cfg[country];
      if (params?.currencies) {
        for (const f of MONETARY_FIELDS) {
          if (params.currencies[f]) ccys.push(params.currencies[f]);
        }
      }
    }
    return [...new Set(ccys)];
  }, [cfg]);

  const toApiPayload = useCallback(
    (country, totalCagr, monthlySavings, convert) => {
      if (persistedConfigErrorPath) {
        throw new TypeError(
          `Invalid persisted Real Estate configuration at ${persistedConfigErrorPath}`
        );
      }
      const c = cfg[country] || cfg.de;
      const base = cfg.baseCurrency || "EUR";
      const ccys = c.currencies || {};

      const cv = (val, fieldCcy) => {
        if (!convert || !fieldCcy || fieldCcy === base) return val;
        return convert(val, fieldCcy, base);
      };

      const eqCcy = cfg.initialEquityCcy || base;
      const initialWealth = cv(cfg.initialEquity, eqCcy);

      return {
        property_price: cv(c.propertyPrice, ccys.propertyPrice),
        mortgage: {
          type: c.mortgage.type,
          annual_rate: c.mortgage.annualRate / 100,
          term_years: c.mortgage.termYears,
          down_payment_pct: c.mortgage.downPaymentPct / 100,
          initial_tilgung_pct: c.mortgage.initialTilgungPct / 100,
          sondertilgung_annual: cv(c.mortgage.sondertilgungAnnual, ccys.sondertilgungAnnual),
        },
        closing_costs: {
          transfer_tax_pct: c.closingCosts.transferTaxPct / 100,
          notary_pct: c.closingCosts.notaryPct / 100,
          broker_pct: c.closingCosts.brokerPct / 100,
        },
        ongoing: {
          property_tax_annual_pct: c.ongoing.propertyTaxAnnualPct / 100,
          insurance_annual: cv(c.ongoing.insuranceAnnual, ccys.insuranceAnnual),
          maintenance_pct: c.ongoing.maintenancePct / 100,
          hoa_monthly: cv(c.ongoing.hoaMonthly, ccys.hoaMonthly),
        },
        tax_on_sale: {
          capital_gains_pct: c.taxOnSale.capitalGainsPct / 100,
          holding_period_exempt_years: c.taxOnSale.holdingPeriodExemptYears,
          mortgage_interest_deductible: c.taxOnSale.mortgageInterestDeductible,
          selling_cost_pct: c.taxOnSale.sellingCostPct / 100,
          tax_year: c.taxOnSale.taxYear ?? 2025,
          depreciation_claimed_annual:
            c.taxOnSale.depreciationClaimedAnnual == null
              ? null
              : cv(c.taxOnSale.depreciationClaimedAnnual, ccys.propertyPrice),
          br_exemption: c.taxOnSale.brExemption || "none",
          br_reinvestment_pct: (c.taxOnSale.brReinvestmentPct ?? 0) / 100,
        },
        monthly_rent: cv(c.monthlyRent, ccys.monthlyRent),
        rent_growth_annual_pct: c.rentGrowthAnnualPct / 100,
        investment_return_annual:
          cfg.usePortfolioCagr && totalCagr != null
            ? totalCagr
            : cfg.investmentReturnOverride / 100,
        inflation_rate: c.inflationRate / 100,
        appreciation_mode: c.appreciationMode,
        fixed_appreciation_rate: c.fixedAppreciationRate / 100,
        holding_years: cfg.holdingYears,
        initial_wealth: initialWealth,
        monthly_savings: cv(monthlySavings, base),
        country,
        usage: cfg.usage || "primary",
        vacancy_rate: (cfg.vacancyRate ?? 5) / 100,
        property_mgmt_pct: (cfg.propertyMgmtPct ?? 0) / 100,
        rental_income_tax: {
          annual_rate: (cfg.rentalIncomeTaxRate ?? 0) / 100,
          deductible_expenses_pct: (cfg.rentalIncomeDeductiblePct ?? 0) / 100,
        },
      };
    },
    [cfg, persistedConfigErrorPath]
  );

  return {
    cfg,
    upd,
    batchUpd,
    resetCountry,
    toApiPayload,
    allFieldCurrencies,
    persistedConfigErrorPath,
  };
}
