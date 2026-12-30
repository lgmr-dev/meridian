#!/usr/bin/env bash
set -euo pipefail

run_uid="${HOST_UID:-1000}"
run_gid="${HOST_GID:-1000}"

ensure_owned_dir() {
  local path="$1"
  local desired_owner current_owner

  desired_owner="${run_uid}:${run_gid}"

  mkdir -p "$path"
  rm -f "$path/.meridian-owner"
  current_owner="$(stat -c '%u:%g' "$path")"

  if [[ "$current_owner" != "$desired_owner" ]]; then
    chown -R "$desired_owner" "$path"
  fi
}

ensure_tmp_dir() {
  local path="$1"

  mkdir -p "$path"
  chown "$run_uid:$run_gid" "$path"
}

ensure_owned_dir /workspace/.venv
ensure_owned_dir /workspace/node_modules
if [[ "${MERIDIAN_SKIP_DATA_DIR:-}" != "1" ]]; then
  ensure_owned_dir /workspace/.container-data
  ensure_owned_dir /workspace/.container-data/configs
fi
ensure_tmp_dir "${HOME:-/tmp/meridian-home}"
ensure_tmp_dir "${NPM_CONFIG_CACHE:-/tmp/npm-cache}"
ensure_tmp_dir "${RUFF_CACHE_DIR:-/tmp/ruff-cache}"
ensure_tmp_dir "${XDG_CACHE_HOME:-/tmp/xdg-cache}"
ensure_tmp_dir "${PYTHONPYCACHEPREFIX:-/tmp/pycache}"

exec gosu "$run_uid:$run_gid" "$@"
