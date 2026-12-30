import {
  getBudgetCatalogChoices,
  getBudgetCatalogLabel,
  getCanonicalBudgetCatalogId,
} from "./catalog";
import { getBudgetLibraryFinancialType, getBudgetLibraryPurposeId } from "./library";
import { budgetLibraryMessages } from "./libraryMessages";

const normalize = (value) =>
  String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function getBudgetYearLibraryView(view, year) {
  const placements = view.placements.filter((entry) => entry.year === String(year));
  const used = new Set(placements.map((entry) => entry.definitionId));
  return {
    definitions: view.definitions.filter((entry) => entry.builtin || used.has(entry.id)),
    placements,
  };
}

export function getBudgetLibrarySections(
  view,
  lang,
  { query = "", legacy = false, includeLayouts = false, nestedDetails = true } = {}
) {
  const labels = budgetLibraryMessages(lang);
  const choices = new Map(getBudgetCatalogChoices(lang).map((entry) => [entry.id, entry]));
  const matchingCatalogIds = new Set(
    getBudgetCatalogChoices(lang, { query }).map((entry) => entry.id)
  );
  const entries = new Map();
  for (const definition of view.definitions) {
    if (definition.deletedAt || (!legacy && definition.retired)) continue;
    if (
      definition.builtin &&
      definition.catalogId &&
      !choices.has(getCanonicalBudgetCatalogId(definition.catalogId)) &&
      !view.placements.some((placement) => placement.definitionId === definition.id)
    )
      continue;
    if (definition.builtin && definition.kind === "group" && !includeLayouts) continue;
    const id = getBudgetLibraryPurposeId(definition.id);
    const previous = entries.get(id);
    if (previous) {
      previous.definitionIds.push(definition.id);
      if (definition.id === id) previous.definition = definition;
    } else entries.set(id, { id, definition, definitionIds: [definition.id], details: [] });
  }
  const placementParents = (entry) =>
    view.placements
      .filter((placement) => entry.definitionIds.includes(placement.definitionId))
      .map((placement) =>
        view.placements.find(
          (parent) =>
            parent.year === placement.year &&
            parent.kind === "category" &&
            parent.id === placement.categoryId &&
            parent.id !== placement.id
        )
      )
      .filter(Boolean);
  for (const entry of entries.values()) {
    entry.label = getBudgetCatalogLabel(entry.definition, lang);
    const parents = placementParents(entry);
    const catalogIds = [
      entry.definition.catalogId,
      ...view.placements
        .filter((placement) => entry.definitionIds.includes(placement.definitionId))
        .map((placement) => placement.node.catalogId),
      ...parents.map((parent) => parent.node.catalogId),
    ]
      .map(getCanonicalBudgetCatalogId)
      .filter(Boolean);
    entry.choice = choices.get(catalogIds[0]);
    entry.financialType =
      getBudgetLibraryFinancialType(entry.definition) || entry.choice?.type || "expense";
    const parentIds = [
      ...new Set(parents.map((parent) => getBudgetLibraryPurposeId(parent.definitionId))),
    ];
    if (!entry.definition.builtin && entry.definition.kind === "item" && parentIds.length === 1) {
      const parent = entries.get(parentIds[0]);
      if (parent && parent !== entry) {
        entry.parentLabel = getBudgetCatalogLabel(parent.definition, lang);
        if (nestedDetails) {
          parent.details.push(entry);
          entry.nested = true;
        }
      }
    }
  }
  const sections = new Map([
    ["income", { id: "income", label: labels.incomeTopics, topics: [] }],
    ["expense", { id: "expense", label: labels.expenseTopics, topics: [] }],
    ["layouts", { id: "layouts", label: labels.layouts, topics: [] }],
  ]);
  const needle = normalize(query.trim());
  const matches = (entry, topicLabel, sectionLabel) =>
    !needle ||
    (entry.choice && matchingCatalogIds.has(entry.choice.id)) ||
    normalize(
      [
        entry.label,
        entry.definition.name,
        ...Object.values(entry.definition.localizedNames || {}),
        topicLabel,
        sectionLabel,
        entry.parentLabel || "",
      ].join(" ")
    ).includes(needle);
  for (const entry of entries.values()) {
    if (entry.nested) continue;
    const layout = entry.definition.builtin && entry.definition.kind === "group";
    const sectionId = layout ? "layouts" : entry.financialType;
    const section = sections.get(sectionId);
    const topicId = layout ? "layouts" : entry.choice?.section || "other";
    const topicLabel = layout
      ? labels.layouts
      : entry.choice?.sectionLabel || labels.otherCategories;
    const selfMatches = matches(entry, topicLabel, section.label);
    const details = entry.details.filter(
      (detail) => selfMatches || matches(detail, topicLabel, section.label)
    );
    if (!selfMatches && !details.length) continue;
    let topic = section.topics.find((candidate) => candidate.id === topicId);
    if (!topic) {
      topic = { id: topicId, label: topicLabel, entries: [] };
      section.topics.push(topic);
    }
    topic.entries.push({ ...entry, details });
  }
  return [...sections.values()].filter((section) => section.topics.length);
}

export function libraryDefinitionContext(definition, view, lang, labels) {
  const label = getBudgetCatalogLabel(definition, lang);
  const duplicates = view.definitions.filter(
    (entry) => !entry.deletedAt && getBudgetCatalogLabel(entry, lang) === label
  );
  const purposes = [...new Set(duplicates.map((entry) => getBudgetLibraryPurposeId(entry.id)))];
  if (purposes.length < 2) return "";
  const placement = view.placements.find((entry) => entry.definitionId === definition.id);
  const parentId = placement?.kind === "item" ? placement.categoryId : placement?.groupId;
  const parent = view.placements.find(
    (entry) => entry.year === placement?.year && entry.id === parentId && entry.id !== placement?.id
  );
  return [
    definition.builtin ? labels.builtIn : labels.custom,
    parent && getBudgetCatalogLabel(parent.node, lang),
    ...new Set(
      view.placements
        .filter((entry) => entry.definitionId === definition.id)
        .map((entry) => entry.year)
        .sort()
    ),
    labels.locationNumber.replace(
      "{number}",
      String(purposes.indexOf(getBudgetLibraryPurposeId(definition.id)) + 1)
    ),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function getBudgetLibraryEntryUses(entry, placements) {
  return placements.filter((placement) => entry.definitionIds.includes(placement.definitionId));
}

export function getBudgetLibraryVisibleUses(entry, placements) {
  const uses = getBudgetLibraryEntryUses(entry, placements);
  return uses.filter(
    (placement) =>
      placement.kind !== "item" ||
      !uses.some(
        (parent) =>
          parent.year === placement.year &&
          parent.kind === "category" &&
          parent.id === placement.categoryId &&
          parent.node.items?.length === 1
      )
  );
}
