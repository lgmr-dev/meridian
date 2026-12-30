import { useCallback, useMemo, useRef } from "react";
import { C, mono, sans } from "../../theme";
import Section from "../../components/ui/Section";
import NumInput from "../../components/ui/NumInput";
import Select from "../../components/ui/Select";
import WeightEditor from "../../components/WeightEditor";
import { T } from "../../i18n";
import { MAX_PHASE_NAME_CODE_POINTS } from "./inputValidation";
import { hasActiveWithdrawal } from "./resultProvenance";

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function buildLegacyToMultiPhase(
  cfg,
  { savingsName = "Savings", retirementName = "Retirement" } = {}
) {
  const retirementPhase = {
    name: retirementName,
    startYear: cfg.retirement.startYear,
    endYear: null,
    monthlyContribution: 0,
    monthlyWithdrawal: cfg.retirement.monthlyWithdrawal,
    withdrawalMethod: cfg.retirement.method,
    withdrawalRate: cfg.retirement.withdrawalRate,
  };
  if (cfg.retirement.method === "guyton_klinger" && cfg.retirement.guardrails) {
    retirementPhase.guardrails = { ...cfg.retirement.guardrails };
  }
  return [
    {
      name: savingsName,
      startYear: cfg.savings.startYear,
      endYear: cfg.retirement.startYear,
      monthlyContribution: cfg.savings.monthlyContribution,
      monthlyWithdrawal: 0,
      withdrawalMethod: "fixed_real",
      withdrawalRate: 4,
    },
    retirementPhase,
  ];
}

export function phaseIntent(phase) {
  if (!isPlainObject(phase)) return "saving";
  const saving = (phase.monthlyContribution ?? 0) > 0;
  const spending = hasActiveWithdrawal(phase);
  if (spending && saving) return "bridge";
  if (spending) return "spending";
  return "saving";
}

const DEFAULT_GUARDRAILS = {
  initialRate: 3.5,
  upperGuardPct: 20,
  lowerGuardPct: 20,
  adjustmentPct: 10,
  noCutLastYears: 10,
};

const MONTH_STEP_YEARS = 1 / 12;

const reorderButtonStyle = (disabled) => ({
  ...sans,
  width: 30,
  height: 30,
  padding: 0,
  borderRadius: 6,
  border: `1px solid ${C.border}`,
  background: "transparent",
  color: disabled ? C.muted : C.textDim,
  cursor: disabled ? "not-allowed" : "pointer",
  fontSize: 14,
  opacity: disabled ? 0.45 : 1,
});

function GuardrailFields({ guardrails, onUpdate }) {
  const g = guardrails || {};
  const text = T.retirement.cashFlowPlan.guardrails;
  const adjustment = g.cutPct ?? g.raisePct ?? g.adjustmentPct ?? 10;
  return (
    <div style={{ marginTop: 6 }}>
      <NumInput
        label={text.initialRate}
        info={text.info.initialRate}
        value={g.initialRate ?? 3.5}
        onChange={(v) => onUpdate({ ...g, initialRate: v })}
        suffix={text.percentPerYear}
        min={0}
        exclusiveMin
        max={20}
        step={0.1}
      />
      <NumInput
        label={text.upperGuard}
        info={text.info.upperGuard}
        value={g.upperGuardPct ?? 20}
        onChange={(v) => onUpdate({ ...g, upperGuardPct: v })}
        suffix="%"
        min={0}
        max={100}
        step={0.1}
      />
      <NumInput
        label={text.lowerGuard}
        info={text.info.lowerGuard}
        value={g.lowerGuardPct ?? 20}
        onChange={(v) => onUpdate({ ...g, lowerGuardPct: v })}
        suffix="%"
        min={0}
        max={100}
        step={0.1}
      />
      <NumInput
        label={text.adjustmentOnBreach}
        info={text.info.adjustment}
        value={adjustment}
        onChange={(v) =>
          onUpdate({
            ...g,
            adjustmentPct: v,
            cutPct: v,
            raisePct: v,
          })
        }
        suffix="%"
        min={0}
        max={100}
        step={0.1}
      />
      <NumInput
        label={text.noCutWindow}
        info={text.info.noCutWindow}
        value={g.noCutLastYears ?? 10}
        onChange={(v) => onUpdate({ ...g, noCutLastYears: v })}
        suffix={text.yearsSuffix}
        min={0}
        max={100}
        step={1}
      />
    </div>
  );
}

