import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FormValidityProvider, useFormValidity } from "../components/ui/FormValidity";
import ValuationSidebar from "../features/stockselection/ValuationSidebar";
import useStockSelectionConfig from "../features/stockselection/useStockSelectionConfig";

function Harness() {
  const stockSelection = useStockSelectionConfig();
  const { isValid } = useFormValidity();
  return (
    <>
      <ValuationSidebar
        cfg={stockSelection.cfg}
        upd={stockSelection.upd}
        setValuationThresholds={stockSelection.setValuationThresholds}
        addTicker={stockSelection.addTicker}
        removeTicker={stockSelection.removeTicker}
        toggleStar={stockSelection.toggleStar}
        setModel={stockSelection.setModel}
        dataSource="yfinance"
      />
      <button type="button" disabled={!isValid}>
        run-current-payload
      </button>
      <output data-testid="valuation-payload">
        {JSON.stringify(stockSelection.toValuationPayload())}
      </output>
    </>
  );
}

describe("Stock Selection valuation threshold drafts", () => {
  beforeEach(() => localStorage.clear());

  it("blocks a cross-field-invalid draft and atomically submits the visible repaired pair", async () => {
    render(
      <FormValidityProvider>
        <Harness />
      </FormValidityProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));

    const lower = screen.getByLabelText("Undervalued Below (P/FV)");
    const upper = screen.getByLabelText("Overvalued Above (P/FV)");
    const run = screen.getByRole("button", { name: "run-current-payload" });

    fireEvent.change(lower, { target: { value: "1.2" } });
    expect(lower).toHaveValue("1.2");
    await waitFor(() => expect(run).toBeDisabled());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Undervalued threshold must be lower than overvalued threshold."
    );
    expect(JSON.parse(screen.getByTestId("valuation-payload").textContent)).toMatchObject({
      undervalued_threshold: 0.85,
      overvalued_threshold: 1.15,
    });

    fireEvent.change(upper, { target: { value: "1.5" } });
    await waitFor(() => expect(run).toBeEnabled());
    expect(lower).toHaveValue("1.2");
    expect(upper).toHaveValue("1.5");
    expect(JSON.parse(screen.getByTestId("valuation-payload").textContent)).toMatchObject({
      undervalued_threshold: 1.2,
      overvalued_threshold: 1.5,
    });
  });

  it("rejects the API-exclusive upper endpoint without changing the request", async () => {
    render(
      <FormValidityProvider>
        <Harness />
      </FormValidityProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));

    const upper = screen.getByLabelText("Overvalued Above (P/FV)");
    const run = screen.getByRole("button", { name: "run-current-payload" });
    fireEvent.change(upper, { target: { value: "2" } });

    expect(upper).toHaveValue("2");
    expect(upper).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(run).toBeDisabled());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Value must be greater than 0 and less than 2."
    );
    expect(JSON.parse(screen.getByTestId("valuation-payload").textContent)).toMatchObject({
      undervalued_threshold: 0.85,
      overvalued_threshold: 1.15,
    });
  });

  it("re-seeds invalid cross-field drafts when Settings is remounted", async () => {
    render(
      <FormValidityProvider>
        <Harness />
      </FormValidityProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    fireEvent.change(screen.getByLabelText("Undervalued Below (P/FV)"), {
      target: { value: "1.2" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "run-current-payload" })).toBeDisabled()
    );

    fireEvent.click(screen.getByRole("button", { name: "WATCHLIST" }));
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));

    expect(screen.getByLabelText("Undervalued Below (P/FV)")).toHaveValue("0.85");
    expect(screen.getByLabelText("Overvalued Above (P/FV)")).toHaveValue("1.15");
    expect(
      screen.queryByText("Undervalued threshold must be lower than overvalued threshold.")
    ).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "run-current-payload" })).toBeEnabled()
    );
  });

  it.each([
    ["0", "Value must be greater than 0 and less than 2."],
    ["1.15", "Undervalued threshold must be lower than overvalued threshold."],
  ])("rejects lower-threshold boundary draft %s", async (value, message) => {
    render(
      <FormValidityProvider>
        <Harness />
      </FormValidityProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));

    fireEvent.change(screen.getByLabelText("Undervalued Below (P/FV)"), { target: { value } });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "run-current-payload" })).toBeDisabled()
    );
    expect(screen.getByText(message)).toBeInTheDocument();
  });
});
