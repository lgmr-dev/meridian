import assertFiniteNumbers from "../../utils/assertFiniteNumbers";
import strategySourceManifest from "../../../desktop/strategy-source-manifest.json";

const CURRENT_STRATEGY_SOURCE_SHA256 = strategySourceManifest.manifest_sha256;
const PROVIDER_PLUGIN_FIELDS = ["id", "version", "contract_version", "contract_revision"];

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
}

export const strategyRequestKey = (payload) => {
  assertFiniteNumbers(payload, "Strategy request payload");
  return JSON.stringify(canonicalize(payload));
};

export const strategyResultMatchesRequest = (result, payload, { source = true } = {}) => {
  if (!result) return false;
  try {
    return (
      result._request_key === strategyRequestKey(payload) &&
      (!source || result._client_source_manifest_sha256 === CURRENT_STRATEGY_SOURCE_SHA256)
    );
  } catch {
    return false;
  }
};

export const exploreResultMatchesRequest = (result, payload, options) => {
  const original = result?._request_payload?.representative_method;
  if (
    !["correlation", "etf_aum", "market_cap", "most_traded"].includes(original) ||
    !["correlation", "most_traded"].includes(payload.representative_method)
  )
    return strategyResultMatchesRequest(result, payload, options);
  return strategyResultMatchesRequest(
    result,
    { ...payload, representative_method: original },
    options
  );
};

export const strategyResultWarnings = (result, requestMatches, pluginStatus) => {
  if (!result) return { stale: false, unverifiable: false };
  return {
    stale:
      !requestMatches ||
      result._client_source_manifest_sha256 !== CURRENT_STRATEGY_SOURCE_SHA256 ||
      pluginStatus === "stale",
    unverifiable: requestMatches && pluginStatus === "unverifiable",
  };
};

const providerPluginArtifacts = (result) => {
  const files = result?.provenance?.data?.files;
  return Array.isArray(files) ? files.filter((file) => file?.provider_plugin) : [];
};

export const resultUsesProviderPlugins = (result) => providerPluginArtifacts(result).length > 0;

const registryEntryForArtifact = (plugins, artifact) => {
  const providerId = String(artifact.name).split(":")[0];
  return plugins.find(
    (plugin) =>
      plugin?.family === "market-data" &&
      plugin.binding?.provider_id === providerId &&
      plugin.state !== "unconfirmed"
  );
};

export const strategyResultPluginStatus = (result, plugins) => {
  const artifacts = providerPluginArtifacts(result);
  if (!artifacts.length) return "current";
  if (plugins === undefined) return "pending";
  if (!Array.isArray(plugins)) return "unverifiable";
  let verified = true;
  for (const artifact of artifacts) {
    const entry = registryEntryForArtifact(plugins, artifact);
    if (!entry) verified = false;
    else if (
      PROVIDER_PLUGIN_FIELDS.some((field) => artifact.provider_plugin[field] !== entry[field])
    )
      return "stale";
  }
  return verified ? "current" : "unverifiable";
};

export const exploreComputationKey = (payload) => {
  try {
    return strategyRequestKey({ ...payload, representative_method: null });
  } catch {
    return null;
  }
};

export const withStrategyProvenance = (result, payload, completedAt = new Date()) => ({
  ...result,
  _request_key: strategyRequestKey(payload),
  _request_payload: canonicalize(payload),
  _client_source_manifest_sha256: CURRENT_STRATEGY_SOURCE_SHA256,
  _completed_at: completedAt.toISOString(),
});
