#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '[doctor-container] %s\n' "$*" >&2
  exit 1
}

# shellcheck source=tools/container-engine.sh
source "$(dirname "${BASH_SOURCE[0]}")/container-engine.sh"
resolve_container_engine

compose_args=(-f compose.yaml)
if [[ "${MERIDIAN_OWNER_MODE:-}" == "1" ]]; then
  compose_args+=(-f compose.owner.yaml)
  if [[ "$(uname -s)" == "Linux" ]]; then
    compose_args+=(-f compose.owner.linux.yaml)
  fi
fi
compose_config="$(env -u DATA_DIR "${compose[@]}" "${compose_args[@]}" config 2>/dev/null)" \
  || fail "${compose[*]} config failed"
repo_root="$(pwd -P)"

if [[ "${MERIDIAN_OWNER_MODE:-}" == "1" ]]; then
  [[ -x .venv/bin/uvicorn ]] || fail "owner mode requires the host virtualenv"
  command -v jq >/dev/null 2>&1 || fail "owner mode requires jq"
  command -v curl >/dev/null 2>&1 || fail "owner mode requires curl"
  owner_data_dir="${DATA_DIR:-$(jq -er '.data_dir | select(type == "string" and length > 0)' "$HOME/.meridian.json")}" \
    || fail "owner mode requires DATA_DIR or a data_dir in ~/.meridian.json"
  [[ -d "$owner_data_dir" ]] || fail "configured owner data directory does not exist"
  owner_config="$(env -u DATA_DIR "${compose[@]}" "${compose_args[@]}" config --format json 2>/dev/null)" \
    || fail "owner compose JSON config failed"
  "$repo_root/.venv/bin/python" -c '
import json, sys
data = sys.argv[1].rstrip("/")
service = json.load(sys.stdin)["services"]["meridian"]
values = list(service.get("environment", {}).values())
values.extend(volume.get("source") for volume in service.get("volumes", []))
if any(isinstance(value, str) and (value == data or value.startswith(data + "/")) for value in values):
    raise SystemExit(1)
' "$owner_data_dir" <<<"$owner_config" \
    || fail "owner compose config must exclude the owner data path from environment and mounts"
  grep -q 'VITE_E2E_COMPOSE: "0"' <<<"$compose_config" \
    || fail "owner compose config must disable browser-test origin rewriting"
  grep -q 'MERIDIAN_SKIP_DATA_DIR: "1"' <<<"$compose_config" \
    || fail "owner compose config must skip container data setup"
  proxy_host=host.docker.internal
  if [[ "$(uname -s)" == "Linux" ]]; then
    proxy_host=127.0.0.1
    grep -q 'network_mode: host' <<<"$compose_config" \
      || fail "Linux owner compose config must share host loopback"
    grep -q 'VITE_HOST: 127.0.0.1' <<<"$compose_config" \
      || fail "Linux owner UI must bind only loopback"
  fi
  grep -Fq "VITE_API_PROXY_TARGET: http://$proxy_host:" <<<"$compose_config" \
    || fail "owner compose config must proxy to the host API"
  if grep -q 'target: /workspace/.container-data' <<<"$compose_config"; then
    fail "owner compose config must not mount the private data directory"
  fi
else
  grep -q 'DATA_DIR: /workspace/.container-data' <<<"$compose_config" \
    || fail "compose config must keep DATA_DIR=/workspace/.container-data"
  grep -q 'target: /workspace/.container-data' <<<"$compose_config" \
    || fail "compose config must mount the isolated container data volume"
fi

contains_private_path_fragment() {
  local value="$1"
  [[ "$value" == *'/Users/'* ]] \
    || [[ "$value" == *'CloudStorage'* ]] \
    || [[ "$value" == *'GoogleDrive-'* ]] \
    || [[ "$value" == *'Library/CloudStorage'* ]]
}

while IFS= read -r line; do
  stripped="${line#"${line%%[![:space:]]*}"}"
  case "$stripped" in
    DATA_DIR:* | MERIDIAN_DATA_DIR:* | XDG_CONFIG_HOME:*)
      contains_private_path_fragment "$stripped" \
        && fail "compose config contains an unapproved private runtime path"
      ;;
    source:*)
      source_path="${stripped#source: }"
      if [[ "$source_path" != "$repo_root" ]] && contains_private_path_fragment "$source_path"; then
        fail "compose config contains an unapproved private non-repo mount source"
      fi
      ;;
  esac
done <<<"$compose_config"

for port in "${API_PORT:-8000}" "${VITE_PORT:-5173}"; do
  if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    printf '[doctor-container] warning: port %s is already in use\n' "$port" >&2
  fi
done

printf '[doctor-container] ok: %s engine, Compose, data routing, and port checks passed\n' "$container_engine"
