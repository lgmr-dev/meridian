import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { DEFAULT_CFG, RETIREMENT_SCHEMA_VERSION } from "../constants";
import {
  migrateRetirementConfig,
  prepareRetirementConfig,
  summarizeRetirementWeights,
  useConfig,
} from "../features/retirement/useConfig";
import {
  DEFAULT_RE_CFG,
  normalizeRealEstateConfig,
  normalizeRealEstateCountries,
  useRealEstateConfig,
} from "../features/retirement/useRealEstateConfig";
import { buildLegacyToMultiPhase, phaseIntent } from "../features/retirement/PhaseEditor";
import {
  buildParamSummary,
  formatParamAmount,
} from "../features/retirement/RealEstateSummaryCards";
import { validateRetirementConfig } from "../features/retirement/inputValidation";
import { convertWithFxSnapshot } from "../features/retirement/realEstateRequestPlan";

describe("DEFAULT_CFG retirement.guardrails", () => {
  it("contains the consolidated 5-field shape with conservative early-retirement defaults", () => {
    const g = DEFAULT_CFG.retirement.guardrails;
    expect(g).toBeDefined();
    expect(g.initialRate).toBe(3.5);
    expect(g.upperGuardPct).toBe(20);
    expect(g.lowerGuardPct).toBe(20);
    expect(g.adjustmentPct).toBe(10);
    expect(g.noCutLastYears).toBe(10);
  });

  it("retirement.method defaults to fixed_real (not GK)", () => {
    expect(DEFAULT_CFG.retirement.method).toBe("fixed_real");
  });

  it("defines explicit FIRE cash-flow assumptions", () => {
    expect(DEFAULT_CFG.fire.monthlyExpenses).toBe(5000);
    expect(DEFAULT_CFG.fire.monthlySavings).toBe(1500);
    expect(DEFAULT_CFG.fire.targetExpenseCoverage).toBe(1.5);
    expect(DEFAULT_CFG.fire.comparisonYieldModes).toEqual([]);
  });
});

