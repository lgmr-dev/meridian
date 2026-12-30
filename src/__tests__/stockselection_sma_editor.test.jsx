import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import QualitySidebar from "../features/stockselection/QualitySidebar";
import { FormValidityProvider, useFormValidity } from "../components/ui/FormValidity";

function RunButton() {
  const { isValid } = useFormValidity();
  return <button disabled={!isValid}>run-quality</button>;
}

function Harness() {
  const [smaPeriods, setSmaPeriods] = useState(null);
  return (
    <FormValidityProvider>
      <QualitySidebar
        cfg={{ watchlist: [], starred: [] }}
        addTicker={vi.fn()}
        removeTicker={vi.fn()}
        selectedSources={[]}
        toggleSource={vi.fn()}
        loading={false}
        error={null}
        status=""
        onCancel={vi.fn()}
        dataSource="yfinance"
        smaPeriods={smaPeriods}
        setSmaPeriods={setSmaPeriods}
        defaultSmaPeriods={3}
      />
      <RunButton />
    </FormValidityProvider>
  );
}

describe("Stock Selection SMA editor", () => {
  it("keeps the streaming Cancel control outside the hidden visual status", () => {
    render(
      <QualitySidebar
        cfg={{ watchlist: [], starred: [] }}
        addTicker={vi.fn()}
        removeTicker={vi.fn()}
        selectedSources={[]}
        toggleSource={vi.fn()}
        loading
        error={null}
        status="Screening synthetic cohort"
        onCancel={vi.fn()}
        dataSource="yfinance"
        smaPeriods={3}
        setSmaPeriods={vi.fn()}
        defaultSmaPeriods={3}
      />
    );

    const cancel = screen.getByRole("button", { name: "CANCEL" });
    expect(cancel.closest('[aria-hidden="true"]')).toBeNull();
  });

  it("keeps the period count when keyboard focus passes through the read-only input", () => {
    render(<Harness />);

    const input = screen.getByRole("textbox", { name: "Quality analysis periods" });
    act(() => input.focus());
    act(() => input.blur());

    expect(input).toHaveValue("3");
  });

  it("commits a valid two-digit value without clamping", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Edit Quality analysis periods" }));
    const input = screen.getByRole("textbox", { name: "Quality analysis periods" });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: `${input.value}5` } });

    expect(input).toHaveValue("15");
    fireEvent.blur(input);
    expect(input).toHaveValue("15");
    expect(screen.getByRole("button", { name: "run-quality" })).toBeEnabled();
  });

  it("keeps an out-of-range draft visible and blocks Run instead of clamping it", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Edit Quality analysis periods" }));
    const input = screen.getByRole("textbox", { name: "Quality analysis periods" });
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.blur(input);

    expect(input).toHaveValue("25");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter an integer from 2 to 20.");
    expect(screen.getByRole("button", { name: "run-quality" })).toBeDisabled();
  });
});
