import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataDirModal from "../components/ui/DataDirModal.jsx";

describe("DataDirModal", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("uses the backend OS picker in desktop-compatible UI code", async () => {
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).endsWith("/api/config/pick-directory")) {
        expect(options.method).toBe("POST");
        return { ok: true, json: async () => ({ path: "/selected/data" }) };
      }
      return {
        ok: true,
        json: async () => ({ path: "/current/data", source: "rc" }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DataDirModal onClose={vi.fn()} />);
    const input = await screen.findByDisplayValue("/current/data");
    fireEvent.click(screen.getByRole("button", { name: "BROWSE" }));

    await waitFor(() => expect(input).toHaveValue("/selected/data"));
    expect(fetchMock).toHaveBeenCalledWith("/api/config/pick-directory", { method: "POST" });
  });

  it("shows the configured next path while the backend still uses the active path", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          path: "/active/data",
          configuredPath: "/next/data",
          source: "rc",
          restartRequired: true,
        }),
      }))
    );
    render(<DataDirModal onClose={vi.fn()} />);
    expect(await screen.findByDisplayValue("/next/data")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("/active/data")).not.toBeInTheDocument();
  });

  it("is a labelled modal that contains focus and restores its opener", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ path: "/current/data", source: "rc", restartRequired: false }),
      }))
    );
    const onClose = vi.fn();
    const appRoot = document.createElement("div");
    appRoot.id = "root";
    const opener = document.createElement("button");
    opener.textContent = "Open data directory";
    appRoot.appendChild(opener);
    document.body.appendChild(appRoot);
    opener.focus();

    const view = render(<DataDirModal onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "Data Directory" });
    const input = screen.getByRole("textbox", { name: "DIRECTORY PATH" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(input).toHaveFocus();
    expect(document.getElementById("root")).toHaveAttribute("inert");

    const pathInfo = screen.getByRole("button", { name: "Information: DIRECTORY PATH" });
    pathInfo.focus();
    fireEvent.keyDown(pathInfo, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "CLOSE" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("button", { name: "CLOSE" }), { key: "Tab" });
    expect(pathInfo).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(opener).toHaveFocus();
    expect(document.getElementById("root")).not.toHaveAttribute("inert");
    appRoot.remove();
  });

  it("records the authority transition and becomes non-dismissible until restart", async () => {
    const fetchMock = vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") {
        return {
          ok: true,
          json: async () => ({ path: "/next/data", source: "rc", restartRequired: true }),
        };
      }
      return {
        ok: true,
        json: async () => ({ path: "/current/data", source: "rc", restartRequired: false }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    const onClose = vi.fn();
    const prepare = vi.fn(() => true);
    const requireRestart = vi.fn(() => true);

    render(
      <DataDirModal
        onClose={onClose}
        prepareDataDirectoryChange={prepare}
        onRestartRequired={requireRestart}
      />
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "DIRECTORY PATH" }), {
      target: { value: "/next/data" },
    });
    fireEvent.click(screen.getByRole("button", { name: "APPLY" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Data directory saved. Restart Meridian before continuing."
    );
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(requireRestart).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "CLOSE" })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not start a directory transition while local work is unsaved", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ path: "/current/data", source: "rc", restartRequired: false }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const prepare = vi.fn(() => true);

    render(
      <DataDirModal
        onClose={vi.fn()}
        changeBlockedReason="Save local work first."
        prepareDataDirectoryChange={prepare}
      />
    );
    await screen.findByRole("textbox", { name: "DIRECTORY PATH" });
    expect(screen.getByRole("alert")).toHaveTextContent("Save local work first.");
    expect(screen.getByRole("button", { name: "APPLY" })).toBeDisabled();
    expect(prepare).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