describe("migrateRetirementConfig", () => {
  it("adds schemaVersion and deep-fills missing nested defaults", () => {
    const migrated = migrateRetirementConfig({
      retirement: { method: "pct_portfolio", withdrawalRate: 3.5 },
    });

    expect(migrated.schemaVersion).toBe(RETIREMENT_SCHEMA_VERSION);
    expect(migrated.retirement.method).toBe("pct_portfolio");
    expect(migrated.retirement.withdrawalRate).toBe(3.5);
    expect(migrated.retirement.guardrails.initialRate).toBe(3.5);
    expect(migrated.glide.startWeights).toHaveLength(3);
  });

  it("keeps the earlier defaults for fields that a saved plan does not store", () => {
    const earlier = { simulationYears: 15, displayYears: 15, seed: null, orderCostPct: 0.1 };

    const saved = prepareRetirementConfig({ schemaVersion: 1, simulationYears: 15 });
    expect(saved.valid).toBe(true);
    expect(saved.config).toMatchObject(earlier);
    expect(migrateRetirementConfig({ savings: { monthlyContribution: 2345 } })).toMatchObject(
      earlier
    );
    expect(migrateRetirementConfig({})).toMatchObject({
      simulationYears: 40,
      displayYears: 40,
      seed: 42,
      orderCostPct: 0.02,
    });
  });

  it("migrates an unversioned legacy shape from its saved cash flows", () => {
    const migrated = migrateRetirementConfig({
      savings: { monthlyContribution: 2345, startYear: 0 },
      retirement: { monthlyWithdrawal: 6789, startYear: 10 },
    });

    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.fire.monthlySavings).toBe(2345);
    expect(migrated.fire.monthlyExpenses).toBe(6789);
  });

  it("migrates schema-v1 cash flows without default-seeded value loss", () => {
    const migrated = migrateRetirementConfig({
      schemaVersion: 1,
      fire: { fiMultiple: 25 },
      savings: { monthlyContribution: 3210 },
      retirement: { monthlyWithdrawal: 4560 },
    });

    expect(migrated.fire).toMatchObject({
      fiMultiple: 25,
      monthlySavings: 3210,
      monthlyExpenses: 4560,
    });
  });

  it("keeps additive issue-37 display assumptions optional for existing schema-v2 records", () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_CFG));
    delete saved.fire.targetExpenseCoverage;
    delete saved.fire.comparisonYieldModes;

    const prepared = prepareRetirementConfig(saved);

    expect(prepared.valid).toBe(true);
    expect(prepared.config.fire).not.toHaveProperty("targetExpenseCoverage");
    expect(prepared.config.fire).not.toHaveProperty("comparisonYieldModes");
  });

  it("renders safe issue-37 defaults without rewriting an existing schema-v2 record", () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_CFG));
    delete saved.fire.targetExpenseCoverage;
    delete saved.fire.comparisonYieldModes;
    localStorage.setItem("meridian:retirement", JSON.stringify(saved));

    const { result, unmount } = renderHook(() => useConfig());

    expect(result.current.validation.valid).toBe(true);
    expect(result.current.cfg.fire.targetExpenseCoverage).toBe(1.5);
    expect(result.current.cfg.fire.comparisonYieldModes).toEqual([]);
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toEqual(saved);
    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it.each([
    ["zero coverage", { targetExpenseCoverage: 0 }],
    ["unknown comparison", { comparisonYieldModes: ["fii", "bond"] }],
    ["duplicate comparison", { comparisonYieldModes: ["reit", "reit"] }],
    ["wrong comparison shape", { comparisonYieldModes: "reit" }],
  ])("blocks invalid %s assumptions", (_label, firePatch) => {
    const candidate = {
      ...DEFAULT_CFG,
      fire: { ...DEFAULT_CFG.fire, ...firePatch },
    };

    expect(validateRetirementConfig(candidate).valid).toBe(false);
  });

  it.each([
    ["unversioned null", { fire: null }],
    ["schema-v1 scalar", { schemaVersion: 1, fire: 5 }],
  ])(
    "keeps a malformed %s FIRE record blocked without crashing or rewriting it",
    (_label, saved) => {
      localStorage.setItem("meridian:retirement", JSON.stringify(saved));

      const { result, unmount } = renderHook(() => useConfig());

      expect(result.current.validation.valid).toBe(false);
      expect(result.current.cfg.schemaVersion).toBeNull();
      expect(result.current.cfg.fire).toEqual(DEFAULT_CFG.fire);
      expect(localStorage.getItem("meridian:retirement")).toBe(JSON.stringify(saved));

      unmount();
      localStorage.removeItem("meridian:retirement");
    }
  );

  it("preserves explicit schema-v2 FIRE assumptions independently of legacy fields", () => {
    const migrated = migrateRetirementConfig({
      schemaVersion: 2,
      fire: { monthlySavings: 1111, monthlyExpenses: 2222 },
      savings: { monthlyContribution: 3333 },
      retirement: { monthlyWithdrawal: 4444 },
    });

    expect(migrated.fire.monthlySavings).toBe(1111);
    expect(migrated.fire.monthlyExpenses).toBe(2222);
  });

  it("keeps a current-schema record with missing required FIRE assumptions blocked", () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_CFG));
    delete saved.fire;

    const prepared = prepareRetirementConfig(saved);

    expect(prepared.valid).toBe(false);
    expect(prepared.validation.errors).toContainEqual(
      expect.objectContaining({ path: "fire", code: "invalid_shape" })
    );
    expect(prepared.config).not.toHaveProperty("fire");
  });

  it("does not materialize missing current-schema FIRE assumptions through unrelated or partial edits", async () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_CFG));
    delete saved.fire;
    localStorage.setItem("meridian:retirement", JSON.stringify(saved));

    const { result, unmount } = renderHook(() => useConfig());
    expect(result.current.validation.valid).toBe(false);

    act(() => result.current.upd("initialWealth", 246810));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:retirement")).initialWealth).toBe(246810)
    );
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).not.toHaveProperty("fire");
    expect(result.current.validation.valid).toBe(false);

    act(() => result.current.upd("fire.monthlyExpenses", 4321));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:retirement")).fire).toEqual({
        monthlyExpenses: 4321,
      })
    );
    expect(result.current.validation.valid).toBe(false);

    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it("preserves a future schema version and additive fields without downgrading them", () => {
    const migrated = migrateRetirementConfig({
      schemaVersion: RETIREMENT_SCHEMA_VERSION + 1,
      futurePlanner: { policy: "newer-client-owned" },
    });

    expect(migrated.schemaVersion).toBe(RETIREMENT_SCHEMA_VERSION + 1);
    expect(migrated.futurePlanner).toEqual({ policy: "newer-client-owned" });
  });

  it.each([null, "corrupt", 0, 1.5, []])(
    "preserves an explicit malformed schema discriminator (%p) for fail-closed validation",
    (schemaVersion) => {
      const migrated = migrateRetirementConfig({
        schemaVersion,
        savings: { monthlyContribution: 4321 },
        retirement: { monthlyWithdrawal: 7654 },
      });

      expect(migrated.schemaVersion).toEqual(schemaVersion);
      expect(validateRetirementConfig(migrated)).toMatchObject({ valid: false });
      expect(validateRetirementConfig(migrated).errors).toContainEqual({
        code: "invalid_value",
        path: "schemaVersion",
      });
    }
  );

  it("preserves an invalid schema and omitted FIRE assumptions across an unrelated edit", async () => {
    const saved = { schemaVersion: "corrupt", initialWealth: 123456 };
    localStorage.setItem("meridian:retirement", JSON.stringify(saved));

    const { result, unmount } = renderHook(() => useConfig());
    act(() => result.current.upd("initialWealth", 654321));

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:retirement")).initialWealth).toBe(654321)
    );
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toEqual({
      schemaVersion: "corrupt",
      initialWealth: 654321,
    });
    expect(result.current.validation.valid).toBe(false);

    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it("blocks unreadable persisted Retirement JSON until an explicit repair", async () => {
    localStorage.setItem("meridian:retirement", "{not-json");

    const { result, unmount } = renderHook(() => useConfig());

    expect(result.current.cfg.schemaVersion).toBeNull();
    expect(validateRetirementConfig(result.current.cfg).valid).toBe(false);

    act(() => result.current.upd("initialWealth", 246810));
    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(RETIREMENT_SCHEMA_VERSION));
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toMatchObject({
      schemaVersion: RETIREMENT_SCHEMA_VERSION,
      initialWealth: 246810,
    });
    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it.each([false, null, 42, "saved-as-text", []])(
    "blocks a non-object persisted Retirement root (%p) until an explicit field repair",
    async (persistedRoot) => {
      localStorage.setItem("meridian:retirement", JSON.stringify(persistedRoot));

      const { result, unmount } = renderHook(() => useConfig());

      expect(result.current.validation.valid).toBe(false);
      expect(result.current.cfg.schemaVersion).toBeNull();
      expect(result.current.cfg.glide.startWeights).toEqual(DEFAULT_CFG.glide.startWeights);
      expect(validateRetirementConfig(result.current.cfg).valid).toBe(false);

      act(() => result.current.upd("initialWealth", 135790));
      await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(RETIREMENT_SCHEMA_VERSION));
      expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toMatchObject({
        schemaVersion: RETIREMENT_SCHEMA_VERSION,
        initialWealth: 135790,
      });

      unmount();
      localStorage.removeItem("meridian:retirement");
    }
  );

  it("preserves malformed nested persisted shapes until that field is explicitly repaired", async () => {
    localStorage.setItem("meridian:retirement", JSON.stringify({ ...DEFAULT_CFG, glide: null }));

    const { result, unmount } = renderHook(() => useConfig());

    expect(result.current.validation.valid).toBe(false);
    expect(result.current.cfg.schemaVersion).toBeNull();
    expect(result.current.cfg.glide).toEqual(DEFAULT_CFG.glide);
    expect(validateRetirementConfig(result.current.cfg).valid).toBe(false);

    act(() => result.current.upd("initialWealth", 864200));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:retirement")).initialWealth).toBe(864200)
    );
    expect(result.current.validation.valid).toBe(false);
    expect(JSON.parse(localStorage.getItem("meridian:retirement")).glide).toBeNull();

    act(() => result.current.upd("glide", DEFAULT_CFG.glide));
    await waitFor(() => expect(result.current.validation.valid).toBe(true));
    expect(result.current.cfg.glide).toEqual(DEFAULT_CFG.glide);

    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it.each([[[null]]])(
    "preserves malformed persisted phase members %p for validation while exposing a render-safe config",
    (phases) => {
      const saved = { ...DEFAULT_CFG, phases };
      localStorage.setItem("meridian:retirement", JSON.stringify(saved));

      const { result, unmount } = renderHook(() => useConfig());

      expect(result.current.validation.valid).toBe(false);
      expect(result.current.cfg.schemaVersion).toBeNull();
      expect(result.current.cfg.phases).toEqual(phases);
      expect(localStorage.getItem("meridian:retirement")).toBe(JSON.stringify(saved));

      unmount();
      localStorage.removeItem("meridian:retirement");
    }
  );

  it("keeps a future persisted schema read-only in an older client", async () => {
    const futureConfig = {
      schemaVersion: RETIREMENT_SCHEMA_VERSION + 1,
      initialWealth: 123456,
      futurePlanner: { policy: "newer-client-owned" },
    };
    localStorage.setItem("meridian:retirement", JSON.stringify(futureConfig));

    const { result, unmount } = renderHook(() => useConfig());
    expect(result.current.validation.valid).toBe(false);
    expect(result.current.cfg.schemaVersion).toBe(RETIREMENT_SCHEMA_VERSION + 1);

    act(() => result.current.upd("initialWealth", 999999));
    await waitFor(() => expect(result.current.cfg.initialWealth).toBe(123456));
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toEqual(futureConfig);

    let replacement;
    act(() => {
      replacement = result.current.replace(DEFAULT_CFG);
    });
    expect(replacement).toMatchObject({ valid: true });
    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(RETIREMENT_SCHEMA_VERSION));
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toEqual(DEFAULT_CFG);

    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it("rejects malformed replacement input without changing the current config", async () => {
    localStorage.setItem("meridian:retirement", JSON.stringify(DEFAULT_CFG));
    const { result, unmount } = renderHook(() => useConfig());

    let replacement;
    act(() => {
      replacement = result.current.replace({ ...DEFAULT_CFG, glide: null });
    });

    expect(replacement).toMatchObject({ valid: false });
    expect(result.current.cfg.glide).toEqual(DEFAULT_CFG.glide);
    expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toEqual(DEFAULT_CFG);
    expect(prepareRetirementConfig(false)).toMatchObject({ valid: false });

    unmount();
    localStorage.removeItem("meridian:retirement");
  });

  it("migrates the original persisted legacy shape before filling new defaults", () => {
    localStorage.setItem(
      "meridian:retirement",
      JSON.stringify({
        schemaVersion: 1,
        fire: { fiMultiple: 25 },
        savings: { monthlyContribution: 4321 },
        retirement: { monthlyWithdrawal: 7654 },
      })
    );

    const { result, unmount } = renderHook(() => useConfig());

    expect(result.current.cfg.fire.monthlySavings).toBe(4321);
    expect(result.current.cfg.fire.monthlyExpenses).toBe(7654);
    unmount();
    localStorage.removeItem("meridian:retirement");
  });
});

describe("Retirement weight validity", () => {
  it.each([
    [0.996, 99.6, false],
    [1, 100, true],
    [1.004, 100.4, false],
  ])("preserves and validates an actual %s total", (weight, displayPercent, valid) => {
    expect(summarizeRetirementWeights([{ ticker: "SPY", weight }])).toEqual({
      total: weight,
      displayPercent,
      valid,
    });
  });
});

describe("DEFAULT_RE_CFG investment-mode fields", () => {
  it("defaults usage to primary so existing users see no change", () => {
    expect(DEFAULT_RE_CFG.usage).toBe("primary");
  });

  it("includes rental income tax fields (default off)", () => {
    expect(DEFAULT_RE_CFG.rentalIncomeTaxRate).toBe(0);
    expect(DEFAULT_RE_CFG.rentalIncomeDeductiblePct).toBe(0);
  });

  it("normalizes legacy country tax presets into the source-backed 2025 policy", () => {
    const normalized = normalizeRealEstateConfig({
      de: { taxOnSale: { holdingPeriodExemptYears: 7 } },
      br: { taxOnSale: { capitalGainsPct: 15, holdingPeriodExemptYears: 9 } },
    });

    expect(normalized.de.taxOnSale).toMatchObject({
      taxYear: 2025,
      holdingPeriodExemptYears: 10,
      brExemption: "none",
    });
    expect(normalized.br.taxOnSale).toMatchObject({
      taxYear: 2025,
      capitalGainsPct: 0,
      holdingPeriodExemptYears: 0,
      depreciationClaimedAnnual: null,
    });
  });

  it("preserves valid countries and fails closed to a repairable empty selection", () => {
    expect(normalizeRealEstateCountries(["br", "de"])).toEqual(["br", "de"]);
    expect(normalizeRealEstateCountries(["br", null, "de", "br", "xx"])).toEqual([]);
    expect(normalizeRealEstateCountries([null, "xx"])).toEqual([]);
    expect(normalizeRealEstateCountries("br")).toEqual([]);
    expect(normalizeRealEstateCountries(undefined)).toEqual(["de"]);
  });

  it("converts monthly savings from base currency, not initial-equity currency", () => {
    const store = new Map();
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    };
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
    Object.defineProperty(window, "localStorage", { value: storage, configurable: true });

    localStorage.setItem(
      "meridian:realestate",
      JSON.stringify({
        ...DEFAULT_RE_CFG,
        baseCurrency: "EUR",
        initialEquityCcy: "BRL",
        initialEquity: 1000,
      })
    );
    const calls = [];
    const convert = (amount, from, to) => {
      calls.push([amount, from, to]);
      return from === "BRL" && to === "EUR" ? amount * 0.2 : amount;
    };

    const { result } = renderHook(() => useRealEstateConfig());
    const payload = result.current.toApiPayload("de", 0.07, 777, convert);

    expect(payload.initial_wealth).toBe(200);
    expect(payload.monthly_savings).toBe(777);
    expect(payload.tax_on_sale).toMatchObject({
      tax_year: 2025,
      depreciation_claimed_annual: null,
      br_exemption: "none",
      br_reinvestment_pct: 0,
    });
    expect(calls).toContainEqual([1000, "BRL", "EUR"]);
    expect(calls).not.toContainEqual([777, "BRL", "EUR"]);
  });

  it("preserves malformed persisted assumptions as a blocking domain error", async () => {
    localStorage.setItem(
      "meridian:realestate",
      JSON.stringify({ initialEquity: "123456", de: { mortgage: null } })
    );

    const { result, unmount } = renderHook(() => useRealEstateConfig());

    expect(result.current.persistedConfigErrorPath).toBe("initialEquity");
    expect(result.current.cfg.initialEquity).toBe("123456");
    expect(result.current.cfg.de.mortgage).toEqual(DEFAULT_RE_CFG.de.mortgage);
    expect(() => result.current.toApiPayload("de", 0.07, 777, (amount) => amount)).toThrow(
      "Invalid persisted Real Estate configuration at initialEquity"
    );

    act(() => result.current.upd("initialEquity", 123456));
    await waitFor(() => expect(result.current.persistedConfigErrorPath).toBe("de.mortgage"));
    act(() => result.current.upd("de.mortgage.annualRate", 4));
    await waitFor(() => expect(result.current.persistedConfigErrorPath).toBeNull());
    expect(result.current.cfg.de.mortgage.annualRate).toBe(4);

    unmount();
    localStorage.removeItem("meridian:realestate");
  });

  it("preserves a malformed persisted Real Estate root as a blocking, repairable error", async () => {
    localStorage.setItem("meridian:realestate", "false");

    const { result, unmount } = renderHook(() => useRealEstateConfig());

    expect(result.current.persistedConfigErrorPath).toBe("config");
    expect(() => result.current.toApiPayload("de", 0.07, 777, (amount) => amount)).toThrow(
      "Invalid persisted Real Estate configuration at config"
    );
    act(() => result.current.upd("initialEquity", 123456));
    await waitFor(() => expect(result.current.persistedConfigErrorPath).toBeNull());
    expect(result.current.cfg.initialEquity).toBe(123456);
    unmount();
    localStorage.removeItem("meridian:realestate");
  });

  it("blocks malformed persisted Real Estate JSON until an explicit repair", async () => {
    localStorage.setItem("meridian:realestate", "{not-json");

    const { result, unmount } = renderHook(() => useRealEstateConfig());

    expect(result.current.persistedConfigErrorPath).toBe("config");
    act(() => result.current.upd("initialEquity", 654321));
    await waitFor(() => expect(result.current.persistedConfigErrorPath).toBeNull());
    expect(JSON.parse(localStorage.getItem("meridian:realestate"))).toEqual({
      initialEquity: 654321,
      br: { closingCosts: { brokerPct: 0 } },
    });
    unmount();
    localStorage.removeItem("meridian:realestate");
  });

  it("fills absent legacy real-estate fields without manufacturing a persistence error", () => {
    localStorage.setItem("meridian:realestate", JSON.stringify({ countries: ["br"] }));

    const { result, unmount } = renderHook(() => useRealEstateConfig());

    expect(result.current.persistedConfigErrorPath).toBeNull();
    expect(result.current.cfg.br.propertyPrice).toBe(DEFAULT_RE_CFG.br.propertyPrice);
    unmount();
    localStorage.removeItem("meridian:realestate");
  });

  it.each([
    [null, "holdingYears", 0],
    [{ countries: ["de", "br"] }, "holdingYears", 6],
    [{ br: { propertyPrice: 500000 } }, "br.monthlyRent", 6],
  ])(
    "keeps the Brazilian buyer broker fee of saved scenario %j after an edit to %s",
    async (saved, path, brokerPct) => {
      if (saved) localStorage.setItem("meridian:realestate", JSON.stringify(saved));

      const { result, unmount } = renderHook(() => useRealEstateConfig());
      expect(result.current.cfg.br.closingCosts.brokerPct).toBe(brokerPct);

      act(() => result.current.upd(path, 20));
      await waitFor(() =>
        expect(JSON.parse(localStorage.getItem("meridian:realestate")).br.closingCosts).toEqual({
          brokerPct,
        })
      );
      expect(result.current.cfg.br.closingCosts.brokerPct).toBe(brokerPct);
      unmount();
      localStorage.removeItem("meridian:realestate");
    }
  );

  it.each([
    [null, "de", 0],
    [{ holdingYears: 15 }, "de", 6],
    [{ holdingYears: 15 }, "br", 0],
  ])(
    "stores the Brazilian buyer broker fee of %j after a %s reset",
    async (saved, country, brokerPct) => {
      if (saved) localStorage.setItem("meridian:realestate", JSON.stringify(saved));

      const { result, unmount } = renderHook(() => useRealEstateConfig());
      act(() => result.current.resetCountry(country));
      await waitFor(() =>
        expect(
          JSON.parse(localStorage.getItem("meridian:realestate")).br.closingCosts
        ).toMatchObject({
          brokerPct,
        })
      );
      expect(result.current.cfg.br.closingCosts.brokerPct).toBe(brokerPct);
      unmount();
      localStorage.removeItem("meridian:realestate");
    }
  );

  it.each([[null], [[]]])(
    "keeps a malformed Brazilian closingCosts value %j blocking after an unrelated edit",
    async (closingCosts) => {
      localStorage.setItem("meridian:realestate", JSON.stringify({ br: { closingCosts } }));

      const { result, unmount } = renderHook(() => useRealEstateConfig());
      act(() => result.current.upd("holdingYears", 20));
      act(() => result.current.batchUpd({ initialEquity: 1000 }));

      await waitFor(() =>
        expect(JSON.parse(localStorage.getItem("meridian:realestate"))).toEqual({
          br: { closingCosts },
          holdingYears: 20,
          initialEquity: 1000,
        })
      );
      expect(result.current.persistedConfigErrorPath).toBe("br.closingCosts");
      unmount();
      localStorage.removeItem("meridian:realestate");
    }
  );

  it("rejects a malformed synchronized Real Estate replacement before planning", async () => {
    const { result, unmount } = renderHook(() => useRealEstateConfig());

    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: {
            key: "meridian:realestate",
            newValue: JSON.stringify({ de: { closingCosts: [] } }),
          },
        })
      );
    });

    await waitFor(() => expect(result.current.persistedConfigErrorPath).toBe("de.closingCosts"));
    expect(() => result.current.toApiPayload("de", 0.07, 777, (amount) => amount)).toThrow(
      "Invalid persisted Real Estate configuration at de.closingCosts"
    );

    unmount();
    localStorage.removeItem("meridian:realestate");
  });
});

