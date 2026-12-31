from __future__ import annotations

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github/workflows/promote-stable.yml"


def _workflow() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))


def test_stable_promotion_supports_bot_dispatch_and_owner_only_manual_retry():
    workflow = _workflow()
    on = workflow[True]
    assert workflow["run-name"] == (
        "Stable v${{ github.event.client_payload.version || inputs.version }} "
        "from ${{ github.event.client_payload.sha || inputs.sha }}"
    )
    assert on["repository_dispatch"]["types"] == ["stable-release-candidate"]
    assert on["workflow_dispatch"]["inputs"] == {
        "sha": {
            "description": "Exact main release commit to retry",
            "required": True,
            "type": "string",
        },
        "version": {
            "description": "Synchronized release version at that commit",
            "required": True,
            "type": "string",
        },
    }
    authorize = workflow["jobs"]["authorize"]
    assert authorize["if"].startswith("github.event.repository.private == true && (")
    assert authorize["if"].endswith("))")
    assert "github.event.sender.login == 'github-actions[bot]'" in authorize["if"]
    assert "github.event_name == 'workflow_dispatch'" in authorize["if"]
    assert "github.actor == 'luisgui1757'" in authorize["if"]
    assert authorize["runs-on"] == "ubuntu-26.04"
    assert authorize["timeout-minutes"] == 95
    assert authorize["permissions"] == {
        "checks": "read",
        "contents": "read",
    }
    assert "tools/promote_stable_release.py authorize" in WORKFLOW.read_text()
    assert "--wait-for-ci-seconds 5400" in WORKFLOW.read_text()
    assert "github.event.client_payload.sha || inputs.sha" in WORKFLOW.read_text()
    assert "github.event.client_payload.version || inputs.version" in WORKFLOW.read_text()


def test_native_consumers_gate_the_only_write_scoped_publication_job():
    workflow = _workflow()
    jobs = workflow["jobs"]
    assert jobs["verify-macos"]["runs-on"] == "macos-26"
    assert jobs["verify-linux"]["runs-on"] == "ubuntu-26.04"
    assert jobs["verify-linux"]["if"] == "false"
    assert jobs["publish"]["runs-on"] == "ubuntu-26.04"
    assert jobs["publish"]["needs"] == [
        "authorize",
        "verify-macos",
    ]
    assert jobs["publish"]["permissions"] == {"contents": "write"}
    assert jobs["publish"]["if"] == "github.event_name == 'workflow_dispatch'"
    for name, job in jobs.items():
        if name != "publish":
            assert job.get("permissions", {}).get("contents", "read") == "read"


def test_hosted_jobs_call_the_python3_of_the_runner_image():
    jobs = _workflow()["jobs"]
    for name in ("authorize", "publish"):
        runs = "\n".join(step.get("run", "") for step in jobs[name]["steps"])
        assert "python3 tools/promote_stable_release.py" in runs
        assert "python3." not in runs


def test_privileged_jobs_use_current_trusted_policy_while_consumers_use_candidate_code():
    jobs = _workflow()["jobs"]
    trusted_default = "${{ github.event.repository.default_branch }}"
    candidate = "${{ needs.authorize.outputs.sha }}"

    def checkout(job: dict) -> dict:
        return next(step for step in job["steps"] if "actions/checkout" in str(step.get("uses", "")))

    assert checkout(jobs["authorize"])["with"]["ref"] == trusted_default
    assert checkout(jobs["publish"])["with"]["ref"] == trusted_default
    for name in ("verify-macos", "verify-linux"):
        assert checkout(jobs[name])["with"]["ref"] == candidate


def test_workflow_verifies_native_metadata_and_never_uses_actions_artifacts():
    blob = WORKFLOW.read_text(encoding="utf-8")
    assert "codesign --verify --deep --strict" in blob
    assert "CFBundleShortVersionString" in blob
    assert "Contents/Resources/meridian-backend-bundle/meridian-backend" in blob
    assert "dpkg-deb --field" in blob and "dpkg-deb --extract" in blob
    assert "extracted/usr/bin/meridian-backend" in blob
    assert "WindowsInstaller.Installer" not in blob and "msiexec.exe" not in blob
    assert "--platform all" in blob and "tools/promote_stable_release.py publish" in blob
    assert "upload-artifact" not in blob and "download-artifact" not in blob
