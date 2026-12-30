import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { T } from "../../i18n";
import { C, mono } from "../../theme";
import { finiteElbowEvidence } from "./hierarchyValidationEvidence";

const visuallyHidden = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

const panelStyle = {
  margin: "0 0 24px",
  padding: "16px 16px 12px",
  background: C.panel,
  border: `1px solid ${C.border}`,
  borderRadius: 8,
  minWidth: 0,
};

function percent(value, digits = 1) {
  return Number.isFinite(value) ? `${formatFixed(value * 100, digits)}%` : "\u2014";
}

function statusText(tt, status) {
  const labels = {
    selected: tt.elbowStatusSelected || "Supported by dependent-history Monte Carlo",
    no_observed_elbow: tt.elbowStatusNoObserved || "No positive observed elbow",
    cap_unstable: tt.elbowStatusCapUnstable || "Elbow changes with the search bound",
    bootstrap_unavailable:
      tt.elbowStatusBootstrapUnavailable || "Dependent-history Monte Carlo unavailable",
    bootstrap_unstable:
      tt.elbowStatusBootstrapUnstable || "Dependent-history support is insufficient",
  };
  return labels[status] || tt.elbowStatusUnverified || "Validation status unavailable";
}

function Metric({ label, value }) {
  return (
    <div style={{ padding: "8px 10px", background: C.bg, borderRadius: 6, minWidth: 0 }}>
      <div style={{ color: C.textDim, fontSize: 10, marginBottom: 2, ...mono }}>{label}</div>
      <div style={{ color: C.text, fontSize: 13, overflowWrap: "anywhere", ...mono }}>{value}</div>
    </div>
  );
}

