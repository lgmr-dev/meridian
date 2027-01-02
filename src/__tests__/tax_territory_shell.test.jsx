import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import TaxTab from "../tax/TaxTab";
import { applyLang, T } from "../i18n";

const KEY = "meridian:tax";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const ISO_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const FIELDS = [
  {
    id: "married",
    label: "Joint filing",
    help: "Synthetic help for the joint filing.",
    kind: "enum",
    scope: "owner",
    stored_type: "boolean",
    options: [
      { value: false, label: "Single" },
      { value: true, label: "Joint" },
    ],
  },
  {
    id: "kist_rate",
    label: "Extra rate",
    help: "Synthetic help for the extra rate.",
    kind: "enum",
    scope: "owner",
    stored_type: "number",
    options: [
      { value: 0, label: "None" },
      { value: 0.08, label: "Low" },
      { value: 0.09, label: "High" },
    ],
  },
  {
    id: "noActivityYears",
    label: "Quiet years",
    help: "Synthetic help for the quiet years.",
    kind: "year_set",
    scope: "owner",
    stored_type: "integer_array",
    years: [2021],
  },
  {
    id: "spekCarryBack",
    label: "Carry back",
    help: "Synthetic help for the carry back.",
    kind: "boolean",
    scope: "owner",
    stored_type: "boolean",
  },
  {
    id: "jointSplitScheduleByYear",
    label: "Split rows",
    help: "Synthetic help for the split rows.",
    kind: "by_year_rows",
    scope: "owner",
    stored_type: "object",
    years: [2022],
    row_keys: [
      { id: "startDate", label: "Start", kind: "date", stored_type: "string" },
      { id: "endDate", label: "End", kind: "date", stored_type: "string" },
      { id: "share", label: "Share", kind: "decimal", stored_type: "number" },
    ],
  },
  {
    id: "pauschbetragAlreadyUsedByYear",
    label: "Used allowance",
    help: "Synthetic help for the used allowance.",
    kind: "by_year",
    scope: "owner",
    stored_type: "object",
    years: [2022],
    value_kind: "decimal",
    value_stored_type: "string",
    minimum: "0",
    maximum: "3000",
  },
  {
    id: "filingContextCompleteByYear",
    label: "Context complete",
    help: "Synthetic help for the context.",
    kind: "by_year",
    scope: "owner",
    stored_type: "object",
    years: [2022],
    value_kind: "boolean",
    value_stored_type: "boolean",
  },
];

const DEFAULTS = {
  csvFiles: [],
  pwcFiles: [],
  kist_rate: 0,
  married: false,
  spekCarryBack: false,
  spekCarryBackCap: "1000000",
  jointSplitScheduleByYear: {},
  noActivityYears: [],
  pauschbetragAlreadyUsedByYear: {},
  filingContextCompleteByYear: {},
};

const NORMALIZED_FIELDS = [
  "csvFiles",
  "pwcFiles",
  "spekCarryBack",
  "spekCarryBackCap",
  "jointSplitScheduleByYear",
  "noActivityYears",
  "pauschbetragAlreadyUsedByYear",
  "filingContextCompleteByYear",
];

const RECORD_EDITOR = {
  kind: "record_editor",
  id: "classifications",
  title: "Synthetic classifications",
  fields: [
    {
      id: "type",
      label: "Kind",
      help: "Synthetic help for the kind.",
      kind: "enum",
      scope: "analysis",
      stored_type: "string",
      options: [
        { value: "ALPHA", label: "Alpha" },
        { value: "BETA", label: "Beta" },
      ],
    },
  ],
  records: [
    { key: "ZZ0000000001", label: "Synthetic fund", values: { type: "ALPHA" }, overridden: false },
  ],
  put_operation: "putOverride",
  delete_operation: "deleteOverride",
};

function analysis(id, extra = {}) {
  return { ...DEFAULTS, id, name: `Synthetic ${id}`, csvFiles: [`${id}.csv`], ...extra };
}

function presentationFor(id, state, ids = [id], { amount = "1234.50", label = "Summary" } = {}) {
  return {
    analysis_id: id,
    views: [
      {
        id: "summary.2022.engine",
        label: `${label} 2022`,
        year: 2022,
        variant: "engine",
        sections: [
          {
            kind: "metrics",
            id: "totals",
            title: "Synthetic totals",
            items: [
              {
                id: "due",
                label: "Synthetic due",
                help: "Synthetic help for the due amount.",
                cell: { kind: "money", value: amount, currency: "EUR", scale: 2 },
              },
            ],
          },
        ],
      },
    ],
    years: [2022],
    variants: [{ id: "engine", label: "Engine" }],
    actions: [],
    format_locale: "de-DE",
    classification_version: state.version,
    source_fingerprints: Object.fromEntries(state.sources.map((s) => [s.name, s.sha256])),
    analysis_ids: ids,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function pluginServer({ plugins, registry = "readable", handlers = {}, sources } = {}) {
  const state = {
    version: "v1",
    sources: sources ?? [
      { name: "a1.csv", kind: "statement", sha256: SHA_A, size: 10, year: 2022 },
    ],
  };
  const calls = [];
  const defaults = {
    analysisForm: (body) => ({
      fields: FIELDS,
      defaults: DEFAULTS,
      years: [2022],
      normalized_fields: NORMALIZED_FIELDS,
      ...(body.analysis?.noActivityYears?.includes?.(2021) ? { years: [2021, 2022] } : {}),
    }),
    discoverAnalyses: (body) => ({
      revision: body.revision,
      write_back: false,
      normalized: {},
      auto: {},
      added: [],
    }),
    listSources: () => ({ sources: state.sources, years: [2022] }),
    listOverrides: () => ({ classification_version: state.version, record_editor: RECORD_EDITOR }),
    computeChain: (body) =>
      body.cache_only ? { status: "not_cached" } : presentationFor(body.analysis.id, state),
    computeBatch: (body) =>
      body.cache_only
        ? { status: "not_cached" }
        : {
            presentations: body.analysis_ids.map((id) =>
              presentationFor(id, state, body.analysis_ids)
            ),
            classification_version: state.version,
            source_fingerprints: Object.fromEntries(state.sources.map((s) => [s.name, s.sha256])),
            analysis_ids: body.analysis_ids,
          },
    export: () => ({
      sections: [
        {
          kind: "download",
          id: "file",
          label: "Synthetic export file",
          filename: "synthetic-export.txt",
          content_type: "text/plain",
          content: "synthetic",
        },
      ],
    }),
    putOverride: () => {
      state.version = "v2";
      return { classification_version: state.version };
    },
    deleteOverride: () => {
      state.version = "v3";
      return { classification_version: state.version };
    },
    deleteSource: (body) => {
      state.sources = state.sources.filter((source) => source.name !== body.name);
      return { done: true };
    },
    putSource: () => ({ results: [] }),
  };
  const entries = plugins ?? [
    {
      id: "meridian-tax-de",
      family: "tax",
      binding: { territory: "DE" },
      version: "1.0.0",
      contract_version: "1",
      contract_revision: "r1",
      state: "ready",
    },
  ];
  const fetchMock = vi.fn(async (url, init = {}) => {
    const path = String(url);
    if (path.endsWith("/api/plugins")) {
      return { ok: true, status: 200, json: async () => ({ plugins: entries, registry }) };
    }
    if (path.endsWith("/health")) {
      calls.push({ operation: "health", body: path });
      for (const entry of entries) entry.state = "ready";
      return { ok: true, status: 200, json: async () => ({ id: entries[0].id, state: "ready" }) };
    }
    const match = path.match(/\/api\/territories\/DE\/tax\/([A-Za-z]+)$/);
    if (!match) throw new Error(`unexpected request ${path}`);
    const operation = match[1];
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ operation, body });
    const handler = handlers[operation] ?? defaults[operation];
    const answer = await handler(body, state, defaults);
    if (answer?.problem) {
      return { ok: false, status: answer.problem.status, json: async () => answer.problem.body };
    }
    return { ok: true, status: 200, json: async () => answer };
  });
  vi.stubGlobal("fetch", fetchMock);
  return { state, calls, fetchMock, of: (op) => calls.filter((call) => call.operation === op) };
}

