import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const persistedOverrides = vi.hoisted(() => ({ current: {} }));

vi.mock("../hooks/usePersistedState", async () => {
  const { useState } = await import("react");
  return {
    default: function useMockPersistedState(key, initialValue) {
      return useState(
        key in persistedOverrides.current ? persistedOverrides.current[key] : initialValue
      );
    },
  };
});
vi.mock("../hooks/useConfigSync.jsx", () => ({
  useConfigSync: () => ({ syncReady: true, namespaceBlocked: false, syncStatus: "idle" }),
}));
vi.mock("../hooks/useTheme.jsx", () => ({ useTheme: vi.fn() }));
vi.mock("../hooks/useI18n.jsx", () => ({ useI18n: vi.fn() }));
vi.mock("../components/ui/RemoteChangesBanner", () => ({ default: () => null }));
vi.mock("../components/ui/ThemePicker", () => ({ default: () => null }));
vi.mock("../components/ui/LangPicker", () => ({ default: () => null }));
vi.mock("../components/ui/CurrencyPicker", () => ({ default: () => null }));
vi.mock("../features/strategy/PortfolioTab", () => ({
  default: ({ dataSource }) => <output data-testid="strategy-data-source">{dataSource}</output>,
}));
vi.mock("../features/stockselection/StockSelectionTab", () => ({ default: () => null }));
vi.mock("../features/budget/BudgetTab", () => ({ default: () => null }));
vi.mock("../tax/TaxTab", () => ({ default: () => null }));
vi.mock("../features/retirement/RetirementTab", () => ({ default: () => null }));
vi.mock("../features/networth/NetWorthTab", () => ({ default: () => null }));

import App from "../App";
import usePluginCredentialStatus from "../hooks/usePluginCredentialStatus";
import { T } from "../i18n";

const PLUGIN_ID = "meridian-provider-sharadar";
const CREDENTIALS_PATH = `/api/plugins/${PLUGIN_ID}/credentials`;

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const registry = (state) =>
  json(200, {
    registry: "readable",
    plugins: [
      {
        id: PLUGIN_ID,
        family: "market-data",
        binding: { provider_id: "sharadar" },
        version: "1.0.0",
        contract_version: "1",
        contract_revision: "1",
        state,
      },
    ],
  });

function installFetch({ credentials, plugins = () => registry("confirmed"), save }) {
  const calls = [];
  const fetchMock = vi.fn(async (url, options = {}) => {
    const path = String(url);
    calls.push({ path, method: options.method || "GET" });
    if (path.endsWith(CREDENTIALS_PATH)) {
      if (options.method === "PUT") return save(JSON.parse(options.body));
      return credentials();
    }
    if (path.endsWith("/api/plugins")) return plugins();
    return json(200, {});
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

const credentialReads = (calls) =>
  calls.filter((call) => call.path.endsWith(CREDENTIALS_PATH) && call.method === "GET");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  persistedOverrides.current = {};
});

describe("plug-in credential status", () => {
  const unknownAnswers = {
    "a fetch rejection": () => Promise.reject(new TypeError("Failed to fetch")),
    "HTTP 500": () => json(500, { detail: "internal" }),
    "a non-boolean configured": () => json(200, { configured: "yes", source: "file" }),
  };

  it.each(Object.keys(unknownAnswers))("reports an unknown status for %s", async (name) => {
    installFetch({ credentials: unknownAnswers[name] });
    const { result } = renderHook(() => usePluginCredentialStatus(PLUGIN_ID));
    expect(result.current).toMatchObject({ configured: null, source: null, loading: true });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ configured: null, source: null });
  });

  it("drops a known true status when a refresh fails", async () => {
    const configured = true;
    let fail = false;
    installFetch({
      credentials: () =>
        fail ? json(503, { detail: "unavailable" }) : json(200, { configured, source: "file" }),
    });
    const { result } = renderHook(() => usePluginCredentialStatus(PLUGIN_ID));
    await waitFor(() => expect(result.current.configured).toBe(configured));
    expect(result.current.source).toBe("file");

    fail = true;
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({ configured: null, source: null, loading: false });
  });

  it("reads the registry state separately from the credential status", async () => {
    installFetch({
      credentials: () => json(200, { configured: false, source: null }),
      plugins: () => registry("crashed"),
    });
    const { result } = renderHook(() => usePluginCredentialStatus(PLUGIN_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ configured: false, state: "crashed" });
  });

  it("reports no registry state when the registry request fails", async () => {
    installFetch({
      credentials: () => json(200, { configured: true, source: "env" }),
      plugins: () => json(500, {}),
    });
    const { result } = renderHook(() => usePluginCredentialStatus(PLUGIN_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ configured: true, source: "env", state: null });
  });
});

