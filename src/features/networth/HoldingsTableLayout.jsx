import { useCallback, useLayoutEffect, useRef } from "react";
import { DragDropContext } from "@hello-pangea/dnd";

export default function HoldingsTableLayout({ children, label, onDragEnd }) {
  const regionRef = useRef(null);
  const draggingRef = useRef(false);
  const frameRef = useRef(null);
  const liftedCellsRef = useRef([]);

  const alignColumns = useCallback(() => {
    const region = regionRef.current;
    if (!region || draggingRef.current) return;
    const tables = [...region.querySelectorAll("table[data-holdings-table]")];
    if (!tables.length) return;
    const scrollLeft = region.scrollLeft;

    for (const table of tables) {
      table.style.tableLayout = "auto";
      table.style.width = "max-content";
      for (const col of table.querySelectorAll("col")) col.style.width = "";
    }
    const widths = [];
    for (const table of tables) {
      [...table.tHead.rows[0].cells].forEach((cell, index) => {
        widths[index] = Math.max(widths[index] || 0, cell.getBoundingClientRect().width);
      });
    }
    const total = widths.reduce((sum, width) => sum + width, 0);
    const tableWidth = Math.max(total, region.clientWidth);
    for (const table of tables) {
      [...table.querySelectorAll("col")].forEach((col, index) => {
        col.style.width = `${widths[index]}px`;
      });
      table.style.tableLayout = "fixed";
      table.style.width = `${tableWidth}px`;
    }
    region.scrollLeft = scrollLeft;
  }, []);

  useLayoutEffect(() => {
    alignColumns();
  });

  useLayoutEffect(() => {
    const region = regionRef.current;
    let width = region.clientWidth;
    const observer = new globalThis.ResizeObserver(() => {
      if (region.clientWidth === width) return;
      width = region.clientWidth;
      alignColumns();
    });
    observer.observe(region);
    const contentObserver = new globalThis.MutationObserver(alignColumns);
    contentObserver.observe(region, { childList: true, characterData: true, subtree: true });
    document.fonts.addEventListener("loadingdone", alignColumns);
    return () => {
      observer.disconnect();
      contentObserver.disconnect();
      document.fonts.removeEventListener("loadingdone", alignColumns);
      globalThis.cancelAnimationFrame(frameRef.current);
    };
  }, [alignColumns]);

  return (
    <div
      ref={regionRef}
      role="region"
      aria-label={label}
      tabIndex={0}
      style={{ overflowX: "auto", maxWidth: "100%", containerType: "inline-size" }}
    >
      <DragDropContext
        onBeforeCapture={({ draggableId }) => {
          draggingRef.current = true;
          const row = [...regionRef.current.querySelectorAll("tr[data-rfd-draggable-id]")].find(
            (element) => element.getAttribute("data-rfd-draggable-id") === draggableId
          );
          liftedCellsRef.current = row
            ? [...row.cells].map((cell) => ({
                cell,
                width: cell.style.width,
                boxSizing: cell.style.boxSizing,
                measured: cell.getBoundingClientRect().width,
              }))
            : [];
          for (const { cell, measured } of liftedCellsRef.current) {
            cell.style.boxSizing = "border-box";
            cell.style.width = `${measured}px`;
          }
        }}
        onDragEnd={(result) => {
          draggingRef.current = false;
          for (const { cell, width, boxSizing } of liftedCellsRef.current) {
            cell.style.width = width;
            cell.style.boxSizing = boxSizing;
          }
          liftedCellsRef.current = [];
          onDragEnd(result);
          globalThis.cancelAnimationFrame(frameRef.current);
          frameRef.current = globalThis.requestAnimationFrame(alignColumns);
        }}
      >
        {children}
      </DragDropContext>
    </div>
  );
}
