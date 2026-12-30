export const budgetMoveMessages = (lang) =>
  lang === "pt-BR"
    ? {
        blocked: "Não é possível mover uma linha entre receitas e despesas.",
        hint: "Arraste pela alça para reorganizar este ano. Pelo teclado: Espaço, setas e Espaço. Esc cancela.",
      }
    : {
        blocked: "A row cannot be moved between income and expenses.",
        hint: "Drag a handle to reorganize this year. Keyboard: Space, arrows, then Space. Esc cancels.",
      };

export function getBudgetDropIndicator(rows, sourceIndex, destinationIndex) {
  if (sourceIndex === destinationIndex) return null;
  const source = rows[sourceIndex];
  const target = rows[destinationIndex];
  if (!source || !target) return null;
  const kind = source.moveKind || source.type;
  let key;
  let id;
  let after;
  if (kind === "group") {
    if (source.groupId === target.groupId) return null;
    key = "groupId";
    id = target.groupId;
    after = destinationIndex > sourceIndex;
  } else if (kind === "category") {
    if (source.categoryId === target.categoryId) return null;
    key = target.categoryId ? "categoryId" : "groupId";
    id = target.categoryId || target.groupId;
    after = source.groupId === target.groupId ? destinationIndex > sourceIndex : !target.categoryId;
  } else if (kind === "item") {
    if (!target.categoryId || source.itemId === target.itemId) return null;
    key = target.itemId ? "itemId" : "categoryId";
    id = target.itemId || target.categoryId;
    after =
      source.categoryId === target.categoryId ? destinationIndex > sourceIndex : !target.itemId;
  } else return null;
  const indices = rows.flatMap((row, index) => (row[key] === id ? [index] : []));
  if (!indices.length) return null;
  return { index: after ? indices.at(-1) : indices[0], edge: after ? "after" : "before" };
}