describe("buildLegacyToMultiPhase (F14)", () => {
  const baseCfg = (overrides = {}) => ({
    savings: { startYear: 0, monthlyContribution: 1500 },
    retirement: {
      method: "fixed_real",
      monthlyWithdrawal: 5000,
      withdrawalRate: 4,
      startYear: 10,
      ...overrides.retirement,
    },
    ...overrides,
  });

  it("propagates GK guardrails on the retirement phase", () => {
    const cfg = baseCfg({
      retirement: {
        method: "guyton_klinger",
        guardrails: {
          initialRate: 4,
          upperGuardPct: 20,
          lowerGuardPct: 20,
          cutPct: 10,
          raisePct: 10,
          noCutLastYears: 15,
        },
      },
    });
    const phases = buildLegacyToMultiPhase(cfg);
    const retirement = phases[1];
    expect(retirement.withdrawalMethod).toBe("guyton_klinger");
    expect(retirement.guardrails).toBeDefined();
    expect(retirement.guardrails.initialRate).toBe(4);
    expect(retirement.guardrails.noCutLastYears).toBe(15);
  });

  it("does not invent guardrails for non-GK methods", () => {
    const phases = buildLegacyToMultiPhase(baseCfg());
    expect(phases[1].guardrails).toBeUndefined();
  });
});

