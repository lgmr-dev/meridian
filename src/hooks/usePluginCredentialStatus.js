import { useCallback, useEffect, useRef, useState } from "react";
import { API } from "../constants";
import { fetchPluginRegistry } from "../utils/pluginRegistry";

const UNKNOWN_CREDENTIALS = { configured: null, source: null };

async function fetchCredentialStatus(pluginId) {
  try {
    const res = await fetch(`${API}/api/plugins/${encodeURIComponent(pluginId)}/credentials`);
    if (!res.ok) return UNKNOWN_CREDENTIALS;
    const data = await res.json();
    if (typeof data?.configured !== "boolean") return UNKNOWN_CREDENTIALS;
    return {
      configured: data.configured,
      source: typeof data.source === "string" ? data.source : null,
    };
  } catch {
    return UNKNOWN_CREDENTIALS;
  }
}

async function fetchPluginState(pluginId) {
  const plugins = await fetchPluginRegistry();
  const state = plugins?.find((entry) => entry?.id === pluginId)?.state;
  return typeof state === "string" ? state : null;
}

export default function usePluginCredentialStatus(pluginId) {
  const [status, setStatus] = useState({ ...UNKNOWN_CREDENTIALS, state: null, loading: true });
  const generationRef = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++generationRef.current;
    const current = () => generation === generationRef.current;
    fetchPluginState(pluginId).then((state) => {
      if (current()) setStatus((previous) => ({ ...previous, state }));
    });
    const credentials = await fetchCredentialStatus(pluginId);
    if (current()) setStatus((previous) => ({ ...previous, ...credentials, loading: false }));
  }, [pluginId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { ...status, refresh };
}