describe("App data source with an unknown Sharadar status", () => {
  const selector = (label) => screen.getByRole("button", { name: label });

  it("keeps the saved Sharadar choice when the status is unknown", async () => {
    persistedOverrides.current = { "meridian:dataSource": "sharadar" };
    const calls = installFetch({ credentials: () => json(503, { detail: "unavailable" }) });
    render(<App />);
    await waitFor(() => expect(credentialReads(calls)).toHaveLength(1));
    await act(async () => {});

    expect(selector("Sharadar")).toBeInTheDocument();
    expect(screen.getByTestId("strategy-data-source")).toHaveTextContent("sharadar");
    expect(screen.queryByTitle("Manage API key")).toBeNull();
  });

  it("falls back to yfinance when the key is not configured", async () => {
    persistedOverrides.current = { "meridian:dataSource": "sharadar" };
    installFetch({ credentials: () => json(200, { configured: false, source: null }) });
    render(<App />);

    await waitFor(() =>
      expect(screen.getByTestId("strategy-data-source")).toHaveTextContent("yfinance")
    );
    expect(selector("yfinance")).toBeInTheDocument();
  });

  it("opens the key modal when Sharadar is chosen with an unknown status", async () => {
    const calls = installFetch({ credentials: () => json(500, { detail: "internal" }) });
    render(<App />);
    await waitFor(() => expect(credentialReads(calls)).toHaveLength(1));

    fireEvent.click(selector("yfinance"));
    fireEvent.click(screen.getByRole("button", { name: "Sharadar" }));

    expect(screen.getByRole("dialog", { name: T.apiKeyModal.title })).toBeInTheDocument();
    expect(screen.getByTestId("strategy-data-source")).toHaveTextContent("yfinance");
  });

  it("reads the status again when the key modal opens after a failure", async () => {
    let answer = () => Promise.reject(new TypeError("Failed to fetch"));
    const calls = installFetch({ credentials: () => answer() });
    render(<App />);
    await waitFor(() => expect(credentialReads(calls)).toHaveLength(1));
    await act(async () => {});

    answer = () => json(200, { configured: true, source: "file" });
    fireEvent.click(selector("yfinance"));
    fireEvent.click(screen.getByRole("button", { name: "Sharadar" }));

    await waitFor(() => expect(credentialReads(calls)).toHaveLength(2));
    expect(await screen.findByText(new RegExp(T.apiKeyModal.configuredPrefix))).toBeVisible();
    expect(screen.getByTitle("Manage API key")).toBeInTheDocument();
  });

  it("selects Sharadar after a saved key while the registry request still waits", async () => {
    let configured = false;
    installFetch({
      credentials: () => json(200, { configured, source: configured ? "file" : null }),
      plugins: () => new Promise(() => {}),
      save: () => {
        configured = true;
        return json(200, { status: "ok", source: "file" });
      },
    });
    render(<App />);
    fireEvent.click(selector("yfinance"));
    fireEvent.click(screen.getByRole("button", { name: "Sharadar" }));

    fireEvent.change(screen.getByPlaceholderText(T.apiKeyModal.placeholder), {
      target: { value: "synthetic-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: T.apiKeyModal.saveKey }));

    await waitFor(() =>
      expect(screen.getByTestId("strategy-data-source")).toHaveTextContent("sharadar")
    );
  });

  it("shows a translated text and not the backend code when the plug-in is not installed", async () => {
    const saves = [];
    installFetch({
      credentials: () => json(200, { configured: false, source: null }),
      save: (body) => {
        saves.push(body);
        return json(404, { detail: "plugin_not_registered" });
      },
    });
    render(<App />);
    fireEvent.click(selector("yfinance"));
    fireEvent.click(screen.getByRole("button", { name: "Sharadar" }));

    fireEvent.change(screen.getByPlaceholderText(T.apiKeyModal.placeholder), {
      target: { value: "synthetic-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: T.apiKeyModal.saveKey }));

    expect(await screen.findByText(new RegExp(T.apiKeyModal.pluginNotInstalled))).toBeVisible();
    expect(screen.queryByText(/plugin_not_registered/)).toBeNull();
    expect(saves).toEqual([{ value: "synthetic-key" }]);
    expect(screen.getByTestId("strategy-data-source")).toHaveTextContent("yfinance");
  });
});
