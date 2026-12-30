import { C, mono, fmt, fmtCcy } from "../../theme";
import { formatFixed } from "../../utils/localeNumber";
import { T } from "../../i18n";
import StatCard from "../../components/ui/StatCard";

const COUNTRY_FLAGS = { de: "\uD83C\uDDE9\uD83C\uDDEA", br: "\uD83C\uDDE7\uD83C\uDDF7" };

function mortgageLabel(type) {
  const types = T.retirement.realEstate.financing.types;
  return types[type] || type;
}

export function formatParamAmount(countryParams, field, baseCurrency, convert, suffix = "") {
  if (!countryParams) return "";
  const value = countryParams[field];
  const sourceCurrency = countryParams.currencies?.[field] || baseCurrency;
  const main = sourceCurrency ? fmtCcy(value, sourceCurrency) : fmt(value);
  if (!baseCurrency || !sourceCurrency || sourceCurrency === baseCurrency || !convert) {
    return `${main}${suffix}`;
  }
  const converted = convert(value, sourceCurrency, baseCurrency);
  if (!Number.isFinite(converted)) return `${main}${suffix}`;
  return `${main}${suffix} (\u2248 ${fmtCcy(converted, baseCurrency)}${suffix})`;
}

export function buildParamSummary(country, usage, countryParams, baseCurrency, convert) {
  if (!countryParams) return "";
  const tt = T.retirement.realEstate;
  const text = tt.results.parameterSummary;
  const cc = countryParams.closingCosts || {};
  const closingPct = (cc.transferTaxPct || 0) + (cc.notaryPct || 0) + (cc.brokerPct || 0);
  const m = countryParams.mortgage || {};
  const ts = countryParams.taxOnSale || {};
  const dpAmt = (countryParams.propertyPrice * (m.downPaymentPct ?? 20)) / 100;
  const brExemptionLabels = {
    none: tt.analysis.brazilExemptionNone,
    unique_property: tt.analysis.brazilExemptionUniqueProperty,
    residential_reinvestment: tt.analysis.brazilExemptionResidentialReinvestment,
  };
  const taxLine =
    country === "de"
      ? usage === "primary"
        ? tt.analysis.germanOwnerUseSummary
        : tt.analysis.germanInvestmentSummary.replace("{rate}", String(ts.capitalGainsPct ?? 0))
      : `${tt.analysis.brazilRateSummary}; ${brExemptionLabels[ts.brExemption || "none"]}`;
  const line = (template, values) =>
    Object.entries(values).reduce(
      (rendered, [key, value]) => rendered.replace(`{${key}}`, String(value)),
      template
    );

  return [
    line(text.property, {
      value: formatParamAmount(countryParams, "propertyPrice", baseCurrency, convert),
    }),
    line(text.mortgage, {
      type: mortgageLabel(m.type),
      rate: m.annualRate,
      years: m.termYears,
    }),
    line(text.downPayment, {
      percent: m.downPaymentPct,
      value: formatParamAmount(
        {
          ...countryParams,
          downPayment: dpAmt,
          currencies: {
            ...countryParams.currencies,
            downPayment: countryParams.currencies?.propertyPrice,
          },
        },
        "downPayment",
        baseCurrency,
        convert
      ),
    }),
    line(text.closing, { percent: formatFixed(closingPct, 1) }),
    line(text.rent, {
      value: formatParamAmount(
        countryParams,
        "monthlyRent",
        baseCurrency,
        convert,
        T.retirement.scenarios.comparison.perMonth
      ),
      growth: countryParams.rentGrowthAnnualPct,
    }),
    line(text.inflation, { percent: countryParams.inflationRate }),
    line(text.saleTax, { value: taxLine, year: ts.taxYear ?? 2025 }),
  ].join("\n");
}

export default function RealEstateSummaryCards({
  resultsByCountry,
  countries,
  reCfg,
  baseCurrency,
  convert,
}) {
  if (!resultsByCountry || !countries?.length) return null;

  const f = (v) => (baseCurrency ? fmtCcy(v, baseCurrency) : fmt(v));
  const multiCountry = countries.length > 1;

  return (
    <div style={{ marginBottom: 24 }}>
      {countries.map((country) => {
        const summary = resultsByCountry[country]?.summary;
        if (!summary) return null;

        const beYear = summary.breakeven_year;
        const beColor =
          beYear == null
            ? C.danger
            : beYear <= 10
              ? C.accent3
              : beYear <= 20
                ? C.accent2
                : C.danger;
        const advColor = summary.buy_advantage >= 0 ? C.accent3 : C.danger;
        const paramInfo = buildParamSummary(
          country,
          reCfg?.usage,
          reCfg?.[country],
          baseCurrency,
          convert
        );
        const countryName =
          T.retirement.realEstate.shared.countryNames[country] || country.toUpperCase();

        return (
          <div key={country}>
            {multiCountry && (
              <div
                style={{
                  fontSize: 13,
                  color: C.accent,
                  ...mono,
                  letterSpacing: "normal",
                  marginBottom: 8,
                }}
              >
                {COUNTRY_FLAGS[country]} {countryName.toUpperCase()}
              </div>
            )}
            <div
              style={{
                display: "flex",
                gap: 12,
                flexWrap: "wrap",
                marginBottom: multiCountry ? 16 : 0,
              }}
            >
              <StatCard
                label={T.retirement.realEstate.results.breakEvenYear}
                value={
                  beYear != null
                    ? T.retirement.realEstate.results.yearValue.replace("{year}", beYear)
                    : T.retirement.realEstate.results.never
                }
                color={beColor}
                info={paramInfo}
              />
              <StatCard
                label={T.retirement.realEstate.results.buyAdvantage}
                value={f(summary.buy_advantage)}
                color={advColor}
                info={paramInfo}
              />
              <StatCard
                label={T.retirement.realEstate.results.monthlyPayment}
                value={f(summary.monthly_payment_initial)}
                color={C.text}
                info={paramInfo}
              />
              <StatCard
                label={T.retirement.realEstate.results.downPaymentAmt}
                value={f(summary.down_payment)}
                color={C.text}
              />
              <StatCard
                label={T.retirement.realEstate.results.closingCosts}
                value={f(summary.closing_costs_total)}
                color={C.text}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