function stored() {
  return JSON.parse(localStorage.getItem(KEY));
}

function store(value) {
  localStorage.setItem(KEY, JSON.stringify(value));
}

async function renderReady(server) {
  const view = render(<TaxTab />);
  await waitFor(() => expect(server.of("listOverrides").length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.getByRole("tab", { name: T.taxShell.tabs.result })));
  return view;
}

async function clickCompute() {
  const run = await screen.findByRole("button", { name: /COMPUTE/ });
  await waitFor(() => expect(run).toBeEnabled());
  fireEvent.click(run);
}

async function computeAndShow() {
  await clickCompute();
  await screen.findByText(/1\.234,50/);
}

beforeEach(() => {
  localStorage.clear();
  applyLang("en");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  applyLang("en");
});

describe("Tax shell territory and legacy shapes", () => {
  it("loads a stored analysis without territory as DE and keeps the stored value unchanged", async () => {
    const original = { activeId: "a1", analyses: [analysis("a1")] };
    store(original);
    const server = pluginServer();
    await renderReady(server);
    await waitFor(() => expect(server.of("computeChain").length).toBe(1));

    expect(server.of("discoverAnalyses")[0].body.analyses).toEqual([
      { ...original.analyses[0], territory: "DE" },
    ]);
    expect(server.of("computeChain")[0].body).toEqual({
      analysis: { ...original.analyses[0], territory: "DE" },
      locale: "en",
      cache_only: true,
    });
    expect(server.of("analysisForm").every((call) => call.body.analysis.territory === "DE")).toBe(
      true
    );
    expect(stored()).toEqual(original);
  });

  it("runs the flat-shape step only when the plug-in is ready", async () => {
    const flat = {
      kist_rate: 0.09,
      married: true,
      spekCarryBack: true,
      spekCarryBackCap: "5000",
      jointSplitScheduleByYear: {},
      noActivityYears: [2021],
      pauschbetragAlreadyUsedByYear: { 2021: "100" },
      filingContextCompleteByYear: { 2021: true },
    };
    store(flat);
    pluginServer({ plugins: [] });
    const first = render(<TaxTab />);
    await screen.findByText(T.taxShell.notInstalled);
    expect(stored()).toEqual(flat);
    first.unmount();

    vi.spyOn(crypto, "randomUUID").mockReturnValue("flat-id");
    pluginServer();
    render(<TaxTab />);
    await waitFor(() =>
      expect(stored()).toEqual({
        activeId: "flat-id",
        analyses: [
          {
            csvFiles: [],
            pwcFiles: [],
            kist_rate: 0.09,
            married: true,
            spekCarryBack: true,
            spekCarryBackCap: "5000",
            jointSplitScheduleByYear: {},
            noActivityYears: [2021],
            pauschbetragAlreadyUsedByYear: { 2021: "100" },
            filingContextCompleteByYear: { 2021: true },
            id: "flat-id",
            name: "Default",
            territory: "DE",
          },
        ],
      })
    );
  });

  it("shows an analysis with an invalid territory as unavailable and refuses its compute", async () => {
    const original = {
      activeId: "x1",
      analyses: [analysis("x1", { territory: "de" }), analysis("a1")],
    };
    store(original);
    const server = pluginServer();
    await renderReady(server);
    expect(screen.getByText(T.taxShell.analysisUnavailableBody)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /COMPUTE/ })).toBeDisabled();
    expect(server.of("discoverAnalyses")[0].body.analyses.map((item) => item.id)).toEqual(["a1"]);
    expect(server.of("computeChain")).toHaveLength(0);
    expect(stored()).toEqual(original);
  });
});

describe("Tax shell plug-in state", () => {
  it.each([
    [{ plugins: [] }, T.taxShell.notInstalled],
    [{ registry: "unreadable", plugins: [] }, T.taxShell.registryUnreadable],
    [
      {
        plugins: [{ id: "tax", family: "tax", binding: { territory: "DE" }, state: "unconfirmed" }],
      },
      T.taxShell.pluginStates.unconfirmed,
    ],
  ])("shows the state and no number (%#)", async (options, text) => {
    store({ activeId: null, analyses: [] });
    const server = pluginServer(options);
    const { container } = render(<TaxTab />);
    await screen.findByText(new RegExp(text));
    expect(server.calls).toEqual([]);
    expect(container.textContent).not.toMatch(/\d/);
  });
});

