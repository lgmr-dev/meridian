import { useState, useEffect, useRef } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import { OPT_INFO } from "../../constants";
import NumInput from "../../components/ui/NumInput";
import Select from "../../components/ui/Select";
import Section from "../../components/ui/Section";
import Label from "../../components/ui/Label";
import InfoTip from "../../components/ui/InfoTip";
import DenominationToggle from "../../components/ui/DenominationToggle";
import useDenomination from "../../hooks/useDenomination";
import usePersistedState from "../../hooks/usePersistedState";
import LeverageAcknowledgement from "./LeverageAcknowledgement";
import MarginRateControl from "./MarginRateControl";
import BLViewsEditor from "./BLViewsEditor";
import { useReportFieldValidity } from "../../components/ui/FormValidity";
import { fetchTickerValidation } from "../../utils/tickerValidation";
import MalformedConfigRepair from "../../components/ui/MalformedConfigRepair";
import { riskFreeRateField } from "./strategyNumbers";
import { makeDefaultOptimizeGroups, makeDefaultOptimizeTickers } from "./useOptimizeConfig";
import {
  isValidBLViewsShape,
  isValidOptimizeGroupsShape,
  isValidOptimizeTickersShape,
} from "./strategyConfigShapes";

const TICKER_MIN_WIDTH = 76;
const GROUP_NAME_MIN_WIDTH = 124;
const TICKER_CONSTRAINTS_STYLE = {
  display: "flex",
  flexWrap: "wrap",
  gap: 4,
  alignItems: "center",
  minWidth: 0,
};
const GROUP_COLUMN_STYLE = { flex: "0 0 104px", width: 104 };

function TickerRow({
  ticker,
  minWeight,
  maxWeight,
  group,
  groups,
  onUpdate,
  onRemove,
  maxConstraintPercent,
  dataSource = "yfinance",
}) {
  const [validation, setValidation] = useState(null);
  const timerRef = useRef(null);
  const validationRequestRef = useRef(0);

  useEffect(() => {
    const requestId = ++validationRequestRef.current;
    setValidation(null);
    if (!ticker || ticker.length < 1) {
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      try {
        const data = await fetchTickerValidation(ticker, dataSource);
        if (validationRequestRef.current === requestId) {
          setValidation({ valid: data.valid, name: data.name });
        }
      } catch {
        if (validationRequestRef.current === requestId) {
          setValidation({ valid: false, name: null });
        }
      }
    }, 500);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (validationRequestRef.current === requestId) validationRequestRef.current += 1;
    };
  }, [ticker, dataSource]);

  const borderColor = !validation ? C.border : validation.valid ? C.success : C.danger;

  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
        <div
          style={{
            flex: `1 1 ${TICKER_MIN_WIDTH}px`,
            minWidth: TICKER_MIN_WIDTH,
            display: "flex",
            alignItems: "center",
          }}
        >
          <input
            type="text"
            value={ticker}
            placeholder="SPY"
            onChange={(e) => onUpdate("ticker", e.target.value.toUpperCase())}
            onBlur={(e) => onUpdate("ticker", e.target.value.trim().toUpperCase())}
            style={{
              flex: 1,
              minWidth: 0,
              background: C.inputBg,
              border: `1px solid ${borderColor}`,
              borderRadius: 6,
              color: C.accent,
              ...mono,
              fontSize: 14,
              padding: "4px 5px",
              outline: "none",
            }}
          />
          <InfoTip
            label={`${T.optimize.assetsConstraints} ${ticker}`}
            text={OPT_INFO.constraintRow}
          />
        </div>
        <div style={TICKER_CONSTRAINTS_STYLE}>
          <div style={{ width: 42, flexShrink: 0 }}>
            <NumInput
              value={minWeight}
              onChange={(value) => onUpdate("minWeight", value)}
              ariaLabel={T.common.assetMinimumWeight.replace("{ticker}", ticker)}
              placeholder="0"
              min={0}
              max={maxConstraintPercent}
              step={0.01}
              allowEmpty
              emptyValue={0}
              rawDraft
              compact
            />
          </div>
          <span style={{ fontSize: 11, color: C.textDim, ...mono, flexShrink: 0 }}>{"\u2013"}</span>
          <div style={{ width: 42, flexShrink: 0 }}>
            <NumInput
              value={maxWeight}
              onChange={(value) => onUpdate("maxWeight", value)}
              ariaLabel={T.common.assetMaximumWeight.replace("{ticker}", ticker)}
              placeholder="100"
              min={0}
              max={maxConstraintPercent}
              step={0.01}
              allowEmpty
              emptyValue={100}
              rawDraft
              compact
            />
          </div>
          <span style={{ fontSize: 11, color: C.textDim, ...mono, flexShrink: 0 }}>%</span>
          <select
            value={group || ""}
            onChange={(e) => onUpdate("group", e.target.value)}
            style={{
              ...GROUP_COLUMN_STYLE,
              background: C.inputBg,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: group ? C.accent : C.textDim,
              ...mono,
              fontSize: 12,
              padding: "3px 1px",
              outline: "none",
              cursor: "pointer",
            }}
          >
            <option value="">--</option>
            {groups.map((g) => (
              <option key={g.name} value={g.name}>
                {g.name}
              </option>
            ))}
          </select>
          <button
            onClick={onRemove}
            style={{
              background: "none",
              border: "none",
              color: C.muted,
              cursor: "pointer",
              fontSize: 13,
              padding: 0,
              minWidth: 24,
              minHeight: 24,
              flexShrink: 0,
            }}
          >
            {"\u2715"}
          </button>
        </div>
      </div>
      {validation && validation.valid && validation.name && (
        <div style={{ fontSize: 12, color: C.textDim, marginTop: 1, marginLeft: 2, ...mono }}>
          {validation.name}
        </div>
      )}
      {validation && !validation.valid && ticker && (
        <div
          role="alert"
          style={{ fontSize: 12, color: C.danger, marginTop: 1, marginLeft: 2, ...mono }}
        >
          {T.common.tickerNotFound.replace("{ticker}", ticker)}
        </div>
      )}
    </div>
  );
}

