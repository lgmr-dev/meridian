import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NetWorthContent from "../features/networth/NetWorthContent";
import {
  defaultColumnOrder,
  defaultColumnVisibility,
  resolveColumnOrder,
} from "../features/networth/columnLayout";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";
import { installLocalStorage } from "./helpers/installLocalStorage";

vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));

function snapshot({ id, label, date, eur }) {
  return {
    id,
    label,
    date,
    totals: { EUR: eur, BRL: eur * 5 },
    persons: {},
    fxRates: { "EUR/BRL": 5 },
    accounts: [
      {
        id: `account-${id}`,
        mode: "manual",
        EUR: eur,
        BRL: eur * 5,
      },
    ],
    cashflows: [],
    categoryAssetClasses: {},
  };
}

function writeNetWorthConfig() {
  localStorage.setItem(
    "meridian:networth",
    JSON.stringify({
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "BRL"],
      availableTags: [],
      groupTagWeights: {},
      availableAssetClasses: [],
      snapshots: [
        snapshot({ id: "latest", label: "26/05/2026", date: "2026-05-26", eur: 698200 }),
        snapshot({ id: "first", label: "10/01/2026", date: "2026-01-10", eur: 500000 }),
        snapshot({ id: "previous", label: "15/03/2026", date: "2026-03-15", eur: 602500 }),
      ],
    })
  );
}

function NetWorthContentHarness() {
  const config = useNetWorthConfig();
  const displayCurrencies = config.cfg.displayCurrencies || ["EUR", "BRL"];
  const visibility = defaultColumnVisibility();
  const tableLayout = {
    order: resolveColumnOrder(defaultColumnOrder(displayCurrencies), displayCurrencies),
    visibility,
    setOrder: () => {},
    setVisibility: () => {},
  };

  return (
    <NetWorthContent
      config={config}
      viewingSnapshotIdx={null}
      setViewingSnapshotIdx={() => {}}
      fxLoading={false}
      privacy={false}
      aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      tableLayout={tableLayout}
    />
  );
}

beforeEach(() => {
  installLocalStorage();
  cleanup();
  writeNetWorthConfig();
});

describe("Net Worth since-last stat", () => {
  it("uses the last two chronological snapshots for pct/delta and displays their day gap", async () => {
    render(<NetWorthContentHarness />);

    await waitFor(() => {
      expect(screen.getByText("Since last update")).toBeInTheDocument();
    });
    expect(screen.getByText("+15.9%")).toBeInTheDocument();
    expect(screen.getByText("\u20ac95.7K \u00b7 72d")).toBeInTheDocument();
  });
});
