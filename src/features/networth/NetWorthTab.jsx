import React, { useEffect, useMemo } from "react";
import { T } from "../../i18n";
import { useNetWorthConfig } from "./useNetWorthConfig";
import ResizableSidebar from "../../components/ui/ResizableSidebar";
import NetWorthSidebar from "./NetWorthSidebar";
import NetWorthContent from "./NetWorthContent";
import usePersistedState from "../../hooks/usePersistedState";
import {
  ASSET_CLASS_ALLOCATION_VISIBLE_KEY,
  readLegacyAllocationVisibleDefault,
} from "./AssetClassAllocationPanel";
import {
  defaultColumnOrder,
  defaultColumnVisibility,
  isColumnVisible,
  resolveColumnOrder,
} from "./columnLayout";
import "./networth.css";

const EMPTY_SNAPSHOTS = [];
const COLUMN_ORDER_KEY = "meridian:networth:layout:columnOrder";
const COLUMN_VISIBILITY_KEY = "meridian:networth:layout:columnVisibility";
const LEGACY_AGGREGATE_KEYS = {
  "agg:costBasis": "meridian:networth:layout:showAggregateCostBasis",
  "agg:value": "meridian:networth:layout:showAggregateValue",
  "agg:pl": "meridian:networth:layout:showAggregatePl",
};