describe("Tax shell writers of meridian:tax", () => {
  it("applies normalized fields only on write_back, auto fields, added analyses and the activeId repair", async () => {
    const a1 = analysis("a1", { noActivityYears: ["2021", 2021], kist_rate: 0.08 });
    const a2 = analysis("auto-o-2022", { auto: true, owner_key: "o", year: 2022 });
    delete a2.filingContextCompleteByYear;
    store({ activeId: "missing", analyses: [a1, a2] });
    const server = pluginServer({
      handlers: {
        discoverAnalyses: (body) => ({
          revision: body.revision,
          write_back: true,
          normalized: {
            a1: { ...DEFAULTS, csvFiles: ["a1.csv"], noActivityYears: [2021], kist_rate: 0 },
            "auto-o-2022": {
              ...DEFAULTS,
              csvFiles: ["auto-o-2022.csv"],
              filingContextCompleteByYear: {},
            },
          },
          auto: {
            "auto-o-2022": {
              csvFiles: ["auto-o-2022.csv", "extra.csv"],
              pwcFiles: [],
              owner_key: "o",
              owner_type: "Individual",
              year: 2022,
              auto: true,
              name: "Renamed by discovery",
            },
          },
          added: [{ ...DEFAULTS, id: "auto-o-2023", name: "Synthetic added", auto: true }],
        }),
      },
    });
    await renderReady(server);
    await waitFor(() =>
      expect(stored()).toEqual({
        activeId: "a1",
        analyses: [
          { ...a1, noActivityYears: [2021] },
          {
            ...a2,
            csvFiles: ["auto-o-2022.csv", "extra.csv"],
            owner_type: "Individual",
            filingContextCompleteByYear: {},
          },
          { ...DEFAULTS, id: "auto-o-2023", name: "Synthetic added", auto: true, territory: "DE" },
        ],
      })
    );
    expect(server.of("discoverAnalyses")[0].body.dismissed).toEqual([]);
  });

  it("ignores normalized fields when write_back is false and keeps an unchanged analysis", async () => {
    const original = {
      activeId: "a1",
      dismissed: ["auto-x-2020"],
      analyses: [analysis("a1", { noActivityYears: ["2021"] }), analysis("a2")],
    };
    store(original);
    const server = pluginServer({
      handlers: {
        discoverAnalyses: (body) => ({
          revision: body.revision,
          write_back: false,
          normalized: { a1: { noActivityYears: [2021] } },
          auto: {},
          added: [],
        }),
      },
    });
    await renderReady(server);
    expect(server.of("discoverAnalyses")[0].body.dismissed).toEqual(["auto-x-2020"]);
    expect(stored()).toEqual(original);
  });

  it("creates, renames, selects and deletes analyses with an inline confirmation", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue("new-id");
    const a1 = analysis("a1");
    store({ activeId: "a1", analyses: [a1] });
    const server = pluginServer();
    await renderReady(server);

    fireEvent.click(screen.getByRole("button", { name: T.taxShell.newAnalysis }));
    fireEvent.change(screen.getByLabelText(T.taxShell.analysisName), {
      target: { value: "Synthetic new" },
    });
    fireEvent.click(screen.getByRole("button", { name: T.taxShell.add }));
    const created = { ...DEFAULTS, id: "new-id", name: "Synthetic new", territory: "DE" };
    await waitFor(() => expect(stored()).toEqual({ activeId: "new-id", analyses: [a1, created] }));

    fireEvent.click(screen.getByRole("button", { name: /Synthetic a1/ }));
    await waitFor(() => expect(stored().activeId).toBe("a1"));

    fireEvent.click(screen.getAllByRole("button", { name: T.taxShell.rename })[1]);
    const input = screen.getByLabelText(T.taxShell.analysisName);
    fireEvent.change(input, { target: { value: "Synthetic renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(stored().analyses[1]).toEqual({ ...created, name: "Synthetic renamed" })
    );

    fireEvent.click(screen.getAllByRole("button", { name: T.taxShell.delete })[0]);
    expect(stored().analyses).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: T.taxShell.confirmYes }));
    await waitFor(() =>
      expect(stored()).toEqual({
        activeId: "new-id",
        analyses: [{ ...created, name: "Synthetic renamed" }],
        analysisTombstones: { a1: expect.stringMatching(ISO_TIMESTAMP) },
      })
    );
    expect(server.of("analysisForm").some((call) => call.body.analysis.id === "new-id")).toBe(true);
  });

  it("assigns, removes and deletes source files of the active analysis", async () => {
    const a1 = analysis("a1", { csvFiles: [] });
    const a2 = analysis("a2", { csvFiles: ["shared.csv"] });
    store({ activeId: "a1", analyses: [a1, a2] });
    const server = pluginServer({
      sources: [
        { name: "shared.csv", kind: "statement", sha256: SHA_A, size: 1, year: 2022 },
        { name: "report.pdf", kind: "document", sha256: SHA_B, size: 1, year: 2022 },
      ],
    });
    await renderReady(server);
    await screen.findByText("report.pdf");

    const assign = () => screen.getAllByRole("button", { name: T.taxShell.assign });
    fireEvent.click(assign()[0]);
    await waitFor(() => expect(stored().analyses[0].csvFiles).toEqual(["shared.csv"]));
    fireEvent.click(assign()[0]);
    await waitFor(() => expect(stored().analyses[0].pwcFiles).toEqual(["report.pdf"]));

    fireEvent.click(screen.getAllByRole("button", { name: T.taxShell.unassign })[1]);
    await waitFor(() => expect(stored().analyses[0].pwcFiles).toEqual([]));

    const row = screen.getByText("shared.csv").parentElement;
    fireEvent.click(within(row).getByRole("button", { name: T.taxShell.delete }));
    expect(server.of("deleteSource")).toHaveLength(0);
    fireEvent.click(within(row).getByRole("button", { name: T.taxShell.confirmYes }));
    await waitFor(() =>
      expect(stored()).toEqual({
        activeId: "a1",
        analyses: [
          {
            ...a1,
            csvFiles: [],
            pwcFiles: [],
            fileAddedAt: {
              "shared.csv": expect.stringMatching(ISO_TIMESTAMP),
              "report.pdf": expect.stringMatching(ISO_TIMESTAMP),
            },
            fileTombstones: {
              "shared.csv": expect.stringMatching(ISO_TIMESTAMP),
              "report.pdf": expect.stringMatching(ISO_TIMESTAMP),
            },
          },
          {
            ...a2,
            csvFiles: [],
            pwcFiles: [],
            fileTombstones: { "shared.csv": expect.stringMatching(ISO_TIMESTAMP) },
          },
        ],
      })
    );
    expect(server.of("deleteSource")[0].body).toEqual({ name: "shared.csv" });
  });

  it("keeps a removed file and a deleted analysis out of the next discovery and compute", async () => {
    const auto = (id, year) =>
      analysis(id, {
        auto: true,
        owner_key: "o",
        owner_type: "Individual",
        year,
        csvFiles: ["right.csv", "wrong.csv"],
      });
    const discovered = [auto("auto-o-2022", 2022), auto("auto-o-2023", 2023)];
    store({ activeId: "auto-o-2022", analyses: discovered });
    const options = {
      sources: ["right.csv", "wrong.csv"].map((name) => ({
        name,
        kind: "statement",
        sha256: SHA_A,
        size: 1,
        year: 2022,
      })),
      handlers: {
        discoverAnalyses: (body) => ({
          revision: body.revision,
          write_back: false,
          normalized: {},
          auto: Object.fromEntries(
            discovered.map(({ id, csvFiles, pwcFiles }) => [id, { csvFiles, pwcFiles, auto: true }])
          ),
          added: discovered.filter(({ id }) => !body.analyses.some((known) => known.id === id)),
        }),
        putSource: () => ({
          results: [{ name: "wrong.csv", status: "stored", code: null, warnings: [] }],
        }),
      },
    };
    const first = await renderReady(pluginServer(options));
    fireEvent.click(screen.getAllByRole("button", { name: T.taxShell.delete })[1]);
    fireEvent.click(screen.getByRole("button", { name: T.taxShell.confirmYes }));
    await waitFor(() => expect(stored().analyses).toHaveLength(1));
    fireEvent.click(screen.getAllByRole("button", { name: T.taxShell.unassign })[1]);
    await waitFor(() => expect(stored().analyses[0].csvFiles).toEqual(["right.csv"]));
    first.unmount();

    const server = pluginServer(options);
    await renderReady(server);
    await clickCompute();
    await waitFor(() =>
      expect(server.of("computeChain").some((call) => !call.body.cache_only)).toBe(true)
    );

    expect(stored().analyses.map(({ id, csvFiles }) => [id, csvFiles])).toEqual([
      ["auto-o-2022", ["right.csv"]],
    ]);
    const sent = server.of("computeChain").at(-1).body.analysis;
    expect(sent.csvFiles).toEqual(["right.csv"]);
    expect(Object.keys(sent)).not.toEqual(expect.arrayContaining(["fileTombstones"]));

    fireEvent.change(screen.getByLabelText(T.taxShell.uploadFiles), {
      target: { files: [new window.File(["synthetic"], "wrong.csv")] },
    });
    await waitFor(() => expect(stored().analyses[0].csvFiles).toEqual(["right.csv", "wrong.csv"]));
  });

  it("moves an uploaded replacement to the year that discovery gives it", async () => {
    const removedByAFastClock = "2099-01-01T00:00:00.000Z";
    const auto = (id, year) =>
      analysis(id, {
        auto: true,
        owner_key: "o",
        owner_type: "Individual",
        year,
        fileTombstones: { "statement.csv": removedByAFastClock },
      });
    const lastChange = ({ fileAddedAt, fileTombstones }) => {
      const order = Math.sign(
        Date.parse(fileAddedAt["statement.csv"]) - Date.parse(fileTombstones["statement.csv"])
      );
      return { "-1": "removed", 0: "pending", 1: "added" }[order];
    };
    let discoveredYear = 2023;
    const files = (year) => ({
      csvFiles: year === discoveredYear ? ["statement.csv"] : [],
      pwcFiles: [],
    });
    store({
      activeId: "auto-o-2022",
      analyses: [auto("auto-o-2022", 2022), auto("auto-o-2023", 2023)],
    });
    const server = pluginServer({
      handlers: {
        discoverAnalyses: (body) => ({
          revision: body.revision,
          write_back: false,
          normalized: {},
          auto: { "auto-o-2022": files(2022), "auto-o-2023": files(2023) },
          added: [],
        }),
        putSource: () => ({
          results: [{ name: "statement.csv", status: "stored", code: null, warnings: [] }],
        }),
      },
    });
    await renderReady(server);
    expect(stored().analyses.map(({ csvFiles }) => csvFiles)).toEqual([[], []]);

    const upload = () =>
      fireEvent.change(screen.getByLabelText(T.taxShell.uploadFiles), {
        target: { files: [new window.File(["synthetic"], "statement.csv")] },
      });
    upload();
    await waitFor(() => expect(stored().analyses[1].csvFiles).toEqual(["statement.csv"]));
    expect(stored().analyses.map(({ csvFiles }) => csvFiles)).toEqual([[], ["statement.csv"]]);
    expect(stored().analyses.map(lastChange)).toEqual(["removed", "added"]);

    discoveredYear = 2022;
    await waitFor(() => expect(screen.getByLabelText(T.taxShell.uploadFiles)).toBeEnabled());
    upload();
    await waitFor(() => expect(stored().analyses[0].csvFiles).toEqual(["statement.csv"]));
    expect(stored().analyses[1].csvFiles).toEqual([]);
    expect(stored().analyses.map(lastChange)).toEqual(["added", "removed"]);
  });

  it("computes nothing until discovery applies an upload, also after a failure and a retry", async () => {
    const auto = (id, extra) => analysis(id, { auto: true, csvFiles: [], ...extra });
    store({
      activeId: "auto-o-2022",
      analyses: [
        auto("auto-o-2022", { csvFiles: ["other.csv", "statement.csv"] }),
        auto("auto-o-2023", { fileTombstones: { "statement.csv": "2026-02-01T00:00:00.000Z" } }),
      ],
    });
    let replaced = false;
    let failing = false;
    const answered = deferred();
    const handlers = {
      discoverAnalyses: async (body) => {
        if (failing) await answered.promise;
        return failing
          ? { problem: { status: 502, body: { detail: "plugin_timeout" } } }
          : {
              revision: body.revision,
              write_back: false,
              normalized: {},
              auto: {
                "auto-o-2022": { csvFiles: ["other.csv", ...(replaced ? [] : ["statement.csv"])] },
                "auto-o-2023": { csvFiles: replaced ? ["statement.csv"] : [] },
              },
              added: [],
            };
      },
      putSource: () => {
        replaced = true;
        failing = true;
        return {
          results: [{ name: "statement.csv", status: "stored", code: null, warnings: [] }],
        };
      },
    };
    await renderReady(pluginServer({ handlers }));
    fireEvent.change(screen.getByLabelText(T.taxShell.uploadFiles), {
      target: { files: [new window.File(["synthetic"], "statement.csv")] },
    });

    await waitFor(() =>
      expect(stored().analyses.map(({ csvFiles }) => csvFiles)).toEqual([["other.csv"], []])
    );
    expect(screen.getByRole("button", { name: /COMPUTE/ })).toBeDisabled();
    expect(await screen.findByRole("button", { name: T.taxShell.assign })).toBeDisabled();
    answered.resolve();
    const retry = await screen.findByRole("button", { name: T.taxShell.retryLoad });
    expect(screen.getByRole("button", { name: /COMPUTE/ })).toBeDisabled();

    failing = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(stored().analyses.map(({ csvFiles }) => csvFiles)).toEqual([
        ["other.csv"],
        ["statement.csv"],
      ])
    );
    await waitFor(() => expect(screen.getByRole("button", { name: /COMPUTE/ })).toBeEnabled());
  });

  it("keeps a file out that is deleted while the discovery of its upload runs", async () => {
    store({ activeId: "a1", analyses: [analysis("a1", { auto: true })] });
    const answered = deferred();
    const server = pluginServer({
      handlers: {
        discoverAnalyses: async (body, state) => {
          const csvFiles = state.sources.map((source) => source.name);
          if (server.of("discoverAnalyses").length === 2) await answered.promise;
          return {
            revision: body.revision,
            write_back: false,
            normalized: {},
            auto: { a1: { csvFiles, pwcFiles: [] } },
            added: [],
          };
        },
        listSources: async (_, state) => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { sources: state.sources, years: [2022] };
        },
        putSource: () => ({
          results: [{ name: "a1.csv", status: "stored", code: null, warnings: [] }],
        }),
      },
    });
    await renderReady(server);
    fireEvent.change(screen.getByLabelText(T.taxShell.uploadFiles), {
      target: { files: [new window.File(["synthetic"], "a1.csv")] },
    });
    await waitFor(() => expect(server.of("discoverAnalyses")).toHaveLength(2));
    fireEvent.click(screen.getAllByRole("button", { name: T.taxShell.delete }).at(-1));
    fireEvent.click(screen.getByRole("button", { name: T.taxShell.confirmYes }));
    await waitFor(() => expect(server.of("deleteSource")).toHaveLength(1));
    answered.resolve();

    await waitFor(() => expect(server.of("discoverAnalyses")).toHaveLength(3));
    await waitFor(() => expect(screen.getByLabelText(T.taxShell.uploadFiles)).toBeEnabled());
    expect(stored().analyses[0].csvFiles).toEqual([]);
  });

  it("stores each input_form field with the JSON type that the legacy writer stored", async () => {
    const a1 = analysis("a1");
    store({ activeId: "a1", analyses: [a1] });
    const server = pluginServer();
    await renderReady(server);
    await screen.findByLabelText("Joint filing");

    fireEvent.change(screen.getByLabelText("Joint filing"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Extra rate"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "2021" }));
    fireEvent.click(screen.getByLabelText("Carry back"));
    fireEvent.click(screen.getByLabelText("Context complete 2022"));
    const allowance = screen.getByLabelText("Used allowance 2022");
    fireEvent.change(allowance, { target: { value: "801" } });
    fireEvent.blur(allowance);
    fireEvent.click(screen.getByRole("button", { name: T.pluginSections.addRow }));
    for (const [label, value] of [
      ["Start 2022", "2022-01-01"],
      ["End 2022", "2022-12-31"],
      ["Share 2022", "0.5"],
    ]) {
      const input = await screen.findByLabelText(label);
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
    }

    await waitFor(() =>
      expect(stored()).toEqual({
        activeId: "a1",
        analyses: [
          {
            ...a1,
            married: true,
            kist_rate: 0.09,
            noActivityYears: [2021],
            spekCarryBack: true,
            filingContextCompleteByYear: { 2022: true },
            pauschbetragAlreadyUsedByYear: { 2022: "801" },
            jointSplitScheduleByYear: {
              2022: [{ startDate: "2022-01-01", endDate: "2022-12-31", share: 0.5 }],
            },
          },
        ],
      })
    );
  });

  it("writes an owner-scoped edit to each auto sibling and unions the by-year maps", async () => {
    const a = analysis("auto-o-2022", {
      auto: true,
      owner_key: "o",
      year: 2022,
      pauschbetragAlreadyUsedByYear: { 2021: "5" },
    });
    const b = analysis("auto-o-2023", {
      auto: true,
      owner_key: "o",
      year: 2023,
      pauschbetragAlreadyUsedByYear: { 2020: "7", 2021: "9" },
    });
    const other = analysis("manual");
    store({ activeId: a.id, analyses: [a, b, other] });
    const server = pluginServer();
    await renderReady(server);

    fireEvent.change(await screen.findByLabelText("Extra rate"), { target: { value: "1" } });
    const allowance = screen.getByLabelText("Used allowance 2022");
    fireEvent.change(allowance, { target: { value: "12" } });
    fireEvent.blur(allowance);
    const union = { 2021: "5", 2020: "7", 2022: "12" };
    await waitFor(() =>
      expect(stored().analyses).toEqual([
        { ...a, kist_rate: 0.08, pauschbetragAlreadyUsedByYear: union },
        { ...b, kist_rate: 0.08, pauschbetragAlreadyUsedByYear: union },
        other,
      ])
    );
  });

  it("removes a stored no-activity year outside the form years", async () => {
    const a1 = analysis("a1", { noActivityYears: [1899, 2021] });
    store({ activeId: "a1", analyses: [a1] });
    const server = pluginServer();
    await renderReady(server);
    fireEvent.click(
      await screen.findByRole("button", { name: T.taxShell.removeYear.replace("{year}", "1899") })
    );
    await waitFor(() => expect(stored().analyses[0]).toEqual({ ...a1, noActivityYears: [2021] }));
  });
});