describe("phaseIntent", () => {
  it("treats pct_portfolio phases with a positive rate as spending", () => {
    expect(
      phaseIntent({
        monthlyContribution: 0,
        monthlyWithdrawal: 0,
        withdrawalMethod: "pct_portfolio",
        withdrawalRate: 4,
      })
    ).toBe("spending");
  });

  it("treats simultaneous saving and pct_portfolio withdrawal as bridge", () => {
    expect(
      phaseIntent({
        monthlyContribution: 500,
        monthlyWithdrawal: 0,
        withdrawalMethod: "pct_portfolio",
        withdrawalRate: 4,
      })
    ).toBe("bridge");
  });

  it("ignores a dormant fixed amount under a zero-rate percentage method", () => {
    expect(
      phaseIntent({
        monthlyContribution: 0,
        monthlyWithdrawal: 5000,
        withdrawalMethod: "pct_portfolio",
        withdrawalRate: 0,
      })
    ).toBe("saving");
  });

  it("treats Guyton-Klinger as spending only with valid guardrails", () => {
    expect(
      phaseIntent({
        monthlyContribution: 0,
        monthlyWithdrawal: 5000,
        withdrawalMethod: "guyton_klinger",
        withdrawalRate: 0,
        guardrails: { initialRate: 3.5 },
      })
    ).toBe("spending");
    expect(
      phaseIntent({
        monthlyContribution: 0,
        monthlyWithdrawal: 5000,
        withdrawalMethod: "guyton_klinger",
        withdrawalRate: 4,
        guardrails: { initialRate: 0 },
      })
    ).toBe("saving");
  });
});

