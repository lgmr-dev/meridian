#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$repo_root"
# shellcheck source=tools/container-engine.sh
source "$repo_root/tools/container-engine.sh"
resolve_container_engine
printf '[dev-container] container engine: %s\n' "$container_engine"

if [[ "${MERIDIAN_OWNER_MODE:-}" != "1" ]]; then
  exec "${compose[@]}" up meridian
fi

command -v jq >/dev/null 2>&1 || {
  printf '[dev-container] owner mode requires jq\n' >&2
  exit 1
}
owner_data_dir="${DATA_DIR:-$(jq -er '.data_dir | select(type == "string" and length > 0)' "$HOME/.meridian.json")}"
compose_args=(-f compose.yaml -f compose.owner.yaml)
if [[ "$(uname -s)" == "Linux" ]]; then
  compose_args+=(-f compose.owner.linux.yaml)
fi

api_pid=""
cleanup() {
  if [[ -n "$api_pid" ]]; then
    kill "$api_pid" >/dev/null 2>&1 || true
    wait "$api_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

MERIDIAN_DEV_MODE=1 "$repo_root/.venv/bin/uvicorn" server.api:app \
  --reload \
  --reload-exclude '.claude/*' \
  --host 127.0.0.1 \
  --port "${API_PORT:-8000}" &
api_pid=$!

health_url="http://127.0.0.1:${API_PORT:-8000}/health"
data_dir_url="http://127.0.0.1:${API_PORT:-8000}/api/config/data-dir"
for _ in {1..60}; do
  if curl --fail --silent --show-error "$health_url" >/dev/null 2>&1; then
    api_ready=1
    break
  fi
  if ! kill -0 "$api_pid" 2>/dev/null; then
    printf '[dev-container] host API exited before becoming ready\n' >&2
    exit 1
  fi
  sleep 0.25
done

if [[ "${api_ready:-0}" != "1" ]] || ! kill -0 "$api_pid" 2>/dev/null; then
  printf '[dev-container] host API did not become ready\n' >&2
  exit 1
fi

resolved_data_dir="$(curl --fail --silent --show-error "$data_dir_url" | jq -er '.path')"
if [[ "$resolved_data_dir" != "$owner_data_dir" ]]; then
  printf '[dev-container] host API did not resolve the configured owner data directory\n' >&2
  exit 1
fi

printf '[dev-container] host API uses the configured owner data; starting containerized UI\n'
env -u DATA_DIR "${compose[@]}" "${compose_args[@]}" up meridian
