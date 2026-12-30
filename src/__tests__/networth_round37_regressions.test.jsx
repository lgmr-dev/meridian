import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyLang, T } from "../i18n";
import { GroupTagChips } from "../features/networth/NetWorthContent";
import NetWorthSidebar, { ThresholdInput } from "../features/networth/NetWorthSidebar";

function OwnershipHarness() {
  const [tags, setTags] = useState(["Alex", "Partner"]);
  const [weights, setWeights] = useState({ Joint: { Alex: 0.5, Partner: 0.5 } });

  const updateWeight = (group, tag, weight) => {
    setWeights((current) => {
      const next = { ...current, [group]: { ...(current[group] || {}) } };
      if (weight >= 1) delete next[group][tag];
      else next[group][tag] = weight;
      return next;
    });
  };

  return (
    <GroupTagChips
      tags={tags}
      availableTags={["Alex", "Partner"]}
      onUpdate={setTags}
      groupName="Joint"
      groupTagWeights={weights}
      onWeightChange={updateWeight}
    />
  );
}

function sidebarConfig() {
  return {
    cfg: {
      schemaVersion: 1,
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableTags: ["Alex", "General"],
      availableAssetClasses: [],
      groupTagWeights: {},
      snapshots: [
        {
          id: "snapshot-1",
          date: "2026-01-31",
          label: "31/01/2026",
          accounts: [],
          cashflows: [],
          fxRates: {},
          groupTags: { Joint: ["Alex"] },
          groupTagWeights: { Joint: { Alex: 0.5 } },
        },
      ],
    },
    isDirty: false,
    exportJSON: vi.fn(),
    importJSON: vi.fn(),
    upd: vi.fn(),
    removeAvailableTag: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    renameAvailableAssetClass: vi.fn(),
    removeAvailableAssetClass: vi.fn(),
    mergeAvailableAssetClasses: vi.fn(() => ({ ok: true })),
    resetDraft: vi.fn(),
  };
}

beforeEach(() => applyLang("en"));

it("keeps fractional ownership at the readable tag type scale without hiding actions", () => {
  render(<OwnershipHarness />);
  const weight = screen.getByRole("button", { name: "Edit ownership for Alex" });
  expect(weight).toHaveTextContent("50%");
  expect(weight).toHaveStyle({ fontSize: "11px", minWidth: "24px", minHeight: "24px" });
  expect(weight.closest("[data-networth-tag]")).toHaveStyle({
    fontSize: "11px",
    fontWeight: "400",
  });
  expect(screen.getByRole("button", { name: "Remove Alex" })).toBeVisible();
  fireEvent.click(weight);
  expect(screen.getByRole("textbox", { name: "Edit ownership for Alex" })).toHaveValue("50");
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Edit ownership for Alex" })).toHaveTextContent("50%");
});

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Round 37 ownership presentation", () => {
  it("keeps a surviving fractional owner visible and repairable after removing its peer", () => {
    render(<OwnershipHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Remove Partner" }));
    const editor = screen.getByRole("button", { name: "Edit ownership for Alex" });
    expect(editor).toHaveTextContent("50%");

    fireEvent.click(editor);
    const input = screen.getByRole("textbox", { name: "Edit ownership for Alex" });
    fireEvent.change(input, { target: { value: "100" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(
      screen.queryByRole("button", { name: "Edit ownership for Alex" })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Alex")).toBeInTheDocument();
  });

  it("programmatically associates ownership and threshold validation explanations", () => {
    const editLabel = T.netWorth.tagWeight.edit.replace("{tag}", "Alex");
    const ownership = render(
      <GroupTagChips
        tags={["Alex", "Partner"]}
        availableTags={["Alex", "Partner"]}
        onUpdate={vi.fn()}
        groupName="Joint"
        groupTagWeights={{ Joint: { Alex: 0.5, Partner: 0.5 } }}
        onWeightChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: editLabel }));
    const ownerInput = screen.getByRole("textbox", { name: editLabel });
    fireEvent.change(ownerInput, { target: { value: "80" } });
    fireEvent.keyDown(ownerInput, { key: "Enter" });
    const ownerErrorId = ownerInput.getAttribute("aria-describedby");
    expect(ownerErrorId).toBeTruthy();
    expect(document.getElementById(ownerErrorId)).toHaveAttribute("role", "alert");
    expect(document.getElementById(ownerErrorId)).toHaveTextContent(
      T.netWorth.tagWeight.ownershipTooHigh
    );
    ownership.unmount();

    render(<ThresholdInput value={5} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: T.netWorth.rebalance.threshold }));
    const thresholdInput = screen.getByRole("textbox", {
      name: T.netWorth.rebalance.threshold,
    });
    fireEvent.change(thresholdInput, { target: { value: "51" } });
    fireEvent.keyDown(thresholdInput, { key: "Enter" });
    const thresholdErrorId = thresholdInput.getAttribute("aria-describedby");
    expect(thresholdErrorId).toBeTruthy();
    expect(document.getElementById(thresholdErrorId)).toHaveAttribute("role", "alert");
    expect(document.getElementById(thresholdErrorId)).toHaveTextContent(
      T.netWorth.rebalance.thresholdRange
    );
  });

  it("classifies snapshot-scoped fractional owners as owners in the global tag inventory", () => {
    render(<NetWorthSidebar config={sidebarConfig()} />);

    const ownerHeading = screen.getByText(T.netWorth.tagBreakdown.ownerTags);
    const generalHeading = screen.getByText(T.netWorth.tagBreakdown.generalTags);
    expect(within(ownerHeading.nextElementSibling).getByText("Alex")).toBeInTheDocument();
    expect(within(generalHeading.nextElementSibling).getByText("General")).toBeInTheDocument();
    expect(within(generalHeading.nextElementSibling).queryByText("Alex")).not.toBeInTheDocument();
  });
});
