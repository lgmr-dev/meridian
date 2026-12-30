import { useMemo, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { C, mono, sans, W, categoricalColors } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { formatPercent } from "./formatPercent";
import {
  assetClassEntries,
  buildAssetClassAllocation,
  buildAssetClassBreakdownData,
} from "./assetClassAllocation";

export const ASSET_CLASS_ALLOCATION_VISIBLE_KEY =
  "meridian:networth:layout:assetClassAllocationVisible";
export const ASSET_CLASS_ALLOCATION_LEGACY_VISIBILITY_KEY =
  "meridian:networth:layout:assetClassAllocationChartsVisible";

const GLOBAL_CHART_KEY = "global";

export function readLegacyAllocationVisibleDefault() {
  try {
    const raw = localStorage.getItem(ASSET_CLASS_ALLOCATION_LEGACY_VISIBILITY_KEY);
    if (raw && JSON.parse(raw) === true) return true;
  } catch {}
  return false;
}

function cardTitleStyle() {
  return {
    fontSize: 13,
    letterSpacing: "normal",
    color: C.textDim,
    marginBottom: 8,
    ...mono,
  };
}

function chartCardStyle() {
  return {
    background: C.panel,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    padding: 16,
    display: "grid",
    gap: 10,
  };
}

function fmtCur(v, currency, privacy) {
  if (privacy) return "\u2022\u2022\u2022";
  if (v == null || !Number.isFinite(Number(v))) return "\u2014";
  const compact = Math.abs(Number(v)) >= 1000;
  return new Intl.NumberFormat(getActiveLocale(), {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 1 : 0,
    maximumFractionDigits: compact ? 1 : 0,
  }).format(Number(v));
}

function fmtPct(v) {
  return formatPercent(v);
}

function template(str, replacements) {
  return Object.entries(replacements).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value)),
    str || ""
  );
}

function allocationCopy(key, fallback) {
  return T.netWorth.assetClassAllocation?.[key] || fallback;
}

