import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import ReferenceView from "../tax/views/ReferenceView";
import { applyLang, T } from "../i18n";

const NODES = [
  { path: "README.md", title: "Synthetic index", children: [] },
  { path: "topics/alpha.md", title: "Synthetic alpha", children: [] },
];

function referenceServer({ search } = {}) {
  const fetchMock = vi.fn(async (url, init = {}) => {
    const operation = String(url).split("/").pop();
    const body = JSON.parse(init.body);
    if (operation === "referenceTree") {
      return { ok: true, status: 200, json: async () => ({ nodes: NODES }) };
    }
    if (operation === "referenceDoc" && body.path === "missing.md") {
      return { ok: false, status: 404, json: async () => ({ detail: "reference_not_found" }) };
    }
    if (operation === "referenceDoc") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          path: body.path,
          title: body.path,
          markdown: `Synthetic text of ${body.path}`,
        }),
      };
    }
    if (operation === "referenceSearch") return search(body);
    throw new Error(`unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => applyLang("en"));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Tax reference browser", () => {
  it("keeps the tree after a missing document and shows the next document", async () => {
    referenceServer();
    render(<ReferenceView initialPath="missing.md" locale="en" />);

    expect(await screen.findByRole("alert")).toHaveTextContent("reference_not_found");
    fireEvent.click(await screen.findByRole("button", { name: "Synthetic alpha" }));

    expect(await screen.findByText("Synthetic text of topics/alpha.md")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops the search progress text when the query is cleared", async () => {
    let finish;
    referenceServer({
      search: () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, status: 200, json: async () => ({ results: [] }) });
        }),
    });
    render(<ReferenceView initialPath="README.md" locale="en" />);
    const input = screen.getByRole("textbox", { name: T.taxShell.referenceSearch });

    fireEvent.change(input, { target: { value: "alpha" } });
    expect(await screen.findByText(T.taxShell.referenceSearching)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "" } });
    await act(async () => finish());

    await waitFor(() => expect(screen.queryByText(T.taxShell.referenceSearching)).toBeNull());
  });

  it("closes the search hits when focus leaves the search", async () => {
    referenceServer({
      search: () => ({
        ok: true,
        status: 200,
        json: async () => ({
          results: [{ path: "topics/alpha.md", title: "Synthetic hit", snippet: "alpha text" }],
        }),
      }),
    });
    render(<ReferenceView initialPath="README.md" locale="en" />);
    const input = screen.getByRole("textbox", { name: T.taxShell.referenceSearch });
    const treeLink = await screen.findByRole("button", { name: "Synthetic alpha" });

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "alpha" } });
    const hit = await screen.findByRole("button", { name: /Synthetic hit/ });
    fireEvent.blur(input, { relatedTarget: hit });
    fireEvent.focus(hit);
    expect(screen.getByRole("button", { name: /Synthetic hit/ })).toBeInTheDocument();

    fireEvent.blur(hit, { relatedTarget: treeLink });
    expect(screen.queryByRole("button", { name: /Synthetic hit/ })).toBeNull();

    fireEvent.focus(input);
    expect(screen.getByRole("button", { name: /Synthetic hit/ })).toBeInTheDocument();
  });
});