describe("Tax shell revision rule", () => {
  it("drops a delayed discovery answer after an owner-scoped edit and sends it again", async () => {
    const a = analysis("auto-o-2022", { auto: true, owner_key: "o", year: 2022 });
    const b = analysis("auto-o-2023", { auto: true, owner_key: "o", year: 2023 });
    store({ activeId: a.id, analyses: [a, b] });
    const first = deferred();
    const server = pluginServer({
      handlers: {
        discoverAnalyses: (body) => {
          const answer = {
            revision: body.revision,
            write_back: true,
            normalized: Object.fromEntries(
              body.analyses.map((item) => [item.id, { noActivityYears: item.noActivityYears }])
            ),
            auto: {},
            added: [],
          };
          if (server.of("discoverAnalyses").length === 1) {
            return first.promise.then(() => ({
              ...answer,
              normalized: { [a.id]: { noActivityYears: [] }, [b.id]: { noActivityYears: [] } },
            }));
          }
          return answer;
        },
      },
    });
    render(<TaxTab />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "2021" }));
    await waitFor(() =>
      expect(stored().analyses.map((item) => item.noActivityYears)).toEqual([[2021], [2021]])
    );
    await act(async () => first.resolve());
    await waitFor(() => expect(server.of("discoverAnalyses")).toHaveLength(2));
    const [sent, again] = server.of("discoverAnalyses");
    expect(again.body.revision).toBeGreaterThan(sent.body.revision);
    expect(again.body.analyses.map((item) => item.noActivityYears)).toEqual([[2021], [2021]]);
    await waitFor(() => expect(server.of("listOverrides").length).toBeGreaterThan(0));
    expect(stored().analyses.map((item) => item.noActivityYears)).toEqual([[2021], [2021]]);
  });
});

