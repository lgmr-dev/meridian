import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "./InfoTip";

export default function DataWindowNote({ dataWindow }) {
  if (!dataWindow) return null;
  return (
    <div
      data-testid="data-window-note"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 12,
        rowGap: 4,
        marginBottom: 16,
        fontSize: 13,
        lineHeight: "24px",
        color: C.textDim,
        ...sans,
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", fontWeight: 510 }}>
        {T.common.dataWindowLabel}
        <InfoTip text={T.common.dataWindowInfo} label={T.common.dataWindowLabel} />
      </span>
      <span style={{ display: "inline-flex", flexWrap: "wrap", columnGap: 12, ...mono }}>
        <span style={{ color: C.text, whiteSpace: "nowrap" }}>{dataWindow.range}</span>
        <span style={{ whiteSpace: "nowrap" }}>{dataWindow.months}</span>
      </span>
      {dataWindow.estimatedCpiMessage && <span>{dataWindow.estimatedCpiMessage}</span>}
      {dataWindow.outdated && (
        <span role="status" style={{ color: C.accent2 }}>
          {"⚠"} <span style={{ fontWeight: 590 }}>{T.common.dataWindowOutdatedLabel}.</span>{" "}
          {dataWindow.outdatedMessage}
        </span>
      )}
    </div>
  );
}
