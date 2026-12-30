import React from "react";
import { createRoot } from "react-dom/client";
import "../../../src/persistedKeyRules.js";
import { ConfigSyncProvider, useConfigSync } from "../../../src/hooks/useConfigSync.jsx";
import usePersistedState from "../../../src/hooks/usePersistedState.js";

const defaults = { schemaVersion: 1, snapshots: [], availableTags: [] };
function Probe() {
  const sync = useConfigSync();
  const [value, setValue] = usePersistedState("meridian:networth", defaults);
  return (
    <>
      <output aria-label="Sync state">
        {sync.namespaceBlocked ? "blocked" : sync.syncReady ? "ready" : "loading"}
      </output>
      <output aria-label="Local tag">{value.availableTags.join(",")}</output>
      <button
        onClick={() =>
          setValue({ ...value, availableTags: [new URL(location.href).searchParams.get("tag")] })
        }
      >
        Edit synthetic tag
      </button>
      <button onClick={() => window.dispatchEvent(new Event("beforeunload"))}>
        Flush synthetic edit
      </button>
    </>
  );
}
createRoot(document.getElementById("root")).render(
  <ConfigSyncProvider>
    <Probe />
  </ConfigSyncProvider>
);