describe("formatParamAmount", () => {
  it("shows real-estate parameters in their source currency with base equivalent", () => {
    const params = {
      propertyPrice: 800000,
      currencies: { propertyPrice: "BRL" },
    };
    const convert = (amount, from, to) => {
      expect(from).toBe("BRL");
      expect(to).toBe("EUR");
      return amount * 0.18;
    };

    const label = formatParamAmount(params, "propertyPrice", "EUR", convert);
    expect(label).toContain("R$");
    expect(label).toContain("€");
    expect(label).toContain("\u2248");
  });

  it("preserves an explicit zero down payment in retained parameter summaries", () => {
    const params = JSON.parse(JSON.stringify(DEFAULT_RE_CFG.de));
    params.propertyPrice = 500_000;
    params.mortgage.downPaymentPct = 0;

    const summary = buildParamSummary("de", "primary", params, "EUR");

    expect(summary).toContain("Down payment: 0% (€0)");
    expect(summary).not.toContain("Down payment: 0% (€100.0K)");
  });

  it("renders retained assumptions with the immutable request-plan FX snapshot", () => {
    const params = JSON.parse(JSON.stringify(DEFAULT_RE_CFG.br));
    params.propertyPrice = 800_000;
    params.currencies.propertyPrice = "BRL";
    const submittedRates = { "BRL/EUR": 0.17, "EUR/BRL": 1 / 0.17 };
    const submittedConvert = (amount, from, to) =>
      convertWithFxSnapshot(amount, from, to, submittedRates);

    const summary = buildParamSummary("br", "primary", params, "EUR", submittedConvert);

    expect(summary).toContain("€136.0K");
    expect(summary).not.toContain("€120.0K");
    expect(convertWithFxSnapshot(800_000, "BRL", "EUR", { "BRL/EUR": 0.15 })).toBe(120_000);
  });
});
