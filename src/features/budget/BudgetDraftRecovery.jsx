import { useState } from "react";
import { useI18n } from "../../hooks/useI18n";
import { C, sans } from "../../theme";
import { budgetDatasetMessages } from "./datasetMessages";

export default function BudgetDraftRecovery({ download }) {
  const { lang } = useI18n();
  const labels = budgetDatasetMessages(lang);
  const [failed, setFailed] = useState(false);
  return (
    <section className="budget-catalog-controls" style={{ ...sans, padding: 24, maxWidth: 680 }}>
      <p style={{ lineHeight: 1.6, marginTop: 0 }}>{labels.unsavedRecovery}</p>
      <button
        type="button"
        onClick={() => {
          try {
            download();
            setFailed(false);
          } catch {
            setFailed(true);
          }
        }}
        style={{
          ...sans,
          padding: "9px 12px",
          minHeight: 44,
          color: C.text,
          background: C.inputBg,
          border: `1px solid ${C.border}`,
          borderRadius: 4,
          cursor: "pointer",
        }}
      >
        {labels.downloadUnsaved}
      </button>
      {failed && <p role="alert">{labels.unsavedDownloadFailed}</p>}
    </section>
  );
}
