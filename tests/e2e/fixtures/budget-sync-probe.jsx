import React from "react";
import { createRoot } from "react-dom/client";
import "../../../src/persistedKeyRules.js";
import { ConfigSyncProvider, useConfigSync } from "../../../src/hooks/useConfigSync.jsx";
import usePersistedState from "../../../src/hooks/usePersistedState.js";
import { useBudgetConfig } from "../../../src/features/budget/useBudgetConfig.js";
import legacy from "../../fixtures/budget_legacy_missing_currency.json";

function Probe({ datasetId }) {
  const sync = useConfigSync();
  const budget = useBudgetConfig("meridian:budget-catalog-preview", datasetId);
  const [denomination, setDenomination] = usePersistedState("meridian:denomination", "EUR");
  return (
    <>
      <output aria-label="Sync state">{sync.syncReady ? "ready" : "loading"}</output>
      <output aria-label="Budget decimals">{budget.cfg.decimals}</output>
      <output aria-label="Denomination">{denomination}</output>
      <output aria-label="Budget draft">{budget.isDirty ? "unsaved" : "saved"}</output>
      <output aria-label="Transaction IDs">
        {(budget.cfg.years[2026]?.months[1]?.transactions || [])
          .map((tx) => tx.id)
          .sort()
          .join(",")}
      </output>
      <button
        onClick={() => {
          const initial = structuredClone(legacy);
          initial.years[2026].months[1].transactions = [];
          budget.importJSON(initial);
        }}
      >
        Initialize financial Budget
      </button>
      <button
        onClick={() =>
          budget.addTransactions(2026, 1, [
            {
              id: new URL(location.href).searchParams.get("transaction"),
              date: "2026-01-06",
              amount: 100,
              currency: "EUR",
              tag: "Salary",
            },
          ])
        }
      >
        Add transaction
      </button>
      <button
        onClick={() =>
          budget.upd("decimals", Number(new URL(location.href).searchParams.get("decimals")))
        }
      >
        Edit Budget
      </button>
      <button onClick={() => budget.saveDraft()}>Save Budget</button>
      <button onClick={() => setDenomination("BRL")}>Edit denomination</button>
      <button onClick={() => window.dispatchEvent(new Event("beforeunload"))}>Flush</button>
    </>
  );
}

function CanonicalProbe() {
  const sync = useConfigSync();
  if (!sync.syncReady || sync.budgetPreview.status !== "ready")
    return <output aria-label="Sync state">loading</output>;
  return <Probe key={sync.budgetPreview.datasetId} datasetId={sync.budgetPreview.datasetId} />;
}

createRoot(document.getElementById("root")).render(
  <ConfigSyncProvider>
    <CanonicalProbe />
  </ConfigSyncProvider>
);
