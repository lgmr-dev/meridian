import {
  applyBudgetCatalogMapping,
  BUDGET_CATALOG,
  getBudgetItemLabel,
  getBudgetCatalogLabel,
} from "./catalog";
import { validateBudgetConfig } from "./schema";
import { getBudgetLibraryView } from "./library";

export function reconcileBudgetCatalog(config, manifest, { timestamp } = {}) {
  if (!config?._budgetDataset || validateBudgetConfig(config).length)
    throw new TypeError("Reconciliation requires a valid independent Budget preview");
  if (!manifest?.id || !manifest.years || !Number.isFinite(Date.parse(timestamp)))
    throw new TypeError("A reviewed mapping and timestamp are required");
  const purposes = new Set(BUDGET_CATALOG.map((entry) => entry.id));
  const next = globalThis.structuredClone(config);
  const sourceLibrary = getBudgetLibraryView(config);
  const sourceDefinitions = new Map(sourceLibrary.definitions.map((entry) => [entry.id, entry]));
  const sourceItems = new Map(
    sourceLibrary.placements
      .filter((entry) => entry.kind === "item")
      .map((entry) => [JSON.stringify([entry.year, entry.id]), entry.definitionId])
  );
  const touchedDefinitions = new Set(
    sourceLibrary.placements
      .filter(
        (entry) =>
          Object.hasOwn(manifest.years, entry.year) &&
          entry.kind !== "group" &&
          entry.definitionId.startsWith("custom:")
      )
      .map((entry) => entry.definitionId)
  );
  for (const [year, plan] of Object.entries(manifest.years)) {
    const original = config.years[year];
    if (!original || !Array.isArray(plan.items)) throw new TypeError("Unknown mapping year");
    for (const item of plan.items)
      if (item.catalogId !== null && !purposes.has(item.catalogId))
        throw new TypeError("Mapping requires a canonical purpose or explicit custom retention");
    const input = globalThis.structuredClone(original);
    const sourceLabels = new Map();
    for (const group of original.groups)
      for (const category of group.categories) {
        if (category.libraryDefinitionId?.startsWith("custom:"))
          touchedDefinitions.add(category.libraryDefinitionId);
        for (const item of category.items) {
          if (item.libraryDefinitionId?.startsWith("custom:"))
            touchedDefinitions.add(item.libraryDefinitionId);
          sourceLabels.set(item.id, {
            en: category.catalogId?.startsWith("income.")
              ? getBudgetItemLabel(category, item, "en")
              : getBudgetCatalogLabel(item, "en"),
            "pt-BR": category.catalogId?.startsWith("income.")
              ? getBudgetItemLabel(category, item, "pt-BR")
              : getBudgetCatalogLabel(item, "pt-BR"),
          });
        }
      }
    delete input.catalogLineage;
    delete input.financialOrder;
    const mapped = applyBudgetCatalogMapping(
      { years: { [year]: input } },
      {
        schemaVersion: 1,
        id: manifest.id,
        years: {
          [year]: {
            items: plan.items.map((item) =>
              item.catalogId === null ? { itemId: item.itemId, preserve: true } : item
            ),
          },
        },
      },
      { timestamp }
    );
    const result = mapped.years[year];
    if (original.catalogLineage)
      result.catalogLineage = globalThis.structuredClone(original.catalogLineage);
    if (original.financialOrder) result.financialOrder = [...original.financialOrder];
    const choices = new Map(plan.items.map((item) => [item.itemId, item.catalogId]));
    for (const group of result.groups)
      for (const category of group.categories) {
        const purpose = category.items.length ? choices.get(category.items[0].id) : null;
        if (purpose) {
          if (category.libraryDefinitionId?.startsWith("custom:"))
            touchedDefinitions.add(category.libraryDefinitionId);
          category.libraryDefinitionId = `builtin:category:${purpose}`;
          for (const item of category.items) {
            if (item.libraryDefinitionId?.startsWith("custom:"))
              touchedDefinitions.add(item.libraryDefinitionId);
            const sourceDefinitionId = sourceItems.get(JSON.stringify([year, item.id]));
            const retainIncomeDetail =
              purpose.startsWith("income.") &&
              sourceDefinitionId?.startsWith("custom:") &&
              sourceLabels.get(item.id).en !== getBudgetCatalogLabel(category, "en");
            item.libraryDefinitionId = retainIncomeDetail
              ? sourceDefinitionId
              : `builtin:item:${purpose}`;
            if (retainIncomeDetail) {
              next.catalogLibrary ??= { version: 1, definitions: [] };
              if (!next.catalogLibrary.definitions.some((entry) => entry.id === sourceDefinitionId))
                next.catalogLibrary.definitions.push(
                  globalThis.structuredClone(sourceDefinitions.get(sourceDefinitionId))
                );
            }
            item.catalogId = purpose;
            item.catalogLabelMode = "default";
            item.updatedAt = timestamp;
            item.localizedNames = sourceLabels.get(item.id);
          }
        }
      }
    next.years[year] = result;
    next._mergeMeta ??= {};
    next._mergeMeta.years ??= {};
    next._mergeMeta.years[year] = { ...next._mergeMeta.years[year], __year: timestamp };
  }
  const used = new Set(getBudgetLibraryView(next).placements.map((entry) => entry.definitionId));
  for (const definition of next.catalogLibrary?.definitions || [])
    if (touchedDefinitions.has(definition.id) && !used.has(definition.id)) {
      definition.retired = true;
      definition.updatedAt = timestamp;
    }
  const issues = validateBudgetConfig(next);
  if (issues.length) throw new TypeError(`Invalid reconciled Budget: ${issues[0].code}`);
  for (const year of Object.keys(manifest.years)) {
    const before = config.years[year];
    const after = next.years[year];
    for (const field of ["values", "valueItemIds", "staticValueMeta", "months"])
      if (JSON.stringify(before[field]) !== JSON.stringify(after[field]))
        throw new TypeError("Reconciliation changed financial records");
  }
  return next;
}