function GroupRow({ group, index, onUpdate, onRemove, maxConstraintPercent }) {
  const [edit, setEdit] = useState(null);
  const nameDraft = edit?.storedName === group.name ? edit.draft : null;
  const cancelledRef = useRef(false);
  const commitName = () => {
    if (!cancelledRef.current && nameDraft?.trim() && nameDraft !== group.name) {
      onUpdate("name", nameDraft);
    }
    cancelledRef.current = false;
    setEdit(null);
  };
  const handleNameKeyDown = (event) => {
    if (event.nativeEvent.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    cancelledRef.current = event.key === "Escape";
    event.currentTarget.blur();
  };

  return (
    <div
      style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", marginBottom: 8 }}
    >
      <div
        style={{
          flex: `1 1 ${GROUP_NAME_MIN_WIDTH}px`,
          minWidth: GROUP_NAME_MIN_WIDTH,
          display: "flex",
          alignItems: "center",
        }}
      >
        <input
          type="text"
          value={nameDraft ?? group.name}
          placeholder={T.common.group}
          onChange={(e) => setEdit({ storedName: group.name, draft: e.target.value })}
          onKeyDown={handleNameKeyDown}
          onBlur={commitName}
          style={{
            flex: 1,
            minWidth: 0,
            background: C.inputBg,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            color: C.accent,
            ...mono,
            fontSize: 13,
            padding: "4px 5px",
            outline: "none",
          }}
        />
        <InfoTip
          label={`${T.optimize.assetGroups} ${group.name || index + 1}`}
          text={OPT_INFO.groupRow}
        />
      </div>
      <div style={{ display: "flex", gap: 4, alignItems: "center", marginLeft: "auto" }}>
        <div style={{ width: 48, flexShrink: 0 }}>
          <NumInput
            value={group.budget === 0 ? null : group.budget}
            onChange={(value) => onUpdate("budget", value ?? 0)}
            ariaLabel={T.common.groupBudgetWeight.replace("{group}", group.name)}
            placeholder={T.common.auto}
            min={0}
            max={maxConstraintPercent}
            step={0.01}
            allowEmpty
            emptyValue={0}
            rawDraft
            compact
          />
        </div>
        <span style={{ fontSize: 11, color: C.textDim, ...mono, flexShrink: 0 }}>%</span>
        <button
          onClick={onRemove}
          style={{
            background: "none",
            border: "none",
            color: C.muted,
            cursor: "pointer",
            fontSize: 13,
            padding: 0,
            minWidth: 24,
            minHeight: 24,
            flexShrink: 0,
          }}
        >
          {"\u2715"}
        </button>
      </div>
    </div>
  );
}

export default function OptimizeSidebar({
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
  const [rawTab, setTab] = usePersistedState("meridian:portfolio:sidebarTab:optimize", "tickers");
  const tabs = [
    [T.optimize.sidebarTabs.tickers, "tickers"],
    [T.optimize.sidebarTabs.evaluation, "evaluation"],
    [T.optimize.sidebarTabs.settings, "settings"],
  ];
  const tab = tabs.some(([, key]) => key === rawTab) ? rawTab : "tickers";

  const updateTicker = (i, field, val) => {
    const next = cfg.tickers.map((t, idx) => (idx === i ? { ...t, [field]: val } : t));
    upd("tickers", next);
  };

  const updateGroup = (i, field, val) => {
    const oldName = cfg.groups[i]?.name;
    const next = cfg.groups.map((g, idx) => (idx === i ? { ...g, [field]: val } : g));
    upd("groups", next);
    if (field === "name" && oldName && oldName !== val) {
      const nextTickers = cfg.tickers.map((t) => (t.group === oldName ? { ...t, group: val } : t));
      upd("tickers", nextTickers);
    }
  };

  const isHRP = cfg.objective === "hrp";
  const maxConstraintPercent =
    cfg.leverageEnabled && Number.isFinite(cfg.maxLeverage) ? cfg.maxLeverage : 100;
  const tickersShapeValid = isValidOptimizeTickersShape(cfg.tickers);
  const groupsShapeValid = isValidOptimizeGroupsShape(cfg.groups);
  const blViewsShapeValid = !cfg.blViewsEnabled || isValidBLViewsShape(cfg.blViews);
  useReportFieldValidity(tickersShapeValid);
  useReportFieldValidity(groupsShapeValid);
  useReportFieldValidity(blViewsShapeValid);
  const [showLeverageAcknowledgement, setShowLeverageAcknowledgement] = useState(false);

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
        {tab === "tickers" && (
          <>
            <Section title={T.optimize.assetsConstraints} info={OPT_INFO.constraints}>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 4,
                  marginBottom: 8,
                  alignItems: "center",
                }}
              >
                <span
                  style={{
                    flex: `1 1 ${TICKER_MIN_WIDTH}px`,
                    minWidth: TICKER_MIN_WIDTH,
                    display: "flex",
                    alignItems: "center",
                    fontSize: 12,
                    color: C.textDim,
                    ...mono,
                    letterSpacing: "normal",
                  }}
                >
                  {T.common.ticker}
                  <InfoTip label={T.optimize.assetsConstraints} text={OPT_INFO.constraintRow} />
                </span>
                <div style={TICKER_CONSTRAINTS_STYLE}>
                  <span
                    style={{
                      width: 42,
                      flexShrink: 0,
                      fontSize: 12,
                      color: C.textDim,
                      ...mono,
                      letterSpacing: "normal",
                      textAlign: "center",
                    }}
                  >
                    {T.common.min}
                  </span>
                  <span style={{ fontSize: 11, color: "transparent", flexShrink: 0 }}>
                    {"\u2013"}
                  </span>
                  <span
                    style={{
                      width: 42,
                      flexShrink: 0,
                      fontSize: 12,
                      color: C.textDim,
                      ...mono,
                      letterSpacing: "normal",
                      textAlign: "center",
                    }}
                  >
                    {T.common.max}
                  </span>
                  <span style={{ fontSize: 11, color: "transparent", flexShrink: 0 }}>%</span>
                  <span
                    style={{
                      ...GROUP_COLUMN_STYLE,
                      fontSize: 12,
                      color: C.textDim,
                      ...mono,
                      letterSpacing: "normal",
                      textAlign: "center",
                    }}
                  >
                    {T.common.group}
                  </span>
                  <span style={{ width: 24, flexShrink: 0 }} />
                </div>
              </div>
              {!tickersShapeValid ? (
                <MalformedConfigRepair
                  message={T.optimize.tickersInvalidConfig}
                  actionLabel={T.optimize.tickersReset}
                  onReset={() => upd("tickers", makeDefaultOptimizeTickers())}
                />
              ) : groupsShapeValid ? (
                <>
                  {cfg.tickers.map((t, i) => (
                    <TickerRow
                      key={i}
                      ticker={t.ticker}
                      minWeight={t.minWeight}
                      maxWeight={t.maxWeight}
                      group={t.group}
                      groups={cfg.groups}
                      maxConstraintPercent={maxConstraintPercent}
                      dataSource={dataSource}
                      onUpdate={(field, val) => updateTicker(i, field, val)}
                      onRemove={() =>
                        upd(
                          "tickers",
                          cfg.tickers.filter((_, idx) => idx !== i)
                        )
                      }
                    />
                  ))}
                  <button
                    onClick={() =>
                      upd("tickers", [
                        ...cfg.tickers,
                        { ticker: "", minWeight: 0, maxWeight: 100, group: "" },
                      ])
                    }
                    style={{
                      background: "none",
                      border: `1px dashed ${C.muted}`,
                      borderRadius: 6,
                      color: C.textDim,
                      cursor: "pointer",
                      fontSize: 14,
                      padding: "4px 12px",
                      width: "100%",
                      ...sans,
                      letterSpacing: "normal",
                    }}
                  >
                    {T.common.addTicker}
                  </button>
                </>
              ) : null}
            </Section>

            <Section title={T.optimize.assetGroups} info={OPT_INFO.groups}>
              <div style={{ display: "flex", gap: 4, marginBottom: 8, alignItems: "center" }}>
                <span
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    fontSize: 12,
                    color: C.textDim,
                    ...mono,
                    letterSpacing: "normal",
                  }}
                >
                  {T.common.name}
                  <InfoTip label={T.optimize.assetGroups} text={OPT_INFO.groupRow} />
                </span>
                <span
                  style={{
                    width: 48,
                    flexShrink: 0,
                    fontSize: 12,
                    color: C.textDim,
                    ...mono,
                    letterSpacing: "normal",
                    textAlign: "center",
                  }}
                >
                  {T.common.budget}
                </span>
                <span style={{ fontSize: 11, color: "transparent", flexShrink: 0 }}>%</span>
                <span style={{ width: 24, flexShrink: 0 }} />
              </div>
              {!groupsShapeValid ? (
                <MalformedConfigRepair
                  message={T.optimize.groupsInvalidConfig}
                  actionLabel={T.optimize.groupsReset}
                  onReset={() => upd("groups", makeDefaultOptimizeGroups())}
                />
              ) : tickersShapeValid ? (
                <>
                  {cfg.groups.map((g, i) => (
                    <GroupRow
                      key={i}
                      index={i}
                      group={g}
                      maxConstraintPercent={maxConstraintPercent}
                      onUpdate={(field, val) => updateGroup(i, field, val)}
                      onRemove={() => {
                        const removedName = cfg.groups[i].name;
                        const nextTickers = cfg.tickers.map((t) =>
                          t.group === removedName ? { ...t, group: "" } : t
                        );
                        upd("tickers", nextTickers);
                        upd(
                          "groups",
                          cfg.groups.filter((_, idx) => idx !== i)
                        );
                      }}
                    />
                  ))}
                  <button
                    onClick={() => upd("groups", [...cfg.groups, { name: "", budget: 0 }])}
                    style={{
                      background: "none",
                      border: `1px dashed ${C.muted}`,
                      borderRadius: 6,
                      color: C.textDim,
                      cursor: "pointer",
                      fontSize: 14,
                      padding: "4px 12px",
                      width: "100%",
                      ...sans,
                      letterSpacing: "normal",
                    }}
                  >
                    {T.common.addGroup}
                  </button>
                  <div style={{ fontSize: 12, color: C.textDim, marginTop: 8, lineHeight: 1.4 }}>
                    {T.common.budgetAutoHint}
                  </div>
                </>
              ) : null}
            </Section>
          </>
        )}

        {tab === "evaluation" && (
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
            <Section
              title={T.backtest.rollingWindows || "Rolling-Window Analysis"}
              info={
                T.backtest.rollingWindowsInfo ||
                "Surface regime shifts the lifetime stats hide. Each enabled window plots trailing Sharpe / real CAGR / max drawdown over the in-sample period."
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
                    <label
                      key={months}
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
          </>
        )}

        {tab === "settings" && (
          <>
            <Section title={T.optimize.objective}>
              <Select
                label={T.optimize.optimizationGoal}
                info={OPT_INFO.objective}
                value={cfg.objective}
                onChange={(v) => upd("objective", v)}
                options={[
                  { value: "sharpe", label: T.optimize.maxSharpe },
                  { value: "sortino", label: T.optimize.maxSortino },
                  { value: "kelly", label: T.optimize.maxKelly },
                  { value: "cvar", label: T.optimize.minCVaR },
                  { value: "hrp", label: T.optimize.hrp },
                ]}
              />
              {cfg.objective === "cvar" && (
                <NumInput
                  label={T.optimize.cvarAlphaLabel}
                  info={OPT_INFO.cvarAlpha}
                  value={Number((cfg.cvarAlpha * 100).toFixed(10))}
                  onChange={(v) => upd("cvarAlpha", Math.max(1, Math.min(20, v)) / 100)}
                  suffix="%"
                  step={0.1}
                  min={1}
                  max={20}
                />
              )}
            </Section>
            {isHRP && (
              <Section title={T.optimize.returnTilt} info={OPT_INFO.returnTilt}>
                <NumInput
                  label={T.optimize.tiltStrength}
                  info={OPT_INFO.hrpKappa}
                  value={cfg.hrpKappa}
                  onChange={(v) => upd("hrpKappa", v)}
                  suffix={T.optimize.tiltOff}
                  step={0.1}
                  min={0}
                  max={10}
                />
                {cfg.hrpKappa > 0 && (
                  <div style={{ fontSize: 12, color: C.textDim, lineHeight: 1.4, marginTop: 4 }}>
                    {T.common.returnTiltHint}
                  </div>
                )}
              </Section>
            )}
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
            {!isHRP && (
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
            )}
            <Section title={T.optimize.monteCarlo} info={OPT_INFO.mcConfig}>
              <NumInput
                label={T.backtest.blockMin}
                info={OPT_INFO.blockMin}
                value={cfg.blockMin}
                onChange={(v) => upd("blockMin", v)}
                suffix={T.common.months}
                min={1}
                max={120}
                step={1}
              />
              <NumInput
                label={T.backtest.blockMax}
                info={OPT_INFO.blockMax}
                value={cfg.blockMax}
                onChange={(v) => upd("blockMax", v)}
                suffix={T.common.months}
                min={1}
                max={120}
                step={1}
              />
              {(!isHRP || cfg.hrpKappa > 0) && (
                <NumInput
                  label={T.optimize.bootstrapSamples}
                  info={OPT_INFO.nBootstrap}
                  value={cfg.nBootstrap}
                  onChange={(v) => upd("nBootstrap", v)}
                  min={1}
                  max={20000}
                  step={1}
                />
              )}
              <NumInput
                label={T.optimize.projectionYears}
                info={OPT_INFO.projectionYears}
                value={cfg.projectionYears}
                onChange={(v) => upd("projectionYears", v)}
                suffix={T.optimize.projectionYearsSuffix}
                min={0}
                max={100}
                step={1}
              />
              {cfg.projectionYears > 0 && (
                <NumInput
                  label={T.optimize.nProjectionSims}
                  info={OPT_INFO.nProjections}
                  value={cfg.nProjections}
                  onChange={(v) => upd("nProjections", v)}
                  min={1}
                  max={20000}
                  step={1}
                />
              )}
            </Section>
            <Section title={T.optimize.blSection} info={OPT_INFO.blViews}>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  ...mono,
                  fontSize: 14,
                  color: C.text,
                  cursor: "pointer",
                  marginBottom: 8,
                }}
              >
                <input
                  type="checkbox"
                  checked={!!cfg.blViewsEnabled}
                  onChange={(e) => upd("blViewsEnabled", e.target.checked)}
                  style={{ cursor: "pointer", width: 24, height: 24 }}
                />
                {T.optimize.blEnable}
              </label>
              {cfg.blViewsEnabled && (
                <>
                  <BLViewsEditor
                    tickers={cfg.tickers}
                    views={cfg.blViews}
                    onChange={(views) => upd("blViews", views)}
                  />
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      marginTop: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 110 }}>
                      <NumInput
                        label={T.optimize.blTau}
                        info={OPT_INFO.blTau}
                        value={cfg.blTau}
                        onChange={(v) => upd("blTau", Math.max(0.1, Math.min(100, v)))}
                        suffix="%"
                        step={0.1}
                        min={0.1}
                        max={100}
                      />
                    </div>
                    <div style={{ flex: 1, minWidth: 110 }}>
                      <NumInput
                        label={T.optimize.blRiskAversion}
                        info={OPT_INFO.blRiskAversion}
                        value={cfg.blRiskAversion}
                        onChange={(v) => upd("blRiskAversion", Math.max(0.5, Math.min(10, v)))}
                        step={0.1}
                        min={0.5}
                        max={10}
                      />
                    </div>
                  </div>
                </>
              )}
            </Section>
            <Section title={T.optimize.leverage || "Leverage"} info={OPT_INFO.leverage}>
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
                  {T.optimize.enableLeverage || "Enable Leverage"}
                </label>
                <InfoTip
                  label={T.optimize.enableLeverage || "Enable Leverage"}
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
                    label={T.optimize.maxLeverage || "Max Leverage"}
                    info={OPT_INFO.maxLeverage}
                    value={cfg.maxLeverage}
                    onChange={(v) => upd("maxLeverage", v)}
                    suffix="%"
                    min={100}
                    max={200}
                    step={0.1}
                  />
                  <NumInput
                    label={T.optimize.borrowRate || "Borrow Rate"}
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
                    label={T.optimize.maintenanceMargin || "Maintenance Margin"}
                    info={OPT_INFO.maintenanceMargin}
                    value={cfg.maintenanceMargin}
                    onChange={(v) => upd("maintenanceMargin", v)}
                    suffix="%"
                    min={10}
                    max={40}
                    step={0.1}
                  />
                  <Select
                    label={T.optimize.marginCallAction || "Margin Call Action"}
                    info={OPT_INFO.marginCallAction}
                    value={cfg.marginCallAction}
                    onChange={(v) => upd("marginCallAction", v)}
                    options={[
                      {
                        value: "deleverage",
                        label: T.optimize.marginCallDeleverage || "Full deleverage",
                      },
                      {
                        value: "partial",
                        label: T.optimize.marginCallPartial || "Partial (to 2\u00D7)",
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
                      {T.optimize.intraMonthProxy || "Intra-Month Proxy"}
                    </Label>
                  </div>
                  {cfg.intraMonthProxy && (
                    <NumInput
                      label={T.optimize.intraMonthMultiplier || "Proxy Multiplier"}
                      info={OPT_INFO.intraMonthMultiplier}
                      value={cfg.intraMonthMultiplier}
                      onChange={(v) => upd("intraMonthMultiplier", v)}
                      suffix={"\u00D7"}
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
