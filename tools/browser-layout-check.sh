#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$repo_root"

case "${1:-}" in
  "") with_ci=0 ;;
  --with-ci) with_ci=1 ;;
  *)
    printf 'usage: %s [--with-ci]\n' "$0" >&2
    exit 2
    ;;
esac

command -v docker >/dev/null || {
  printf '[browser-layout] Docker is required\n' >&2
  exit 1
}
docker compose version >/dev/null

layout_project="meridian-layout-$$"
browser_container="$layout_project-browser"
api_port="$((30000 + $$ % 10000))"
vite_port="$((40000 + $$ % 10000))"
playwright_image="mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5"

cleanup() {
  local browser output
  if browser="$(docker ps --all --quiet --filter "label=meridian.browser-layout.project=$layout_project")" &&
    [[ -n "$browser" ]]; then
    docker rm --force "$browser_container" >/dev/null ||
      printf '[browser-layout] could not remove %s\n' "$browser_container" >&2
  fi
  if ! output="$(COMPOSE_PROJECT_NAME="$layout_project" API_PORT="$api_port" VITE_PORT="$vite_port" \
    docker compose down --volumes --remove-orphans 2>&1)"; then
    printf '[browser-layout] cleanup of %s failed:\n%s\n' "$layout_project" "$output" >&2
  fi
}
trap cleanup EXIT INT TERM

export COMPOSE_PROJECT_NAME="$layout_project"
export API_PORT="$api_port"
export VITE_PORT="$vite_port"
export VITE_E2E_COMPOSE=1
export HOST_UID="${HOST_UID:-$(id -u)}"
export HOST_GID="${HOST_GID:-$(id -g)}"
export MERIDIAN_OWNER_MODE=

if [[ "$with_ci" == "1" ]]; then
  docker compose run --rm meridian \
    bash -lc 'make install-locked && make ci && make seed-demo-data'
else
  docker compose run --rm meridian bash -lc 'make install-locked && make seed-demo-data'
fi
docker compose run --rm meridian \
  bash -lc 'PYTHONPATH=/workspace .venv/bin/python tests/e2e/seed_stock_selection_cache.py'
docker compose -f compose.yaml -f compose.e2e.yaml up -d meridian

for _ in {1..120}; do
  if docker compose exec -T meridian curl --fail --silent --show-error \
    "http://127.0.0.1:$vite_port" >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! docker compose ps --status running --services | grep -qx meridian; then
    docker compose logs meridian
    printf '[browser-layout] Meridian exited before becoming ready\n' >&2
    exit 1
  fi
  sleep 0.5
done
[[ "${ready:-0}" == "1" ]] || {
  docker compose logs meridian
  printf '[browser-layout] Meridian did not become ready\n' >&2
  exit 1
}

app_container="$(docker compose ps --quiet meridian)"
[[ "$app_container" =~ ^[0-9a-f]{64}$ ]] || {
  printf '[browser-layout] expected exactly one application container\n' >&2
  exit 1
}
browser_command=(
  docker run --rm --name "$browser_container"
  --label "meridian.browser-layout.project=$layout_project"
  --label "meridian.browser-layout.workspace=$repo_root"
)
if [[ -n "${MERIDIAN_BROWSER_ARTIFACT_DIR:-}" ]]; then
  [[ "$MERIDIAN_BROWSER_ARTIFACT_DIR" = /* && -d "$MERIDIAN_BROWSER_ARTIFACT_DIR" ]] || {
    printf '[browser-layout] artifact directory must be an existing absolute directory\n' >&2
    exit 2
  }
  browser_command+=(-v "$MERIDIAN_BROWSER_ARTIFACT_DIR:/tmp/meridian-playwright-results")
fi
"${browser_command[@]}" \
  --network "container:$app_container" \
  -e "E2E_BASE_URL=http://127.0.0.1:$vite_port" \
  -v "$repo_root:/workspace:ro" \
  -v "${layout_project}_meridian-node-modules:/workspace/node_modules" \
  -w /workspace \
  "$playwright_image" \
  npx playwright test \
    tests/e2e/app-header-layout.spec.js \
    tests/e2e/budget-yearly-layout.spec.js \
    tests/e2e/budget-workflows.spec.js \
    tests/e2e/budget-overview.spec.js \
    tests/e2e/budget-overview-audit.spec.js \
    tests/e2e/budget-catalog-preview.spec.js \
    tests/e2e/budget-canonical-layout.spec.js \
    tests/e2e/budget-promotion-accessibility.spec.js \
    tests/e2e/period-navigation.spec.js \
    tests/e2e/budget-year-preferences.spec.js \
    tests/e2e/budget-import-adjustments.spec.js \
    tests/e2e/budget-import-source-evidence.spec.js \
    tests/e2e/budget-fx-loading.spec.js \
    tests/e2e/budget-year-deletion.spec.js \
    tests/e2e/budget-restore-and-edit-authority.spec.js \
    tests/e2e/stock-selection-tab.spec.js \
    tests/e2e/stock-selection-live-api.spec.js \
    tests/e2e/networth-cashflow-layout.spec.js \
    tests/e2e/networth-fx-import.spec.js \
    tests/e2e/networth-cash-target.spec.js \
    tests/e2e/networth-astra-regressions.spec.js \
    tests/e2e/networth-holdings-layout.spec.js \
    tests/e2e/retirement-layout.spec.js \
    tests/e2e/retirement-rent-vs-buy.spec.js \
    tests/e2e/strategy-tab.spec.js \
    tests/e2e/explore-inspection.spec.js \
    tests/e2e/strategy-live-api.spec.js \
    tests/e2e/typed-sections.spec.js \
    tests/e2e/tax-tab.spec.js \
    --config playwright.config.js \
    --output=/tmp/meridian-playwright-results