export default function ElbowValidationChart({ hierarchyDiagnostic, elbowValidation }) {
  const tt = T.explore || {};
  const evidence = useMemo(
    () => finiteElbowEvidence(hierarchyDiagnostic, elbowValidation),
    [hierarchyDiagnostic, elbowValidation]
  );
  const title = tt.elbowDiagnosticTitle || "HIERARCHY MONTE CARLO VALIDATION";
  if (!evidence) {
    return (
      <figure role="status" aria-label={title} style={panelStyle}>
        <figcaption>
          <div style={{ fontSize: 13, color: C.text, fontWeight: 590, ...mono }}>{title}</div>
          <div
            style={{
              marginTop: 4,
              maxWidth: "75ch",
              color: C.textDim,
              fontSize: 12,
              lineHeight: 1.55,
            }}
          >
            {tt.elbowDiagnosticUnavailable ||
              "This result does not contain complete, internally consistent elbow-validation evidence. Run Explore again."}
          </div>
        </figcaption>
      </figure>
    );
  }

  const { curve, diagnostic, capAudit, validation, candidates } = evidence;
  const status = statusText(tt, validation?.status);
  const candidate = Number.isInteger(diagnostic.candidate_k)
    ? `k=${diagnostic.candidate_k}`
    : "\u2014";
  const support = validation
    ? `${validation.support_count}/${validation.bootstrap_samples} (${percent(validation.support_rate)})`
    : "\u2014";
  const lowerBound = validation
    ? `${percent(validation.support_confidence_lower)} / ${percent(validation.required_support_probability)}`
    : "\u2014";
  const curveLabel = (
    tt.elbowCurveLabel || "Elbow bend diagnostic. Candidate {candidate}."
  ).replace("{candidate}", candidate);
  const distributionLabel =
    tt.elbowDistributionLabel || "Cluster-count candidates across bootstrap histories.";

  return (
    <figure style={panelStyle}>
      <figcaption style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 13, color: C.text, fontWeight: 590, ...mono }}>{title}</div>
        <div
          style={{
            marginTop: 4,
            maxWidth: "85ch",
            color: C.textDim,
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          {tt.elbowDiagnosticRule ||
            "Auto accepts an elbow only when it stays in the same neighborhood across nested search bounds and its one-sided 95% bootstrap lower bound exceeds 50%."}{" "}
          {status}.
        </div>
      </figcaption>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
          gap: 8,
          marginBottom: 14,
        }}
      >
        <Metric label={tt.elbowObservedCandidate || "Observed candidate"} value={candidate} />
        <Metric
          label={tt.elbowSearchCaps || "Agreeing search caps"}
          value={`${capAudit.filter((entry) => entry.location_agrees).length}/${capAudit.length}`}
        />
        <Metric label={tt.elbowHistorySupport || "History support"} value={support} />
        <Metric label={tt.elbowLowerBound || "95% lower bound / required"} value={lowerBound} />
      </div>

      <div role="img" aria-label={curveLabel} style={{ width: "100%", height: 220 }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            accessibilityLayer={false}
            data={curve}
            margin={{ top: 8, right: 16, bottom: 8, left: 4 }}
          >
            <CartesianGrid stroke={C.border} strokeDasharray="3 3" />
            <XAxis
              dataKey="k"
              type="number"
              domain={["dataMin", "dataMax"]}
              allowDecimals={false}
              tick={{ fill: C.textDim, fontSize: 12, ...mono }}
              label={{ value: "k", position: "insideBottomRight", fill: C.textDim, fontSize: 12 }}
            />
            <YAxis
              width={52}
              tick={{ fill: C.textDim, fontSize: 12, ...mono }}
              tickFormatter={(value) => formatFixed(Number(value), 2)}
            />
            <Tooltip
              isAnimationActive={false}
              itemSorter={null}
              contentStyle={{
                background: C.panel,
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: C.text,
                fontSize: 12,
                ...mono,
              }}
              formatter={(value) => [
                formatFixed(Number(value), 4),
                tt.elbowBend || "Bend above chord",
              ]}
              labelFormatter={(k) => `k = ${k}`}
            />
            <Line
              type="linear"
              dataKey="bend"
              name={tt.elbowBend || "Bend above chord"}
              stroke={C.iris}
              strokeWidth={2}
              dot={{ r: 2, fill: C.iris }}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {candidates.length > 0 && (
        <div
          role="img"
          aria-label={distributionLabel}
          style={{ width: "100%", height: 180, marginTop: 12 }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              accessibilityLayer={false}
              data={candidates}
              margin={{ top: 8, right: 16, bottom: 8, left: 4 }}
            >
              <CartesianGrid stroke={C.border} strokeDasharray="3 3" />
              <XAxis dataKey="candidate" tick={{ fill: C.textDim, fontSize: 12, ...mono }} />
              <YAxis
                allowDecimals={false}
                width={52}
                tick={{ fill: C.textDim, fontSize: 12, ...mono }}
              />
              <Tooltip
                isAnimationActive={false}
                itemSorter={null}
                cursor={{ fill: C.accent3 + "12" }}
                contentStyle={{
                  background: C.panel,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  color: C.text,
                  fontSize: 12,
                  ...mono,
                }}
              />
              <Bar
                dataKey="count"
                name={tt.elbowBootstrapHistories || "Bootstrap histories"}
                fill={C.accent3}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <table style={visuallyHidden}>
        <caption>{curveLabel}</caption>
        <thead>
          <tr>
            <th>k</th>
            <th>{tt.elbowBend || "Bend above chord"}</th>
          </tr>
        </thead>
        <tbody>
          {curve.map((point) => (
            <tr key={point.k}>
              <td>{point.k}</td>
              <td>{formatFixed(point.bend, 4)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table style={visuallyHidden}>
        <caption>{distributionLabel}</caption>
        <thead>
          <tr>
            <th>{tt.elbowCandidate || "Candidate"}</th>
            <th>{tt.elbowBootstrapHistories || "Bootstrap histories"}</th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((entry) => (
            <tr key={entry.candidate}>
              <td>{entry.candidate}</td>
              <td>{entry.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table style={visuallyHidden}>
        <caption>{tt.elbowCapAudit || "Nested search-bound audit"}</caption>
        <thead>
          <tr>
            <th>{tt.maxClusters || "Max clusters"}</th>
            <th>{tt.elbowCandidate || "Candidate"}</th>
            <th>{tt.elbowLocationAgrees || "Location agrees"}</th>
          </tr>
        </thead>
        <tbody>
          {capAudit.map((entry) => (
            <tr key={entry.max_k}>
              <td>{entry.max_k}</td>
              <td>{entry.candidate_k ?? "\u2014"}</td>
              <td>{String(entry.location_agrees)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
