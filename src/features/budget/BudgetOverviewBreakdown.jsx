import { useState } from "react";
import { budgetAnnualShare } from "./analytics";
import { safeBudgetMultiply } from "./arithmetic";
import { formatBudgetPercent } from "./format";
import { getBudgetCatalogLabel, getBudgetItemLabel } from "./catalog";

export default function BudgetOverviewBreakdown({
  year,
  metric,
  money,
  lang,
  labels,
  hiddenCategoryIds = new Set(),
  hiddenGroupIds = new Set(),
  hiddenItemIds = new Set(),
}) {
  const [scope, setScope] = useState("expenses");
  const groups = year.breakdown
    .filter((group) => (scope === "income" ? group.type === "income" : group.type !== "income"))
    .filter((group) => !hiddenGroupIds.has(group.id))
    .map((group) => ({
      ...group,
      categories: group.categories
        .filter((category) => !hiddenCategoryIds.has(category.id))
        .map((category) => ({
          ...category,
          items: category.items.filter((item) => !hiddenItemIds.has(item.id)),
        })),
    }));
  const amount = (node) =>
    scope === "income" ? node[metric] : safeBudgetMultiply(node[metric], -1);
  const values = groups.flatMap((group) => group.categories.map(amount)).filter(Number.isFinite);
  const scale = Math.max(1, ...values.map(Math.abs));
  const low = Math.min(0, ...values.map((value) => value / scale));
  const high = Math.max(0, ...values.map((value) => value / scale));
  const range = high - low || 1;
  const zero = (-low / range) * 100;
  const shares = metric === "total";
  const share = (node, type) =>
    formatBudgetPercent(budgetAnnualShare(year, type, node.total), lang);
  const nameAndAmounts = (node, type, bar = false, parent = null) => {
    const value = amount(node);
    const normalized = Number.isFinite(value) ? value / scale : 0;
    const left = ((Math.min(0, normalized) - low) / range) * 100;
    const width = (Math.abs(normalized) / range) * 100;
    return (
      <span className="budget-overview-contribution" data-shares={shares}>
        <span className="budget-overview-name">
          {parent ? getBudgetItemLabel(parent, node, lang) : getBudgetCatalogLabel(node, lang)}
        </span>
        <span className="budget-overview-bar" aria-hidden="true">
          {bar && (
            <>
              <span className="budget-overview-zero" style={{ left: `${zero}%` }} />
              <span
                className="budget-overview-bar-fill"
                data-direction={value < 0 ? "negative" : "positive"}
                style={{ left: `${left}%`, width: `${width}%` }}
              />
            </>
          )}
        </span>
        <span className="budget-overview-amount">{money(value)}</span>
        {shares && <span className="budget-overview-share">{share(node, type)}</span>}
      </span>
    );
  };
  return (
    <section
      className="budget-overview-categories"
      aria-label={`${labels.categories} · ${labels[scope]}`}
    >
      <div className="budget-overview-head">
        <div>
          <h4>{labels.categories}</h4>
          <p className="budget-overview-note">{labels.categoriesHelp}</p>
        </div>
        <div className="budget-overview-scope" role="group" aria-label={labels.categoryScope}>
          {["expenses", "income"].map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={scope === key}
              onClick={() => setScope(key)}
            >
              {labels[key]}
            </button>
          ))}
        </div>
      </div>
      <p className="budget-overview-note">
        {shares ? labels.treeShareHelp : labels.categoryMonthlyHelp}
      </p>
      <div className="budget-overview-tree" data-scope={scope}>
        <div
          className="budget-overview-contribution budget-overview-column-head"
          data-shares={shares}
        >
          <span>{labels.category}</span>
          <span aria-hidden="true" />
          <span>{labels[metric]}</span>
          {shares && <span>{labels.share}</span>}
        </div>
        {!groups.some((group) => group.categories.length) && (
          <p className="budget-overview-note">{labels.noCategories}</p>
        )}
        {groups.map((group) => (
          <section
            key={`${year.year}:${group.id}`}
            className="budget-overview-category-group"
            aria-label={getBudgetCatalogLabel(group, lang)}
          >
            <h5>{nameAndAmounts(group, group.type)}</h5>
            <div className="budget-overview-group-type">
              {labels[group.type === "income" ? "incomeType" : group.type]}
            </div>
            {group.categories.map((category) =>
              category.items.length === 1 &&
              getBudgetCatalogLabel(category, lang) ===
                getBudgetCatalogLabel(category.items[0], lang) ? (
                <div
                  key={`${year.year}:${category.id}`}
                  className="budget-overview-single-category"
                >
                  {nameAndAmounts(category, group.type, true)}
                </div>
              ) : (
                <details key={`${year.year}:${category.id}`}>
                  <summary>{nameAndAmounts(category, group.type, true)}</summary>
                  {category.items.map((item) => (
                    <div className="budget-overview-leaf" key={item.id}>
                      {nameAndAmounts(item, group.type, false, category)}
                    </div>
                  ))}
                </details>
              )
            )}
          </section>
        ))}
      </div>
    </section>
  );
}
