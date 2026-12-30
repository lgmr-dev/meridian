.PHONY: dev serve api ui install desktop lock lock-refresh smoke build clean lint fmt check warnings warning-check \
       warning-smoke warning-test-be warning-test-fe warning-build test test-be test-fe ci pr-ready browser-layout-check release-prepare help \
       wt-new wt-rm wt-ls wt-clean wt-clean-dry publication-gate hooks
.PHONY: dev-container dev-container-synthetic ci-container ci-container-clean shell-container doctor-container seed-demo-data reset-demo-data license-check privacy-audit-container audit-vulns audit-vulns-update audit-semgrep audit-semgrep-update install-locked

VENV      := .venv/bin
UVICORN   := $(VENV)/uvicorn
PYTHON    := $(VENV)/python
UV         ?= /opt/homebrew/bin/uv
API_HOST  ?= 127.0.0.1
API_PORT  := 8000
VITE_HOST ?= 127.0.0.1
VITE_PORT := 5173
WARNING_GATE := $(PYTHON) tools/check_warnings.py --baseline docs/ci/warning-baseline.json
LOCK_COMPILE_FLAGS := --universal --python-version=3.12 --generate-hashes

-include Makefile.local
CORS_ORIGINS ?= http://localhost:$(VITE_PORT),http://127.0.0.1:$(VITE_PORT)
MERIDIAN_OWNER_MODE ?= 1

help: ## Show available targets
	@grep -E '^[a-z][a-z_-]+:.*##' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

dev: ## Start API + UI concurrently (Ctrl+C stops both)
	@trap 'kill 0' INT TERM; \
		CORS_ORIGINS='$(CORS_ORIGINS)' MERIDIAN_DEV_MODE=1 $(UVICORN) server.api:app --reload --reload-exclude '.claude/*' --host $(API_HOST) --port $(API_PORT) & \
		API_PORT=$(API_PORT) npx vite --host $(VITE_HOST) --port $(VITE_PORT) & \
		wait

serve: dev ## Alias for dev: start API + UI concurrently

api: ## Start API server only
	CORS_ORIGINS='$(CORS_ORIGINS)' MERIDIAN_DEV_MODE=1 $(UVICORN) server.api:app --reload --reload-exclude '.claude/*' --host $(API_HOST) --port $(API_PORT)

ui: ## Start Vite dev server only
	API_PORT=$(API_PORT) npx vite --host $(VITE_HOST) --port $(VITE_PORT)

dev-container: ## Start owner UI in Docker or Podman against the desktop app's host API/data
	@CONTAINER_ENGINE="$(CONTAINER_ENGINE)" MERIDIAN_OWNER_MODE=1 HOST_UID=$$(id -u) HOST_GID=$$(id -g) API_PORT=$(API_PORT) VITE_PORT=$(VITE_PORT) CORS_ORIGINS='$(CORS_ORIGINS)' bash tools/dev-container.sh

dev-container-synthetic: ## Start contributor API + UI in Docker or Podman with isolated synthetic data
	@CONTAINER_ENGINE="$(CONTAINER_ENGINE)" MERIDIAN_OWNER_MODE= HOST_UID=$$(id -u) HOST_GID=$$(id -g) API_PORT=$(API_PORT) VITE_PORT=$(VITE_PORT) bash tools/dev-container.sh

ci-container: ## Run full CI pipeline in the Docker container
	MERIDIAN_OWNER_MODE= HOST_UID=$$(id -u) HOST_GID=$$(id -g) API_PORT=$(API_PORT) VITE_PORT=$(VITE_PORT) docker compose run --rm meridian bash -c "make install-locked && make ci"

ci-container-clean: ## Run container CI with fresh compose volumes
	@MERIDIAN_OWNER_MODE= bash tools/container-ci-clean.sh

privacy-audit-container: ## Run privacy_audit.py inside the pinned container (system python 3.12.11) against host-materialized diff repos
	@test -n "$(BASE_REPO)" || { echo "privacy-audit-container: BASE_REPO is required" >&2; exit 2; }
	@test -n "$(SCAN_REPO)" || { echo "privacy-audit-container: SCAN_REPO is required" >&2; exit 2; }
	@test -n "$(REPORT_DIR)" || { echo "privacy-audit-container: REPORT_DIR is required" >&2; exit 2; }
	@test -n "$(BASE_REPORT_NAME)" || { echo "privacy-audit-container: BASE_REPORT_NAME is required" >&2; exit 2; }
	@test -n "$(HEAD_REPORT_NAME)" || { echo "privacy-audit-container: HEAD_REPORT_NAME is required" >&2; exit 2; }
	MERIDIAN_OWNER_MODE= HOST_UID=$$(id -u) HOST_GID=$$(id -g) \
	  docker compose run --rm --no-deps \
	    -e GIT_CONFIG_COUNT=1 \
	    -e GIT_CONFIG_KEY_0=safe.directory \
	    -e GIT_CONFIG_VALUE_0=/audit/base \
	    -v "$(BASE_REPO):/audit/base" \
	    -v "$(REPORT_DIR):/audit/out" \
	    meridian \
	    python tools/privacy_audit.py --repo /audit/base --format json --output /audit/out/$(BASE_REPORT_NAME) --no-history
	MERIDIAN_OWNER_MODE= HOST_UID=$$(id -u) HOST_GID=$$(id -g) \
	  docker compose run --rm --no-deps \
	    -e GIT_CONFIG_COUNT=1 \
	    -e GIT_CONFIG_KEY_0=safe.directory \
	    -e GIT_CONFIG_VALUE_0=/audit/head \
	    -v "$(SCAN_REPO):/audit/head" \
	    -v "$(REPORT_DIR):/audit/out" \
	    meridian \
	    python tools/privacy_audit.py --repo /audit/head --format json --output /audit/out/$(HEAD_REPORT_NAME) --no-history

