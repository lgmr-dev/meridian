import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import Label from "../../components/ui/Label";
import Select from "../../components/ui/Select";
import NumInput from "../../components/ui/NumInput";
import InfoTip from "../../components/ui/InfoTip";
import MalformedConfigRepair from "../../components/ui/MalformedConfigRepair";
import { isValidBLViewsShape } from "./strategyConfigShapes";

const VIEW_TYPES = [
  { value: "absolute", labelKey: "viewTypeAbsolute" },
  { value: "relative", labelKey: "viewTypeRelative" },
];

function newView() {
  return {
    id: `v_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type: "absolute",
    tickerA: "",
    tickerB: "",
    q: 8,
    confidence: 50,
  };
}

export default function BLViewsEditor({ tickers, views, onChange }) {
  const tickerOptions = (Array.isArray(tickers) ? tickers : [])
    .filter((t) => t && t.ticker)
    .map((t) => ({ value: t.ticker, label: t.ticker }));

  if (!isValidBLViewsShape(views)) {
    return (
      <MalformedConfigRepair
        message={T.optimize.blInvalidConfig}
        actionLabel={T.optimize.blResetViews}
        onReset={() => onChange([])}
      />
    );
  }

  const updateRow = (idx, patch) => {
    const next = [...views];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };
  const addRow = () => onChange([...views, newView()]);
  const removeRow = (idx) => onChange(views.filter((_, i) => i !== idx));

  if (tickerOptions.length === 0) {
    return (
      <div style={{ color: C.textDim, fontSize: 12, ...sans, padding: "4px 0" }}>
        {T.optimize.blNoTickers}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {views.map((v, idx) => {
        const isRelative = v.type === "relative";
        return (
          <div
            key={v.id}
            style={{
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: "8px 10px",
              background: C.inputBg,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <Select
                value={v.type}
                onChange={(value) => updateRow(idx, { type: value })}
                options={VIEW_TYPES.map((vt) => ({
                  value: vt.value,
                  label: T.optimize[vt.labelKey],
                }))}
              />
              <button
                onClick={() => removeRow(idx)}
                title={T.common.remove}
                style={{
                  background: "transparent",
                  border: `1px solid ${C.border}`,
                  color: C.textDim,
                  padding: "2px 8px",
                  borderRadius: 4,
                  cursor: "pointer",
                  fontSize: 12,
                  ...sans,
                }}
              >
                {"\u2716"}
              </button>
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <Select
                value={v.tickerA}
                onChange={(value) =>
                  updateRow(idx, {
                    tickerA: value,
                    ...(value === v.tickerB ? { tickerB: "" } : {}),
                  })
                }
                options={[
                  { value: "", label: `\u2014 ${T.common.select} \u2014` },
                  ...tickerOptions,
                ]}
              />
              {isRelative && (
                <>
                  <span style={{ color: C.textDim, ...sans, fontSize: 12 }}>
                    {T.optimize.blOutperformsBy}
                  </span>
                  <Select
                    value={v.tickerB}
                    onChange={(value) => updateRow(idx, { tickerB: value })}
                    options={[
                      { value: "", label: `\u2014 ${T.common.select} \u2014` },
                      ...tickerOptions.filter((option) => option.value !== v.tickerA),
                    ]}
                  />
                </>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <div style={{ flex: 1 }}>
                <Label>{isRelative ? T.optimize.blOutperfBy : T.optimize.blExpectedReturn}</Label>
                <NumInput
                  value={v.q}
                  ariaLabel={isRelative ? T.optimize.blOutperfBy : T.optimize.blExpectedReturn}
                  onChange={(value) => updateRow(idx, { q: Math.max(-100, Math.min(100, value)) })}
                  suffix="%"
                  step={0.5}
                  min={-100}
                  max={100}
                />
              </div>
              <div style={{ flex: 1 }}>
                <Label>{T.optimize.blConfidence}</Label>
                <NumInput
                  value={v.confidence}
                  ariaLabel={T.optimize.blConfidence}
                  onChange={(value) =>
                    updateRow(idx, {
                      confidence: Math.max(1, Math.min(99, value)),
                    })
                  }
                  suffix="%"
                  step={5}
                  min={1}
                  max={99}
                />
              </div>
            </div>
          </div>
        );
      })}
      <button
        onClick={addRow}
        style={{
          ...mono,
          fontSize: 12,
          padding: "6px 10px",
          color: C.accent,
          background: "transparent",
          border: `1px dashed ${C.border}`,
          borderRadius: 6,
          cursor: "pointer",
        }}
      >
        {`+ ${T.optimize.blAddView}`}
      </button>
      {views.length === 0 && (
        <div style={{ color: C.textDim, fontSize: 12, ...sans, padding: "2px 0" }}>
          {T.optimize.blEmptyHint}
          <InfoTip text={T.optInfo.blViews} />
        </div>
      )}
    </div>
  );
}
