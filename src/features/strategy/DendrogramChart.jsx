import { useMemo, useRef, useState, useCallback, useEffect } from "react";
import { formatFixed } from "../../utils/localeNumber";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../../components/ui/InfoTip";
import ChartZoom, { useChartZoom } from "./ChartZoom";
import "./explore.css";

const LEAF_W = 46;
const LABEL_H = 80;
const TOP_PAD = 24;
const LEFT_PAD = 56;
const RIGHT_PAD = 16;
const AXIS_TICKS = 6;

const CLUSTER_COLORS = [
  () => C.accent,
  () => C.accent3,
  () => C.pine,
  () => C.iris,
  () => C.accent2,
  () => C.danger,
  () => C.muted,
  () => C.accent + "aa",
  () => C.accent3 + "aa",
  () => C.pine + "aa",
  () => C.iris + "aa",
  () => C.accent2 + "aa",
  () => C.danger + "aa",
  () => C.muted + "aa",
  () => C.text + "66",
];

export function clusterColor(id) {
  const idx = (((id - 1) % CLUSTER_COLORS.length) + CLUSTER_COLORS.length) % CLUSTER_COLORS.length;
  return CLUSTER_COLORS[idx]();
}

function buildTree(Z, n) {
  const nodes = [];

  for (let i = 0; i < n; i++) {
    nodes.push({ id: i, isLeaf: true, x: 0, y: 0, height: 0, leaves: [i] });
  }

  for (let i = 0; i < Z.length; i++) {
    const [leftIdx, rightIdx, dist] = Z[i];
    const left = nodes[Math.round(leftIdx)];
    const right = nodes[Math.round(rightIdx)];
    left.parentId = right.parentId = n + i;
    if (!left.isLeaf && !right.isLeaf) {
      left.nextSiblingId = right.id;
      right.previousSiblingId = left.id;
    }
    nodes.push({
      id: n + i,
      isLeaf: false,
      left,
      right,
      leaves: [...left.leaves, ...right.leaves],
      height: dist,
      x: 0,
      y: 0,
    });
  }

  return nodes;
}

function getLeafOrder(node) {
  if (node.isLeaf) return [node.id];
  return [...getLeafOrder(node.left), ...getLeafOrder(node.right)];
}

function assignPositions(node, leafPositions) {
  if (node.isLeaf) {
    node.x = leafPositions[node.id];
    return;
  }
  assignPositions(node.left, leafPositions);
  assignPositions(node.right, leafPositions);
  node.x = (node.left.x + node.right.x) / 2;
}

function assignColors(node, clusterLabels, tickerOrder) {
  if (node.isLeaf) {
    const ticker = tickerOrder[node.id];
    const cid = clusterLabels[ticker];
    node.clusterId = cid;
    return;
  }
  assignColors(node.left, clusterLabels, tickerOrder);
  assignColors(node.right, clusterLabels, tickerOrder);

  if (node.left.clusterId != null && node.left.clusterId === node.right.clusterId) {
    node.clusterId = node.left.clusterId;
  } else {
    node.clusterId = null;
  }
}

function collectSegments(node, maxHeight) {
  if (node.isLeaf) return [];
  const segments = [];

  const yTop = maxHeight - node.height;
  const yLeft = node.left.isLeaf ? maxHeight : maxHeight - node.left.height;
  const yRight = node.right.isLeaf ? maxHeight : maxHeight - node.right.height;

  segments.push({
    nodeId: node.id,
    leaves: node.left.leaves,
    x1: node.left.x,
    y1: yLeft,
    x2: node.left.x,
    y2: yTop,
    clusterId: node.left.clusterId,
  });
  segments.push({
    nodeId: node.id,
    leaves: node.right.leaves,
    x1: node.right.x,
    y1: yRight,
    x2: node.right.x,
    y2: yTop,
    clusterId: node.right.clusterId,
  });
  segments.push({
    nodeId: node.id,
    leaves: node.leaves,
    x1: node.left.x,
    y1: yTop,
    x2: node.right.x,
    y2: yTop,
    clusterId: node.clusterId,
  });

  return [
    ...segments,
    ...collectSegments(node.left, maxHeight),
    ...collectSegments(node.right, maxHeight),
  ];
}