function readStoredBoolean(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return undefined;
    const parsed = JSON.parse(raw);
    return typeof parsed === "boolean" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function legacyColumnVisibilityPatch() {
  try {
    if (localStorage.getItem(COLUMN_VISIBILITY_KEY) != null) return null;
  } catch {
    return null;
  }

  const patch = {};
  for (const [colId, legacyKey] of Object.entries(LEGACY_AGGREGATE_KEYS)) {
    const value = readStoredBoolean(legacyKey);
    if (value !== undefined) patch[colId] = value;
  }
  return Object.keys(patch).length ? patch : null;
}

function migratedColumnVisibilityDefaults() {
  return {
    ...defaultColumnVisibility(),
    ...(legacyColumnVisibilityPatch() || {}),
  };
}

export default function NetWorthTab({ privacy, onDirtyChange }) {
  const config = useNetWorthConfig();
  const displayCurrencies = config.cfg?.displayCurrencies || ["EUR"];
  const [viewingSnapshotId, setViewingSnapshotId] = usePersistedState(
    "meridian:networth:layout:viewingSnapshotId",
    null
  );
  const assetClassAllocationDefault = useMemo(() => readLegacyAllocationVisibleDefault(), []);
  const [assetClassAllocationVisible, setAssetClassAllocationVisible] = usePersistedState(
    ASSET_CLASS_ALLOCATION_VISIBLE_KEY,
    assetClassAllocationDefault
  );
  const defaultOrder = useMemo(() => defaultColumnOrder(displayCurrencies), [displayCurrencies]);
  const defaultVisibility = useMemo(() => migratedColumnVisibilityDefaults(), []);
  const [columnOrder, setColumnOrder] = usePersistedState(COLUMN_ORDER_KEY, defaultOrder);
  const [columnVisibility, setColumnVisibility] = usePersistedState(
    COLUMN_VISIBILITY_KEY,
    defaultVisibility
  );
  const sortedSnapshots = config.sortedSnapshots || EMPTY_SNAPSHOTS;
  useEffect(() => {
    onDirtyChange?.(Boolean(config.isDirty));
  }, [config.isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    const patch = legacyColumnVisibilityPatch();
    if (!patch) return;
    setColumnVisibility((prev) => ({
      ...defaultColumnVisibility(),
      ...prev,
      ...patch,
    }));
  }, [setColumnVisibility]);
  const resolvedColumnOrder = useMemo(
    () => resolveColumnOrder(columnOrder, displayCurrencies),
    [columnOrder, displayCurrencies]
  );
  const setColumnVisibilityValue = React.useCallback(
    (id, value) => {
      setColumnVisibility((prev) => ({
        ...defaultColumnVisibility(),
        ...prev,
        [id]: value,
      }));
    },
    [setColumnVisibility]
  );
  const tableLayout = useMemo(
    () => ({
      order: resolvedColumnOrder,
      visibility: columnVisibility,
      setOrder: setColumnOrder,
      setVisibility: setColumnVisibility,
    }),
    [resolvedColumnOrder, columnVisibility, setColumnOrder, setColumnVisibility]
  );
  const aggregateCols = React.useMemo(
    () => ({
      showCostBasis: isColumnVisible("agg:costBasis", columnVisibility, displayCurrencies),
      showValue: isColumnVisible("agg:value", columnVisibility, displayCurrencies),
      showPl: isColumnVisible("agg:pl", columnVisibility, displayCurrencies),
    }),
    [columnVisibility, displayCurrencies]
  );
  const aggregateColHandlers = React.useMemo(
    () => ({
      setShowCostBasis: (value) => setColumnVisibilityValue("agg:costBasis", value),
      setShowValue: (value) => setColumnVisibilityValue("agg:value", value),
      setShowPl: (value) => setColumnVisibilityValue("agg:pl", value),
    }),
    [setColumnVisibilityValue]
  );
  const viewingSnapshotIdx = React.useMemo(() => {
    if (!viewingSnapshotId) return null;
    const idx = sortedSnapshots.findIndex((s) => s.id === viewingSnapshotId);
    return idx >= 0 ? idx : null;
  }, [sortedSnapshots, viewingSnapshotId]);
  const setViewingSnapshotIdx = React.useCallback(
    (nextIdxOrUpdater) => {
      setViewingSnapshotId((prevId) => {
        const prevIdx = sortedSnapshots.findIndex((s) => s.id === prevId);
        const nextIdx =
          typeof nextIdxOrUpdater === "function"
            ? nextIdxOrUpdater(prevIdx >= 0 ? prevIdx : null)
            : nextIdxOrUpdater;
        if (typeof nextIdx === "string" && nextIdx) return nextIdx;
        if (nextIdx == null || nextIdx < 0 || nextIdx >= sortedSnapshots.length) {
          return null;
        }
        return sortedSnapshots[nextIdx].id ?? null;
      });
    },
    [sortedSnapshots, setViewingSnapshotId]
  );

  return (
    <div
      className="networth-shell"
      style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden", position: "relative" }}
    >
      <ResizableSidebar
        responsive
        ariaLabel={T.netWorth.sidebarTabs.settings}
        expandLabel={T.netWorth.accountTree.expandSidebar}
        collapseLabel={T.netWorth.accountTree.collapseSidebar}
        resizeLabel={T.netWorth.accountTree.resizeSidebar}
      >
        <NetWorthSidebar
          config={config}
          aggregateCols={aggregateCols}
          aggregateColHandlers={aggregateColHandlers}
          tableLayout={tableLayout}
          assetClassAllocationVisible={assetClassAllocationVisible}
          setAssetClassAllocationVisible={setAssetClassAllocationVisible}
          privacy={privacy}
        />
      </ResizableSidebar>
      <main
        className="networth-main"
        aria-labelledby="net-worth-title"
        style={{ flex: 1, overflow: "auto", padding: "24px 28px", overscrollBehavior: "contain" }}
      >
        <h1
          id="net-worth-title"
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: "hidden",
            clip: "rect(0, 0, 0, 0)",
            whiteSpace: "nowrap",
            border: 0,
          }}
        >
          {T.netWorth.title}
        </h1>
        <NetWorthContent
          config={config}
          viewingSnapshotIdx={viewingSnapshotIdx}
          setViewingSnapshotIdx={setViewingSnapshotIdx}
          fxLoading={config.fxLoading}
          fxRefreshProgress={config.fxRefreshProgress}
          privacy={privacy}
          aggregateCols={aggregateCols}
          tableLayout={tableLayout}
          assetClassAllocationVisible={assetClassAllocationVisible}
        />
      </main>
    </div>
  );
}