audit-vulns: ## Evaluate osv-scanner findings against the reviewed allowlist (OSV_JSON=path to osv --format json)
	@test -n "$(OSV_JSON)" || { echo "audit-vulns: OSV_JSON is required (osv-scanner --format json output)" >&2; exit 2; }
	$(PYTHON) tools/check_vulns.py --osv-json "$(OSV_JSON)" --allowlist docs/security/vuln-allowlist.json

audit-vulns-update: ## Re-baseline the vuln allowlist from a scan (OSV_JSON=path); edit reasons before commit
	@test -n "$(OSV_JSON)" || { echo "audit-vulns-update: OSV_JSON is required" >&2; exit 2; }
	$(PYTHON) tools/check_vulns.py --update --osv-json "$(OSV_JSON)" --allowlist docs/security/vuln-allowlist.json

audit-semgrep: ## Evaluate Semgrep findings against the reviewed allowlist (SEMGREP_JSON=path)
	@test -n "$(SEMGREP_JSON)" || { echo "audit-semgrep: SEMGREP_JSON is required (semgrep --json output)" >&2; exit 2; }
	$(PYTHON) tools/check_semgrep.py --semgrep-json "$(SEMGREP_JSON)" --allowlist docs/security/semgrep-allowlist.json

audit-semgrep-update: ## Re-baseline the Semgrep allowlist (SEMGREP_JSON=path); edit reasons before commit
	@test -n "$(SEMGREP_JSON)" || { echo "audit-semgrep-update: SEMGREP_JSON is required" >&2; exit 2; }
	$(PYTHON) tools/check_semgrep.py --update --semgrep-json "$(SEMGREP_JSON)" --allowlist docs/security/semgrep-allowlist.json

shell-container: ## Open a bash shell in the Docker container
	MERIDIAN_OWNER_MODE="$(MERIDIAN_OWNER_MODE)" HOST_UID=$$(id -u) HOST_GID=$$(id -g) API_PORT=$(API_PORT) VITE_PORT=$(VITE_PORT) docker compose run --rm meridian bash

doctor-container: ## Check Docker or Podman Compose readiness for Meridian
	@CONTAINER_ENGINE="$(CONTAINER_ENGINE)" MERIDIAN_OWNER_MODE="$(MERIDIAN_OWNER_MODE)" bash tools/doctor-container.sh

seed-demo-data: ## Generate deterministic synthetic data under DATA_DIR or .container-data
	$(PYTHON) tools/seed_demo_data.py

reset-demo-data: ## Remove generated synthetic demo data under DATA_DIR or .container-data
	$(PYTHON) tools/seed_demo_data.py --reset

install-locked: ## Idempotent hermetic install (pip --require-hashes + npm ci) — toolchain-image bootstrap
	@set -eu; \
	stamp_file=".venv/.locked-stamp"; \
	current_stamp="$$(sha256sum requirements-dev.lock package-lock.json | sha256sum | awk '{print $$1}')"; \
	if [ -x .venv/bin/python ] && [ -d node_modules/.bin ] && [ -f "$$stamp_file" ] && [ "$$(cat "$$stamp_file")" = "$$current_stamp" ]; then \
		echo "[install-locked] locked deps present, skipping"; \
	else \
		[ -x .venv/bin/python ] || python3 -m venv .venv; \
		$(VENV)/pip install --require-hashes -r requirements-dev.lock; \
		npm ci; \
		printf '%s\n' "$$current_stamp" > "$$stamp_file"; \
	fi

hooks: ## Turn on the privacy hooks of tools/hooks in this clone
	@bash tools/hooks/install

install: hooks ## Create venv (if needed), install all deps and turn on the privacy hooks
	@test -d .venv || python3 -m venv .venv
	$(VENV)/pip install --require-hashes -r requirements-dev.lock
	npm install

