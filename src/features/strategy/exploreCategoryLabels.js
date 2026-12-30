import { T } from "../../i18n";

export function exploreCategoryLabel(name) {
  const names = T.explore.categoryNames;
  return Object.hasOwn(names, name) ? names[name] : name;
}
