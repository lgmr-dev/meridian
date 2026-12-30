#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$repo_root"

case "${1:-}" in
  privacy-tree|privacy-history|secrets|vulnerabilities|sast|workflows|pr) ;;
  privacy-commits) commits="${2:?usage: $0 privacy-commits '<git rev-list arguments>'}" ;;
  *)
    printf 'usage: %s {privacy-tree|privacy-history|privacy-commits|secrets|vulnerabilities|sast|workflows|pr}\n' "$0" >&2
    exit 2
    ;;
esac
gate="$1"

security_gate_parent="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
security_gate_tmp="$(mktemp -d "$security_gate_parent/meridian-security.XXXXXX")"
cleanup() {
  find "$security_gate_tmp" -type f -exec unlink {} \; 2>/dev/null || true
  find "$security_gate_tmp" -depth -type d -exec rmdir {} \; 2>/dev/null || true
}
trap cleanup EXIT INT TERM

python_bin="${PYTHON_BIN:-python3.12}"
command -v "$python_bin" >/dev/null || {
  printf '[security-gate] required Python 3.12 executable is missing: %s\n' "$python_bin" >&2
  exit 1
}

sha256_check() {
  local expected="$1"
  local path="$2"
  local actual
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$path" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$path" | awk '{print $1}')"
  else
    printf '[security-gate] sha256sum or shasum is required\n' >&2
    exit 1
  fi
  [[ "$actual" == "$expected" ]] || {
    printf '[security-gate] checksum mismatch for %s\n' "$(basename "$path")" >&2
    exit 1
  }
}

platform_assets() {
  case "$(uname -s):$(uname -m)" in
    Linux:x86_64)
      gitleaks_asset="gitleaks_8.30.1_linux_x64.tar.gz"
      gitleaks_sha="551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"
      osv_asset="osv-scanner_linux_amd64"
      osv_sha="bc98e15319ed0d515e3f9235287ba53cdc5535d576d24fd573978ecfe9ab92dc"
      zizmor_asset="zizmor-x86_64-unknown-linux-gnu.tar.gz"
      zizmor_sha="aa1facd105f0d83fe5c55b1adcd9d7417de5d83aa27471f91dc0b66cf3803577"
      ;;
    Darwin:arm64)
      gitleaks_asset="gitleaks_8.30.1_darwin_arm64.tar.gz"
      gitleaks_sha="b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5"
      osv_asset="osv-scanner_darwin_arm64"
      osv_sha="a8cd6507b06239f463a7642430cfd2d154882f150f6e30cdc0653e28dfc34216"
      zizmor_asset="zizmor-aarch64-apple-darwin.tar.gz"
      zizmor_sha="624ef0e09521aecd862126be0f6d7754669af2646750d68ac48a114be33c3146"
      ;;
    *)
      printf '[security-gate] unsupported host: %s %s\n' "$(uname -s)" "$(uname -m)" >&2
      exit 1
      ;;
  esac
}

run_privacy_tree() {
  "$python_bin" tools/privacy_audit.py --repo . --no-history --fail-on findings
}

run_privacy_history() {
  "$python_bin" tools/privacy_audit.py --repo . --fail-on findings
}

run_privacy_commits() {
  "$python_bin" tools/privacy_audit.py --commits "$commits" --fail-on findings
}

run_secrets() {
  platform_assets
  local archive="$security_gate_tmp/$gitleaks_asset"
  curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/$gitleaks_asset" -o "$archive"
  sha256_check "$gitleaks_sha" "$archive"
  tar -xzf "$archive" -C "$security_gate_tmp" gitleaks
  "$security_gate_tmp/gitleaks" detect --source . --config .gitleaks.toml --redact --no-banner
}

run_vulnerabilities() {
  platform_assets
  local scanner="$security_gate_tmp/osv-scanner"
  local report="$security_gate_tmp/osv.json"
  curl -fsSL "https://github.com/google/osv-scanner/releases/download/v2.3.8/$osv_asset" -o "$scanner"
  sha256_check "$osv_sha" "$scanner"
  chmod +x "$scanner"
  set +e
  "$scanner" scan --format json \
    --lockfile="requirements.txt:requirements.lock" \
    --lockfile="requirements.txt:requirements-dev.lock" \
    --lockfile="package-lock.json" \
    --lockfile="src-tauri/Cargo.lock" > "$report"
  local status=$?
  set -e
  [[ "$status" -le 1 ]] || return "$status"
  "$python_bin" tools/check_vulns.py --osv-json "$report" --allowlist docs/security/vuln-allowlist.json
}

run_sast() {
  command -v docker >/dev/null || {
    printf '[security-gate] Docker is required for the pinned Semgrep gate\n' >&2
    exit 1
  }
  local image="semgrep/semgrep@sha256:f4791a54c891eabe1188248135574e6e03dfc31dfd3f3b747c7bec7079bfed1b"
  local report="$security_gate_tmp/semgrep.json"
  set +e
  docker run --rm \
    -v "$repo_root/src:/scan/src:ro" \
    -v "$repo_root/server:/scan/server:ro" \
    -v "$repo_root/tools:/scan/tools:ro" \
    -v "$security_gate_tmp:/out" -w /scan "$image" \
    semgrep --no-git-ignore --exclude '**/__pycache__/**' \
    --config p/security-audit --config p/secrets --json --output /out/semgrep.json src server tools
  local status=$?
  set -e
  [[ "$status" -le 1 ]] || return "$status"
  "$python_bin" tools/check_semgrep.py --semgrep-json "$report" --allowlist docs/security/semgrep-allowlist.json
}

run_workflows() {
  platform_assets
  local archive="$security_gate_tmp/$zizmor_asset"
  curl -fsSL "https://github.com/zizmorcore/zizmor/releases/download/v1.25.2/$zizmor_asset" -o "$archive"
  sha256_check "$zizmor_sha" "$archive"
  tar -xzf "$archive" -C "$security_gate_tmp" zizmor
  "$security_gate_tmp/zizmor" --persona regular .github/workflows
}

case "$gate" in
  privacy-tree) run_privacy_tree ;;
  privacy-history) run_privacy_history ;;
  privacy-commits) run_privacy_commits ;;
  secrets) run_secrets ;;
  vulnerabilities) run_vulnerabilities ;;
  sast) run_sast ;;
  workflows) run_workflows ;;
  pr)
    run_privacy_tree
    run_secrets
    run_vulnerabilities
    run_sast
    run_workflows
    ;;
esac
