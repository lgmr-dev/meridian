import { useState } from "react";
import { createRoot } from "react-dom/client";
import TypedSections from "../../../src/components/plugin/TypedSections.jsx";
import { applyTheme, C, sans } from "../../../src/theme.js";
import presentation from "../../../contracts/tax/v1/examples/presentation.json";

const theme = new URL(location.href).searchParams.get("theme");
if (theme) applyTheme(theme);

function Probe() {
  const [values, setValues] = useState({ married: false, noActivityYears: [2023] });
  const [events, setEvents] = useState([]);
  return (
    <main style={{ background: C.bg, color: C.text, minHeight: "100vh", padding: 16, boxSizing: "border-box", ...sans }}>
      {presentation.views.map((view) => (
        <div key={view.id} style={{ marginBottom: 32 }}>
          <h2 style={{ fontSize: 15, color: C.text }}>{view.label}</h2>
          <TypedSections
            sections={view.sections}
            actions={view.id === "summary" ? presentation.actions : []}
            formatLocale={presentation.format_locale}
            values={values}
            allowedOperations={["computeChain", "putOverride", "deleteOverride"]}
            onFieldChange={(field, stored) => setValues((current) => ({ ...current, [field.id]: stored }))}
            onAction={(action) => setEvents((current) => [...current, action.operation])}
            onReference={(path) => setEvents((current) => [...current, path])}
          />
        </div>
      ))}
      <output aria-label="Stored values">{JSON.stringify(values)}</output>
      <output aria-label="Events">{events.join(",")}</output>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Probe />);