export default function PhaseEditor({ cfg, upd, denomination = "USD", dataSource = "yfinance" }) {
  const hasPhases = Array.isArray(cfg.phases) && cfg.phases.length > 0;
  const dragItem = useRef(null);

  const enableMultiPhase = useCallback(() => {
    upd(
      "phases",
      buildLegacyToMultiPhase(cfg, {
        savingsName: T.retirement.cashFlowPlan.defaultSavingsName,
        retirementName: T.retirement.cashFlowPlan.defaultRetirementName,
      })
    );
  }, [cfg, upd]);

  const disableMultiPhase = useCallback(() => {
    upd("phases", []);
  }, [upd]);

  const updatePhase = useCallback(
    (i, field, value) => {
      const next = [...cfg.phases];
      next[i] = { ...next[i], [field]: value };
      upd("phases", next);
    },
    [cfg.phases, upd]
  );

  const updateWithdrawalMethod = useCallback(
    (i, method) => {
      const next = [...cfg.phases];
      const current = next[i];
      next[i] = {
        ...current,
        withdrawalMethod: method,
        ...(method === "guyton_klinger" && !current.guardrails
          ? { guardrails: { ...DEFAULT_GUARDRAILS } }
          : {}),
      };
      upd("phases", next);
    },
    [cfg.phases, upd]
  );

  const updatePortfolioMode = useCallback(
    (i, mode) => {
      const next = [...cfg.phases];
      const phase = { ...next[i] };
      if (mode === "override") phase.portfolioWeights = [];
      else delete phase.portfolioWeights;
      next[i] = phase;
      upd("phases", next);
    },
    [cfg.phases, upd]
  );

  const removePhase = useCallback(
    (i) =>
      upd(
        "phases",
        cfg.phases.filter((_, j) => j !== i)
      ),
    [cfg.phases, upd]
  );

  const addPhase = useCallback(() => {
    const phases = [...cfg.phases];
    const insertIdx = Math.max(0, phases.length - 1);
    const prev = phases[insertIdx - 1];
    const next = phases[insertIdx];
    const startYear = prev?.endYear ?? (prev?.startYear ?? 0) + 3;
    const endYear = next?.startYear ?? startYear + 3;
    phases.splice(insertIdx, 0, {
      name: "",
      startYear,
      endYear,
      monthlyContribution: 0,
      monthlyWithdrawal: 0,
      withdrawalMethod: "fixed_real",
      withdrawalRate: 4,
    });
    upd("phases", phases);
  }, [cfg.phases, upd]);

  const handleDrop = useCallback(
    (toIndex) => {
      const fromIndex = dragItem.current;
      if (fromIndex === null || fromIndex === toIndex) return;
      const next = [...cfg.phases];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      upd("phases", next);
      dragItem.current = null;
    },
    [cfg.phases, upd]
  );

  const movePhase = useCallback(
    (fromIndex, direction) => {
      const toIndex = fromIndex + direction;
      if (toIndex < 0 || toIndex >= cfg.phases.length) return;
      const next = [...cfg.phases];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      upd("phases", next);
    },
    [cfg.phases, upd]
  );

  const phaseWarnings = useMemo(() => {
    if (!hasPhases || cfg.phases.length < 2) return [];
    const fmt = (tpl, vars) =>
      Object.entries(vars).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, v), tpl);
    const warnings = [];
    for (let i = 1; i < cfg.phases.length; i++) {
      const prev = cfg.phases[i - 1];
      const curr = cfg.phases[i];
      if (!isPlainObject(prev) || !isPlainObject(curr)) continue;
      const prevName =
        prev.name || T.retirement.cashFlowPlan.phaseLabel.replace("{index}", String(i));
      const currName =
        curr.name || T.retirement.cashFlowPlan.phaseLabel.replace("{index}", String(i + 1));
      if (prev.endYear != null && curr.startYear !== prev.endYear) {
        const tpl =
          curr.startYear < prev.endYear
            ? T.retirement.cashFlowPlan.warnOverlap
            : T.retirement.cashFlowPlan.warnGap;
        warnings.push(
          fmt(tpl, {
            curr: currName,
            prev: prevName,
            currStart: String(curr.startYear),
            prevEnd: String(prev.endYear),
          })
        );
      }
    }
    return warnings;
  }, [hasPhases, cfg.phases]);

  const cardStyle = () => ({
    background: C.inputBg,
    borderRadius: 6,
    padding: "10px 12px",
    marginBottom: 8,
    border: `1px solid ${C.border}`,
  });

  const phaseHeader = ({ leading, title, trailing, onDelete, ariaLabelDelete }) => (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        marginBottom: 8,
        minHeight: 22,
      }}
    >
      {leading}
      <div
        style={{
          flex: 1,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          minWidth: 0,
        }}
      >
        {title}
      </div>
      {trailing}
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={ariaLabelDelete}
          title={ariaLabelDelete}
          style={{
            ...sans,
            fontSize: 13,
            color: C.textDim,
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: "2px 6px",
            borderRadius: 4,
            lineHeight: 1,
          }}
          onMouseEnter={(e) => (e.currentTarget.style.color = C.danger)}
          onMouseLeave={(e) => (e.currentTarget.style.color = C.textDim)}
        >
          ✕
        </button>
      )}
    </div>
  );

  const phaseTag = (phase) => {
    const intent = phaseIntent(phase);
    let label;
    let color;
    if (intent === "bridge") {
      label = T.retirement.cashFlowPlan.tagBridge;
      color = C.accent2;
    } else if (intent === "spending") {
      label = T.retirement.cashFlowPlan.tagSpending;
      color = C.danger;
    } else {
      label = T.retirement.cashFlowPlan.tagSaving;
      color = C.accent3;
    }
    return (
      <span
        style={{
          ...sans,
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: "0.3px",
          textTransform: "uppercase",
          color,
          background: color + "1a",
          border: `1px solid ${color}33`,
          padding: "1px 6px",
          borderRadius: 999,
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
    );
  };

  const modeToggle = (
    <div
      role="group"
      aria-label={T.retirement.cashFlowPlan.modeSelector}
      style={{
        display: "flex",
        marginBottom: 12,
        borderRadius: 6,
        overflow: "hidden",
        border: `1px solid ${C.border}`,
      }}
    >
      {[
        {
          key: "two",
          active: !hasPhases,
          onClick: hasPhases ? disableMultiPhase : undefined,
          label: T.retirement.cashFlowPlan.modeTwoPhase,
        },
        {
          key: "multi",
          active: hasPhases,
          onClick: !hasPhases ? enableMultiPhase : undefined,
          label: T.retirement.cashFlowPlan.modeMultiPhase,
        },
      ].map((b, i) => (
        <button
          type="button"
          key={b.key}
          aria-pressed={b.active}
          onClick={b.onClick}
          style={{
            flex: 1,
            padding: "6px 0",
            ...sans,
            fontSize: 12,
            fontWeight: b.active ? 600 : 510,
            border: "none",
            borderLeft: i === 0 ? "none" : `1px solid ${C.border}`,
            cursor: b.active ? "default" : "pointer",
            background: b.active ? C.accent + "22" : "transparent",
            color: b.active ? C.accent : C.textDim,
            transition: "color 120ms ease, background 120ms ease",
            outlineOffset: -2,
          }}
        >
          {b.label}
        </button>
      ))}
    </div>
  );

  if (!hasPhases) {
    return (
      <Section title={T.retirement.cashFlowPlan.title}>
        {modeToggle}
        <div style={cardStyle(C.accent3)}>
          {phaseHeader({
            title: (
              <>
                <span style={{ ...sans, fontSize: 13, fontWeight: 510, color: C.text }}>
                  {T.retirement.cashFlowPlan.twoPhaseSavingsLabel}
                </span>
                {phaseTag({
                  monthlyContribution: cfg.savings.monthlyContribution || 1,
                  monthlyWithdrawal: 0,
                })}
              </>
            ),
            trailing: (
              <span style={{ ...mono, fontSize: 11, color: C.textDim, whiteSpace: "nowrap" }}>
                {T.retirement.scenarios.comparison.yearShort} {cfg.savings.startYear}–
                {cfg.retirement.startYear}
              </span>
            ),
          })}
          <NumInput
            label={T.retirement.savingsPhase.monthlyContribution}
            info={T.retirement.cashFlowPlan.info.monthlyContribution}
            value={cfg.savings.monthlyContribution}
            onChange={(v) => upd("savings.monthlyContribution", v)}
            suffix={`${denomination}${T.retirement.scenarios.comparison.perMonth}`}
            min={0}
            max={1e9}
            step={1}
          />
          <NumInput
            label={T.retirement.savingsPhase.savingsStart}
            info={T.retirement.cashFlowPlan.info.savingsStart}
            value={cfg.savings.startYear}
            onChange={(v) => upd("savings.startYear", v)}
            suffix={T.retirement.savingsPhase.savingsStartSuffix}
            min={0}
            max={200}
            step={MONTH_STEP_YEARS}
            enforceStep
          />
        </div>
        <div style={cardStyle(C.danger)}>
          {phaseHeader({
            title: (
              <>
                <span style={{ ...sans, fontSize: 13, fontWeight: 510, color: C.text }}>
                  {T.retirement.cashFlowPlan.twoPhaseRetirementLabel}
                </span>
                {phaseTag({
                  monthlyContribution: 0,
                  monthlyWithdrawal: cfg.retirement.monthlyWithdrawal,
                  withdrawalMethod: cfg.retirement.method,
                  withdrawalRate: cfg.retirement.withdrawalRate,
                  guardrails: cfg.retirement.guardrails,
                })}
              </>
            ),
            trailing: (
              <span style={{ ...mono, fontSize: 11, color: C.textDim, whiteSpace: "nowrap" }}>
                {T.retirement.scenarios.comparison.yearShort} {cfg.retirement.startYear}+
              </span>
            ),
          })}
          <NumInput
            label={T.retirement.retirementPhase.retirementStart}
            info={T.retirement.cashFlowPlan.info.retirementStart}
            value={cfg.retirement.startYear}
            onChange={(v) => upd("retirement.startYear", v)}
            suffix={T.retirement.savingsPhase.savingsStartSuffix}
            min={0}
            max={200}
            step={MONTH_STEP_YEARS}
            enforceStep
          />
          <Select
            label={T.retirement.retirementPhase.withdrawalMethod}
            info={T.retirement.cashFlowPlan.info.withdrawalMethod}
            value={cfg.retirement.method}
            onChange={(v) => upd("retirement.method", v)}
            options={[
              { value: "fixed_real", label: T.retirement.retirementPhase.fixedMonthly },
              { value: "pct_portfolio", label: T.retirement.retirementPhase.pctPortfolio },
              {
                value: "guyton_klinger",
                label: T.retirement.retirementPhase.guytonKlinger,
              },
            ]}
          />
          {cfg.retirement.method === "fixed_real" && (
            <>
              <NumInput
                label={T.retirement.retirementPhase.monthlyWithdrawal}
                info={T.retirement.cashFlowPlan.info.monthlyWithdrawal}
                value={cfg.retirement.monthlyWithdrawal}
                onChange={(v) => upd("retirement.monthlyWithdrawal", v)}
                suffix={`${denomination}${T.retirement.scenarios.comparison.perMonth}`}
                min={0}
                max={1e9}
                step={1}
              />
              <div
                style={{ fontSize: 12, color: C.muted, marginTop: -6, marginBottom: 8, ...mono }}
              >
                {T.retirement.retirementPhase.monthlyWithdrawalSub}
              </div>
            </>
          )}
          {cfg.retirement.method === "pct_portfolio" && (
            <NumInput
              label={T.retirement.retirementPhase.annualWithdrawalRate}
              info={T.retirement.cashFlowPlan.info.withdrawalRate}
              value={cfg.retirement.withdrawalRate}
              onChange={(v) => upd("retirement.withdrawalRate", v)}
              suffix={T.retirement.retirementPhase.withdrawalRateSuffix}
              min={0}
              max={100}
              step={0.1}
            />
          )}
          {cfg.retirement.method === "guyton_klinger" && (
            <GuardrailFields
              guardrails={cfg.retirement.guardrails}
              onUpdate={(g) => upd("retirement.guardrails", g)}
            />
          )}
        </div>
      </Section>
    );
  }

  return (
    <Section title={T.retirement.cashFlowPlan.title}>
      {modeToggle}

      {phaseWarnings.length > 0 && (
        <div
          style={{
            background: C.accent2 + "15",
            border: `1px solid ${C.accent2}44`,
            borderRadius: 6,
            padding: "6px 10px",
            marginBottom: 8,
          }}
        >
          {phaseWarnings.map((w, i) => (
            <div key={i} style={{ ...sans, fontSize: 11, color: C.accent2, lineHeight: 1.4 }}>
              ⚠ {w}
            </div>
          ))}
        </div>
      )}

      {cfg.phases.map((phase, i) => {
        if (!isPlainObject(phase)) {
          return (
            <div key={i} style={cardStyle()}>
              {phaseHeader({
                title: (
                  <span role="alert" style={{ ...sans, fontSize: 12, color: C.danger }}>
                    {T.retirement.cashFlowPlan.invalidPhase}
                  </span>
                ),
                onDelete: () => removePhase(i),
                ariaLabelDelete: `${T.retirement.cashFlowPlan.removePhase}: ${T.retirement.cashFlowPlan.phaseLabel.replace("{index}", String(i + 1))}`,
              })}
            </div>
          );
        }
        const isSpending = phaseIntent(phase) !== "saving";
        const accent = isSpending ? C.danger : C.accent3;
        return (
          <div
            key={i}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => handleDrop(i)}
            style={cardStyle(accent)}
          >
            {phaseHeader({
              leading: (
                <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                  <button
                    type="button"
                    onClick={() => movePhase(i, -1)}
                    disabled={i === 0}
                    aria-label={`${T.retirement.cashFlowPlan.movePhaseUp}: ${phase.name || `${T.retirement.cashFlowPlan.phasePlaceholder} ${i + 1}`}`}
                    style={reorderButtonStyle(i === 0)}
                  >
                    {"\u2191"}
                  </button>
                  <button
                    type="button"
                    onClick={() => movePhase(i, 1)}
                    disabled={i === cfg.phases.length - 1}
                    aria-label={`${T.retirement.cashFlowPlan.movePhaseDown}: ${phase.name || `${T.retirement.cashFlowPlan.phasePlaceholder} ${i + 1}`}`}
                    style={reorderButtonStyle(i === cfg.phases.length - 1)}
                  >
                    {"\u2193"}
                  </button>
                  <span
                    draggable
                    onDragStart={() => {
                      dragItem.current = i;
                    }}
                    title={T.retirement.cashFlowPlan.reorderHint}
                    style={{
                      ...sans,
                      fontSize: 14,
                      color: C.muted,
                      cursor: "grab",
                      userSelect: "none",
                      padding: "8px 4px",
                      lineHeight: 1,
                    }}
                    aria-hidden="true"
                  >
                    {"\u22ee"}
                  </span>
                </div>
              ),
              title: (
                <>
                  <input
                    value={phase.name || ""}
                    onChange={(e) => {
                      const name = e.target.value;
                      if (Array.from(name).length <= MAX_PHASE_NAME_CODE_POINTS) {
                        updatePhase(i, "name", name);
                      }
                    }}
                    placeholder={T.retirement.cashFlowPlan.phasePlaceholder}
                    aria-label={`${T.retirement.cashFlowPlan.phaseName} ${i + 1}`}
                    style={{
                      ...sans,
                      fontSize: 13,
                      fontWeight: 510,
                      color: C.text,
                      background: "none",
                      border: "none",
                      outline: "none",
                      flex: 1,
                      minWidth: 0,
                      padding: 0,
                    }}
                  />
                  {phaseTag(phase)}
                </>
              ),
              onDelete: () => removePhase(i),
              ariaLabelDelete: `${T.retirement.cashFlowPlan.removePhase}: ${
                phase.name || T.retirement.cashFlowPlan.phaseLabel.replace("{index}", String(i + 1))
              }`,
            })}
            <NumInput
              label={T.retirement.cashFlowPlan.labelStartYear}
              value={phase.startYear ?? 0}
              onChange={(v) => updatePhase(i, "startYear", v)}
              suffix={T.retirement.scenarios.comparison.yearShort}
              min={0}
              max={200}
              step={MONTH_STEP_YEARS}
              enforceStep
            />
            <NumInput
              label={T.retirement.cashFlowPlan.labelEndYear}
              value={phase.endYear}
              onChange={(v) => updatePhase(i, "endYear", v)}
              suffix={
                phase.endYear == null
                  ? T.retirement.cashFlowPlan.labelEndYearOpen
                  : T.retirement.scenarios.comparison.yearShort
              }
              min={0}
              max={200}
              step={MONTH_STEP_YEARS}
              enforceStep
              allowEmpty
              emptyValue={null}
            />
            <NumInput
              label={T.retirement.cashFlowPlan.labelMonthlySaving}
              value={phase.monthlyContribution ?? 0}
              onChange={(v) => updatePhase(i, "monthlyContribution", v)}
              suffix={`${denomination}${T.retirement.scenarios.comparison.perMonth}`}
              min={0}
              max={1e9}
              step={1}
            />
            <Select
              label={T.retirement.cashFlowPlan.phaseAllocationMode}
              info={T.retirement.cashFlowPlan.info.phaseAllocation}
              value={Array.isArray(phase.portfolioWeights) ? "override" : "inherit"}
              onChange={(value) => updatePortfolioMode(i, value)}
              options={[
                {
                  value: "inherit",
                  label: T.retirement.cashFlowPlan.phaseAllocationInherit,
                },
                {
                  value: "override",
                  label: T.retirement.cashFlowPlan.phaseAllocationOverride,
                },
              ]}
            />
            {Array.isArray(phase.portfolioWeights) && (
              <WeightEditor
                title={T.retirement.cashFlowPlan.phaseAllocationWeights}
                contextLabel={`${
                  phase.name ||
                  T.retirement.cashFlowPlan.phaseLabel.replace("{index}", String(i + 1))
                } — ${T.retirement.cashFlowPlan.phaseAllocationWeights}`}
                info={T.retirement.cashFlowPlan.info.phaseAllocationWeights}
                weights={phase.portfolioWeights}
                onChange={(weights) => updatePhase(i, "portfolioWeights", weights)}
                dataSource={dataSource}
              />
            )}
            <Select
              label={T.retirement.retirementPhase.withdrawalMethod}
              info={T.retirement.cashFlowPlan.info.withdrawalMethod}
              value={phase.withdrawalMethod ?? "fixed_real"}
              onChange={(value) => updateWithdrawalMethod(i, value)}
              options={[
                { value: "fixed_real", label: T.retirement.retirementPhase.fixedMonthly },
                { value: "pct_portfolio", label: T.retirement.retirementPhase.pctPortfolio },
                { value: "guyton_klinger", label: T.retirement.retirementPhase.guytonKlinger },
              ]}
            />
            {(phase.withdrawalMethod ?? "fixed_real") === "fixed_real" && (
              <NumInput
                label={T.retirement.cashFlowPlan.labelMonthlySpending}
                info={T.retirement.cashFlowPlan.info.monthlyWithdrawal}
                value={phase.monthlyWithdrawal ?? 0}
                onChange={(v) => updatePhase(i, "monthlyWithdrawal", v)}
                suffix={`${denomination}${T.retirement.scenarios.comparison.perMonth}`}
                min={0}
                max={1e9}
                step={1}
              />
            )}
            {phase.withdrawalMethod === "pct_portfolio" && (
              <NumInput
                label={T.retirement.retirementPhase.annualWithdrawalRate}
                info={T.retirement.cashFlowPlan.info.withdrawalRate}
                value={phase.withdrawalRate ?? 4}
                onChange={(v) => updatePhase(i, "withdrawalRate", v)}
                suffix={T.retirement.retirementPhase.withdrawalRateSuffix}
                min={0}
                max={100}
                step={0.1}
              />
            )}
            {phase.withdrawalMethod === "guyton_klinger" && (
              <GuardrailFields
                guardrails={phase.guardrails ?? DEFAULT_GUARDRAILS}
                onUpdate={(guardrails) => updatePhase(i, "guardrails", guardrails)}
              />
            )}
          </div>
        );
      })}

      <button
        type="button"
        onClick={addPhase}
        style={{
          ...sans,
          fontSize: 12,
          fontWeight: 510,
          color: C.accent,
          background: "none",
          border: `1px dashed ${C.accent}55`,
          borderRadius: 6,
          padding: "8px 12px",
          cursor: "pointer",
          width: "100%",
          transition: "background 120ms ease, border-color 120ms ease",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = C.accent + "10";
          e.currentTarget.style.borderColor = C.accent + "88";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = "none";
          e.currentTarget.style.borderColor = C.accent + "55";
        }}
      >
        + {T.retirement.cashFlowPlan.addPhase}
      </button>
    </Section>
  );
}
