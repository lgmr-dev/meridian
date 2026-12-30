import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TypedSections from "../components/plugin/TypedSections";
import presentation from "../../contracts/tax/v1/examples/presentation.json";
import { applyLang, T } from "../i18n";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sectionsOf = (viewId) => presentation.views.find((view) => view.id === viewId).sections;
const allSections = presentation.views.flatMap((view) => view.sections);

function renderSections(sections, props = {}) {
  return render(
    <TypedSections sections={sections} formatLocale={presentation.format_locale} {...props} />
  );
}

describe("TypedSections", () => {
  it("renders each declared section kind and an inline notice for an unknown kind", () => {
    const { container } = renderSections([...allSections, { kind: "script", id: "x" }]);
    expect(container.querySelectorAll("section")).toHaveLength(allSections.length + 1);
    expect(screen.getByText("This section type is not supported.")).toBeTruthy();
    expect(container.querySelector("script")).toBeNull();
  });

  it("formats money from the decimal string in the presentation locale and keeps every digit", () => {
    const precise = {
      kind: "metrics",
      id: "precise",
      title: null,
      items: [
        {
          id: "scale",
          label: "Three digits",
          help: "A scale other than the currency default.",
          cell: { kind: "money", value: "1.234", currency: "EUR", scale: 3 },
        },
        {
          id: "big",
          label: "Large amount",
          help: "Twenty significant digits.",
          cell: { kind: "money", value: "123456789012345678.91", currency: "EUR", scale: 2 },
        },
      ],
    };
    renderSections([...sectionsOf("summary").slice(0, 1), precise]);
    expect(screen.getByText(/12\.345,67\s€/)).toBeTruthy();
    expect(screen.getByText(/-1\.234,50\s€/)).toBeTruthy();
    expect(screen.getByText(/26,38\s%/)).toBeTruthy();
    expect(screen.getByText(/123\.456\.789\.012\.345\.678,91\s€/)).toBeTruthy();
    expect(screen.getByText(/^1,234\s€$/)).toBeTruthy();
  });

  it("shows null and a money cell with another scale as unavailable, not as zero", () => {
    renderSections(sectionsOf("income"));
    const table = screen.getByRole("region", { name: "Income items" });
    const wrongScale = within(table).getByText("Payer C (wrong scale)").closest("tr");
    expect(within(wrongScale).getAllByText("Unavailable")).toHaveLength(2);
    expect(within(table).queryByText(/10,50/)).toBeNull();
    const comparison = screen.getByRole("region", { name: "Engine and statement" });
    expect(within(comparison).getAllByText("Unavailable")).toHaveLength(2);
  });

  it("gives each metric, form line and form field an information tip", () => {
    renderSections(allSections);
    for (const label of [
      "Taxable income",
      "Effective rate",
      "Income items",
      "Joint assessment",
      "Split periods",
    ]) {
      expect(
        screen.getAllByRole("button", { name: `Information: ${label}` }).length
      ).toBeGreaterThan(0);
    }
  });

  it("renders Markdown without raw HTML and opens only reference paths", () => {
    const onReference = vi.fn();
    const { container } = renderSections(
      [
        ...sectionsOf("summary").filter((section) => section.kind === "markdown"),
        {
          kind: "markdown",
          id: "external",
          text: "[remote](https://example.com) ![x](https://example.com/x.png)",
        },
      ],
      { onReference }
    );
    expect(container.textContent).not.toContain("alert(1)");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "year rule" }));
    expect(onReference).toHaveBeenCalledWith("rules/source-years.md");
    expect(screen.queryByRole("button", { name: "remote" })).toBeNull();
  });

  it("shows only the actions with a registered operation", () => {
    const onAction = vi.fn();
    renderSections([], {
      actions: presentation.actions,
      allowedOperations: ["computeChain"],
      onAction,
    });
    expect(screen.queryByRole("button", { name: "Not registered" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compute again" }));
    expect(onAction).toHaveBeenCalledWith(presentation.actions[0]);
    cleanup();
    renderSections([], { actions: presentation.actions, allowedOperations: [] });
    expect(screen.queryByRole("button", { name: "Compute again" })).toBeNull();
  });

  it("pages a table of more than 2,000 rows", () => {
    const rows = Array.from({ length: 2001 }, (_, index) => ({
      id: `r${index}`,
      cells: [{ kind: "count", value: String(index + 1) }],
      detail: null,
    }));
    renderSections([
      {
        kind: "table",
        id: "long",
        title: "Long",
        columns: [{ id: "n", label: "N", help: null }],
        rows,
      },
    ]);
    expect(screen.getByText("Rows 1 to 2000 of 2001")).toBeTruthy();
    expect(screen.queryByText("2.001")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
    expect(screen.getByText("Rows 2001 to 2001 of 2001")).toBeTruthy();
    expect(screen.getByText("2.001")).toBeTruthy();
  });

  it("shows the detail of a table row on request", () => {
    renderSections(sectionsOf("income"));
    expect(screen.queryByText("statement-2025.csv")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show details" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("statement-2025.csv")).toBeTruthy();
  });

  it("offers the source viewer only when the host gives a URL", () => {
    const viewer = sectionsOf("income").filter((section) => section.kind === "source_viewer");
    renderSections(viewer);
    expect(screen.getByText("The source viewer is not available in this app.")).toBeTruthy();
    cleanup();
    const sourceUrl = vi.fn((name) => `/api/territories/ZZ/tax/sources/${name}`);
    const { container } = renderSections(viewer, { sourceUrl });
    expect(sourceUrl).toHaveBeenCalledWith("statement-2025.pdf");
    expect(container.querySelector("iframe").getAttribute("src")).toBe(
      "/api/territories/ZZ/tax/sources/statement-2025.pdf"
    );
  });

  it("downloads and copies text content and refuses content over 5 MB", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const download = sectionsOf("filing").find((section) => section.kind === "download");
    renderSections([download]);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(download.content);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    cleanup();
    renderSections([{ ...download, content: "x".repeat(5 * 1024 * 1024 + 1) }]);
    expect(screen.getByText("This file is larger than 5 MB. It is not available.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("writes the declared stored type of each input field", () => {
    const onFieldChange = vi.fn();
    const settings = sectionsOf("settings").filter((section) => section.kind === "input_form");
    renderSections(settings, { values: { married: false, splitByYear: {} }, onFieldChange });
    const changes = () => onFieldChange.mock.calls.map(([field, value]) => [field.id, value]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Joint assessment" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Surcharge rate" }), {
      target: { value: "1" },
    });
    const allowance = screen.getByRole("textbox", { name: "Allowance" });
    fireEvent.change(allowance, { target: { value: "1234.5" } });
    fireEvent.blur(allowance);
    fireEvent.click(screen.getByRole("checkbox", { name: "2024" }));
    const used = screen.getByRole("textbox", { name: "Allowance used elsewhere 2025" });
    fireEvent.change(used, { target: { value: "100.00" } });
    fireEvent.blur(used);
    expect(changes()).toEqual([
      ["married", true],
      ["churchRate", 0.08],
      ["allowance", 1234.5],
      ["noActivityYears", [2024]],
      ["usedByYear", { 2025: "100.00" }],
    ]);
    expect(typeof changes()[1][1]).toBe("number");
    expect(typeof changes()[4][1]["2025"]).toBe("string");
  });

  it("rejects a decimal input that is not a plain number", () => {
    const onFieldChange = vi.fn();
    const settings = sectionsOf("settings").filter((section) => section.kind === "input_form");
    renderSections(settings, { values: {}, onFieldChange });
    const allowance = screen.getByRole("textbox", { name: "Allowance" });
    fireEvent.change(allowance, { target: { value: "1e3" } });
    fireEvent.blur(allowance);
    expect(onFieldChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Enter a number such as 1234.56.");
  });

  it("edits date-range rows of a year with typed row keys", () => {
    const onFieldChange = vi.fn();
    const settings = sectionsOf("settings").filter((section) => section.kind === "input_form");
    const { rerender } = renderSections(settings, { values: { splitByYear: {} }, onFieldChange });
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    const [, added] = onFieldChange.mock.calls.at(-1);
    expect(added).toEqual({ 2025: [{}] });
    rerender(
      <TypedSections
        sections={settings}
        formatLocale="de-DE"
        values={{ splitByYear: added }}
        onFieldChange={onFieldChange}
      />
    );
    const share = screen.getByRole("textbox", { name: "Share 2025" });
    fireEvent.change(share, { target: { value: "0.5" } });
    fireEvent.blur(share);
    expect(onFieldChange.mock.calls.at(-1)[1]).toEqual({ 2025: [{ share: 0.5 }] });
  });

  it("shows a by-year-rows field with an enum row key as unavailable, not as an empty select", () => {
    const section = {
      kind: "input_form",
      id: "rows",
      title: null,
      fields: [
        {
          id: "categories",
          label: "Categories",
          help: "Rows with a category key.",
          kind: "by_year_rows",
          scope: "owner",
          stored_type: "object",
          years: [2025],
          row_keys: [{ id: "category", label: "Category", kind: "enum", stored_type: "string" }],
        },
      ],
    };
    renderSections([section], { values: { categories: { 2025: [{}] } } });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: T.pluginSections.addRow })).toBeNull();
    expect(screen.getByText(T.pluginSections.unavailable)).toBeTruthy();
  });

  it.each([
    ["an object", {}],
    ["null", null],
  ])(
    "shows a by-year-rows field with %s as its row-key list as unavailable, and keeps the other fields",
    (_name, rowKeys) => {
      const rows = {
        id: "categories",
        label: "Categories",
        help: "Rows with a malformed key list.",
        kind: "by_year_rows",
        scope: "owner",
        stored_type: "object",
        years: [2025],
        row_keys: rowKeys,
      };
      const note = {
        id: "note",
        label: "Note",
        help: "A text field next to the malformed field.",
        kind: "text",
        scope: "analysis",
        stored_type: "string",
      };
      renderSections([{ kind: "input_form", id: "rows", title: null, fields: [rows, note] }]);
      expect(screen.getByText(T.pluginSections.unavailable)).toBeTruthy();
      expect(screen.getByLabelText("Note")).toBeTruthy();
    }
  );

  it("saves and removes a record only through the registered override operations", () => {
    const onAction = vi.fn();
    const editor = sectionsOf("settings").filter((section) => section.kind === "record_editor");
    renderSections(editor, { allowedOperations: ["putOverride", "deleteOverride"], onAction });
    expect(screen.getAllByRole("button", { name: "Remove override" })).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);
    expect(onAction).toHaveBeenCalledWith({
      operation: "putOverride",
      parameters: { isin: "ZZ0000000001", values: { category: "equity", share: 100 } },
    });
    cleanup();
    renderSections(editor, { allowedOperations: [], onAction });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("TypedSections and the tax contract", () => {
  it("renders exactly the section, cell and field kinds that the contract declares", async () => {
    const tax = (await import("../../contracts/tax/v1/openapi.json")).default;
    const { CELL_KINDS, FIELD_KINDS, ROW_KEY_KINDS, SECTION_KINDS } =
      await import("../components/plugin/typedCells");
    const schemas = tax.components.schemas;
    const name = (ref) => ref.$ref.split("/").at(-1);
    const sections = schemas.Section.oneOf.map((ref) => schemas[name(ref)].properties.kind.const);
    expect([...sections].sort()).toEqual([...SECTION_KINDS].sort());
    const cells = schemas.Cell.oneOf.map((option) => option.properties.kind.const);
    expect([...cells].sort()).toEqual([...CELL_KINDS].sort());
    expect([...schemas.InputField.properties.kind.enum].sort()).toEqual([...FIELD_KINDS].sort());
    const rowKeyKind = schemas.InputField.properties.row_keys.items.properties.kind;
    expect([...schemas[name(rowKeyKind)].enum].sort()).toEqual([...ROW_KEY_KINDS].sort());
  });
});

describe("TypedSections input limits", () => {
  const decimalField = (id, bounds) => ({
    id,
    label: id,
    help: "A synthetic decimal.",
    kind: "decimal",
    scope: "analysis",
    stored_type: "number",
    ...bounds,
  });

  function renderFields(fields, onFieldChange) {
    renderSections([{ kind: "input_form", id: "fields", title: null, fields }], {
      values: {},
      onFieldChange,
    });
    return (name, text) => {
      const input = screen.getByRole("textbox", { name });
      fireEvent.change(input, { target: { value: text } });
      fireEvent.blur(input);
    };
  }

  it("stores an allowance only inside its declared minimum and maximum", () => {
    const onFieldChange = vi.fn();
    const settings = sectionsOf("settings").filter((section) => section.kind === "input_form");
    renderSections(settings, { values: {}, onFieldChange });
    const allowance = screen.getByRole("textbox", { name: "Allowance" });
    const enter = (text) => {
      fireEvent.change(allowance, { target: { value: text } });
      fireEvent.blur(allowance);
    };
    for (const outside of ["-5", "250000", "100000.01", "100000.000000000001", "-0.000001"]) {
      enter(outside);
      expect(screen.getByRole("alert").textContent).toBe("Enter a number from 0 to 100000.");
    }
    expect(onFieldChange).not.toHaveBeenCalled();
    for (const inside of ["0", "100000", "1234.5", "099999.990", "-0.000"]) enter(inside);
    expect(onFieldChange.mock.calls.map(([field]) => field.id)).toEqual(Array(5).fill("allowance"));
    const stored = onFieldChange.mock.calls.map(([, value]) => value);
    expect(stored.slice(0, 4)).toEqual([0, 100000, 1234.5, 99999.99]);
    expect(stored[4] === 0).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a form without a change handler as read-only and keeps its tips usable", () => {
    renderSections([
      {
        kind: "input_form",
        id: "fields",
        title: null,
        fields: [{ ...decimalField("share"), kind: "boolean", stored_type: "boolean" }],
      },
    ]);
    expect(screen.getByRole("checkbox", { name: "share" }).matches(":disabled")).toBe(true);
    for (const tip of screen.getAllByRole("button")) expect(tip.matches(":disabled")).toBe(false);
  });

  it("keeps the row tips of a read-only form usable and disables its row controls", () => {
    renderSections(
      [
        {
          kind: "input_form",
          id: "fields",
          title: null,
          fields: [
            { ...decimalField("allowance"), kind: "by_year", years: [2024], value_kind: "decimal" },
            {
              id: "split",
              kind: "by_year_rows",
              label: "split",
              help: "help",
              years: [2024],
              row_keys: [{ id: "share", label: "Share", kind: "decimal", stored_type: "string" }],
            },
          ],
        },
      ],
      { values: { split: { 2024: [{}] } } }
    );
    for (const tip of screen.getAllByRole("button", { name: /^Information/ }))
      expect(tip.matches(":disabled")).toBe(false);
    expect(screen.getByRole("textbox", { name: "allowance 2024" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("textbox", { name: "Share 2024" }).matches(":disabled")).toBe(true);
    for (const name of [/^Remove/, /^Add/])
      expect(screen.getByRole("button", { name }).matches(":disabled")).toBe(true);
  });

  it("reads a decimal in the app language before it checks the bounds", () => {
    const onFieldChange = vi.fn();
    try {
      applyLang("pt-BR");
      const enter = renderFields(
        [decimalField("share", { minimum: "0", maximum: "1" })],
        onFieldChange
      );
      enter("share", "1.001");
      expect(screen.getByRole("alert").textContent).toBe("Digite um número de 0 a 1.");
      enter("share", "0,5");
      expect(onFieldChange.mock.calls.map(([, value]) => value)).toEqual([0.5]);
      cleanup();
      renderSections(
        [{ kind: "input_form", id: "fields", title: null, fields: [decimalField("share")] }],
        { values: { share: 0.5 }, onFieldChange }
      );
      expect(screen.getByRole("textbox", { name: "share" }).value).toBe("0,5");
    } finally {
      applyLang("en");
    }
  });

  it("stores a by-year decimal only inside the declared minimum and maximum", () => {
    const onFieldChange = vi.fn();
    const field = {
      ...sectionsOf("settings")[0].fields.find((item) => item.id === "usedByYear"),
      minimum: "0",
      maximum: "801",
    };
    renderSections([{ kind: "input_form", id: "bounded", title: null, fields: [field] }], {
      values: {},
      onFieldChange,
    });
    const used = screen.getByRole("textbox", { name: "Allowance used elsewhere 2025" });
    fireEvent.change(used, { target: { value: "801.5" } });
    fireEvent.blur(used);
    expect(onFieldChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Enter a number from 0 to 801.");
    fireEvent.change(used, { target: { value: "801.00" } });
    fireEvent.blur(used);
    expect(onFieldChange.mock.calls.at(-1)[1]).toEqual({ 2025: "801.00" });
  });

  it("does not store a number that rounds outside a declared bound", () => {
    const onFieldChange = vi.fn();
    const enter = renderFields(
      [
        decimalField("low", { minimum: "0.10000000000000001" }),
        decimalField("high", { maximum: "999999999999999999999.9" }),
        decimalField("tiny", { minimum: "0.0000001", maximum: "0.0000001" }),
        decimalField("wide", {
          minimum: "1500000000000000000000",
          maximum: "1500000000000000000000",
        }),
        decimalField("small", { minimum: "-0.00000015", maximum: "-0.00000015" }),
      ],
      onFieldChange
    );
    enter("low", "0.10000000000000001");
    enter("high", "999999999999999999999.9");
    expect(onFieldChange).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    enter("low", "0.10000000000000002");
    enter("tiny", "0.0000001");
    enter("wide", "1500000000000000000000");
    enter("small", "-0.00000015");
    expect(onFieldChange.mock.calls.map(([item, value]) => [item.id, value])).toEqual([
      ["low", 0.10000000000000002],
      ["tiny", 1e-7],
      ["wide", 1.5e21],
      ["small", -1.5e-7],
    ]);
  });

  it("stores nothing for a decimal field whose stored type cannot hold a decimal", () => {
    const onFieldChange = vi.fn();
    const enter = renderFields(
      [{ ...decimalField("flag", { minimum: "0", maximum: "1" }), stored_type: "boolean" }],
      onFieldChange
    );
    enter("flag", "-5");
    enter("flag", "0.5");
    expect(onFieldChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(T.pluginSections.invalidValue);
  });

  it("compares a value with a bound of many fraction digits", () => {
    const onFieldChange = vi.fn();
    const enter = renderFields(
      [decimalField("long", { minimum: "0." + "0".repeat(200000) + "1" })],
      onFieldChange
    );
    enter("long", "0." + "0".repeat(200001) + "1");
    enter("long", "1");
    expect(onFieldChange.mock.calls.map(([, value]) => value)).toEqual([1]);
  });

  it("compares a negative range and a single bound exactly, and rejects a bound that is not a decimal string", () => {
    const onFieldChange = vi.fn();
    const enter = renderFields(
      [
        decimalField("negative", { minimum: "-100", maximum: "-1" }),
        decimalField("floor", { minimum: "-2.5" }),
        decimalField("numeric", { minimum: 0 }),
      ],
      onFieldChange
    );
    for (const [name, text] of [
      ["negative", "-0.5"],
      ["negative", "-100.000000000000001"],
      ["negative", "1"],
      ["floor", "-2.500000000000000001"],
      ["numeric", "5"],
      ["numeric", "0"],
    ]) {
      enter(name, text);
    }
    expect(onFieldChange).not.toHaveBeenCalled();
    enter("negative", "-100");
    enter("negative", "-1.0");
    enter("floor", "-2.5");
    enter("floor", "1" + "0".repeat(30));
    expect(onFieldChange.mock.calls.map(([item, value]) => [item.id, value])).toEqual([
      ["negative", -100],
      ["negative", -1],
      ["floor", -2.5],
      ["floor", 1e30],
    ]);
  });

  it("names the declared bound in the alert, and keeps the format alert for text that is not a number", () => {
    const enter = renderFields(
      [
        decimalField("floor", { minimum: "-2.5" }),
        decimalField("ceiling", { maximum: "100000" }),
        decimalField("numeric", { minimum: 0 }),
      ],
      vi.fn()
    );
    const alertOf = (name) =>
      screen.getByRole("textbox", { name }).parentElement.querySelector('[role="alert"]')
        ?.textContent;
    enter("floor", "-3");
    enter("ceiling", "250000");
    enter("numeric", "5");
    expect(alertOf("floor")).toBe("Enter a number of -2.5 or more.");
    expect(alertOf("ceiling")).toBe("Enter a number of 100000 or less.");
    expect(alertOf("numeric")).toBe(T.pluginSections.invalidValue);
    enter("ceiling", "12.");
    expect(alertOf("ceiling")).toBe(T.pluginSections.invalidValue);
    cleanup();
    const enterWhole = renderFields(
      [{ ...decimalField("whole", { minimum: "0", maximum: "100" }), stored_type: "integer" }],
      vi.fn()
    );
    enterWhole("whole", "250.5");
    expect(alertOf("whole")).toBe("Enter a number from 0 to 100.");
    enterWhole("whole", "50.5");
    expect(alertOf("whole")).toBe(T.pluginSections.invalidValue);
  });

  it("shows an open bounds alert in the new language after a language change", () => {
    const fields = [decimalField("ceiling", { minimum: "0", maximum: "100" })];
    const { rerender } = renderSections([
      { kind: "input_form", id: "fields", title: null, fields },
    ]);
    const input = screen.getByRole("textbox", { name: "ceiling" });
    fireEvent.change(input, { target: { value: "250" } });
    fireEvent.blur(input);
    expect(screen.getByRole("alert").textContent).toBe("Enter a number from 0 to 100.");
    try {
      applyLang("pt-BR");
      rerender(
        <TypedSections sections={[{ kind: "input_form", id: "fields", title: null, fields }]} />
      );
      expect(screen.getByRole("alert").textContent).toBe("Digite um número de 0 a 100.");
    } finally {
      applyLang("en");
    }
  });

  it("does not save a record while one of its fields shows an alert", () => {
    const onAction = vi.fn();
    const editor = {
      kind: "record_editor",
      id: "bounded",
      title: null,
      fields: [decimalField("share", { minimum: "0", maximum: "100" })],
      records: [
        { key: "ZZ0000000001", label: "Synthetic fund", values: { share: 50 }, overridden: false },
      ],
      put_operation: "putOverride",
      delete_operation: "deleteOverride",
    };
    renderSections([editor], { allowedOperations: ["putOverride"], onAction });
    const share = screen.getByRole("textbox", { name: "share" });
    const save = screen.getByRole("button", { name: "Save" });
    for (const text of ["250", "12x"]) {
      fireEvent.change(share, { target: { value: text } });
      fireEvent.blur(share);
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(save.disabled).toBe(true);
      fireEvent.click(save);
    }
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.change(share, { target: { value: "75" } });
    fireEvent.blur(share);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(save);
    expect(onAction).toHaveBeenCalledWith({
      operation: "putOverride",
      parameters: { isin: "ZZ0000000001", values: { share: 75 } },
    });
  });

  it("drops the alert of a removed row and keeps the value of each other row", () => {
    const onAction = vi.fn();
    const editor = {
      kind: "record_editor",
      id: "rows",
      title: null,
      fields: [
        {
          id: "split",
          label: "Split",
          help: "Synthetic shares for each year.",
          kind: "by_year_rows",
          scope: "analysis",
          stored_type: "object",
          years: [2025],
          row_keys: [{ id: "share", label: "Share", kind: "decimal", stored_type: "number" }],
        },
      ],
      records: [
        {
          key: "ZZ0000000001",
          label: "Synthetic fund",
          values: { split: { 2025: [{ share: 0.1 }, { share: 0.2 }] } },
          overridden: false,
        },
      ],
      put_operation: "putOverride",
      delete_operation: "deleteOverride",
    };
    renderSections([editor], { allowedOperations: ["putOverride"], onAction });
    const [first] = screen.getAllByRole("textbox", { name: "Share 2025" });
    fireEvent.change(first, { target: { value: "bogus" } });
    fireEvent.blur(first);
    expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove row" })[0]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getAllByRole("textbox", { name: "Share 2025" }).map((input) => input.value)
    ).toEqual(["0.2"]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onAction).toHaveBeenCalledWith({
      operation: "putOverride",
      parameters: { isin: "ZZ0000000001", values: { split: { 2025: [{ share: 0.2 }] } } },
    });
  });

  it("keeps the alert of one year when a row of another year changes", () => {
    const onAction = vi.fn();
    const editor = {
      kind: "record_editor",
      id: "rows",
      title: null,
      fields: [
        {
          id: "split",
          label: "Split",
          help: "Synthetic shares for each year.",
          kind: "by_year_rows",
          scope: "analysis",
          stored_type: "object",
          years: [2024, 2025],
          row_keys: [{ id: "share", label: "Share", kind: "decimal", stored_type: "number" }],
        },
      ],
      records: [
        {
          key: "ZZ0000000001",
          label: "Synthetic fund",
          values: { split: { 2024: [{ share: 0.1 }], 2025: [{ share: 0.2 }] } },
          overridden: false,
        },
      ],
      put_operation: "putOverride",
      delete_operation: "deleteOverride",
    };
    renderSections([editor], { allowedOperations: ["putOverride"], onAction });
    const earlier = screen.getByRole("textbox", { name: "Share 2024" });
    fireEvent.change(earlier, { target: { value: "bogus" } });
    fireEvent.blur(earlier);
    fireEvent.click(screen.getAllByRole("button", { name: "Add row" })[1]);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Share 2024" }).value).toBe("bogus");
    expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(true);
  });

  it("does not store a number that overflows to infinity", () => {
    const onFieldChange = vi.fn();
    const enter = renderFields([decimalField("unbounded", {})], onFieldChange);
    enter("unbounded", "9".repeat(400));
    expect(onFieldChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(T.pluginSections.invalidValue);
  });

  it("shows a cell with a scale outside the contract as unavailable", () => {
    renderSections([
      {
        kind: "metrics",
        id: "scale",
        title: null,
        items: [
          {
            id: "wide",
            label: "Wide scale",
            help: "A scale above the contract maximum.",
            cell: { kind: "percent", value: "0.5", scale: 999 },
          },
        ],
      },
    ]);
    expect(screen.getByText("Unavailable")).toBeTruthy();
  });

  it("shows new record values after a refresh and gives each record its own input ids", () => {
    const editor = sectionsOf("settings").find((section) => section.kind === "record_editor");
    const { container, rerender } = renderSections([editor], {
      allowedOperations: ["putOverride"],
    });
    const ids = [...container.querySelectorAll("[id]")].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    const refreshed = {
      ...editor,
      records: [{ ...editor.records[0], values: { category: "mixed" } }, editor.records[1]],
    };
    rerender(
      <TypedSections
        sections={[refreshed]}
        formatLocale="de-DE"
        allowedOperations={["putOverride"]}
      />
    );
    const selects = screen.getAllByRole("combobox", { name: "Category" });
    expect(selects[0].selectedOptions[0].textContent).toBe("Mixed");
  });

  it("shows an overflowing percent as unavailable", () => {
    renderSections([
      {
        kind: "metrics",
        id: "overflow",
        title: null,
        items: [
          {
            id: "huge",
            label: "Huge rate",
            help: "A rate that overflows when it is shown as a percent.",
            cell: { kind: "percent", value: "9".repeat(400), scale: 2 },
          },
        ],
      },
    ]);
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.queryByText(/∞/)).toBeNull();
  });

  it("offers no download for a type or a file name outside the contract", () => {
    const download = sectionsOf("filing").find((section) => section.kind === "download");
    renderSections([{ ...download, content_type: "text/html" }]);
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    cleanup();
    renderSections([{ ...download, filename: "../report.txt" }]);
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.getByText("Unavailable")).toBeTruthy();
  });

  it("counts the download limit in characters, as the contract does", () => {
    const download = sectionsOf("filing").find((section) => section.kind === "download");
    renderSections([{ ...download, content: "\u{1F600}".repeat(2621441) }]);
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  });
});