export default function DendrogramChart({
  linkageMatrix,
  tickers,
  clusterLabels,
  categories,
  highlightedTickers,
  onHighlight,
  selectedBranch,
  onSelectBranch,
}) {
  const rootRef = useRef(null);
  const branchRefs = useRef(new Map());
  const [branchFocus, setBranchFocus] = useState(null);
  const chart = useChartZoom(LEFT_PAD + (tickers?.length || 0) * LEAF_W + RIGHT_PAD);
  const leafWidth = Math.max(0, (chart.width - LEFT_PAD - RIGHT_PAD) / (tickers?.length || 1));
  const labelStride = Math.max(1, Math.ceil(28 / leafWidth));
  const [hoveredTicker, setHoveredTicker] = useState(null);
  const [activeBranch, setActiveBranch] = useState(null);

  const { segments, branches, leafOrder, chartW, chartH, maxHeight, yScale } = useMemo(() => {
    if (!linkageMatrix?.length || !tickers?.length) {
      return {
        segments: [],
        branches: [],
        leafOrder: [],
        chartW: 400,
        chartH: 300,
        maxHeight: 1,
        yScale: 1,
      };
    }

    const n = tickers.length;
    const nodes = buildTree(linkageMatrix, n);
    const root = nodes[nodes.length - 1];

    const order = getLeafOrder(root);

    const leafPos = {};
    order.forEach((id, i) => {
      leafPos[id] = LEFT_PAD + i * leafWidth + leafWidth / 2;
    });
    assignPositions(root, leafPos);

    assignColors(root, clusterLabels, tickers);

    const mh = root.height;
    const dendroH = 260;
    const ys = dendroH / (mh || 1);

    const raw = collectSegments(root, mh);
    const scaled = raw.map((s) => ({
      ...s,
      x1: s.x1,
      y1: TOP_PAD + s.y1 * ys,
      x2: s.x2,
      y2: TOP_PAD + s.y2 * ys,
      clusterId: s.clusterId,
    }));

    const w = LEFT_PAD + n * leafWidth + RIGHT_PAD;
    const h = TOP_PAD + dendroH + LABEL_H;

    return {
      segments: scaled,
      branches: nodes
        .filter((node) => !node.isLeaf)
        .map((node) => ({
          id: node.id,
          parentId: node.parentId,
          childId: [node.left, node.right].find((child) => !child.isLeaf)?.id,
          previousSiblingId: node.previousSiblingId,
          nextSiblingId: node.nextSiblingId,
          height: node.height,
          tickers: node.leaves.map((id) => tickers[id]),
          path: `M ${node.left.x} ${TOP_PAD + (mh - node.left.height) * ys} V ${TOP_PAD + (mh - node.height) * ys} H ${node.right.x} V ${TOP_PAD + (mh - node.right.height) * ys}`,
        })),
      leafOrder: order,
      chartW: w,
      chartH: h,
      maxHeight: mh,
      yScale: ys,
    };
  }, [linkageMatrix, tickers, clusterLabels, leafWidth]);

  const handleLeafEnter = useCallback((t) => setHoveredTicker(t), []);
  const handleLeafLeave = useCallback(() => setHoveredTicker(null), []);
  const inspectBranch = useCallback(
    (branch) => {
      setActiveBranch(branch ? { source: clusterLabels, branch } : null);
      onHighlight?.(branch?.tickers || null);
    },
    [clusterLabels, onHighlight]
  );
  useEffect(() => {
    if (!selectedBranch) return;
    const clear = () => {
      onSelectBranch(null);
      inspectBranch(null);
    };
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) clear();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") clear();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [selectedBranch, onSelectBranch, inspectBranch]);
  const currentBranch =
    selectedBranch ||
    (activeBranch && activeBranch.source === clusterLabels ? activeBranch.branch : null);
  const highlighted = highlightedTickers || currentBranch?.tickers;
  const focusedBranchId =
    branchFocus?.source === linkageMatrix && branches.some((b) => b.id === branchFocus.id)
      ? branchFocus.id
      : branches[0]?.id;

  if (!segments.length) return null;

  const yTicks = [];
  for (let i = 0; i <= AXIS_TICKS; i++) {
    const val = (maxHeight * i) / AXIS_TICKS;
    const y = TOP_PAD + (maxHeight - val) * yScale;
    yTicks.push({ val, y });
  }

  const dendroBottom = TOP_PAD + maxHeight * yScale;

  return (
    <div ref={rootRef} style={{ marginBottom: 24 }}>
      <div
        style={{
          fontSize: 13,
          color: C.textDim,
          ...mono,
          letterSpacing: "normal",
          marginBottom: 8,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center" }}>
          {T.explore?.dendrogram || "DENDROGRAM"}
          <InfoTip label={T.explore.dendrogram} text={T.exploreInfo.dendrogram} />
        </span>
        <ChartZoom label={T.explore.dendrogram} {...chart} />
      </div>
      <div style={{ ...mono, fontSize: 12, color: C.textDim, marginBottom: 8 }}>
        {T.explore.branchHint}
      </div>
      <div
        role="status"
        style={{ ...mono, fontSize: 12, color: C.text, minHeight: 22, marginBottom: 4 }}
      >
        {currentBranch &&
          (selectedBranch ? T.explore.selectedBranch : T.explore.branchMembers)
            .replace("{count}", currentBranch.tickers.length)
            .replace("{height}", formatFixed(currentBranch.height, 2))}
      </div>
      <div
        ref={chart.viewportRef}
        data-testid="dendrogram-scroll"
        style={{
          overflowX: "auto",
          overflowY: "hidden",
          border: `1px solid ${C.border}`,
          borderRadius: 8,
          background: C.panel,
        }}
      >
        <svg
          width={chartW}
          height={chartH}
          style={{ display: "block", marginInline: "auto", "--explore-focus": C.accent }}
          aria-label={T.explore.dendrogram}
          onMouseLeave={() => inspectBranch(null)}
          onKeyDown={(event) => {
            if (event.key === "Escape") inspectBranch(null);
          }}
        >
          <line
            x1={LEFT_PAD}
            y1={TOP_PAD}
            x2={LEFT_PAD}
            y2={dendroBottom}
            stroke={C.border}
            strokeWidth={1}
          />
          {yTicks.map((t, i) => (
            <g key={i}>
              <line
                x1={LEFT_PAD - 4}
                y1={t.y}
                x2={LEFT_PAD}
                y2={t.y}
                stroke={C.border}
                strokeWidth={1}
              />
              <text
                x={LEFT_PAD - 8}
                y={t.y + 3}
                textAnchor="end"
                fill={C.textDim}
                fontSize={9}
                fontFamily={mono.fontFamily}
              >
                {formatFixed(t.val, 2)}
              </text>
            </g>
          ))}
          <text
            x={12}
            y={TOP_PAD + (maxHeight * yScale) / 2}
            textAnchor="middle"
            fill={C.textDim}
            fontSize={9}
            fontFamily={sans.fontFamily}
            transform={`rotate(-90, 12, ${TOP_PAD + (maxHeight * yScale) / 2})`}
          >
            {T.explore?.distance || "Distance"}
          </text>

          {segments.map((s, i) => (
            <line
              key={i}
              x1={s.x1}
              y1={s.y1}
              x2={s.x2}
              y2={s.y2}
              stroke={s.clusterId != null ? clusterColor(s.clusterId) : C.muted}
              strokeWidth={
                highlighted?.length && s.leaves.every((id) => highlighted.includes(tickers[id]))
                  ? 3
                  : 1.5
              }
              opacity={
                highlighted?.length && !s.leaves.some((id) => highlighted.includes(tickers[id]))
                  ? 0.25
                  : 1
              }
            />
          ))}
          {branches.map((branch) => (
            <path
              key={branch.id}
              ref={(node) => {
                if (node) branchRefs.current.set(branch.id, node);
                else branchRefs.current.delete(branch.id);
              }}
              className="explore-branch"
              d={branch.path}
              fill="none"
              stroke="transparent"
              strokeWidth={12}
              pointerEvents="stroke"
              role="button"
              tabIndex={branch.id === focusedBranchId ? 0 : -1}
              aria-label={`${T.explore.branchMembers.replace("{count}", branch.tickers.length).replace("{height}", formatFixed(branch.height, 2))}: ${branch.tickers.join(", ")}`}
              aria-pressed={selectedBranch?.id === branch.id}
              aria-description={T.explore.branchKeyboard}
              onMouseEnter={() => inspectBranch(branch)}
              onMouseLeave={() => inspectBranch(null)}
              onFocus={() => {
                setBranchFocus({ source: linkageMatrix, id: branch.id });
                inspectBranch(branch);
              }}
              onBlur={() => inspectBranch(null)}
              onClick={() => {
                onSelectBranch?.(branch);
                inspectBranch(null);
              }}
              onKeyDown={(event) => {
                const destinations = {
                  ArrowRight: branch.nextSiblingId,
                  ArrowDown: branch.childId,
                  ArrowLeft: branch.previousSiblingId,
                  ArrowUp: branch.parentId,
                  Home: branches[0]?.id,
                  End: branches.at(-1)?.id,
                };
                if (Object.hasOwn(destinations, event.key)) {
                  event.preventDefault();
                  branchRefs.current.get(destinations[event.key])?.focus();
                  return;
                }
                if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
                  event.preventDefault();
                  onSelectBranch?.(branch);
                  inspectBranch(null);
                }
              }}
              style={{ cursor: "pointer" }}
            />
          ))}

          {leafOrder.map((leafId, i) => {
            const ticker = tickers[leafId];
            const cid = clusterLabels[ticker];
            const col = clusterColor(cid);
            const x = LEFT_PAD + i * leafWidth + leafWidth / 2;
            const isHovered = hoveredTicker === ticker || highlighted?.includes(ticker);

            return (
              <g
                key={leafId}
                onMouseEnter={() => handleLeafEnter(ticker)}
                onMouseLeave={handleLeafLeave}
                style={{ cursor: "default" }}
              >
                <circle cx={x} cy={dendroBottom} r={2.5} fill={col} />
                {(i % labelStride === 0 || hoveredTicker === ticker) && (
                  <text
                    x={x}
                    y={dendroBottom + 8}
                    textAnchor="end"
                    fill={isHovered ? C.text : col}
                    fontSize={isHovered ? 10 : 9}
                    fontWeight={isHovered ? 700 : 400}
                    fontFamily={mono.fontFamily}
                    transform={`rotate(-55, ${x}, ${dendroBottom + 8})`}
                  >
                    {ticker}
                  </text>
                )}
              </g>
            );
          })}

          {hoveredTicker &&
            (() => {
              const leafIdx = leafOrder.indexOf(tickers.indexOf(hoveredTicker));
              if (leafIdx < 0) return null;
              const x = LEFT_PAD + leafIdx * leafWidth + leafWidth / 2;
              const cat = categories?.[hoveredTicker] || "";
              const cid = clusterLabels[hoveredTicker];
              const tipW = 160;
              const tipX = Math.min(x - tipW / 2, chartW - tipW - 8);

              return (
                <foreignObject x={Math.max(8, tipX)} y={2} width={tipW} height={44}>
                  <div
                    style={{
                      background: C.panel,
                      border: `1px solid ${C.border}`,
                      borderRadius: 6,
                      padding: "4px 8px",
                      ...mono,
                      fontSize: 12,
                      color: C.text,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <div style={{ fontWeight: 590 }}>{hoveredTicker}</div>
                    <div style={{ color: C.textDim }}>
                      {cat} · {(T.explore?.clusterLabel || "Cluster {id}").replace("{id}", cid)}
                    </div>
                  </div>
                </foreignObject>
              );
            })()}
        </svg>
      </div>
    </div>
  );
}
