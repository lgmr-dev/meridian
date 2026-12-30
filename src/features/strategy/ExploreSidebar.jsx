import { useState, useEffect } from "react";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import { API } from "../../constants";
import NumInput from "../../components/ui/NumInput";
import Select from "../../components/ui/Select";
import Section from "../../components/ui/Section";
import InfoTip from "../../components/ui/InfoTip";
import DenominationToggle from "../../components/ui/DenominationToggle";
import {
  effectiveCategorySelection,
  effectiveRepresentativeMethod,
  isValidRepresentativeMethod,
} from "./useExploreConfig";
import { isValidExploreCategoriesShape } from "./strategyConfigShapes";
import MalformedConfigRepair from "../../components/ui/MalformedConfigRepair";
import { useReportFieldValidity } from "../../components/ui/FormValidity";
import { exploreCategoryLabel } from "./exploreCategoryLabels";

export default function ExploreSidebar({ cfg, upd, denomination = "USD", onDenominationChange }) {
  const [universe, setUniverse] = useState(null);
  const [universeError, setUniverseError] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API}/api/etf-universe`)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data) => {
        if (!cancelled) setUniverse(data.categories);
      })
      .catch((fetchError) => {
        if (!cancelled) {
          setUniverseError(
            `${T.explore?.universeLoadError || "Could not load the ETF universe"}: ${fetchError.message}`
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const categories = universe ? Object.keys(universe) : [];
  const categoriesShapeValid = isValidExploreCategoriesShape(cfg.categories);
  useReportFieldValidity(categoriesShapeValid);
  const representativeMethodValid = isValidRepresentativeMethod(cfg);
  useReportFieldValidity(representativeMethodValid);
  const selectionMode = effectiveCategorySelection(cfg);
  const allSelected = selectionMode === "all";
  const noneSelected = selectionMode === "none";
  const tt = T.explore || {};
  const info = T.exploreInfo || {};

  const toggleCategory = (cat) => {
    if (allSelected) {
      upd(
        "categories",
        categories.filter((c) => c !== cat)
      );
      upd("categorySelection", "selected");
    } else if (noneSelected) {
      upd("categories", [cat]);
      upd("categorySelection", "selected");
    } else if (cfg.categories.includes(cat)) {
      const next = cfg.categories.filter((c) => c !== cat);
      upd("categories", next);
      upd("categorySelection", next.length === 0 ? "none" : "selected");
    } else {
      const next = [...cfg.categories, cat];
      upd("categories", next.length === categories.length ? [] : next);
      upd("categorySelection", next.length === categories.length ? "all" : "selected");
    }
  };

  const selectAll = () => {
    upd("categories", []);
    upd("categorySelection", "all");
  };
  const selectNone = () => {
    upd("categories", []);
    upd("categorySelection", "none");
  };

  const totalEtfs = categoriesShapeValid
    ? categories.reduce((sum, cat) => {
        const selected =
          allSelected || (selectionMode === "selected" && cfg.categories.includes(cat));
        return sum + (selected && universe ? universe[cat]?.length || 0 : 0);
      }, 0)
    : 0;

  return (
    <div
      style={{
        flex: 1,
        overflowY: "auto",
        padding: "12px 14px",
        overscrollBehavior: "contain",
      }}
    >
      <Section title={tt.categories || "ASSET CLASSES"} info={info.assetClasses}>
        {universeError && (
          <div role="alert" style={{ color: C.danger, fontSize: 12, marginBottom: 8, ...mono }}>
            {universeError}
          </div>
        )}
        {!categoriesShapeValid ? (
          <MalformedConfigRepair
            message={tt.categoriesInvalidConfig}
            actionLabel={tt.categoriesReset}
            onReset={() => {
              upd("categories", []);
              upd("categorySelection", "all");
            }}
          />
        ) : (
          <>
            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <button
                type="button"
                onClick={selectAll}
                style={{
                  flex: 1,
                  padding: "4px 0",
                  background: allSelected ? C.accent + "20" : "none",
                  border: `1px solid ${allSelected ? C.accent : C.border}`,
                  borderRadius: 6,
                  color: allSelected ? C.accent : C.textDim,
                  fontSize: 12,
                  cursor: "pointer",
                  ...mono,
                }}
              >
                {tt.selectAll || "All"}
              </button>
              <button
                type="button"
                onClick={selectNone}
                style={{
                  flex: 1,
                  padding: "4px 0",
                  background: noneSelected ? C.accent + "20" : "none",
                  border: `1px solid ${noneSelected ? C.accent : C.border}`,
                  borderRadius: 6,
                  color: noneSelected ? C.accent : C.textDim,
                  fontSize: 12,
                  cursor: "pointer",
                  ...mono,
                }}
              >
                {tt.selectNone || "None"}
              </button>
            </div>

            {categories.map((cat) => {
              const checked =
                allSelected || (selectionMode === "selected" && cfg.categories.includes(cat));
              const count = universe?.[cat]?.length || 0;
              return (
                <div key={cat} style={{ display: "flex", alignItems: "center" }}>
                  <label
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "3px 0",
                      cursor: "pointer",
                      fontSize: 13,
                      color: checked ? C.text : C.muted,
                      ...mono,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCategory(cat)}
                      style={{ accentColor: C.accent, margin: 0, width: 24, height: 24 }}
                    />
                    <span style={{ flex: 1 }}>{exploreCategoryLabel(cat)}</span>
                    <span style={{ fontSize: 11, color: C.muted }}>{count}</span>
                  </label>
                  <InfoTip
                    label={exploreCategoryLabel(cat)}
                    text={tt.categoryInfo
                      .replace("{count}", count)
                      .replace("{category}", exploreCategoryLabel(cat))}
                  />
                </div>
              );
            })}

            {universe && (
              <div
                style={{
                  fontSize: 12,
                  color: C.textDim,
                  ...mono,
                  marginTop: 8,
                  borderTop: `1px solid ${C.border}`,
                  paddingTop: 4,
                }}
              >
                {(tt.etfsSelected || "{count} ETFs selected").replace("{count}", totalEtfs)}
              </div>
            )}
          </>
        )}
      </Section>

      <Section title={T.common.denomination || "Denomination"}>
        <DenominationToggle value={denomination} onChange={onDenominationChange} />
      </Section>

      <Section title={tt.settings || "SETTINGS"}>
        <Select
          label={tt.representativeMethod}
          info={info.representativeMethod}
          value={representativeMethodValid ? effectiveRepresentativeMethod(cfg) : ""}
          onChange={(v) => upd("representativeMethod", v)}
          options={[
            ...(!representativeMethodValid ? [{ value: "", label: tt.chooseRepresentative }] : []),
            { value: "correlation", label: tt.representative },
            { value: "most_traded", label: tt.mostTraded },
          ]}
        />
        {!representativeMethodValid && (
          <div role="alert" style={{ color: C.danger, fontSize: 12, marginBottom: 8 }}>
            {tt.chooseRepresentative}
          </div>
        )}
        <NumInput
          label={tt.minHistory || "Min History (years)"}
          info={info.minHistory}
          value={cfg.minHistoryYears}
          onChange={(v) => upd("minHistoryYears", v)}
          min={1}
          max={30}
          step={1}
        />

        <button
          type="button"
          onClick={() => setShowAdvanced((p) => !p)}
          style={{
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: "6px 0",
            fontSize: 12,
            color: C.muted,
            ...mono,
            display: "flex",
            alignItems: "center",
            gap: 4,
            letterSpacing: "normal",
          }}
        >
          <span style={{ fontSize: 8 }}>{showAdvanced ? "\u25BC" : "\u25B6"}</span>
          {tt.advanced || "Advanced"}
        </button>

        {showAdvanced && (
          <div style={{ paddingLeft: 4 }}>
            <Select
              label={tt.linkageMethod || "Linkage Method"}
              info={info.linkageMethod}
              value={cfg.linkageMethod}
              onChange={(v) => upd("linkageMethod", v)}
              options={[
                { value: "ward", label: tt.ward || "Ward (recommended)" },
                { value: "complete", label: tt.complete || "Complete" },
                { value: "average", label: tt.average || "Average" },
              ]}
            />

            <NumInput
              label={tt.nClusters || "Clusters"}
              info={info.nClusters}
              value={cfg.nClusters}
              onChange={(v) => upd("nClusters", v)}
              min={0}
              max={30}
              step={1}
            />
            {cfg.nClusters === 0 && (
              <div
                style={{ fontSize: 11, color: C.muted, ...mono, marginTop: -8, marginBottom: 12 }}
              >
                {tt.autoGap || "Auto (validated hierarchy)"}
              </div>
            )}

            {cfg.nClusters === 0 && (
              <NumInput
                label={tt.maxClusters || "Max Clusters"}
                info={info.maxClusters}
                value={cfg.maxClusters}
                onChange={(v) => upd("maxClusters", v)}
                min={2}
                max={30}
                step={1}
              />
            )}

            <NumInput
              label={tt.stabilitySamples || "Stability Samples"}
              info={
                info.stabilitySamples ||
                "Number of bootstrap iterations for cluster stability analysis. Higher = more accurate but slower. Set to 0 to skip stability analysis entirely."
              }
              value={cfg.stabilityBootstrap}
              onChange={(v) => upd("stabilityBootstrap", v)}
              min={0}
              max={10000}
              step={1}
            />
          </div>
        )}
      </Section>
    </div>
  );
}
