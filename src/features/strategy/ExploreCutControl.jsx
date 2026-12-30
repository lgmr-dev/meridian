import { C, mono } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../../components/ui/InfoTip";

export default function ExploreCutControl({
  target,
  actual,
  maximum,
  inspected,
  autoSelected,
  onChange,
  onRestore,
}) {
  const tt = T.explore;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div style={{ ...mono, fontSize: 13, color: C.text }}>
          <label htmlFor="explore-cut">
            {tt.inspectClusters} <strong>k = {target}</strong>
          </label>
          <InfoTip label={tt.inspectClusters} text={T.exploreInfo.inspectClusters} />
        </div>
        <input
          id="explore-cut"
          type="range"
          min="1"
          max={maximum}
          step="1"
          value={target}
          aria-label={tt.inspectClusters}
          aria-valuetext={tt.cutValue.replace("{target}", target).replace("{actual}", actual)}
          onChange={(event) => onChange(Number(event.target.value))}
          style={{
            flex: "1 1 160px",
            minWidth: 0,
            maxWidth: 400,
            minHeight: 32,
            accentColor: C.accent,
          }}
        />
        <button
          type="button"
          disabled={!inspected}
          onClick={onRestore}
          style={{
            ...mono,
            fontSize: 12,
            padding: "6px 10px",
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            background: "transparent",
            color: inspected ? C.accent : C.muted,
            cursor: inspected ? "pointer" : "default",
          }}
        >
          {autoSelected ? tt.restoreAutoCut : tt.restoreRunCut}
        </button>
      </div>
      <div
        role="status"
        style={{ ...mono, fontSize: 12, color: C.textDim, lineHeight: 1.5, marginTop: 4 }}
      >
        {inspected ? tt.inspectingCut : tt.originalCut} {tt.sameTree}
        {actual !== target &&
          ` ${tt.tiedCut.replace("{target}", target).replace("{actual}", actual)}`}
      </div>
    </div>
  );
}
