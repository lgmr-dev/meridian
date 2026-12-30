import { C, mono, fmtCcy } from "../../theme";
import { formatFixed, formatPlainValue } from "../../utils/localeNumber";
import { T } from "../../i18n";
import { INFO } from "../../constants";
import NumInput from "../../components/ui/NumInput";
import MoneyInput from "../../components/ui/MoneyInput";
import Select from "../../components/ui/Select";
import Section from "../../components/ui/Section";

const COUNTRY_FLAGS = { de: "\uD83C\uDDE9\uD83C\uDDEA", br: "\uD83C\uDDE7\uD83C\uDDF7" };

function SummaryRow({ label, value, dimValue }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "baseline",
        marginBottom: 4,
      }}
    >
      <span style={{ fontSize: 12, color: C.muted, ...mono }}>{label}</span>
      <span style={{ fontSize: 13, color: dimValue ? C.muted : C.text, ...mono }}>{value}</span>
    </div>
  );
}

function mortgageLabel(type) {
  const types = T.retirement.realEstate.financing.types;
  return types[type] || type;
}

export default function CountryParamCard({
  country,
  params,
  usage = "primary",
  onUpdate,
  onReset,
  expanded,
  onToggleExpand,
  baseCurrency,
  convert,
}) {
  const tt = T.retirement.realEstate;
  const countryName = tt.shared.countryNames[country] || country.toUpperCase();
  const upd = (path, val) => onUpdate(`${country}.${path}`, val);
  const ccys = params.currencies || {};
  const base = baseCurrency || "EUR";

  const closingTotal =
    params.closingCosts.transferTaxPct +
    params.closingCosts.notaryPct +
    params.closingCosts.brokerPct;
  const toBase = (value, fieldCcy) => {
    const source = fieldCcy || base;
    if (source === base) return value;
    if (!convert) return null;
    const converted = convert(value, source, base);
    return Number.isFinite(converted) ? converted : null;
  };
  const ongoingParts = [
    toBase((params.propertyPrice * params.ongoing.propertyTaxAnnualPct) / 100, ccys.propertyPrice),
    toBase(params.ongoing.insuranceAnnual, ccys.insuranceAnnual),
    toBase((params.propertyPrice * params.ongoing.maintenancePct) / 100, ccys.propertyPrice),
    toBase(params.ongoing.hoaMonthly * 12, ccys.hoaMonthly),
  ];
  const ongoingAnnual = ongoingParts.every(Number.isFinite)
    ? ongoingParts.reduce((sum, value) => sum + value, 0)
    : null;

  const brExemption = params.taxOnSale.brExemption || "none";
  const setBrExemption = (value) =>
    upd("taxOnSale", {
      ...params.taxOnSale,
      brExemption: value,
      brReinvestmentPct:
        value === "residential_reinvestment" ? (params.taxOnSale.brReinvestmentPct ?? 0) : 0,
    });
  const brExemptionLabels = {
    none: tt.analysis.brazilExemptionNone,
    unique_property: tt.analysis.brazilExemptionUniqueProperty,
    residential_reinvestment: tt.analysis.brazilExemptionResidentialReinvestment,
  };
  const taxSummary =
    country === "de"
      ? usage === "primary"
        ? tt.analysis.germanOwnerUseSummary
        : tt.analysis.germanInvestmentSummary.replace(
            "{rate}",
            String(params.taxOnSale.capitalGainsPct ?? 0)
          )
      : `${tt.analysis.brazilRateSummary}; ${brExemptionLabels[brExemption] || T.retirement.fire.unavailable}`;

  const fmtDual = (value, fieldCcy, suffix) => {
    const fmtVal = fmtCcy(value, fieldCcy || base);
    if (!fieldCcy || fieldCcy === base || !convert) {
      return suffix ? `${fmtVal}${suffix}` : fmtVal;
    }
    const converted = convert(value, fieldCcy, base);
    const baseFmt = fmtCcy(converted, base);
    const main = suffix ? `${fmtVal}${suffix}` : fmtVal;
    const conv = suffix ? `${baseFmt}${suffix}` : baseFmt;
    return `${main} (\u2248 ${conv})`;
  };

  if (!expanded) {
    return (
      <div
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 8,
          padding: "10px 12px",
          marginBottom: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 8,
          }}
        >
          <span style={{ fontSize: 14, color: C.accent, ...mono, letterSpacing: "normal" }}>
            {COUNTRY_FLAGS[country]} {countryName.toUpperCase()}
          </span>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              onClick={onReset}
              aria-label={tt.countryCard.resetTitle.replace("{country}", countryName)}
              title={tt.countryCard.resetTitle.replace("{country}", countryName)}
              style={{
                background: "none",
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: C.muted,
                cursor: "pointer",
                fontSize: 12,
                padding: "2px 6px",
                minWidth: 24,
                minHeight: 24,
                ...mono,
              }}
            >
              {"\u21BA"}
            </button>
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={tt.countryCard.editTitle.replace("{country}", countryName)}
              style={{
                background: C.accent + "18",
                border: `1px solid ${C.accent}44`,
                borderRadius: 6,
                color: C.accent,
                cursor: "pointer",
                fontSize: 12,
                padding: "2px 8px",
                minHeight: 24,
                ...mono,
              }}
            >
              {tt.countryCard.edit}
            </button>
          </div>
        </div>

        <SummaryRow
          label={tt.property.propertyPrice}
          value={fmtDual(params.propertyPrice, ccys.propertyPrice)}
        />
        <SummaryRow
          label={tt.costs.monthlyRent}
          value={fmtDual(
            params.monthlyRent,
            ccys.monthlyRent,
            T.retirement.scenarios.comparison.perMonth
          )}
        />
        <SummaryRow
          label={tt.financing.title}
          value={`${mortgageLabel(params.mortgage.type)} ${formatPlainValue(params.mortgage.annualRate)}% / ${params.mortgage.termYears} ${T.common.years}`}
        />
        <SummaryRow
          label={tt.financing.downPayment}
          value={`${formatPlainValue(params.mortgage.downPaymentPct)}%`}
        />
        <SummaryRow label={tt.costs.closingTitle} value={`${formatFixed(closingTotal, 1)}%`} />
        <SummaryRow
          label={tt.costs.ongoingTitle}
          value={
            ongoingAnnual == null
              ? "—"
              : `${fmtCcy(ongoingAnnual, base)}${T.retirement.scenarios.comparison.perYear}`
          }
        />
        <SummaryRow label={tt.analysis.capitalGainsOnSale} value={taxSummary} />
        <SummaryRow
          label={tt.property.inflationRate}
          value={`${params.inflationRate}${tt.shared.percentPerYear}`}
        />
        <SummaryRow
          label={tt.costs.rentGrowth}
          value={`${params.rentGrowthAnnualPct}${tt.shared.percentPerYear}`}
        />
      </div>
    );
  }

  return (
    <div
      style={{
        background: C.panel,
        border: `1px solid ${C.accent}44`,
        borderRadius: 8,
        padding: "10px 12px",
        marginBottom: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 8,
        }}
      >
        <span style={{ fontSize: 14, color: C.accent, ...mono, letterSpacing: "normal" }}>
          {COUNTRY_FLAGS[country]} {countryName.toUpperCase()}
        </span>
        <button
          type="button"
          onClick={onToggleExpand}
          aria-label={tt.countryCard.doneTitle.replace("{country}", countryName)}
          style={{
            background: C.accent + "22",
            border: `1px solid ${C.accent}`,
            borderRadius: 6,
            color: C.accent,
            cursor: "pointer",
            fontSize: 12,
            padding: "2px 10px",
            minHeight: 24,
            ...mono,
          }}
        >
          {tt.countryCard.done}
        </button>
      </div>

      <Section title={tt.property.title}>
        <MoneyInput
          label={tt.property.propertyPrice}
          info={INFO.rePropertyPrice}
          value={params.propertyPrice}
          onChange={(v) => upd("propertyPrice", v)}
          currency={ccys.propertyPrice || base}
          onCurrencyChange={(c) => upd("currencies.propertyPrice", c)}
          baseCurrency={base}
          convert={convert}
          min={0}
          exclusiveMin
          max={1e10}
        />
        <MoneyInput
          label={tt.costs.monthlyRent}
          info={INFO.reMonthlyRent}
          value={params.monthlyRent}
          onChange={(v) => upd("monthlyRent", v)}
          currency={ccys.monthlyRent || base}
          onCurrencyChange={(c) => upd("currencies.monthlyRent", c)}
          baseCurrency={base}
          convert={convert}
          periodSuffix={T.retirement.scenarios.comparison.perMonth}
          min={0}
          max={1e8}
        />
        <Select
          label={tt.property.appreciationMode}
          info={INFO.reAppreciationMode}
          value={params.appreciationMode}
          onChange={(v) => upd("appreciationMode", v)}
          options={[
            { value: "inflation", label: tt.property.inflationLinked },
            { value: "fixed", label: tt.property.fixedRate },
          ]}
        />
        {params.appreciationMode === "fixed" && (
          <NumInput
            label={tt.property.fixedAppreciationRate}
            info={INFO.reFixedAppreciation}
            value={params.fixedAppreciationRate}
            onChange={(v) => upd("fixedAppreciationRate", v)}
            suffix={tt.shared.percentPerYear}
            min={-50}
            max={50}
            step={0.1}
          />
        )}
        <NumInput
          label={tt.property.inflationRate}
          info={INFO.reInflationRate}
          value={params.inflationRate}
          onChange={(v) => upd("inflationRate", v)}
          suffix={tt.shared.percentPerYear}
          min={-50}
          max={50}
          step={0.1}
        />
        <NumInput
          label={tt.costs.rentGrowth}
          info={INFO.reRentGrowth}
          value={params.rentGrowthAnnualPct}
          onChange={(v) => upd("rentGrowthAnnualPct", v)}
          suffix={tt.shared.percentPerYear}
          min={-50}
          max={50}
          step={0.1}
        />
      </Section>

      <Section title={tt.financing.title}>
        <Select
          label={tt.financing.mortgageType}
          info={INFO.reMortgageType}
          value={params.mortgage.type}
          onChange={(v) => upd("mortgage.type", v)}
          options={[
            { value: "annuity", label: tt.financing.types.annuity },
            { value: "german_annuitat", label: tt.financing.types.german_annuitat },
            { value: "sac", label: tt.financing.types.sac },
            { value: "price", label: tt.financing.types.price },
          ]}
        />
        <NumInput
          label={tt.financing.mortgageRate}
          info={INFO.reMortgageRate}
          value={params.mortgage.annualRate}
          onChange={(v) => upd("mortgage.annualRate", v)}
          suffix={tt.shared.percentPerYear}
          min={0}
          max={50}
          step={0.1}
        />
        <NumInput
          label={tt.financing.term}
          info={INFO.reTerm}
          value={params.mortgage.termYears}
          onChange={(v) => upd("mortgage.termYears", v)}
          suffix={T.common.years}
          min={1}
          max={100}
          step={1}
        />
        <NumInput
          label={tt.financing.downPayment}
          info={INFO.reDownPayment}
          value={params.mortgage.downPaymentPct}
          onChange={(v) => upd("mortgage.downPaymentPct", v)}
          suffix="%"
          min={0}
          max={100}
          step={0.1}
        />
        {params.mortgage.type === "german_annuitat" && (
          <>
            <NumInput
              label={tt.financing.tilgung}
              info={INFO.reTilgung}
              value={params.mortgage.initialTilgungPct}
              onChange={(v) => upd("mortgage.initialTilgungPct", v)}
              suffix="%"
              min={0}
              max={100}
              step={0.1}
            />
            <MoneyInput
              label={tt.financing.sondertilgung}
              info={INFO.reSondertilgung}
              value={params.mortgage.sondertilgungAnnual}
              onChange={(v) => upd("mortgage.sondertilgungAnnual", v)}
              currency={ccys.sondertilgungAnnual || base}
              onCurrencyChange={(c) => upd("currencies.sondertilgungAnnual", c)}
              baseCurrency={base}
              convert={convert}
              periodSuffix={T.retirement.scenarios.comparison.perYear}
              min={0}
              max={1e9}
            />
          </>
        )}
      </Section>

      <Section title={tt.costs.closingTitle}>
        <NumInput
          label={tt.costs.transferTax}
          info={INFO.reTransferTax}
          value={params.closingCosts.transferTaxPct}
          onChange={(v) => upd("closingCosts.transferTaxPct", v)}
          suffix="%"
          min={0}
          max={30}
          step={0.1}
        />
        <NumInput
          label={tt.costs.notary}
          info={INFO.reNotary}
          value={params.closingCosts.notaryPct}
          onChange={(v) => upd("closingCosts.notaryPct", v)}
          suffix="%"
          min={0}
          max={10}
          step={0.1}
        />
        <NumInput
          label={tt.costs.broker}
          info={INFO.reBroker}
          value={params.closingCosts.brokerPct}
          onChange={(v) => upd("closingCosts.brokerPct", v)}
          suffix="%"
          min={0}
          max={20}
          step={0.1}
        />
        <div style={{ fontSize: 13, color: C.accent3, marginTop: -4, marginBottom: 8, ...mono }}>
          {tt.costs.totalClosing}: {formatFixed(closingTotal, 2)}%
        </div>
      </Section>

      <Section title={tt.costs.ongoingTitle}>
        <NumInput
          label={tt.costs.propertyTax}
          info={INFO.rePropertyTax}
          value={params.ongoing.propertyTaxAnnualPct}
          onChange={(v) => upd("ongoing.propertyTaxAnnualPct", v)}
          suffix={tt.shared.percentPerYear}
          min={0}
          max={10}
          step={0.1}
        />
        <MoneyInput
          label={tt.costs.insurance}
          info={INFO.reInsurance}
          value={params.ongoing.insuranceAnnual}
          onChange={(v) => upd("ongoing.insuranceAnnual", v)}
          currency={ccys.insuranceAnnual || base}
          onCurrencyChange={(c) => upd("currencies.insuranceAnnual", c)}
          baseCurrency={base}
          convert={convert}
          periodSuffix={T.retirement.scenarios.comparison.perYear}
          min={0}
          max={1e7}
        />
        <NumInput
          label={tt.costs.maintenance}
          info={INFO.reMaintenance}
          value={params.ongoing.maintenancePct}
          onChange={(v) => upd("ongoing.maintenancePct", v)}
          suffix={tt.shared.percentPerYear}
          min={0}
          max={20}
          step={0.1}
        />
        <MoneyInput
          label={tt.costs.hoa}
          info={INFO.reHoa}
          value={params.ongoing.hoaMonthly}
          onChange={(v) => upd("ongoing.hoaMonthly", v)}
          currency={ccys.hoaMonthly || base}
          onCurrencyChange={(c) => upd("currencies.hoaMonthly", c)}
          baseCurrency={base}
          convert={convert}
          periodSuffix={T.retirement.scenarios.comparison.perMonth}
          min={0}
          max={1e6}
        />
      </Section>

      <Section title={tt.analysis.saleTaxTitle}>
        <SummaryRow label={tt.analysis.taxYear} value={params.taxOnSale.taxYear ?? 2025} />
        {country === "de" && usage === "primary" && (
          <SummaryRow
            label={tt.analysis.capitalGainsOnSale}
            value={tt.analysis.germanOwnerUseExemption}
          />
        )}
        {country === "de" && usage === "investment" && (
          <>
            <NumInput
              label={tt.analysis.marginalSaleTaxRate}
              info={INFO.reCapGains}
              value={params.taxOnSale.capitalGainsPct ?? 0}
              onChange={(v) => upd("taxOnSale.capitalGainsPct", v)}
              suffix="%"
              min={0}
              max={60}
              step={0.1}
            />
            <MoneyInput
              label={tt.analysis.depreciationClaimedAnnual}
              info={tt.analysis.depreciationClaimedAnnualInfo}
              value={params.taxOnSale.depreciationClaimedAnnual}
              onChange={(v) => upd("taxOnSale.depreciationClaimedAnnual", v)}
              currency={ccys.propertyPrice || base}
              baseCurrency={base}
              convert={convert}
              periodSuffix={T.retirement.scenarios.comparison.perYear}
              min={0}
              max={1e9}
            />
          </>
        )}
        {country === "br" && (
          <>
            <SummaryRow
              label={tt.analysis.capitalGainsOnSale}
              value={tt.analysis.brazilRateSummary}
            />
            <Select
              label={tt.analysis.brazilExemption}
              info={tt.analysis.brazilExemptionInfo}
              value={brExemption}
              onChange={setBrExemption}
              options={[
                { value: "none", label: tt.analysis.brazilExemptionNone },
                { value: "unique_property", label: tt.analysis.brazilExemptionUniqueProperty },
                {
                  value: "residential_reinvestment",
                  label: tt.analysis.brazilExemptionResidentialReinvestment,
                },
              ]}
            />
            {brExemption === "residential_reinvestment" && (
              <NumInput
                label={tt.analysis.brazilReinvestmentPct}
                info={tt.analysis.brazilReinvestmentPctInfo}
                value={params.taxOnSale.brReinvestmentPct ?? 0}
                onChange={(v) => upd("taxOnSale.brReinvestmentPct", v)}
                suffix="%"
                min={0}
                max={100}
                step={0.1}
              />
            )}
          </>
        )}
        <NumInput
          label={tt.analysis.sellingCost}
          info={INFO.reSellingCost}
          value={params.taxOnSale.sellingCostPct}
          onChange={(v) => upd("taxOnSale.sellingCostPct", v)}
          suffix="%"
          min={0}
          max={30}
          step={0.1}
        />
        <div style={{ ...mono, color: C.muted, fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ marginBottom: 4 }}>
            {tt.analysis.saleTaxSource}:{" "}
            {country === "de" ? tt.analysis.germanSaleTaxSource : tt.analysis.brazilSaleTaxSource}
          </div>
          <div>{tt.analysis.saleTaxCaveat}</div>
        </div>
      </Section>
    </div>
  );
}
