#!/usr/bin/env bash

minimum_compose_version=2.24.4

container_engine_fail() {
  printf '[container-engine] %s\n' "$*" >&2
  exit 1
}

docker_cli_is_podman_shim() {
  docker --version 2>/dev/null | grep -qi podman
}

docker_cli_reaches_podman_engine() {
  docker version --format '{{range .Server.Components}}{{.Name}} {{end}}' 2>/dev/null | grep -q 'Podman Engine'
}

use_docker_context_endpoint() {
  [[ -z "${DOCKER_HOST:-}" ]] || return 0
  DOCKER_HOST="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)" && [[ -n "$DOCKER_HOST" ]] \
    || container_engine_fail "cannot read the Podman endpoint of the current Docker context"
  export DOCKER_HOST
}

podman_at_endpoint() {
  if [[ -n "${DOCKER_HOST:-}" ]]; then
    podman --url "$DOCKER_HOST" "$@"
  else
    podman "$@"
  fi
}

detect_container_engine() {
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 \
    && { docker compose version >/dev/null 2>&1 || docker_cli_reaches_podman_engine; }; then
    printf 'docker\n'
  elif command -v podman >/dev/null 2>&1 && podman_at_endpoint info >/dev/null 2>&1; then
    printf 'podman\n'
  elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    container_engine_fail "docker has no Docker Compose v2 plugin; install it or set CONTAINER_ENGINE=podman"
  else
    container_engine_fail "no reachable Docker or Podman engine; set CONTAINER_ENGINE=docker or CONTAINER_ENGINE=podman"
  fi
}

version_at_least() {
  local -a have want
  local i
  IFS=. read -r -a have <<<"$1"
  IFS=. read -r -a want <<<"$2"
  for i in 0 1 2; do
    ((10#${have[i]:-0} > 10#${want[i]:-0})) && return 0
    ((10#${have[i]:-0} < 10#${want[i]:-0})) && return 1
  done
  return 0
}

require_docker_compose_v2() {
  local version
  version="$("${compose[@]}" version 2>/dev/null | sed -n 's/^Docker Compose version v\{0,1\}\([0-9][0-9.]*\).*/\1/p')" || version=""
  if [[ -z "$version" && "${compose[0]}" == "podman" ]]; then
    container_engine_fail "podman compose has no Docker Compose v2 provider; podman-compose is not supported"
  fi
  [[ -n "$version" ]] || container_engine_fail "docker compose is not the Docker Compose v2 plugin"
  [[ "${MERIDIAN_OWNER_MODE:-}" == "1" ]] || return 0
  version_at_least "$version" "$minimum_compose_version" \
    || container_engine_fail "Docker Compose $version cannot read the !override overlays; install $minimum_compose_version or later"
}

run_as_host_user_under_rootless_podman() {
  local rootless
  rootless="$(podman_at_endpoint info --format '{{.Host.Security.Rootless}}' 2>/dev/null)" \
    || container_engine_fail "podman is not running or is not reachable at ${DOCKER_HOST:-its default connection}"
  if [[ "$rootless" == "true" ]]; then
    export HOST_UID=0 HOST_GID=0
  fi
}

use_podman() {
  command -v podman >/dev/null 2>&1 || container_engine_fail "podman is not installed or not on PATH"
  export PODMAN_COMPOSE_WARNING_LOGS=false
  compose=(podman compose)
  run_as_host_user_under_rootless_podman
  require_docker_compose_v2
  "${compose[@]}" ls >/dev/null 2>&1 \
    || container_engine_fail "podman compose cannot reach the Podman API socket; on Linux run: systemctl --user enable --now podman.socket"
}

resolve_container_engine() {
  case "${CONTAINER_ENGINE:-}" in
    "") container_engine="$(detect_container_engine)" ;;
    docker | podman) container_engine="$CONTAINER_ENGINE" ;;
    *) container_engine_fail "CONTAINER_ENGINE must be docker or podman, not '$CONTAINER_ENGINE'" ;;
  esac

  if [[ "$container_engine" == "docker" ]]; then
    if docker_cli_is_podman_shim; then
      container_engine=podman
    elif docker_cli_reaches_podman_engine; then
      container_engine=podman
      use_docker_context_endpoint
    fi
  fi

  if [[ "$container_engine" == "podman" ]]; then
    use_podman
    return
  fi

  command -v docker >/dev/null 2>&1 || container_engine_fail "docker is not installed or not on PATH"
  docker info >/dev/null 2>&1 || container_engine_fail "docker engine is not running or is not reachable"
  compose=(docker compose)
  require_docker_compose_v2
}