function chartIdFor(key) {
  return String(key)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function ownerChartKey(owner) {
  return `owner:${owner}`;
}

function ChartTooltip({ active, payload, currency, privacy }) {
  if (!active || !payload?.length) return null;
  const entry = payload[0]?.payload;
  if (!entry) return null;
  return (
    <div
      style={{
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        padding: "6px 8px",
        color: C.text,
        fontSize: 12,
        ...mono,
      }}
    >
      <div style={{ color: C.text, fontWeight: W.strong, marginBottom: 3, ...sans }}>
        {entry.displayName || entry.name}
      </div>
      <div style={{ color: C.text, fontWeight: W.ui }}>
        {fmtCur(entry.value, currency, privacy)}
      </div>
      <div style={{ color: C.textDim, fontSize: 11, fontWeight: W.read, marginTop: 1 }}>
        {fmtPct(entry.pct)}
      </div>
    </div>
  );
}

function Legend({ slices, palette, currency, privacy, activeIdentity, setActiveIdentity }) {
  return (
    <div
      style={{
        display: "grid",
        gap: 3,
        flex: "1 1 220px",
        minWidth: 0,
        maxWidth: 260,
      }}
    >
      {slices.map((slice) => {
        const isActive = activeIdentity === slice.identity;
        const isDimmed = activeIdentity && !isActive;
        return (
          <div
            key={slice.identity}
            onMouseEnter={() => setActiveIdentity(slice.identity)}
            onMouseLeave={() => setActiveIdentity(null)}
            style={{
              display: "grid",
              gridTemplateColumns:
                "16px minmax(0, max-content) minmax(12px, 1fr) minmax(56px, max-content) minmax(44px, max-content)",
              columnGap: 0,
              alignItems: "baseline",
              fontSize: 12,
              padding: "3px 4px",
              border: `1px solid ${isActive ? C.border : "transparent"}`,
              borderRadius: 4,
              background: isActive ? C.accent + "12" : "transparent",
              opacity: isDimmed ? 0.48 : 1,
              cursor: "default",
              ...mono,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                alignSelf: "center",
                background: palette[slice.colorIndex % palette.length] || C.accent,
              }}
            />
            <span style={{ color: C.text, minWidth: 0, overflowWrap: "anywhere", ...sans }}>
              {slice.displayName || slice.name}
            </span>
            <span style={{ gridColumn: 4, textAlign: "right", color: C.text, fontWeight: W.ui }}>
              {fmtCur(slice.value, currency, privacy)}
            </span>
            <span
              style={{
                gridColumn: 5,
                textAlign: "right",
                color: C.textDim,
                fontSize: 11,
                marginLeft: 10,
              }}
            >
              {fmtPct(slice.pct)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function AllocationChart({ title, allocation, currency, privacy }) {
  const [activeIdentity, setActiveIdentity] = useState(null);
  const palette = categoricalColors(allocation.colorCount || allocation.slices.length);
  const netLabel = allocationCopy(
    "chartedVsNet",
    "Charted {charted} gross assets · net worth {net}"
  );
  const noPositive = allocationCopy("noPositive", "No positive asset classes to chart.");
  const hasNetDifference =
    allocation.netTotal != null && Math.abs(allocation.chartedTotal - allocation.netTotal) > 0.01;
  const nameCounts = new Map();
  for (const slice of allocation.slices) {
    nameCounts.set(slice.name, (nameCounts.get(slice.name) || 0) + 1);
  }
  const slices = allocation.slices.map((slice) => {
    if ((nameCounts.get(slice.name) || 0) < 2) return { ...slice, displayName: slice.name };
    const qualifierKey =
      slice.kind === "cash"
        ? "cashQualifier"
        : slice.kind === "uncategorized"
          ? "uncategorizedQualifier"
          : "userClassQualifier";
    const qualifierFallback =
      slice.kind === "cash"
        ? "{name} — cash balance"
        : slice.kind === "uncategorized"
          ? "{name} — uncategorized fallback"
          : "{name} — user class";
    return {
      ...slice,
      displayName: template(allocationCopy(qualifierKey, qualifierFallback), {
        name: slice.name,
      }),
    };
  });

  return (
    <div
      data-testid={`asset-allocation-chart-${title}`}
      style={{ minWidth: 0, display: "grid", gap: 8 }}
    >
      {slices.length === 0 ? (
        <div style={{ color: C.muted, fontSize: 12, ...mono }}>{noPositive}</div>
      ) : (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 14,
            alignItems: "center",
            justifyContent: "center",
            width: "100%",
            maxWidth: 520,
            margin: "0 auto",
          }}
        >
          <div
            role="img"
            aria-label={
              privacy
                ? `${title} ${allocationCopy("grossAssets", "gross assets")}`
                : `${title} ${fmtCur(allocation.chartedTotal, currency, false)} ${allocationCopy(
                    "grossAssets",
                    "gross assets"
                  )}`
            }
            style={{ width: "100%", height: 148, flex: "0 0 148px", maxWidth: 148 }}
          >
            <ResponsiveContainer>
              <PieChart accessibilityLayer={false}>
                <Pie
                  rootTabIndex={-1}
                  data={slices}
                  dataKey="value"
                  nameKey="displayName"
                  innerRadius={44}
                  outerRadius={66}
                  paddingAngle={0}
                  stroke={C.panel}
                  strokeWidth={0.5}
                  isAnimationActive={false}
                  onMouseEnter={(_, index) => setActiveIdentity(slices[index]?.identity || null)}
                  onMouseLeave={() => setActiveIdentity(null)}
                >
                  {slices.map((slice) => {
                    const isActive = activeIdentity === slice.identity;
                    const isDimmed = activeIdentity && !isActive;
                    return (
                      <Cell
                        key={slice.identity}
                        fill={palette[slice.colorIndex % palette.length] || C.accent}
                        opacity={isDimmed ? 0.35 : 1}
                        stroke={C.panel}
                        strokeWidth={0.5}
                      />
                    );
                  })}
                </Pie>
                <Tooltip
                  isAnimationActive={false}
                  content={<ChartTooltip currency={currency} privacy={privacy} />}
                  cursor={false}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <Legend
            slices={slices}
            palette={palette}
            currency={currency}
            privacy={privacy}
            activeIdentity={activeIdentity}
            setActiveIdentity={setActiveIdentity}
          />
        </div>
      )}
      {hasNetDifference && (
        <div style={{ color: C.muted, fontSize: 11, ...mono }}>
          {template(netLabel, {
            charted: fmtCur(allocation.chartedTotal, currency, privacy),
            net: fmtCur(allocation.netTotal, currency, privacy),
          })}
        </div>
      )}
    </div>
  );
}

function warningText(allocation, currency, privacy) {
  const warnings = [];
  if (allocation.negativeRows.length > 0) {
    warnings.push(
      template(
        allocationCopy(
          "liabilitiesOmitted",
          "Negative classes are excluded from donut geometry; charts show gross-positive assets only ({amount})."
        ),
        {
          amount: fmtCur(allocation.negativeTotal, currency, privacy),
        }
      )
    );
  }
  if (allocation.fxMissingRows.length > 0) {
    warnings.push(
      template(
        allocationCopy("fxOmitted", "Some values are excluded because FX is missing: {classes}."),
        {
          classes: allocation.fxMissingRows.map((row) => row.name).join(", "),
        }
      )
    );
  }
  return warnings;
}

function AllocationCard({ chartKey, title, allocation, currency, privacy, notes = [] }) {
  const chartId = chartIdFor(chartKey);
  const warnings = warningText(allocation, currency, privacy);
  return (
    <div style={{ minWidth: 0, display: "grid", gridTemplateRows: "auto 1fr", gap: 0 }}>
      <div style={cardTitleStyle()}>{title}</div>
      <div
        id={`asset-allocation-card-${chartId}`}
        data-testid={`asset-allocation-section-${chartId}`}
        style={chartCardStyle()}
      >
        <AllocationChart
          title={title}
          allocation={allocation}
          currency={currency}
          privacy={privacy}
        />
        {(notes.length > 0 || warnings.length > 0) && (
          <div
            data-testid={`asset-allocation-notes-${chartId}`}
            style={{ display: "grid", gap: 3, color: C.textDim, fontSize: 11, ...mono }}
          >
            {[...notes, ...warnings].map((note) => (
              <div key={note}>{note}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function AssetClassAllocationPanel({
  snap,
  currencies,
  categoryAssetClasses,
  baseCurrency,
  groupTagWeights,
  privacy,
  visible = false,
}) {
  const primaryCur = currencies?.[0] || baseCurrency || "EUR";
  const uncategorizedLabel = T.netWorth.assetClassBreakdown.uncategorized;
  const cashLabel = T.netWorth.holdings.cash || "Cash";
  const classData = useMemo(
    () =>
      buildAssetClassBreakdownData({
        snap,
        currencies,
        categoryAssetClasses,
        baseCurrency,
        labels: {
          uncategorized: uncategorizedLabel,
          cash: cashLabel,
        },
      }),
    [snap, currencies, categoryAssetClasses, baseCurrency, uncategorizedLabel, cashLabel]
  );
  const entries = useMemo(
    () => assetClassEntries(classData, uncategorizedLabel),
    [classData, uncategorizedLabel]
  );
  const allocation = useMemo(
    () =>
      buildAssetClassAllocation({
        classData,
        entries,
        snap,
        currency: primaryCur,
        groupTagWeights,
      }),
    [classData, entries, snap, primaryCur, groupTagWeights]
  );

  if (!visible || entries.length === 0) return null;

  const unassigned = allocation.unassigned;
  const showUnassigned =
    Math.abs(unassigned.netTotal || 0) > 0.01 ||
    Math.abs(unassigned.chartedTotal || 0) > 0.01 ||
    Math.abs(unassigned.negativeTotal || 0) > 0.01 ||
    unassigned.invalidRows.length > 0 ||
    unassigned.fxMissingRows.length > 0;
  const firstOwner = allocation.owners[0]?.owner;
  const unassignedNote = showUnassigned
    ? template(
        allocationCopy(
          "unassignedFootnote",
          "Unassigned ownership: net {net}; gross assets {gross}; liabilities {liabilities}. Not shown as a user chart."
        ),
        {
          net: fmtCur(unassigned.netTotal, primaryCur, privacy),
          gross: fmtCur(unassigned.chartedTotal, primaryCur, privacy),
          liabilities: fmtCur(unassigned.negativeTotal, primaryCur, privacy),
        }
      )
    : null;
  const globalNotes = unassignedNote && !firstOwner ? [unassignedNote] : [];

  return (
    <div
      data-testid="asset-allocation-panel"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))",
        gap: 16,
        width: "100%",
        alignItems: "stretch",
        marginTop: 24,
        marginBottom: 24,
      }}
    >
      <AllocationCard
        chartKey={GLOBAL_CHART_KEY}
        title={allocationCopy("globalTitle", "GLOBAL ASSET CLASS ALLOCATION")}
        allocation={allocation.global}
        currency={primaryCur}
        privacy={privacy}
        notes={globalNotes}
      />
      {allocation.owners.map((owner) => (
        <AllocationCard
          key={owner.owner}
          chartKey={ownerChartKey(owner.owner)}
          title={template(allocationCopy("ownerTitle", "{owner} ASSET CLASS ALLOCATION"), {
            owner: owner.owner,
          })}
          allocation={owner}
          currency={primaryCur}
          privacy={privacy}
          notes={owner.owner === firstOwner && unassignedNote ? [unassignedNote] : []}
        />
      ))}
    </div>
  );
}
