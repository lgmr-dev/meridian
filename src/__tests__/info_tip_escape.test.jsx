import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import InfoTip from "../components/ui/InfoTip";

afterEach(cleanup);

it("closes an open tip with Escape and keeps the Escape from its dialog", () => {
  const closeDialog = vi.fn();
  render(
    <div role="dialog" onKeyDown={(event) => event.key === "Escape" && closeDialog()}>
      <InfoTip text="Synthetic help." label="Synthetic field" />
    </div>
  );
  const trigger = screen.getByRole("button", { name: /Synthetic field/ });
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");

  fireEvent.keyDown(trigger, { key: "Escape" });

  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(closeDialog).not.toHaveBeenCalled();

  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(closeDialog).toHaveBeenCalledTimes(1);
});
