import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NetWorthTab from "../features/networth/NetWorthTab";
import { installLocalStorage } from "./helpers/installLocalStorage";

const KEYS = {
  viewingSnapshotId: "meridian:networth:layout:viewingSnapshotId",
  showAggregateValue: "meridian:networth:layout:showAggregateValue",
};

const tabMocks = vi.hoisted(() => ({
  config: { sortedSnapshots: [] },
  latestContentProps: null,
  latestSidebarProps: null,
}));

vi.mock("../features/networth/useNetWorthConfig", () => ({
  useNetWorthConfig: () => tabMocks.config,
}));

vi.mock("../components/ui/ResizableSidebar", () => ({
  default: ({ children }) => children,
}));

vi.mock("../features/networth/NetWorthSidebar", () => ({
  default: (props) => {
    tabMocks.latestSidebarProps = props;
    return null;
  },
}));

vi.mock("../features/networth/NetWorthContent", () => ({
  default: (props) => {
    tabMocks.latestContentProps = props;
    return null;
  },
}));

function snapshot(id, label = id) {
  return { id, label };
}

function configForSnapshots(sortedSnapshots) {
  return { sortedSnapshots };
}

function renderNetWorthTab(sortedSnapshots) {
  tabMocks.config = configForSnapshots(sortedSnapshots);
  tabMocks.latestContentProps = null;
  tabMocks.latestSidebarProps = null;
  return render(<NetWorthTab privacy={false} />);
}

async function expectStored(key, expected) {
  await waitFor(() => {
    expect(JSON.parse(localStorage.getItem(key))).toEqual(expected);
  });
}

beforeEach(() => {
  installLocalStorage();
  tabMocks.config = configForSnapshots([]);
  tabMocks.latestContentProps = null;
  tabMocks.latestSidebarProps = null;
});

describe("Net Worth view-state persistence", () => {
  it("persists the selected snapshot ID across reloads", async () => {
    const snapshots = [snapshot("snap-1"), snapshot("snap-2")];
    const { unmount } = renderNetWorthTab(snapshots);

    act(() => {
      tabMocks.latestContentProps.setViewingSnapshotIdx(1);
    });

    await expectStored(KEYS.viewingSnapshotId, "snap-2");
    unmount();

    renderNetWorthTab(snapshots);
    expect(tabMocks.latestContentProps.viewingSnapshotIdx).toBe(1);
  });

  it("keeps viewing the same snapshot ID when snapshot order changes", async () => {
    const firstOrder = [snapshot("snap-1"), snapshot("snap-2")];
    const { unmount } = renderNetWorthTab(firstOrder);

    act(() => {
      tabMocks.latestContentProps.setViewingSnapshotIdx(1);
    });

    await expectStored(KEYS.viewingSnapshotId, "snap-2");
    unmount();

    renderNetWorthTab([snapshot("snap-2"), snapshot("snap-1")]);
    expect(tabMocks.latestContentProps.viewingSnapshotIdx).toBe(0);
  });

  it("resolves a deleted selected snapshot ID to null", async () => {
    const { unmount } = renderNetWorthTab([snapshot("snap-1"), snapshot("snap-2")]);

    act(() => {
      tabMocks.latestContentProps.setViewingSnapshotIdx(1);
    });

    await expectStored(KEYS.viewingSnapshotId, "snap-2");
    unmount();

    renderNetWorthTab([snapshot("snap-1")]);
    expect(tabMocks.latestContentProps.viewingSnapshotIdx).toBeNull();
  });

  it("persists aggregate column layout toggles as device-local state", () => {
    localStorage.setItem(KEYS.showAggregateValue, JSON.stringify(false));

    renderNetWorthTab([snapshot("snap-1")]);

    expect(tabMocks.latestContentProps.aggregateCols).toEqual({
      showCostBasis: true,
      showValue: false,
      showPl: true,
    });
    expect(tabMocks.latestSidebarProps.aggregateCols).toEqual({
      showCostBasis: true,
      showValue: false,
      showPl: true,
    });
  });
});
