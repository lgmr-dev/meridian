/* global AbortSignal */

export function isTauri() {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export async function getBackendPort() {
  if (!isTauri()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke("get_backend_port");
  } catch {
    return null;
  }
}

export async function restartMeridian() {
  if (!isTauri()) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("restart_app");
  return true;
}

export async function resolveBackendUrl({
  tauri = isTauri(),
  development = import.meta.env.DEV,
  configuredUrl = import.meta.env.VITE_API_URL ?? "",
  getPort = getBackendPort,
} = {}) {
  if (!tauri || development) return configuredUrl;
  const port = await getPort();
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Desktop backend port discovery failed");
  }
  return `http://127.0.0.1:${port}`;
}

export async function waitForBackend(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  const interval = 250;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, interval));
  }
  return false;
}
