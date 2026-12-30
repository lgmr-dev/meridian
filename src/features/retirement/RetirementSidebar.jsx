import { useMemo, useState } from "react";
import { formatFixed } from "../../utils/localeNumber";
import { C, mono, sans, fmtCcy } from "../../theme";
import { T } from "../../i18n";
import { INFO } from "../../constants";
import NumInput from "../../components/ui/NumInput";
import MoneyInput from "../../components/ui/MoneyInput";
import Section from "../../components/ui/Section";
import InfoTip from "../../components/ui/InfoTip";
import DenominationToggle from "../../components/ui/DenominationToggle";
import MalformedConfigRepair from "../../components/ui/MalformedConfigRepair";
import WeightEditor from "../../components/WeightEditor";
import useDenomination from "../../hooks/useDenomination";
import CountryParamCard from "./CountryParamCard";
import PhaseEditor from "./PhaseEditor";
import { resolveFireCashFlowAssumptions } from "./fireAssumptions";
import { INCOME_YIELD_MODES, resolveIncomeYieldRate } from "./incomeYield";

export default function RetirementSidebar({
  cfg,
  upd,
  mode,
  setMode,
  totalCagr,
  reCfg,
  reUpd,
  reResetCountry,
  convert,
  fxLoading,
  fxError,
  denomination,
  onDenominationChange,
  dataSource,
  configValidation,
  onResetConfig,
}) {
  const [hookDenomination, setHookDenomination] = useDenomination();
  const activeDenomination = denomination ?? hookDenomination;
  const setActiveDenomination = onDenominationChange ?? setHookDenomination;
  const denominationSymbol = activeDenomination === "EUR" ? "\u20ac" : "$";
  const [tab, setTab] = useState("portfolio");
  const [expandedCountry, setExpandedCountry] = useState(null);
  const [milestoneInput, setMilestoneInput] = useState("");
  const isSimMode = mode === "simulation" || mode === "compare";
  const futureSchemaIncompatible = configValidation?.errors?.some(
    (error) => error.code === "future_schema"
  );
  const firstConfigError = configValidation?.errors?.[0] ?? null;
  const configRepairMessage = futureSchemaIncompatible
    ? T.retirement.futureSchemaIncompatible
    : firstConfigError
      ? T.retirement.invalidConfigAtPath
          .replace("{path}", firstConfigError.path || "config")
          .replace("{code}", firstConfigError.code || "invalid_value")
      : null;

  const { portfolio, goals, tax, fire, advanced } = T.retirement.sidebarTabs;
  const simulationTabs = useMemo(
    () => [
      [portfolio, "portfolio"],
      [goals, "goals"],
      [tax, "tax"],
      [fire, "fire"],
      [advanced, "advanced"],
    ],
    [advanced, fire, goals, portfolio, tax]
  );

  const activeTabs = useMemo(
    () => (isSimMode ? simulationTabs : null),
    [isSimMode, simulationTabs]
  );

  const activeTabKeys = useMemo(
    () => (activeTabs ? activeTabs.map(([, k]) => k) : []),
    [activeTabs]
  );
  const currentTab = activeTabKeys.includes(tab) ? tab : activeTabKeys[0] || "portfolio";

  const setTaxPreset = (preset) => {
    const tax = { ...(cfg.tax || {}) };
    delete tax.income;
    if (preset === "german")
      upd("tax", { ...tax, mode: "german", capitalGains: 26.375, dividend: 26.375 });
    if (preset === "us") upd("tax", { ...tax, mode: "us", capitalGains: 15, dividend: 15 });
    if (preset === "none") upd("tax", { ...tax, mode: "none", capitalGains: 0, dividend: 0 });
  };

  const taxPresetIsActive = (key) => {
    const preset = {
      german: [26.375, 26.375],
      us: [15, 15],
      none: [0, 0],
    }[key];
    return (
      cfg.tax?.mode === key &&
      cfg.tax?.capitalGains === preset[0] &&
      cfg.tax?.dividend === preset[1]
    );
  };

  const setCustomTaxRate = (field, value) => {
    upd("tax", { ...cfg.tax, mode: "custom", [field]: value });
  };

  const yieldForMode = (key) => resolveIncomeYieldRate(cfg, key);

  const PROXY_CAGR = { fii: 0.03, reit: 0.04 };

  const cagrForMode = (key) => {
    if (key === "portfolio") return totalCagr;
    return PROXY_CAGR[key] ?? null;
  };

  const yieldTooltip = (key) => {
    const y = yieldForMode(key);
    const pa = formatFixed(y * 100, 1);
    const pm = formatFixed((y / 12) * 100, 2);
    const cagr = cagrForMode(key);
    const currency = key === "fii" ? " (BRL)" : "";
    const cagrLine =
      cagr != null
        ? T.retirement.realEstate.shared.priceCagr
            .replace("{cagr}", formatFixed(cagr * 100, 1))
            .replace("{currency}", currency)
        : key === "custom"
          ? ""
          : T.retirement.realEstate.shared.cagrUnavailable;
    const yieldLine = T.retirement.realEstate.shared.yieldAnnualMonthly
      .replace("{annual}", pa)
      .replace("{monthly}", pm);
    return `${yieldLine}${cagrLine ? "\n" + cagrLine : ""}`;
  };

  const fiMultiple = cfg.fire?.fiMultiple ?? 30;
  const primaryYieldMode = cfg.fire?.yieldMode ?? "portfolio";
  const comparisonYieldModes = Array.isArray(cfg.fire?.comparisonYieldModes)
    ? cfg.fire.comparisonYieldModes.filter(
        (yieldMode) => INCOME_YIELD_MODES.includes(yieldMode) && yieldMode !== primaryYieldMode
      )
    : [];
  const setPrimaryYieldMode = (yieldMode) =>
    upd("fire", {
      ...cfg.fire,
      yieldMode,
      comparisonYieldModes: comparisonYieldModes.filter((modeKey) => modeKey !== yieldMode),
    });
  const toggleComparisonYieldMode = (yieldMode) => {
    const next = comparisonYieldModes.includes(yieldMode)
      ? comparisonYieldModes.filter((modeKey) => modeKey !== yieldMode)
      : [...comparisonYieldModes, yieldMode];
    upd("fire.comparisonYieldModes", next);
  };
  const { monthlyExpenses, monthlySavings } = resolveFireCashFlowAssumptions(cfg);
  const fiNumber = Math.round(monthlyExpenses * 12 * fiMultiple);
  const customMilestones = useMemo(
    () => cfg.customMilestones || [1000000, 2000000, 5000000],
    [cfg.customMilestones]
  );

  const addMilestone = () => {
    const normalized = milestoneInput.trim();
    if (!/^\d+$/.test(normalized)) return;
    const v = Number(normalized);
    if (!Number.isSafeInteger(v) || v <= 0 || customMilestones.includes(v)) return;
    upd(
      "customMilestones",
      [...customMilestones, v].sort((a, b) => a - b)
    );
    setMilestoneInput("");
  };

  const removeMilestone = (val) => {
    upd(
      "customMilestones",
      customMilestones.filter((m) => m !== val)
    );
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        height: "100%",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", borderBottom: `1px solid ${C.border}` }}>
        {[
          [T.retirement.modes.simulation, "simulation"],
          [T.retirement.modes.realEstate, "realestate"],
        ].map(([label, key]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
            style={{
              flex: 1,
              padding: "10px 4px",
              background: mode === key ? C.text + "0a" : "transparent",
              border: "none",
              borderBottom: `2px solid ${mode === key ? C.accent : "transparent"}`,
              color: mode === key ? C.text : C.textDim,
              cursor: "pointer",
              fontSize: 13,
              fontWeight: 510,
              letterSpacing: "normal",
              outlineOffset: -2,
              ...sans,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {configRepairMessage && onResetConfig && (
        <div style={{ margin: "10px 16px 0" }}>
          <MalformedConfigRepair
            message={configRepairMessage}
            actionLabel={T.retirement.resetInvalidConfig}
            onReset={onResetConfig}
          />
        </div>
      )}

      {activeTabs && (
        <div style={{ display: "flex", flexWrap: "wrap", borderBottom: `1px solid ${C.border}` }}>
          {activeTabs.map(([label, key]) => (
            <button
              key={key}
              type="button"
              aria-pressed={currentTab === key}
              onClick={() => setTab(key)}
              style={{
                flex: 1,
                padding: "9px 4px",
                outlineOffset: -2,
                background: currentTab === key ? C.text + "05" : "transparent",
                border: "none",
                borderBottom: `2px solid ${currentTab === key ? C.accent : "transparent"}`,
                color: currentTab === key ? C.text : C.textDim,
                cursor: "pointer",
                fontSize: 13,
                letterSpacing: "normal",
                ...sans,
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div style={{ padding: 16, flex: 1, overflowY: "auto", overscrollBehavior: "contain" }}>
        {isSimMode && currentTab === "portfolio" && (
          <>
            <Section title={T.retirement.portfolio.title}>
              <NumInput
                label={T.retirement.portfolio.initialWealth}
                info={INFO.initialWealth}
                value={cfg.initialWealth}
                onChange={(v) => upd("initialWealth", v)}
                suffix={activeDenomination}
                min={0}
                max={1e12}
                step={1}
              />
            </Section>
            <Section title={T.retirement.startPortfolio.title}>
              <WeightEditor
                title={T.retirement.startPortfolio.weightsTitle}
                contextLabel={T.retirement.startPortfolio.title}
                info={INFO.startWeights}
                weights={cfg.glide.startWeights}
                onChange={(v) => upd("glide.startWeights", v)}
                dataSource={dataSource}
              />
            </Section>
            <Section title={T.retirement.endPortfolio.title}>
              <WeightEditor
                title={T.retirement.endPortfolio.weightsTitle}
                contextLabel={T.retirement.endPortfolio.title}
                info={INFO.endWeights}
                weights={cfg.glide.endWeights}
                onChange={(v) => upd("glide.endWeights", v)}
                dataSource={dataSource}
              />
              <NumInput
                label={T.retirement.endPortfolio.glideDuration}
                info={INFO.glideYears}
                value={cfg.glide.glideYears}
                onChange={(v) => upd("glide.glideYears", v)}
                suffix={T.retirement.endPortfolio.glideSuffix}
                min={0}
                max={200}
                step={1}
              />
            </Section>
          </>
        )}

        {isSimMode && currentTab === "goals" && (
          <>
            <Section title={T.retirement.simulationWindow.title}>
              <NumInput
                label={T.retirement.simulationWindow.totalSimulation}
                info={INFO.simulationYears}
                value={cfg.simulationYears}
                onChange={(v) => upd("simulationYears", v)}
                suffix={T.common.years}
                min={1}
                max={200}
                step={1}
              />
              <NumInput
                label={T.retirement.simulationWindow.displayWindow}
                info={INFO.displayYears}
                value={cfg.displayYears}
                onChange={(v) => upd("displayYears", v)}
                suffix={T.common.years}
                min={1}
                max={200}
                step={1}
              />
            </Section>
            <PhaseEditor
              cfg={cfg}
              upd={upd}
              denomination={activeDenomination}
              dataSource={dataSource}
            />
          </>
        )}

        {isSimMode && currentTab === "tax" && (
          <>
            <Section title={T.retirement.tax.presetsTitle}>
              <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                {[
                  [T.retirement.tax.de, "german"],
                  [T.retirement.tax.us, "us"],
                  [T.retirement.tax.noTax, "none"],
                ].map(([label, key]) => {
                  const selected = taxPresetIsActive(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setTaxPreset(key)}
                      style={{
                        flex: 1,
                        padding: "6px 4px",
                        borderRadius: 6,
                        background: selected ? C.accent + "22" : "none",
                        border: `1px solid ${selected ? C.accent : C.border}`,
                        color: selected ? C.accent : C.textDim,
                        cursor: "pointer",
                        fontSize: 14,
                        ...sans,
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </Section>
            <Section title={T.retirement.tax.ratesTitle}>
              <NumInput
                label={T.retirement.tax.capitalGainsRate}
                info={INFO.capitalGains}
                value={cfg.tax.capitalGains}
                onChange={(v) => setCustomTaxRate("capitalGains", v)}
                suffix="%"
                min={0}
                max={100}
                step={0.001}
              />
              <NumInput
                label={T.retirement.tax.dividendTaxRate}
                info={INFO.dividendTax}
                value={cfg.tax.dividend}
                onChange={(v) => setCustomTaxRate("dividend", v)}
                suffix="%"
                min={0}
                max={100}
                step={0.001}
              />
            </Section>
            <Section title={T.retirement.tax.assumptionsTitle}>
              <NumInput
                label={T.retirement.tax.estDivYield}
                info={INFO.divYield}
                value={cfg.tax.divYield}
                onChange={(v) => upd("tax.divYield", v)}
                suffix={T.retirement.tax.divYieldSuffix}
                min={0}
                max={100}
                step={0.1}
              />
              <NumInput
                label={T.retirement.tax.withdrawalGainFraction}
                info={INFO.gainFraction}
                value={cfg.tax.gainFraction}
                onChange={(v) => upd("tax.gainFraction", v)}
                suffix="%"
                min={0}
                max={100}
                step={0.1}
              />
            </Section>
          </>
        )}

        {isSimMode && currentTab === "fire" && (
          <>
            <Section title={T.retirement.fire.metricsTitle}>
              <NumInput
                label={T.retirement.fire.monthlyExpenses}
                info={INFO.fireMonthlyExpenses || INFO.fireFIMultiple}
                value={monthlyExpenses}
                onChange={(v) => upd("fire.monthlyExpenses", v)}
                suffix={`${activeDenomination}${T.retirement.scenarios.comparison.perMonth}`}
                min={0}
                max={1e9}
                step={1}
              />
              <NumInput
                label={T.retirement.fire.monthlySavings}
                info={INFO.fireMonthlySavings || INFO.monthlyContribution}
                value={monthlySavings}
                onChange={(v) => upd("fire.monthlySavings", v)}
                suffix={`${activeDenomination}${T.retirement.scenarios.comparison.perMonth}`}
                min={0}
                max={1e9}
                step={1}
              />
              <NumInput
                label={T.retirement.fire.targetExpenseCoverage}
                info={INFO.fireTargetExpenseCoverage}
                value={cfg.fire?.targetExpenseCoverage ?? 1.5}
                onChange={(value) => upd("fire.targetExpenseCoverage", value)}
                suffix="×"
                min={0.1}
                max={100}
                step={0.1}
              />
              <div style={{ marginBottom: 8 }}>
                <div
                  style={{
                    fontSize: 12,
                    color: C.textDim,
                    marginBottom: 8,
                    ...mono,
                  }}
                >
                  {T.retirement.fire.fiMultiple}
                  <InfoTip text={INFO.fireFIMultiple} />
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {[25, 30].map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={fiMultiple === m}
                      onClick={() => upd("fire.fiMultiple", m)}
                      style={{
                        flex: 1,
                        padding: "6px 4px",
                        borderRadius: 6,
                        background: fiMultiple === m ? C.accent + "22" : "none",
                        border: `1px solid ${fiMultiple === m ? C.accent : C.border}`,
                        color: fiMultiple === m ? C.accent : C.textDim,
                        cursor: "pointer",
                        fontSize: 14,
                        ...sans,
                      }}
                    >
                      {m}&times;
                    </button>
                  ))}
                </div>
              </div>
            </Section>

            <Section title={T.retirement.fire.incomeTitle}>
              <div style={{ marginBottom: 8 }}>
                <div
                  style={{
                    fontSize: 12,
                    color: C.textDim,
                    marginBottom: 8,
                    ...mono,
                  }}
                >
                  {T.retirement.fire.primaryYieldMode}
                  <InfoTip text={INFO.fireYieldModeLabel} />
                </div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {[
                    [T.retirement.fire.yieldPresets.portfolio, "portfolio"],
                    [T.retirement.fire.yieldPresets.fii, "fii"],
                    [T.retirement.fire.yieldPresets.reit, "reit"],
                    [T.retirement.fire.yieldPresets.custom, "custom"],
                  ].map(([label, key]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={primaryYieldMode === key}
                      title={yieldTooltip(key)}
                      onClick={() => setPrimaryYieldMode(key)}
                      style={{
                        flex: 1,
                        padding: "5px 4px",
                        borderRadius: 6,
                        background: primaryYieldMode === key ? C.accent + "22" : "none",
                        border: `1px solid ${primaryYieldMode === key ? C.accent : C.border}`,
                        color: primaryYieldMode === key ? C.accent : C.textDim,
                        cursor: "pointer",
                        fontSize: 12,
                        ...sans,
                      }}
                    >
                      <span style={{ display: "block" }}>{label}</span>
                      <span style={{ display: "block", fontSize: 10, marginTop: 2, ...mono }}>
                        {formatFixed(yieldForMode(key) * 100, 1)}%
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ marginBottom: 10 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    color: C.textDim,
                    fontSize: 12,
                    marginBottom: 6,
                    ...mono,
                  }}
                >
                  {T.retirement.fire.comparisonYieldModes}
                  <InfoTip text={INFO.fireComparisonYieldModes} />
                </div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {INCOME_YIELD_MODES.filter((yieldMode) => yieldMode !== primaryYieldMode).map(
                    (yieldMode) => {
                      const selected = comparisonYieldModes.includes(yieldMode);
                      return (
                        <button
                          key={yieldMode}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleComparisonYieldMode(yieldMode)}
                          style={{
                            padding: "4px 7px",
                            borderRadius: 9999,
                            background: selected ? C.iris + "22" : "none",
                            border: `1px solid ${selected ? C.iris : C.border}`,
                            color: selected ? C.iris : C.textDim,
                            cursor: "pointer",
                            fontSize: 11,
                            ...sans,
                          }}
                        >
                          {T.retirement.fire.yieldPresets[yieldMode]} ·{" "}
                          {formatFixed(yieldForMode(yieldMode) * 100, 1)}%
                        </button>
                      );
                    }
                  )}
                </div>
              </div>
              {(primaryYieldMode === "custom" || comparisonYieldModes.includes("custom")) && (
                <NumInput
                  label={T.retirement.fire.customYield}
                  info={INFO.fireCustomYield}
                  value={cfg.fire?.customYield ?? 5}
                  onChange={(v) => upd("fire.customYield", v)}
                  suffix={T.retirement.realEstate.shared.percentPerYear}
                  min={0}
                  max={100}
                  step={0.1}
                />
              )}
              <NumInput
                label={T.retirement.fire.equityAllocation}
                info={INFO.fireAllocation}
                value={cfg.fire?.incomeAllocation ?? 100}
                onChange={(v) => upd("fire.incomeAllocation", v)}
                suffix="%"
                min={0}
                max={100}
                step={0.1}
              />
            </Section>
          </>
        )}

        {isSimMode && currentTab === "advanced" && (
          <>
            <Section title={T.retirement.advanced.simulationTitle}>
              <NumInput
                label={T.retirement.advanced.nSimulations}
                info={INFO.nSims}
                value={cfg.nSims}
                onChange={(v) => upd("nSims", v)}
                min={1}
                max={20000}
                step={1}
              />
              <NumInput
                label={T.retirement.advanced.seed}
                info={INFO.seed}
                value={cfg.seed ?? null}
                onChange={(v) => upd("seed", v)}
                min={0}
                max={2 ** 32 - 1}
                step={1}
                allowEmpty
                emptyValue={null}
              />
            </Section>
            <Section title={T.retirement.advanced.blockBootstrapTitle}>
              <NumInput
                label={T.retirement.advanced.blockMin}
                info={INFO.blockMin}
                value={cfg.blockMin}
                onChange={(v) => upd("blockMin", v)}
                suffix={T.common.months}
                min={1}
                max={120}
                step={1}
              />
              <NumInput
                label={T.retirement.advanced.blockMax}
                info={INFO.blockMax}
                value={cfg.blockMax}
                onChange={(v) => upd("blockMax", v)}
                suffix={T.common.months}
                min={1}
                max={120}
                step={1}
              />
            </Section>
            <Section title={T.common.denomination}>
              <DenominationToggle
                value={activeDenomination}
                onChange={setActiveDenomination}
                info={T.common.ucitsTooltip}
              />
            </Section>
            <Section title={T.retirement.advanced.tradingCostsTitle}>
              <NumInput
                label={T.retirement.advanced.annualRebalanceFee}
                info={INFO.orderCost}
                value={cfg.orderCost}
                onChange={(v) => upd("orderCost", v)}
                suffix={`${denominationSymbol} ${T.retirement.advanced.flatYr}`}
                min={0}
                max={1e6}
                step={0.01}
              />
              <NumInput
                label={T.retirement.advanced.spreadSlippage}
                info={INFO.orderCostPct}
                value={cfg.orderCostPct}
                onChange={(v) => upd("orderCostPct", v)}
                suffix={T.retirement.advanced.aumYr}
                min={0}
                max={10}
                step={0.001}
              />
            </Section>

            <Section title={T.retirement.advanced.milestonesTitle} info={INFO.milestonesCustom}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <span
                  style={{
                    fontSize: 12,
                    padding: "3px 8px",
                    borderRadius: 9999,
                    background: C.accent3 + "18",
                    border: `1px solid ${C.accent3}44`,
                    color: C.accent3,
                    ...mono,
                  }}
                >
                  {T.retirement.advanced.currentPortfolio}:{" "}
                  {fmtCcy(cfg.initialWealth, activeDenomination)}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    padding: "3px 8px",
                    borderRadius: 9999,
                    background: C.iris + "18",
                    border: `1px solid ${C.iris}44`,
                    color: C.iris,
                    ...mono,
                  }}
                >
                  {T.retirement.advanced.fiNumber}: {fmtCcy(fiNumber, activeDenomination)}
                </span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                {customMilestones.map((m) => (
                  <span
                    key={m}
                    style={{
                      fontSize: 12,
                      padding: "3px 8px",
                      borderRadius: 9999,
                      background: C.border + "44",
                      border: `1px solid ${C.border}`,
                      color: C.text,
                      display: "flex",
                      alignItems: "center",
                      gap: 4,
                      ...mono,
                    }}
                  >
                    {T.retirement.advanced.customMilestone}: {fmtCcy(m, activeDenomination)}
                    <button
                      type="button"
                      onClick={() => removeMilestone(m)}
                      aria-label={T.retirement.advanced.milestoneRemoveLabel.replace(
                        "{amount}",
                        fmtCcy(m, activeDenomination)
                      )}
                      style={{
                        background: "none",
                        border: "none",
                        color: C.textDim,
                        cursor: "pointer",
                        fontSize: 13,
                        padding: 0,
                        lineHeight: 1,
                        minWidth: 24,
                        minHeight: 24,
                      }}
                    >
                      {"\u00d7"}
                    </button>
                  </span>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="text"
                  value={milestoneInput}
                  onChange={(e) => setMilestoneInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addMilestone();
                  }}
                  placeholder={T.retirement.advanced.milestonesPlaceholder}
                  aria-label={T.retirement.advanced.milestoneInputLabel}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "5px 8px",
                    background: C.inputBg,
                    border: `1px solid ${C.border}`,
                    borderRadius: 6,
                    color: C.text,
                    fontSize: 13,
                    ...mono,
                    outline: "none",
                  }}
                />
                <button
                  type="button"
                  onClick={addMilestone}
                  aria-label={T.retirement.advanced.milestoneAddLabel}
                  style={{
                    padding: "5px 10px",
                    background: C.accent + "22",
                    border: `1px solid ${C.accent}44`,
                    borderRadius: 6,
                    color: C.accent,
                    cursor: "pointer",
                    fontSize: 12,
                    ...sans,
                  }}
                >
                  +
                </button>
              </div>
            </Section>
          </>
        )}

        {mode === "realestate" && reCfg && (
          <>
            <Section title={T.retirement.realEstate.shared.title}>
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 12, color: C.textDim, marginBottom: 8, ...mono }}>
                  {T.retirement.realEstate.shared.baseCurrency}
                  <InfoTip text={INFO.reBaseCurrency} />
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  {["EUR", "BRL"].map((ccy) => (
                    <button
                      key={ccy}
                      type="button"
                      aria-pressed={(reCfg.baseCurrency || "EUR") === ccy}
                      onClick={() => reUpd("baseCurrency", ccy)}
                      style={{
                        flex: 1,
                        padding: "6px 4px",
                        borderRadius: 6,
                        background:
                          (reCfg.baseCurrency || "EUR") === ccy ? C.accent + "22" : "none",
                        border: `1px solid ${(reCfg.baseCurrency || "EUR") === ccy ? C.accent : C.border}`,
                        color: (reCfg.baseCurrency || "EUR") === ccy ? C.accent : C.textDim,
                        cursor: "pointer",
                        fontSize: 13,
                        fontWeight: (reCfg.baseCurrency || "EUR") === ccy ? 700 : 400,
                        ...sans,
                      }}
                    >
                      {ccy}
                    </button>
                  ))}
                </div>
                {fxLoading && (
                  <div style={{ fontSize: 11, color: C.muted, marginTop: 4, ...mono }}>
                    {T.retirement.realEstate.shared.fetchingRates}
                  </div>
                )}
                {fxError && (
                  <div style={{ fontSize: 11, color: C.danger, marginTop: 4, ...mono }}>
                    {T.retirement.realEstate.shared.fxError}: {fxError}
                  </div>
                )}
              </div>
              <MoneyInput
                label={T.retirement.realEstate.shared.initialEquity}
                info={INFO.reInitialEquity}
                value={reCfg.initialEquity}
                onChange={(v) => reUpd("initialEquity", v)}
                currency={reCfg.initialEquityCcy || reCfg.baseCurrency || "EUR"}
                onCurrencyChange={(c) => reUpd("initialEquityCcy", c)}
                baseCurrency={reCfg.baseCurrency || "EUR"}
                convert={convert}
                min={0}
                max={1e12}
              />
              <NumInput
                label={T.retirement.realEstate.analysis.holdingPeriod}
                info={INFO.reHoldingYears}
                value={reCfg.holdingYears}
                onChange={(v) => reUpd("holdingYears", v)}
                suffix={T.common.years}
                min={1}
                max={200}
                step={1}
              />
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 12, color: C.textDim, marginBottom: 8, ...mono }}>
                  {T.retirement.realEstate.shared.usage}
                  <InfoTip text={INFO.reUsage} />
                </div>
                <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
                  {[
                    [T.retirement.realEstate.shared.usagePrimary, "primary"],
                    [T.retirement.realEstate.shared.usageInvestment, "investment"],
                  ].map(([label, val]) => {
                    const active = (reCfg.usage || "primary") === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        aria-pressed={active}
                        onClick={() => reUpd("usage", val)}
                        style={{
                          flex: 1,
                          padding: "5px 4px",
                          borderRadius: 6,
                          background: active ? C.accent + "22" : "none",
                          border: `1px solid ${active ? C.accent : C.border}`,
                          color: active ? C.accent : C.textDim,
                          cursor: "pointer",
                          fontSize: 12,
                          ...sans,
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
              {(reCfg.usage || "primary") === "investment" && (
                <>
                  <NumInput
                    label={T.retirement.realEstate.shared.vacancyRate}
                    info={INFO.reVacancyRate}
                    value={reCfg.vacancyRate ?? 5}
                    onChange={(v) => reUpd("vacancyRate", v)}
                    suffix="%"
                    min={0}
                    max={100}
                    step={0.1}
                  />
                  <NumInput
                    label={T.retirement.realEstate.shared.propertyMgmt}
                    info={INFO.rePropertyMgmt}
                    value={reCfg.propertyMgmtPct ?? 0}
                    onChange={(v) => reUpd("propertyMgmtPct", v)}
                    suffix={T.retirement.realEstate.shared.percentOfRent}
                    min={0}
                    max={30}
                    step={0.1}
                  />
                  <NumInput
                    label={T.retirement.realEstate.shared.rentalIncomeTax}
                    info={INFO.reRentalIncomeTax}
                    value={reCfg.rentalIncomeTaxRate ?? 0}
                    onChange={(v) => reUpd("rentalIncomeTaxRate", v)}
                    suffix={T.retirement.realEstate.shared.percentPerYear}
                    min={0}
                    max={60}
                    step={0.1}
                  />
                  <NumInput
                    label={T.retirement.realEstate.shared.rentalDeductible}
                    info={INFO.reRentalDeductible}
                    value={reCfg.rentalIncomeDeductiblePct ?? 0}
                    onChange={(v) => reUpd("rentalIncomeDeductiblePct", v)}
                    suffix={T.retirement.realEstate.shared.percentOfRent}
                    min={0}
                    max={100}
                    step={0.1}
                  />
                </>
              )}
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 12, color: C.textDim, marginBottom: 8, ...mono }}>
                  {T.retirement.realEstate.analysis.investmentReturn}
                  <InfoTip text={INFO.reInvestmentReturn} />
                </div>
                <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
                  {[
                    [T.retirement.realEstate.analysis.usePortfolioCagr, true],
                    [T.retirement.realEstate.analysis.manualReturn, false],
                  ].map(([label, val]) => (
                    <button
                      key={String(val)}
                      type="button"
                      aria-pressed={reCfg.usePortfolioCagr === val}
                      onClick={() => reUpd("usePortfolioCagr", val)}
                      style={{
                        flex: 1,
                        padding: "5px 4px",
                        borderRadius: 6,
                        background: reCfg.usePortfolioCagr === val ? C.accent + "22" : "none",
                        border: `1px solid ${reCfg.usePortfolioCagr === val ? C.accent : C.border}`,
                        color: reCfg.usePortfolioCagr === val ? C.accent : C.textDim,
                        cursor: "pointer",
                        fontSize: 12,
                        ...sans,
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {!reCfg.usePortfolioCagr && (
                  <NumInput
                    label={T.retirement.realEstate.analysis.manualReturn}
                    info={INFO.reInvestmentReturn}
                    value={reCfg.investmentReturnOverride}
                    onChange={(v) => reUpd("investmentReturnOverride", v)}
                    suffix={T.retirement.realEstate.shared.percentPerYear}
                    min={-50}
                    max={50}
                    step={0.1}
                  />
                )}
                {reCfg.usePortfolioCagr && (
                  <div style={{ fontSize: 12, color: C.muted, marginTop: -4, ...mono }}>
                    {totalCagr != null
                      ? T.retirement.realEstate.shared.cagrUsing.replace(
                          "{cagr}",
                          formatFixed(totalCagr * 100, 1)
                        )
                      : T.retirement.realEstate.shared.cagrUnavailable}
                  </div>
                )}
              </div>
            </Section>

            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 12, color: C.textDim, marginBottom: 8, ...mono }}>
                {T.retirement.realEstate.shared.countries}
              </div>
              <div style={{ display: "flex", gap: 4 }}>
                {[
                  [T.retirement.realEstate.shared.countryNames.de, "de"],
                  [T.retirement.realEstate.shared.countryNames.br, "br"],
                ].map(([label, key]) => {
                  const active = (reCfg.countries || ["de"]).includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        const curr = reCfg.countries || ["de"];
                        if (active) {
                          if (curr.length > 1)
                            reUpd(
                              "countries",
                              curr.filter((c) => c !== key)
                            );
                        } else {
                          reUpd("countries", [...curr, key]);
                        }
                      }}
                      style={{
                        flex: 1,
                        padding: "6px 4px",
                        borderRadius: 6,
                        background: active ? C.accent + "22" : "none",
                        border: `1px solid ${active ? C.accent : C.border}`,
                        color: active ? C.accent : C.textDim,
                        cursor: "pointer",
                        fontSize: 13,
                        fontWeight: active ? 700 : 400,
                        ...sans,
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {(reCfg.countries || ["de"]).map((country) => (
              <CountryParamCard
                key={country}
                country={country}
                params={reCfg[country] || {}}
                usage={reCfg.usage || "primary"}
                onUpdate={reUpd}
                onReset={() => reResetCountry(country)}
                expanded={expandedCountry === country}
                onToggleExpand={() =>
                  setExpandedCountry(expandedCountry === country ? null : country)
                }
                baseCurrency={reCfg.baseCurrency || "EUR"}
                convert={convert}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
