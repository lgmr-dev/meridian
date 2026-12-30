import { useLayoutEffect, useRef, useState } from "react";
import { C, mono } from "../../theme";
import { T } from "../../i18n";

export function useChartZoom(detailWidth) {
  const viewportRef = useRef(null);
  const centerRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [requestedZoom, setRequestedZoom] = useState(1);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => setWidth(viewport.clientWidth);
    measure();
    const observer = new globalThis.ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
  const maxZoom = Math.max(4, detailWidth / (width || detailWidth));
  const zoom = Math.min(requestedZoom, maxZoom);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (zoom === 1) viewport.scrollLeft = 0;
    else if (centerRef.current != null)
      viewport.scrollLeft = centerRef.current * viewport.scrollWidth - viewport.clientWidth / 2;
    centerRef.current = null;
  }, [zoom]);
  const changeZoom = (next) => {
    const viewport = viewportRef.current;
    if (viewport)
      centerRef.current = (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth;
    setRequestedZoom(Math.max(1, Math.min(maxZoom, next)));
  };
  return { viewportRef, width: (width || detailWidth) * zoom, zoom, maxZoom, changeZoom };
}

export default function ChartZoom({ label, zoom, maxZoom, changeZoom }) {
  const buttonStyle = {
    ...mono,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 28,
    minHeight: 28,
    padding: "3px 8px",
    fontSize: 12,
    background: "transparent",
    border: `1px solid ${C.border}`,
    borderRadius: 5,
    cursor: "pointer",
  };
  return (
    <div role="group" aria-label={label} style={{ display: "flex", alignItems: "center", gap: 4 }}>
      <button
        type="button"
        aria-label={T.explore.zoomOut}
        disabled={zoom === 1}
        onClick={() => changeZoom(zoom / 1.5)}
        style={{ ...buttonStyle, color: zoom === 1 ? C.muted : C.accent }}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 6h8" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      <span
        style={{ ...mono, minWidth: "4ch", textAlign: "center", fontSize: 12, color: C.textDim }}
      >
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        aria-label={T.explore.zoomIn}
        disabled={zoom === maxZoom}
        onClick={() => changeZoom(zoom * 1.5)}
        style={{ ...buttonStyle, color: zoom === maxZoom ? C.muted : C.accent }}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 6h8M6 2v8" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      <button
        type="button"
        aria-pressed={zoom === 1}
        onClick={() => changeZoom(1)}
        style={{ ...buttonStyle, color: zoom === 1 ? C.accent : C.textDim }}
      >
        {T.explore.fitWidth}
      </button>
    </div>
  );
}