describe("Tax shell compute and presentation rules", () => {
  it("selects the single or batch operation and the export mode from the stored analyses", async () => {
    store({ activeId: "a1", analyses: [analysis("a1"), analysis("a2", { csvFiles: [] })] });
    const server = pluginServer();
    const view = await renderReady(server);
    await computeAndShow();
    expect(server.of("computeChain").at(-1).body.cache_only).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.export }));
    fireEvent.click(screen.getByRole("button", { name: "Export 2022" }));
    await screen.findByText("synthetic-export.txt");
    expect(server.of("export")[0].body).toEqual({
      mode: "single",
      analysis_id: "a1",
      year: 2022,
      locale: "en",
      analysis: { ...analysis("a1"), territory: "DE" },
    });
    view.unmount();

    localStorage.clear();
    const married = {
      activeId: "a1",
      analyses: [analysis("a1", { married: true }), analysis("a2", { csvFiles: [] })],
    };
    store(married);
    const batch = pluginServer();
    await renderReady(batch);
    await computeAndShow();
    expect(batch.of("computeBatch").at(-1).body).toEqual({
      analyses: married.analyses.map((item) => ({ ...item, territory: "DE" })),
      analysis_ids: ["a1"],
      locale: "en",
      cache_only: false,
    });
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.export }));
    fireEvent.click(screen.getByRole("button", { name: "Export 2022" }));
    await screen.findByText("synthetic-export.txt");
    expect(batch.of("export")[0].body.mode).toBe("batch");
    expect(batch.of("computeChain")).toHaveLength(0);
  });

  it("shows a failed compute as a paired text with its code and no number", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer({
      handlers: {
        computeChain: (body) =>
          body.cache_only
            ? { status: "not_cached" }
            : { problem: { status: 502, body: { detail: "plugin_crashed" } } },
      },
    });
    await renderReady(server);
    await clickCompute();
    await screen.findByText((text) =>
      text.includes(`${T.taxShell.errors.plugin_crashed} (plugin_crashed)`)
    );
    expect(screen.queryByText(/1\.234,50/)).toBeNull();
    expect(screen.getByText(T.taxShell.noResult)).toBeInTheDocument();
  });

  it("reads a Portuguese cache_only answer after an English compute and shows no result", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer();
    const view = await renderReady(server);
    await computeAndShow();
    expect(server.of("computeChain").at(-1).body.locale).toBe("en");

    act(() => applyLang("pt-BR"));
    view.rerender(<TaxTab />);
    await waitFor(() =>
      expect(server.of("computeChain").at(-1).body).toMatchObject({
        locale: "pt-BR",
        cache_only: true,
      })
    );
    await screen.findByText(T.taxShell.noResult);
    expect(screen.queryByText(/1\.234,50/)).toBeNull();
  });

  it("never shows an old presentation after an override write whose answer is lost", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer({
      handlers: {
        putOverride: (_body, state) => {
          state.version = "v2";
          throw new Error("synthetic lost answer");
        },
      },
    });
    await renderReady(server);
    await computeAndShow();

    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.classifications }));
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: T.pluginSections.save }));
    await waitFor(() => expect(server.of("listOverrides").length).toBeGreaterThan(1));
    await screen.findByText(new RegExp(T.taxShell.errors.network_error));
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.result }));
    expect(screen.getByText(T.taxShell.noResult)).toBeInTheDocument();
    expect(screen.queryByText(/1\.234,50/)).toBeNull();
    expect(server.of("putOverride")[0].body).toEqual({
      isin: "ZZ0000000001",
      values: { type: "BETA" },
    });
  });

  it("drops a compute answer that arrives after an override succeeds", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const pending = deferred();
    const server = pluginServer({
      handlers: {
        computeChain: (body, state) =>
          body.cache_only
            ? { status: "not_cached" }
            : pending.promise.then(() =>
                presentationFor(body.analysis.id, { ...state, version: "v1" })
              ),
      },
    });
    await renderReady(server);
    await clickCompute();
    await waitFor(() =>
      expect(server.of("computeChain").some((c) => !c.body.cache_only)).toBe(true)
    );

    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.classifications }));
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: T.pluginSections.save }));
    await waitFor(() => expect(server.state.version).toBe("v2"));
    await waitFor(() => expect(server.of("listOverrides").length).toBeGreaterThan(2));

    await act(async () => pending.resolve());
    await screen.findByText(new RegExp(T.taxShell.errors.stale_result));
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.result }));
    expect(screen.queryByText(/1\.234,50/)).toBeNull();
  });

  it("refuses a compute while a source upload runs and after a failed source refresh", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const upload = deferred();
    let refreshFails = false;
    const server = pluginServer({
      handlers: {
        putSource: () => upload.promise,
        listSources: (body, state, defaults) =>
          refreshFails
            ? { problem: { status: 503, body: { detail: "plugin_crashed" } } }
            : defaults.listSources(body, state),
      },
    });
    await renderReady(server);
    await computeAndShow();

    const input = screen.getByLabelText(T.taxShell.uploadFiles, { selector: "input" });
    fireEvent.change(input, { target: { files: [new window.File(["x"], "a1.csv")] } });
    await waitFor(() => expect(screen.queryByText(/1\.234,50/)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /COMPUTE/ }));
    await screen.findByText(T.taxShell.errors.sources_unknown, { exact: false });
    expect(screen.queryByText(/1\.234,50/)).toBeNull();

    server.state.sources = [{ ...server.state.sources[0], sha256: SHA_B }];
    refreshFails = true;
    await act(async () => upload.resolve({ results: [] }));
    fireEvent.click(screen.getByRole("button", { name: /COMPUTE/ }));
    await waitFor(() => expect(server.of("listSources").length).toBeGreaterThan(3));
    expect(screen.queryByText(/1\.234,50/)).toBeNull();
  });

  it("clears the export of the analysis with its result", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer();
    await renderReady(server);
    await computeAndShow();
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.export }));
    fireEvent.click(screen.getByRole("button", { name: "Export 2022" }));
    await screen.findByText("synthetic-export.txt");

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    await waitFor(() => expect(screen.queryByText("synthetic-export.txt")).toBeNull());
  });

  it("accepts the batch presentations in any order", async () => {
    store({ activeId: "a1", analyses: [analysis("a1"), analysis("a2")] });
    const server = pluginServer({
      sources: [
        { name: "a1.csv", kind: "statement", sha256: SHA_A, size: 10, year: 2022 },
        { name: "a2.csv", kind: "statement", sha256: SHA_B, size: 10, year: 2022 },
      ],
      handlers: {
        computeBatch: (body, state, defaults) => {
          const answer = defaults.computeBatch(body, state);
          return body.cache_only
            ? answer
            : { ...answer, presentations: [...answer.presentations].reverse() };
        },
      },
    });
    await renderReady(server);
    await computeAndShow();
    expect(server.of("computeBatch").at(-1).body.analysis_ids).toEqual(["a1", "a2"]);
  });

  it("refuses a result while a classification save runs", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const save = deferred();
    const server = pluginServer({
      handlers: {
        putOverride: (body, state, defaults) => save.promise.then(() => defaults.putOverride()),
      },
    });
    await renderReady(server);
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.classifications }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Kind" }), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.of("putOverride")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.result }));
    fireEvent.click(screen.getByRole("button", { name: /COMPUTE/ }));
    await screen.findByText(T.taxShell.errors.classification_unknown, { exact: false });
    expect(screen.queryByText(/1\.234,50/)).toBeNull();

    await act(async () => save.resolve());
    await computeAndShow();
  });

  it("refuses a result without the fingerprint of a statement file of the request", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer({
      handlers: {
        computeChain: (body, state, defaults) => {
          const answer = defaults.computeChain(body, state);
          return body.cache_only ? answer : { ...answer, source_fingerprints: {} };
        },
      },
    });
    await renderReady(server);
    await clickCompute();

    await screen.findByText(T.taxShell.errors.result_mismatch, { exact: false });
    expect(screen.queryByText(/1\.234,50/)).toBeNull();
  });

  it("starts a crashed plug-in on Check again and then loads the data", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer({
      plugins: [
        {
          id: "meridian-tax-de",
          family: "tax",
          binding: { territory: "DE" },
          version: "1.0.0",
          contract_version: "1",
          contract_revision: "r1",
          state: "crashed",
        },
      ],
    });
    render(<TaxTab />);
    fireEvent.click(await screen.findByRole("button", { name: T.taxShell.checkAgain }));

    await waitFor(() => expect(server.of("listOverrides").length).toBeGreaterThan(0));
    expect(server.of("health")).toHaveLength(1);
    await computeAndShow();
  });

  it("offers a retry when a load step fails and loads the data on retry", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    let failures = 1;
    const server = pluginServer({
      handlers: {
        discoverAnalyses: (body, state, defaults) =>
          failures-- > 0
            ? { problem: { status: 502, body: { detail: "plugin_timeout" } } }
            : defaults.discoverAnalyses(body),
      },
    });
    render(<TaxTab />);
    const retry = await screen.findByRole("button", { name: T.taxShell.retryLoad });
    expect(server.of("listOverrides")).toHaveLength(0);

    fireEvent.click(retry);
    await waitFor(() => expect(server.of("listOverrides").length).toBeGreaterThan(0));
    await computeAndShow();
  });

  it("offers no export for a year without a shown result", async () => {
    store({ activeId: "a1", analyses: [analysis("a1", { noActivityYears: [2021] })] });
    const server = pluginServer();
    await renderReady(server);
    await computeAndShow();
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.export }));
    expect(screen.getByRole("button", { name: "Export 2022" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: T.taxShell.previousYear }));

    expect(await screen.findByRole("button", { name: "Export 2021" })).toBeDisabled();
  });

  it("ignores an old classification read that arrives after a newer one", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const held = deferred();
    let holdNext = false;
    const server = pluginServer({
      handlers: {
        listOverrides: (body, state) => {
          const answer = {
            classification_version: state.version,
            record_editor: {
              ...RECORD_EDITOR,
              records: [
                {
                  ...RECORD_EDITOR.records[0],
                  values: { type: state.version === "v1" ? "ALPHA" : "BETA" },
                },
              ],
            },
          };
          if (!holdNext) return answer;
          holdNext = false;
          return held.promise.then(() => answer);
        },
      },
    });
    await renderReady(server);
    holdNext = true;
    fireEvent.click(screen.getByRole("button", { name: /COMPUTE/ }));
    await waitFor(() => expect(server.of("listOverrides")).toHaveLength(2));

    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.classifications }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Kind" }), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.of("listOverrides")).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Kind" })).toHaveValue("1"));

    await act(async () => held.resolve());
    expect(screen.getByRole("combobox", { name: "Kind" })).toHaveValue("1");
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.result }));
    await computeAndShow();
    expect(server.of("computeChain").at(-1).body.cache_only).toBe(false);
  });

  it("offers a retry after a failed analysis form request and loads the form", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    let formFailures = 0;
    const server = pluginServer({
      handlers: {
        analysisForm: (body, state, defaults) =>
          body.analysis?.id === "a1" && formFailures++ === 0
            ? { problem: { status: 503, body: { detail: "plugin_timeout" } } }
            : defaults.analysisForm(body),
      },
    });
    await renderReady(server);
    fireEvent.click(await screen.findByRole("button", { name: T.taxShell.retryLoad }));

    expect(await screen.findByLabelText("Joint filing")).toBeInTheDocument();
  });

  it("reads the cache after a batch answer that a selection change made stale", async () => {
    store({ activeId: "a1", analyses: [analysis("a1"), analysis("a2")] });
    const held = deferred();
    let computed = false;
    const server = pluginServer({
      sources: [
        { name: "a1.csv", kind: "statement", sha256: SHA_A, size: 10, year: 2022 },
        { name: "a2.csv", kind: "statement", sha256: SHA_B, size: 10, year: 2022 },
      ],
      handlers: {
        computeBatch: async (body, state, defaults) => {
          if (body.cache_only) {
            return computed
              ? defaults.computeBatch({ ...body, cache_only: false }, state)
              : { status: "not_cached" };
          }
          await held.promise;
          computed = true;
          return defaults.computeBatch(body, state);
        },
      },
    });
    await renderReady(server);
    await clickCompute();
    await waitFor(() =>
      expect(server.of("computeBatch").filter((c) => !c.body.cache_only)).toHaveLength(1)
    );

    fireEvent.click(screen.getByRole("button", { name: "Synthetic a2" }));
    await act(async () => held.resolve());

    await screen.findByText(/1\.234,50/);
    expect(screen.queryByText(T.taxShell.errors.stale_result, { exact: false })).toBeNull();
  });

  it("hides the old form and offers a retry when the form request of an edited analysis fails", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    let failRenamed = true;
    const server = pluginServer({
      handlers: {
        analysisForm: (body, state, defaults) =>
          body.analysis?.name === "Synthetic renamed" && failRenamed
            ? { problem: { status: 503, body: { detail: "plugin_timeout" } } }
            : defaults.analysisForm(body),
      },
    });
    await renderReady(server);
    expect(await screen.findByLabelText("Joint filing")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: T.taxShell.rename }));
    const input = screen.getByLabelText(T.taxShell.analysisName);
    fireEvent.change(input, { target: { value: "Synthetic renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await screen.findByRole("button", { name: T.taxShell.retryLoad });
    expect(screen.queryByLabelText("Joint filing")).toBeNull();
    await clickCompute();
    await waitFor(() =>
      expect(server.of("computeChain").filter((call) => !call.body.cache_only)).toHaveLength(1)
    );
    await waitFor(() =>
      expect(screen.queryByText(T.taxShell.errors.plugin_timeout, { exact: false })).toBeNull()
    );
    const retry = screen.getByRole("button", { name: T.taxShell.retryLoad });
    failRenamed = false;
    fireEvent.click(retry);
    expect(await screen.findByLabelText("Joint filing")).toBeInTheDocument();
  });

  it("removes the earlier download when a repeat export is refused", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    let exports = 0;
    const server = pluginServer({
      handlers: {
        export: (body, state, defaults) =>
          exports++ === 0
            ? defaults.export(body)
            : { problem: { status: 400, body: { detail: "source_not_found" } } },
      },
    });
    await renderReady(server);
    await computeAndShow();
    fireEvent.click(screen.getByRole("tab", { name: T.taxShell.tabs.export }));
    fireEvent.click(screen.getByRole("button", { name: "Export 2022" }));
    await screen.findByText("synthetic-export.txt");

    fireEvent.click(screen.getByRole("button", { name: "Export 2022" }));

    await screen.findByText("source_not_found", { exact: false });
    expect(screen.queryByText("synthetic-export.txt")).toBeNull();
  });

  it("keeps the file of the analysis when the plug-in does not confirm its deletion", async () => {
    const a1 = analysis("a1", { csvFiles: ["shared.csv"] });
    store({ activeId: "a1", analyses: [a1] });
    const server = pluginServer({
      sources: [{ name: "shared.csv", kind: "statement", sha256: SHA_A, size: 1, year: 2022 }],
      handlers: { deleteSource: () => ({ done: false }) },
    });
    await renderReady(server);
    const row = (await screen.findByText("shared.csv")).parentElement;
    fireEvent.click(within(row).getByRole("button", { name: T.taxShell.delete }));
    fireEvent.click(within(row).getByRole("button", { name: T.taxShell.confirmYes }));

    await screen.findByText(T.taxShell.errors.invalid_response, { exact: false });
    expect(server.of("deleteSource")).toHaveLength(1);
    expect(stored()).toEqual({ activeId: "a1", analyses: [a1] });
  });

  it("clears the shown presentation when another tab or device changes the stored analyses", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const server = pluginServer();
    await renderReady(server);
    await computeAndShow();

    const synced = { activeId: "a1", analyses: [analysis("a1", { kist_rate: 0.09 })] };
    await act(async () => {
      store(synced);
      window.dispatchEvent(
        new window.StorageEvent("storage", { key: KEY, newValue: JSON.stringify(synced) })
      );
    });

    await waitFor(() => expect(screen.queryByText(/1\.234,50/)).toBeNull());
    expect(screen.getByText(T.taxShell.noResult)).toBeInTheDocument();
  });

  it("clears the shown presentation when a source file changes under the same name", async () => {
    store({ activeId: "a1", analyses: [analysis("a1")] });
    const pending = deferred();
    const server = pluginServer({
      handlers: {
        computeChain: (body, state, defaults) =>
          server.of("computeChain").filter((c) => !c.body.cache_only).length > 1
            ? pending.promise.then(() => defaults.computeChain(body, state))
            : defaults.computeChain(body, state),
      },
    });
    await renderReady(server);
    await computeAndShow();

    server.state.sources = [{ ...server.state.sources[0], sha256: SHA_B }];
    fireEvent.click(screen.getByRole("button", { name: /COMPUTE/ }));
    await waitFor(() => expect(screen.queryByText(/1\.234,50/)).toBeNull());
    expect(screen.getByText(T.taxShell.noResult)).toBeInTheDocument();
    await act(async () => pending.resolve());
    await screen.findByText(/1\.234,50/);
  });
});
