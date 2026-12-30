import { resolveBackendUrl } from "./lib/backend.js";

async function start() {
  globalThis.__MERIDIAN_API_URL__ = await resolveBackendUrl();
  await import("./renderApp.jsx");
}

void start().catch((error) => {
  console.error("Meridian startup failed", error);
  const root = document.getElementById("root");
  if (root) root.textContent = "Meridian could not connect to its backend.";
});
