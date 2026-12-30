import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { T } from "../i18n";
import PortfolioTab from "../features/strategy/PortfolioTab";
import {
  strategyResultWarnings,
  withStrategyProvenance,
} from "../features/strategy/resultProvenance";
import strategySourceManifest from "../../desktop/strategy-source-manifest.json";
import { buildExploreResultIdentityPayload } from "../features/strategy/useExploreConfig";
import { exploreResultFixture } from "../../tests/e2e/fixtures/explore-result";

globalThis.ResizeObserver ??= class ResizeObserver {
  constructor(callback) {
    this.callback = callback;
  }

  observe(target) {
    this.callback([{ target, contentRect: { width: 800, height: 250 } }]);
  }

  unobserve() {}
  disconnect() {}
};

const cfg = {
  categories: [],
  categorySelection: null,
  minHistoryYears: 20,
  linkageMethod: "ward",
  nClusters: 0,
  maxClusters: 20,
  stabilityBootstrap: 2000,
};

const PLUGIN = {
  id: "meridian-provider-sharadar",
  version: "1.2.0",
  contract_version: "1",
  contract_revision: "3",
};

const registryEntry = (overrides = {}) => ({
  ...PLUGIN,
  family: "market-data",
  binding: { provider_id: "sharadar" },
  state: "confirmed",
  ...overrides,
});

function savedResult({ dataSource = "sharadar", providerPlugin = PLUGIN, overrides = {} } = {}) {
  const artifact = {
    name: `${dataSource}:AAA`,
    sha256: "a".repeat(64),
    size_bytes: 128,
    price_currency: "USD",
    ...(providerPlugin ? { provider_plugin: providerPlugin } : {}),
  };
  const result = withStrategyProvenance(
    {
      ...exploreResultFixture(),
      provenance: { data: { files: [artifact], missing: [] } },
    },
    { ...buildExploreResultIdentityPayload(cfg), data_source: dataSource, denomination: "USD" }
  );
  return { ...result, ...overrides };
}

function renderSaved(result, registry, dataSource = "sharadar", storedCfg = cfg) {
  localStorage.setItem("meridian:portfolioMode", JSON.stringify("explore"));
  localStorage.setItem("meridian:explore", JSON.stringify(storedCfg));
  localStorage.setItem("meridian:portfolio:result:explore", JSON.stringify(result));
  const registryRequests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url).endsWith("/api/plugins")) {
        registryRequests.push(url);
        return registry();
      }
      return { ok: true, json: async () => ({ categories: { Synthetic: ["AAA"] } }) };
    })
  );
  render(<PortfolioTab dataSource={dataSource} />);
  return registryRequests;
}

const registryAnswer = (plugins) => () => ({
  ok: true,
  status: 200,
  json: async () => ({ registry: "readable", plugins }),
});
const staleStatus = () => screen.queryByRole("status", { name: T.common.strategyResultStale });
const unverifiableStatus = () =>
  screen.queryByRole("status", { name: T.common.strategyResultUnverifiable });

async function settleRegistry(requests, count = 1) {
  await waitFor(() => expect(requests).toHaveLength(count));
  await act(async () => {});
}