lock lock-refresh: export UV_PYTHON_DOWNLOADS := never
lock lock-refresh: ## Regenerate hash-pinned Python lock files
	$(UV) pip compile requirements.txt $(LOCK_COMPILE_FLAGS) --output-file=requirements.lock
	$(UV) pip compile requirements-dev.txt $(LOCK_COMPILE_FLAGS) --output-file=requirements-dev.lock

desktop: ## Build the desktop app bundle LOCALLY (sidecar + Tauri) — on-demand, NOT a CI/release pipeline
	@$(MAKE) -f Makefile.desktop app

smoke: ## Run backend smoke test
	$(PYTHON) -m server.features.retirement.engine

build: ## Build production frontend
	npm run build

lint: ## Run linters (Ruff + ESLint)
	$(VENV)/ruff check .
	npx eslint src

fmt: ## Auto-format (Ruff + Prettier)
	$(VENV)/ruff format .
	$(VENV)/ruff check --fix .
	npx prettier --write src

check: ## Run all checks (lint + format verification)
	$(PYTHON) tools/generate_stock_selection_identity.py --check
	$(MAKE) license-check
	@if git rev-parse --git-dir >/dev/null 2>&1; then \
	  base=$$(git merge-base HEAD origin/main 2>/dev/null); \
	  node tools/featuremap/featuremap.mjs check $${base:+--base "$$base"}; \
	else echo "featuremap: skipped, no git metadata in this checkout. GitHub CI runs this check."; fi
	$(VENV)/ruff check .
	$(VENV)/ruff format --check .
	npx eslint src
	npx prettier --check src

license-check: ## Check dependency licenses against the repository policy
	$(PYTHON) tools/check_dependency_licenses.py

warnings: warning-check warning-smoke warning-test-be warning-test-fe warning-build ## Run warning-gated CI surfaces

warning-check:
	$(WARNING_GATE) --surface check -- $(MAKE) check

warning-smoke:
	$(WARNING_GATE) --surface smoke -- $(MAKE) smoke

warning-test-be:
	$(WARNING_GATE) --surface test-be -- $(MAKE) test-be

warning-test-fe:
	$(WARNING_GATE) --surface test-fe -- $(MAKE) test-fe

warning-build:
	$(WARNING_GATE) --surface build -- $(MAKE) build

test: ## Run all tests (backend + frontend)
	$(PYTHON) -m pytest tests/ server/tests/ -v
	npx vitest run

test-be: ## Run backend tests only (pytest)
	$(PYTHON) -m pytest tests/ server/tests/ -v

test-fe: ## Run frontend tests only (vitest)
	npx vitest run

ci: ## Run full CI pipeline with warning gate
	$(MAKE) warning-check
	$(MAKE) warning-smoke
	$(MAKE) warning-test-be
	$(MAKE) warning-test-fe
	$(MAKE) warning-build

browser-layout-check: ## Verify critical responsive layout in Chromium using isolated synthetic data
	@bash tools/browser-layout-check.sh

pr-ready: ## Run the exact security, application, and browser gates required before review
	@bash tools/security-gate.sh pr
	$(MAKE) ci-container-clean

publication-gate: ## Scan HEAD and ARTIFACTS for private paths and markers (INPUTS=, or MANIFEST= and MARKERS=; optional BASE=)
	$(PYTHON) tools/publication-gate/publication_gate.py tree \
	  $(if $(INPUTS),--inputs "$(INPUTS)",--manifest "$(MANIFEST)" --markers "$(MARKERS)") \
	  $(if $(BASE),--base "$(BASE)") $(foreach artifact,$(ARTIFACTS),--artifact "$(artifact)")

release-prepare: ## Synchronize release metadata (VERSION=x.y.z) for a release PR
	@test -n "$(VERSION)" || { echo "release-prepare: VERSION is required" >&2; exit 2; }
	$(PYTHON) tools/prepare_release.py "$(VERSION)"

clean: ## Remove build artifacts
	rm -rf dist/ __pycache__/ .DS_Store
	find . -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null || true

wt-new: ## Create a git worktree with auto-assigned ports (BRANCH=feat/name)
	@bash tools/worktree-new.sh $(BRANCH)

wt-rm: ## Remove a git worktree and delete merged branch (SLUG=feat-name)
	@bash tools/worktree-rm.sh $(SLUG)

wt-ls: ## List all worktrees with their ports
	@git worktree list
	@echo ""
	@for f in .claude/worktrees/*/Makefile.local; do \
		[ -f "$$f" ] && echo "  $$(dirname $$f): $$(cat $$f | grep PORT | tr '\n' ' ')" ; \
	done 2>/dev/null || true

wt-clean: ## Remove all worktrees whose branches are merged to main
	@bash tools/worktree-clean.sh

wt-clean-dry: ## Preview which worktrees would be cleaned
	@bash tools/worktree-clean.sh --dry-run
