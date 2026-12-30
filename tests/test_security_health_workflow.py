from __future__ import annotations

from pathlib import Path

import tomllib
import yaml

ROOT = Path(__file__).resolve().parents[1]
WF = ROOT / ".github/workflows/security-health.yml"


def _wf():
    return yaml.safe_load(WF.read_text(encoding="utf-8"))


def test_runs_weekly_and_on_demand():
    on = _wf().get(True, {})
    assert "schedule" in on and on["schedule"][0]["cron"]
    assert "workflow_dispatch" in on


def test_security_surfaces_are_independent_github_hosted_jobs():
    workflow = _wf()
    assert workflow["permissions"] == {"contents": "read"}
    assert set(workflow["jobs"]) == {
        "secrets",
        "privacy",
        "dependency-vulnerabilities",
        "sast",
        "workflows",
        "sbom",
        "cold-build",
    }
    assert {job["runs-on"] for job in workflow["jobs"].values()} == {"ubuntu-26.04"}


def test_all_security_surfaces_are_present_and_pinned():
    blob = WF.read_text(encoding="utf-8")
    security_gate = (ROOT / "tools/security-gate.sh").read_text(encoding="utf-8")
    assert "bash tools/security-gate.sh secrets" in blob
    assert "bash tools/security-gate.sh privacy-history" in blob
    assert "bash tools/security-gate.sh vulnerabilities" in blob
    assert "bash tools/security-gate.sh sast" in blob
    assert "bash tools/security-gate.sh workflows" in blob
    assert "gitleaks" in security_gate and "detect --source ." in security_gate
    assert "tools/privacy_audit.py --repo . --fail-on findings" in security_gate
    assert "tools/check_vulns.py" in security_gate
    assert "tools/check_semgrep.py" in security_gate and "p/security-audit" in security_gate
    assert "zizmor-x86_64-unknown-linux-gnu.tar.gz" in security_gate
    assert "aa1facd105f0d83fe5c55b1adcd9d7417de5d83aa27471f91dc0b66cf3803577" in security_gate
    assert "pip install" not in blob
    assert "syft" in blob and "cyclonedx" in blob
    assert 'python3.12 tools/check_cyclonedx_sbom.py "$RUNNER_TEMP/sbom.cyclonedx.json"' in blob
    assert "jq " not in blob
    assert 'sha256sum "$RUNNER_TEMP/sbom.cyclonedx.json"' in blob
    assert "docker build --pull -f Dockerfile.toolchain" in blob
    assert '--user "$(id -u):$(id -g)"' in blob
    assert "make install-locked && make ci" in blob
    assert "sha256_check" in security_gate
    assert "semgrep/semgrep@sha256:" in security_gate


def test_gitleaks_allowlists_are_and_rules_with_content_patterns() -> None:
    config = tomllib.loads((ROOT / ".gitleaks.toml").read_text(encoding="utf-8"))

    for allowlist in config["allowlists"]:
        assert allowlist.get("condition") == "AND", allowlist["description"]
        assert allowlist.get("paths"), allowlist["description"]
        assert allowlist.get("regexes"), allowlist["description"]
        assert allowlist.get("regexTarget") in {"secret", "match"}, allowlist["description"]


def test_checkout_does_not_persist_credentials_and_uses_no_publication_token():
    workflow = _wf()
    for job in workflow["jobs"].values():
        checkout = next(step for step in job["steps"] if "actions/checkout" in str(step.get("uses", "")))
        assert checkout["with"]["persist-credentials"] is False
    blob = WF.read_text(encoding="utf-8")
    assert "docker login" not in blob
    assert "actions/upload-artifact" not in blob
    assert "continue-on-error" not in blob