describe("Strategy result staleness for plug-in market data", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([
    ["id", { id: "meridian-provider-other" }],
    ["version", { version: "1.3.0" }],
    ["contract_version", { contract_version: "2" }],
    ["contract_revision", { contract_revision: "4" }],
  ])(
    "marks a result stale when the plug-in %s differs from the registry",
    async (_field, change) => {
      renderSaved(savedResult(), registryAnswer([registryEntry(change)]));

      expect(
        await screen.findByRole("status", { name: T.common.strategyResultStale })
      ).toBeVisible();
      expect(unverifiableStatus()).toBeNull();
      expect(screen.getByText(T.explore.clusterSummary)).toBeInTheDocument();
    }
  );

  it("marks a result stale when a readable registry reports a newer version after a launch failure", async () => {
    renderSaved(
      savedResult(),
      registryAnswer([registryEntry({ version: "1.3.0", state: "unavailable" })])
    );

    expect(await screen.findByRole("status", { name: T.common.strategyResultStale })).toBeVisible();
    expect(unverifiableStatus()).toBeNull();
  });

  it("keeps a result current when the plug-in matches the registry", async () => {
    const requests = renderSaved(savedResult(), registryAnswer([registryEntry()]));
    await settleRegistry(requests);

    expect(staleStatus()).toBeNull();
    expect(unverifiableStatus()).toBeNull();
  });

  it.each([
    ["no registry entry", registryAnswer([])],
    ["only an unconfirmed entry", registryAnswer([registryEntry({ state: "unconfirmed" })])],
    [
      "an unreadable registry",
      () => ({
        ok: true,
        status: 200,
        json: async () => ({
          registry: "unreadable",
          plugins: [registryEntry({ state: "unavailable" })],
        }),
      }),
    ],
    ["a failed registry request", () => ({ ok: false, status: 500, json: async () => ({}) })],
    [
      "a rejected registry request",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("marks a result unverifiable for %s", async (_name, registry) => {
    renderSaved(savedResult(), registry);

    expect(
      await screen.findByRole("status", { name: T.common.strategyResultUnverifiable })
    ).toBeVisible();
    expect(staleStatus()).toBeNull();
  });

  it("does not read the registry for a yfinance result", async () => {
    const requests = renderSaved(
      savedResult({ dataSource: "yfinance", providerPlugin: null }),
      registryAnswer([]),
      "yfinance"
    );
    await screen.findByText(T.explore.clusterSummary);
    await act(async () => {});

    expect(requests).toHaveLength(0);
    expect(staleStatus()).toBeNull();
    expect(unverifiableStatus()).toBeNull();
  });

  it("shows the unverifiable warning first when a stale result has no registry entry", async () => {
    renderSaved(
      savedResult({ overrides: { _client_source_manifest_sha256: "0".repeat(64) } }),
      registryAnswer([])
    );

    expect(
      await screen.findByRole("status", { name: T.common.strategyResultUnverifiable })
    ).toBeVisible();
    expect(staleStatus()).toBeNull();
  });

  it("shows the stale warning for changed settings when the registry has no entry", async () => {
    renderSaved(savedResult(), registryAnswer([]), "sharadar", { ...cfg, minHistoryYears: 15 });

    expect(await screen.findByRole("status", { name: T.common.strategyResultStale })).toBeVisible();
    expect(unverifiableStatus()).toBeNull();
  });

  it("marks a result stale when the Strategy source changed", async () => {
    const requests = renderSaved(
      savedResult({ overrides: { _client_source_manifest_sha256: "0".repeat(64) } }),
      registryAnswer([registryEntry()])
    );
    await settleRegistry(requests);

    expect(staleStatus()).toBeVisible();
  });
});

describe("Strategy result warnings of each workflow", () => {
  const current = { _client_source_manifest_sha256: strategySourceManifest.manifest_sha256 };
  const oldSource = { _client_source_manifest_sha256: "0".repeat(64) };

  it.each([
    ["a changed request without a registry entry", current, false, "unverifiable", true, false],
    ["an unchanged request without a registry entry", current, true, "unverifiable", false, true],
    ["a source change without a registry entry", oldSource, true, "unverifiable", true, true],
    ["a newer plug-in", current, true, "stale", true, false],
    ["a current result", current, true, "current", false, false],
  ])("gives the warnings for %s", (_name, result, requestMatches, status, stale, unverifiable) => {
    expect(strategyResultWarnings(result, requestMatches, status)).toEqual({ stale, unverifiable });
  });

  it("gives no warning without a result", () => {
    expect(strategyResultWarnings(null, false, "unverifiable")).toEqual({
      stale: false,
      unverifiable: false,
    });
  });
});
