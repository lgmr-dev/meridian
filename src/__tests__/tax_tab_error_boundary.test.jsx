import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { TaxTabErrorBoundary } from "../tax/TaxTab";

let shouldThrow = true;

function CrashingTaxChild() {
  if (shouldThrow) throw new Error("invalid tax provenance");
  return <div>Tax content restored</div>;
}

describe("TaxTabErrorBoundary", () => {
  it("contains a render failure and can retry without blanking the app", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const suppressExpectedWindowError = (event) => event.preventDefault();
    window.addEventListener("error", suppressExpectedWindowError);
    shouldThrow = true;
    try {
      render(
        <TaxTabErrorBoundary>
          <CrashingTaxChild />
        </TaxTabErrorBoundary>
      );

      expect(screen.getByRole("alert")).toHaveTextContent("Tax tab stopped safely");
      expect(screen.getByRole("alert")).toHaveTextContent("invalid tax provenance");

      shouldThrow = false;
      fireEvent.click(screen.getByRole("button", { name: "Retry tax tab" }));
      expect(screen.getByText("Tax content restored")).toBeInTheDocument();
    } finally {
      window.removeEventListener("error", suppressExpectedWindowError);
      consoleError.mockRestore();
    }
  });
});
