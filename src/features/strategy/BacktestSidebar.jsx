import { useState } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import { OPT_INFO } from "../../constants";
import NumInput from "../../components/ui/NumInput";
import Select from "../../components/ui/Select";
import Section from "../../components/ui/Section";
import Label from "../../components/ui/Label";
import InfoTip from "../../components/ui/InfoTip";
import WeightEditor from "../../components/WeightEditor";
import DenominationToggle from "../../components/ui/DenominationToggle";
import useDenomination from "../../hooks/useDenomination";
import usePersistedState from "../../hooks/usePersistedState";
import LeverageAcknowledgement from "./LeverageAcknowledgement";
import MarginRateControl from "./MarginRateControl";
import MalformedConfigRepair from "../../components/ui/MalformedConfigRepair";
import { riskFreeRateField } from "./strategyNumbers";
import { useReportFieldValidity } from "../../components/ui/FormValidity";
import { makeDefaultBacktestWeights } from "./useBacktestConfig";
import { isValidBacktestWeightsShape } from "./strategyConfigShapes";

export default function BacktestSidebar({
  cfg,
  upd,
  dataSource = "yfinance",
  denomination,
  onDenominationChange,
}) {
  const [hookDenomination, setHookDenomination] = useDenomination();
  const activeDenomination = denomination ?? hookDenomination;
  const setActiveDenomination = onDenominationChange ?? setHookDenomination;
  const denominationSymbol = activeDenomination === "EUR" ? "\u20ac" : "$";
  const weightsShapeValid = isValidBacktestWeightsShape(cfg.weights);
  useReportFieldValidity(weightsShapeValid);
  const [showLeverageAcknowledgement, setShowLeverageAcknowledgement] = useState(false);
  const [rawTab, setTab] = usePersistedState("meridian:portfolio:sidebarTab:backtest", "portfolio");
  const tabs = [
    [T.backtest.sidebarTabs.portfolio, "portfolio"],
    [T.backtest.sidebarTabs.cashflow, "cashflow"],
    [T.backtest.sidebarTabs.settings, "settings"],
  ];
  const tab = tabs.some(([, key]) => key === rawTab) ? rawTab : "portfolio";

  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", borderBottom: `1px solid ${C.border}` }}>
        {tabs.map(([label, key]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            style={{
              flex: 1,
              padding: "9px 4px",
              outlineOffset: -2,
              background: tab === key ? C.bg : "none",
              border: "none",
              borderBottom: `2px solid ${tab === key ? C.accent : "transparent"}`,
              color: tab === key ? C.accent : C.textDim,
              cursor: "pointer",
              fontSize: 12,
              letterSpacing: "normal",
              ...sans,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ padding: 16, flex: 1, overflowY: "auto", overscrollBehavior: "contain" }}>
        {tab === "portfolio" && (
          <>
            <Section title={T.backtest.investment}>
              <NumInput
                label={T.backtest.initialAmount}
                info={OPT_INFO.initialAmount}
                value={cfg.initialAmount}
                onChange={(v) => upd("initialAmount", v)}
                suffix={denominationSymbol}
                min={0}
                max={1e12}
                step={0.01}
                exclusiveMin
              />
            </Section>
            <Section title={T.backtest.portfolioWeights} info={T.backtest.weightsInfo}>
              {weightsShapeValid ? (
                <WeightEditor
                  weights={cfg.weights}
                  onChange={(v) => upd("weights", v)}
                  allowLeverage={cfg.leverageEnabled}
                  allowZeroWeights
                  maxLeverage={cfg.maxLeverage / 100}
                  dataSource={dataSource}
                />
              ) : (
                <MalformedConfigRepair
                  message={T.backtest.weightsInvalidConfig}
                  actionLabel={T.backtest.weightsReset}
                  onReset={() => upd("weights", makeDefaultBacktestWeights())}
                />
              )}
            </Section>
          </>
        )}

        {tab === "cashflow" && (
          <>
            <Section title={T.backtest.contributions}>
              <Select
                label={T.backtest.cashflowMode}
                info={OPT_INFO.cashflowMode}
                value={cfg.cashflow.mode}
                onChange={(v) => upd("cashflow.mode", v)}
                options={[
                  { value: "none", label: T.backtest.cashflowNone },
                  { value: "contribute", label: T.backtest.monthlyContribution },
                ]}
              />
              {cfg.cashflow.mode === "contribute" && (
                <>
                  <NumInput
                    label={T.backtest.monthlyAmount}
                    info={OPT_INFO.cashflowAmount}
                    value={cfg.cashflow.monthlyAmount}
                    onChange={(v) => upd("cashflow.monthlyAmount", v)}
                    suffix={`${denominationSymbol}/${T.common.monthAbbrev}`}
                    min={0}
                    max={1e9}
                    step={0.01}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                    <input
                      type="checkbox"
                      checked={cfg.cashflow.inflationAdjust}
                      onChange={(e) => upd("cashflow.inflationAdjust", e.target.checked)}
                      style={{ accentColor: C.accent, width: 24, height: 24 }}
                    />
                    <Label info={OPT_INFO.cashflowInflate}>{T.backtest.inflationAdjust}</Label>
                  </div>
                </>
              )}
            </Section>
          </>
        )}

        {tab === "settings" && (
          <>
            <Section title={T.backtest.dateRange}>
              <NumInput
                label={T.backtest.startYear}
                info={OPT_INFO.startYear}
                value={cfg.startYear ?? ""}
                onChange={(v) => upd("startYear", v)}
                placeholder={T.common.auto}
                min={1900}
                max={2200}
                step={1}
                allowEmpty
                rawDraft
              />
              <NumInput
                label={T.backtest.endYear}
                info={OPT_INFO.endYear}
                value={cfg.endYear ?? ""}
                onChange={(v) => upd("endYear", v)}
                placeholder={T.common.auto}
                min={1900}
                max={2200}
                step={1}
                allowEmpty
                rawDraft
              />
            </Section>
            <Section title={T.backtest.rebalancing}>
              <Select
                label={T.backtest.rebalance}
                info={OPT_INFO.rebalance}
                value={cfg.rebalance}
                onChange={(v) => upd("rebalance", v)}
                options={[
                  { value: "annual", label: T.backtest.rebalanceAnnual },
                  {
                    value: "quarterly",
                    label: T.backtest.rebalanceQuarterly || "Quarterly",
                  },
                  {
                    value: "threshold",
                    label: T.backtest.rebalanceThreshold || "Threshold (band)",
                  },
                  { value: "none", label: T.backtest.rebalanceNone },
                ]}
              />
              {cfg.rebalance === "threshold" && (
                <NumInput
                  label={T.optimize?.rebalanceThreshold || "Threshold"}
                  info={OPT_INFO.rebalanceThreshold}
                  value={cfg.rebalanceThreshold}
                  onChange={(v) => upd("rebalanceThreshold", v)}
                  suffix="%"
                  min={1}
                  max={50}
                  step={0.1}
                />
              )}
            </Section>
            <Section title={T.common.denomination}>
              <DenominationToggle
                value={activeDenomination}
                onChange={setActiveDenomination}
                info={T.common.ucitsTooltip}
              />
            </Section>
            <Section title={T.optimize.transactionCosts}>
              <NumInput
                label={T.optimize.rebalanceSpread}
                info={OPT_INFO.rebalanceSpread}
                value={cfg.rebalanceSpreadPct}
                onChange={(v) => upd("rebalanceSpreadPct", v)}
                suffix="%"
                min={0}
                max={1}
                step={0.01}
              />
              <NumInput
                label={T.optimize.transactionCostFixed}
                info={OPT_INFO.transactionCostFixed}
                value={cfg.transactionCostFixed}
                onChange={(v) => upd("transactionCostFixed", v)}
                suffix={`${denominationSymbol}/${T.optimize.order}`}
                min={0}
                max={100}
                step={0.01}
              />
            </Section>
            <Section title={T.backtest.riskFreeRate}>
              <NumInput
                label={T.backtest.riskFreeRateLabel}
                info={OPT_INFO.riskFreeRate}
                value={cfg[riskFreeRateField(activeDenomination)]}
                onChange={(v) => upd(riskFreeRateField(activeDenomination), v)}
                suffix={`% ${activeDenomination}`}
                min={-5}
                max={50}
                step={0.1}
              />
            </Section>
            <Section title={T.backtest.monteCarloBacktest} info={OPT_INFO.monteCarlo}>
              <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    ...mono,
                    fontSize: 14,
                    color: C.text,
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={cfg.monteCarlo}
                    onChange={(e) => upd("monteCarlo", e.target.checked)}
                    style={{ accentColor: C.accent, width: 24, height: 24 }}
                  />
                  {T.backtest.enableMonteCarlo}
                </label>
                <InfoTip label={T.backtest.enableMonteCarlo} text={OPT_INFO.enableMonteCarlo} />
              </div>
              {cfg.monteCarlo && (
                <>
                  <NumInput
                    label={T.backtest.nSimulations}
                    info={OPT_INFO.nMcSimulations}
                    value={cfg.nMcSimulations}
                    onChange={(v) => upd("nMcSimulations", v)}
                    min={1}
                    max={20000}
                    step={1}
                  />
                  <NumInput
                    label={T.backtest.simulationYears}
                    info={OPT_INFO.mcSimulationYears}
                    value={cfg.mcSimulationYears}
                    onChange={(v) => upd("mcSimulationYears", v)}
                    suffix={T.common.years}
                    min={1}
                    max={100}
                    step={1}
                  />
                  <NumInput
                    label={T.backtest.blockMin}
                    info={OPT_INFO.blockMin}
                    value={cfg.mcBlockMin}
                    onChange={(v) => upd("mcBlockMin", v)}
                    suffix={T.common.months}
                    min={1}
                    max={120}
                    step={1}
                  />
                  <NumInput
                    label={T.backtest.blockMax}
                    info={OPT_INFO.blockMax}
                    value={cfg.mcBlockMax}
                    onChange={(v) => upd("mcBlockMax", v)}
                    suffix={T.common.months}
                    min={1}
                    max={120}
                    step={1}
                  />
                  <NumInput
                    label={T.backtest.mcSeed}
                    info={T.backtest.mcSeedInfo}
                    value={cfg.mcSeed ?? 42}
                    onChange={(v) => upd("mcSeed", v)}
                    min={0}
                    max={4294967295}
                    step={1}
                  />
                </>
              )}
            </Section>
            <Section
              title={T.backtest.rollingWindows || "Rolling-Window Analysis"}
              info={
                T.backtest.rollingWindowsInfo ||
                "Surface regime shifts the lifetime stats hide. Each enabled window plots trailing Sharpe / real CAGR / max drawdown over time. Lifetime stats are unchanged."
              }
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[
                  { months: 36, label: T.backtest.window3yr || "3-year (36 mo)" },
                  { months: 60, label: T.backtest.window5yr || "5-year (60 mo)" },
                  { months: 120, label: T.backtest.window10yr || "10-year (120 mo)" },
                ].map(({ months, label }) => {
                  const active =
                    Array.isArray(cfg.rollingWindows) && cfg.rollingWindows.includes(months);
                  return (
                    <div key={months} style={{ display: "flex", alignItems: "center" }}>
                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          ...mono,
                          fontSize: 14,
                          color: C.text,
                          cursor: "pointer",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={active}
                          onChange={() => {
                            const cur = Array.isArray(cfg.rollingWindows) ? cfg.rollingWindows : [];
                            const next = active
                              ? cur.filter((m) => m !== months)
                              : [...cur, months].sort((a, b) => a - b);
                            upd("rollingWindows", next);
                          }}
                          style={{ accentColor: C.accent, width: 24, height: 24 }}
                        />
                        {label}
                      </label>
                      <InfoTip
                        label={label}
                        text={T.backtest.windowInfo.replaceAll("{months}", months)}
                      />
                    </div>
                  );
                })}
              </div>
            </Section>
            <Section title={T.backtest.comparisons}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[
                  ["compareSpy", T.backtest.compareSpy, OPT_INFO.compareSpy],
                  ["compareEqual", T.backtest.compareEqual, OPT_INFO.compareEqual],
                ].map(([key, label, info]) => (
                  <div key={key} style={{ display: "flex", alignItems: "center" }}>
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        ...mono,
                        fontSize: 14,
                        color: C.text,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={cfg[key]}
                        onChange={(e) => upd(key, e.target.checked)}
                        style={{ accentColor: C.accent, width: 24, height: 24 }}
                      />
                      {label}
                    </label>
                    <InfoTip label={label} text={info} />
                  </div>
                ))}
              </div>
            </Section>
            <Section title={T.optimize?.leverage || "Leverage"} info={OPT_INFO.leverage}>
              <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    ...mono,
                    fontSize: 14,
                    color: C.text,
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={cfg.leverageEnabled}
                    onChange={(e) => {
                      if (e.target.checked && !cfg.leverageEnabled) {
                        setShowLeverageAcknowledgement(true);
                      } else {
                        upd("leverageEnabled", false);
                      }
                    }}
                    style={{ accentColor: C.accent, width: 24, height: 24 }}
                  />
                  {T.optimize?.enableLeverage || "Enable Leverage"}
                </label>
                <InfoTip
                  label={T.optimize?.enableLeverage || "Enable Leverage"}
                  text={OPT_INFO.enableLeverage}
                />
              </div>
              {showLeverageAcknowledgement && (
                <LeverageAcknowledgement
                  onConfirm={() => {
                    upd("leverageEnabled", true);
                    setShowLeverageAcknowledgement(false);
                  }}
                  onCancel={() => setShowLeverageAcknowledgement(false)}
                />
              )}
              {cfg.leverageEnabled && (
                <>
                  <NumInput
                    label={T.optimize?.maxLeverage || "Max Leverage"}
                    info={OPT_INFO.maxLeverage}
                    value={cfg.maxLeverage}
                    onChange={(v) => upd("maxLeverage", v)}
                    suffix="%"
                    min={100}
                    max={200}
                    step={0.1}
                  />
                  <NumInput
                    label={T.optimize?.borrowRate || "Borrow Rate"}
                    info={OPT_INFO.borrowRate}
                    value={cfg.borrowRate}
                    onChange={(v) => upd("borrowRate", v)}
                    suffix={`% ${T.common.perAnnum}`}
                    step={0.01}
                    min={0}
                    max={20}
                    exclusiveMin
                  />
                  <MarginRateControl
                    denomination={activeDenomination}
                    currentRate={cfg.borrowRate}
                    onRate={(rate) => upd("borrowRate", rate)}
                  />
                  <NumInput
                    label={T.optimize?.maintenanceMargin || "Maintenance Margin"}
                    info={OPT_INFO.maintenanceMargin}
                    value={cfg.maintenanceMargin}
                    onChange={(v) => upd("maintenanceMargin", v)}
                    suffix="%"
                    min={10}
                    max={40}
                    step={0.1}
                  />
                  <Select
                    label={T.optimize?.marginCallAction || "Margin Call Action"}
                    info={OPT_INFO.marginCallAction}
                    value={cfg.marginCallAction}
                    onChange={(v) => upd("marginCallAction", v)}
                    options={[
                      {
                        value: "deleverage",
                        label: T.optimize?.marginCallDeleverage || "Full deleverage",
                      },
                      {
                        value: "partial",
                        label: T.optimize?.marginCallPartial || "Partial (to 2\u00D7)",
                      },
                    ]}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                    <input
                      type="checkbox"
                      checked={cfg.intraMonthProxy}
                      onChange={(e) => upd("intraMonthProxy", e.target.checked)}
                      style={{ accentColor: C.accent, width: 24, height: 24 }}
                    />
                    <Label info={OPT_INFO.intraMonthProxy}>
                      {T.optimize?.intraMonthProxy || "Intra-Month Proxy"}
                    </Label>
                  </div>
                  {cfg.intraMonthProxy && (
                    <NumInput
                      label={T.optimize?.intraMonthMultiplier || "Proxy Multiplier"}
                      info={OPT_INFO.intraMonthMultiplier}
                      value={cfg.intraMonthMultiplier}
                      onChange={(v) => upd("intraMonthMultiplier", v)}
                      suffix="×"
                      min={1}
                      max={3}
                      step={0.1}
                    />
                  )}
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                    <input
                      type="checkbox"
                      checked={cfg.rateStress}
                      onChange={(e) => upd("rateStress", e.target.checked)}
                      style={{ accentColor: C.accent, width: 24, height: 24 }}
                    />
                    <Label info={OPT_INFO.rateStress}>
                      {T.optimize?.rateStress || "Rate Stress Scenarios"}
                    </Label>
                  </div>
                </>
              )}
            </Section>
          </>
        )}
      </div>
    </>
  );
}
