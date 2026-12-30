import { API } from "../constants";

export async function fetchPluginRegistry() {
  try {
    const res = await fetch(`${API}/api/plugins`);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.registry === "readable" && Array.isArray(data.plugins) ? data.plugins : null;
  } catch {
    return null;
  }
}
