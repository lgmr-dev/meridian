from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest
import yaml
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.platform import runtime

ROOT = Path(__file__).resolve().parents[1]
DEMO_CONFIG_NAMES = {
    "retirement",
    "realestate",
    "backtest",
    "optimize",
    "explore",
    "stockselection",
    "networth",
    "budget-catalog-preview",
    "tax",
    "visibleTabs",
    "dataSource",
}
DEMO_CONFIG_FILES = {f"{name}.json" for name in DEMO_CONFIG_NAMES} | {"budget-catalog-preview.identity.json"}


def _rules(name: str) -> tuple[dict, dict]:
    ruleset = json.loads((ROOT / ".github" / "rulesets" / f"{name}.json").read_text())
    assert ruleset["enforcement"] == "active"
    return ruleset, {rule["type"]: rule.get("parameters", {}) for rule in ruleset["rules"]}


def test_main_ruleset_needs_a_squashed_pull_request_and_each_required_check():
    ruleset, rules = _rules("main")
    assert ruleset["bypass_actors"] == []
    assert ruleset["conditions"]["ref_name"]["include"] == ["refs/heads/main"]
    assert set(rules) == {
        "pull_request",
        "required_status_checks",
        "required_linear_history",
        "deletion",
        "non_fast_forward",
    }
    assert rules["pull_request"]["allowed_merge_methods"] == ["squash"]
    checks = rules["required_status_checks"]
    assert checks["strict_required_status_checks_policy"] is True
    assert {(check["context"], check["integration_id"]) for check in checks["required_status_checks"]} == {
        ("ci", 15368),
        ("desktop-macos-app", 15368),
        ("DCO", 974774),
    }


def test_only_an_organization_admin_mutates_a_release_tag():
    ruleset, rules = _rules("release-tags")
    assert [actor["actor_type"] for actor in ruleset["bypass_actors"]] == ["OrganizationAdmin"]
    assert ruleset["conditions"]["ref_name"]["include"] == ["refs/tags/v*"]
    assert set(rules) == {"creation", "update", "deletion"}


def test_the_publication_gate_secret_never_blocks_a_fork_or_dependabot_pull_request():
    has_secrets = (
        "github.event_name != 'pull_request' || "
        "(github.event.pull_request.head.repo.full_name == github.repository && "
        "github.event.pull_request.user.login != 'dependabot[bot]')"
    )
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    assert jobs["publication-gate"]["if"] == has_secrets
    assert jobs["ci"]["needs"] == "publication-gate"
    assert jobs["ci"]["if"] == "${{ !cancelled() }}"
    stop = jobs["ci"]["steps"][0]
    assert (stop["if"], stop["run"]) == (
        "needs.publication-gate.result != 'success' && needs.publication-gate.result != 'skipped'",
        "exit 1",
    )


def test_no_job_of_a_pull_request_mixes_the_publication_gate_secret_with_installed_packages():
    for name in ("ci.yml", "desktop-macos.yml", "privacy.yml"):
        for job_name, job in yaml.safe_load((ROOT / ".github/workflows" / name).read_text())["jobs"].items():
            if "secrets." in str(job):
                commands = " ".join(str(step.get("run", "")) for step in job["steps"])
                assert not re.search(r"\b(?:pip|npm|npx|make|docker|cargo)\b", commands), (name, job_name)


def test_the_marker_scan_reads_only_a_text_of_the_owner():
    steps = yaml.safe_load((ROOT / ".github/workflows/privacy.yml").read_text())["jobs"]["text"]["steps"]
    [step] = [step for step in steps if "secrets." in str(step.get("env", {}))]
    author = " || ".join(f"github.event.{kind}.user.login" for kind in ("comment", "review", "issue", "pull_request"))
    assert step["if"].startswith(f"({author}) == 'luisgui1757' && (")


def test_workflows_run_only_on_github_hosted_runners():
    for path in (ROOT / ".github/workflows").glob("*.yml"):
        blob = path.read_text()
        assert "self-hosted" not in blob, path.name
        assert "pull_request_target" not in blob, path.name
        for name, job in yaml.safe_load(blob)["jobs"].items():
            assert job["runs-on"] in {"ubuntu-26.04", "ubuntu-24.04", "macos-26"}, f"{path.name}:{name}"


def test_no_push_publishes_an_installer():
    for name in ("desktop-macos.yml", "desktop-linux.yml"):
        jobs = yaml.safe_load((ROOT / ".github/workflows" / name).read_text())["jobs"]
        publishers = [job for job in jobs.values() if job["permissions"] == {"contents": "write"}]
        assert len(publishers) == 1
        assert publishers[0]["if"] == "false"


def test_required_desktop_checks_fail_safe_to_build_when_diff_resolution_fails():
    for name in ("desktop-macos.yml", "desktop-linux.yml"):
        workflow = yaml.safe_load((ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8"))
        app_job = next(job for job_name, job in workflow["jobs"].items() if job_name.endswith("-app"))
        filter_step = next(step for step in app_job["steps"] if step.get("id") == "filter")
        script = filter_step["run"]

        assert 'changed="$( { git diff --name-only "$base"...HEAD' in script
        assert "} || true )" in script
        assert 'if [ -n "$changed" ]' in script


def test_linux_desktop_provisioner_fails_closed_on_os_or_architecture_drift():
    blob = (ROOT / "tools/provision-desktop-runner.sh").read_text(encoding="utf-8")

    assert '[ "$os_id" = "ubuntu-24.04" ] || {' in blob
    assert '[ "$(uname -m)" = "x86_64" ] || {' in blob
    assert "aarch64" not in blob
    assert "exit 1" in blob
    assert "docker.io docker-compose-v2" in blob
    assert 'sudo usermod -aG docker "$runner_user"' in blob
    assert "sudo systemctl enable --now docker" in blob


def test_workflows_are_least_privilege_and_do_not_persist_credentials():
    for path in (ROOT / ".github" / "workflows").glob("*.yml"):
        workflow = yaml.safe_load(path.read_text())
        if path.name.startswith("desktop-"):
            assert workflow["permissions"] == {}
            app_jobs = [job for name, job in workflow["jobs"].items() if name.endswith("-app")]
            main_jobs = [job for name, job in workflow["jobs"].items() if name.endswith("-main")]
            assert len(app_jobs) == len(main_jobs) == 1
            assert app_jobs[0]["permissions"] == {"contents": "read"}
            assert main_jobs[0]["permissions"] == {"contents": "write"}
            if path.name == "desktop-linux.yml":
                assert app_jobs[0]["if"] == "false"
            else:
                assert app_jobs[0]["if"] == "github.event_name != 'push'"
        else:
            assert workflow["permissions"] == {"contents": "read"}
        for job in workflow["jobs"].values():
            checkout_steps = [step for step in job["steps"] if "actions/checkout" in str(step.get("uses", ""))]
            assert checkout_steps, path
            for checkout in checkout_steps:
                assert checkout.get("with", {}).get("persist-credentials") is False


def test_ci_workflow_runs_required_security_and_full_application_gates():
    workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    steps = workflow["jobs"]["ci"]["steps"]
    blob = "\n".join(str(step) for step in steps)
    makefile = (ROOT / "Makefile").read_text()
    security_gate = (ROOT / "tools/security-gate.sh").read_text()

    assert "make pr-ready" in blob
    assert "bash tools/security-gate.sh pr" in makefile
    assert "$(MAKE) ci-container-clean" in makefile
    assert 'browser-layout-check.sh" --with-ci' in (ROOT / "tools/container-ci-clean.sh").read_text()
    assert "tools/privacy_audit.py --repo . --no-history --fail-on findings" in security_gate
    assert "gitleaks" in security_gate and "sha256_check" in security_gate
    assert "osv-scanner" in security_gate and "tools/check_vulns.py" in security_gate
    assert "semgrep/semgrep@sha256:" in security_gate and "tools/check_semgrep.py" in security_gate
    assert "zizmor-x86_64-unknown-linux-gnu.tar.gz" in security_gate
    assert 'tools/security-gate.sh privacy-commits "$range"' in blob


def test_seed_demo_data_writes_synthetic_configs(tmp_path):
    result = subprocess.run(
        [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path)],
        cwd=ROOT,
        check=True,
        text=True,
        capture_output=True,
    )

    assert "Seeded demo data" in result.stdout
    configs_dir = tmp_path / "configs"
    assert {path.name for path in configs_dir.iterdir()} >= DEMO_CONFIG_FILES

    networth = json.loads((configs_dir / "networth.json").read_text())
    budget = json.loads((configs_dir / "budget-catalog-preview.json").read_text())
    assert not (configs_dir / "budget.json").exists()
    assert json.loads((configs_dir / "budget-catalog-preview.identity.json").read_text()) == budget["_budgetDataset"]
    visible_tabs = json.loads((configs_dir / "visibleTabs.json").read_text())
    data_source = json.loads((configs_dir / "dataSource.json").read_text())
    backtest = json.loads((configs_dir / "backtest.json").read_text())
    explore = json.loads((configs_dir / "explore.json").read_text())
    manifest = (tmp_path / "DEMO_DATA.md").read_text()

    assert networth["_meta"]["deviceId"] == "demo-seed"
    assert networth["snapshots"][0]["accounts"][0]["name"] == "Demo Cash"
    cash_account, brokerage_account = networth["snapshots"][0]["accounts"]
    assert cash_account["mode"] == "manual"
    assert cash_account["manualBalances"] == {"EUR": 35000}
    assert cash_account["EUR"] == 35000
    assert brokerage_account["mode"] == "structured"
    assert brokerage_account["cash"] == 55000
    assert (
        sum(
            holding["currentValue"]
            for asset_class in brokerage_account["assetClasses"]
            for holding in asset_class["holdings"]
        )
        == 335000
    )
    assert cash_account["EUR"] + brokerage_account["cash"] + 335000 == 425000
    assert budget["schemaVersion"] == 2
    assert budget["fxRatesByDate"] == {}
    assert budget["decimals"] == 0
    assert budget["tagHealthWarnings"] == []
    assert budget["yearTombstones"] == {}
    assert budget["years"]["2026"]["type"] == "static"
    assert budget["years"]["2026"]["financialOrder"] == [
        "budget-item-salary-demo",
        "budget-item-rent-demo",
        "budget-item-groceries-demo",
        "budget-item-investing-demo",
        "budget-item-travel-demo",
    ]
    assert budget["years"]["2026"]["catalogLineage"]["sourceGroups"] == budget["years"]["2026"]["groups"]
    assert [group["type"] for group in budget["years"]["2026"]["groups"]] == [
        "income",
        "expense",
    ]
    assert [group["id"] for group in budget["years"]["2026"]["groups"]] == [
        "budget-group-income-demo",
        "budget-group-expenses-demo",
    ]
    assert visible_tabs["retirement"] is True
    assert visible_tabs["portfolio"] is True
    assert data_source["value"] == "yfinance"
    assert backtest["weights"][-1] == {"ticker": "EFA", "weight": 0.0}
    assert backtest["cashflow"]["mode"] == "contribute"
    assert explore["categories"] == ["US Large Cap"]
    assert explore["stabilityBootstrap"] == 0
    assert "synthetic data" in manifest

    spy_path = tmp_path / "cache" / "yahoo" / "SPY.csv"
    spy_manifest = json.loads(Path(f"{spy_path}.manifest.json").read_text())
    assert spy_manifest["schema_version"] == 2
    assert spy_manifest["price_currency"] == "USD"
    assert spy_manifest["csv_sha256"] == hashlib.sha256(spy_path.read_bytes()).hexdigest()
    assert (tmp_path / "cache" / "inflation" / "inflation.csv").read_text().splitlines()[-1].startswith("2025-09-30,")
    assert (
        (tmp_path / "cache" / "inflation" / "eurusd_month_end_history.csv")
        .read_text()
        .splitlines()[-1]
        .startswith("2026-06-30,")
    )
    assert (
        (tmp_path / "cache" / "inflation" / "hicp_history.csv").read_text().splitlines()[-1].startswith("2026-06-30,")
    )
    assert json.loads((tmp_path / "cache" / "fx" / "latest.json").read_text()) == {
        "schema_version": 1,
        "source": "synthetic_demo",
        "as_of": "2026-06-04",
        "rates": {"BRL/EUR": 0.17, "USD/EUR": 0.92},
    }
    schd_rows = (tmp_path / "cache" / "yahoo" / "SCHD.csv").read_text().splitlines()
    assert schd_rows[0] == "Date,Close,Adj Close,Volume,Dividends"
    assert all(row.endswith(",0.0") for row in schd_rows[1:])
    assert len({row[:7] for row in schd_rows[1:]}) == 240
    assert all(datetime.fromisoformat(row[:10]).weekday() < 5 for row in schd_rows[1:])

    combined = "\n".join(path.read_text() for path in configs_dir.glob("*.json"))
    for private_fragment in ("/Users/", "CloudStorage", "GoogleDrive-", "Library/CloudStorage"):
        assert private_fragment not in combined


def test_seed_demo_data_configs_are_deterministic(tmp_path, monkeypatch):
    from tools import seed_demo_data

    class SeedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 3, 12, 34, 56, tzinfo=UTC)

    monkeypatch.setattr(seed_demo_data, "datetime", SeedClock)
    first = tmp_path / "first"
    second = tmp_path / "second"
    for target in (first, second):
        monkeypatch.setattr(sys, "argv", ["seed_demo_data.py", "--data-dir", str(target)])
        assert seed_demo_data.main() == 0

    first_configs = first / "configs"
    second_configs = second / "configs"
    for name in DEMO_CONFIG_FILES:
        assert (first_configs / name).read_bytes() == (second_configs / name).read_bytes()
    first_market = first / "cache"
    second_market = second / "cache"
    for path in first_market.rglob("*"):
        if path.is_file():
            assert path.read_bytes() == (second_market / path.relative_to(first_market)).read_bytes()


def test_synthetic_trading_activity_needs_no_supplemental_cache(tmp_path):
    from server.features.strategy.etf_trading_activity import trading_activity_snapshot
    from tools import seed_demo_data

    seed_demo_data.seed_strategy_market_data(tmp_path, force=False)
    result = trading_activity_snapshot(
        str(tmp_path), list(seed_demo_data.DEMO_STRATEGY_TICKERS), "yfinance", "2026-06-30"
    )
    assert all(row["status"] == "available" for row in result["observations"].values())
    assert not (tmp_path / "cache" / "etf-share-assets").exists()


@pytest.mark.asyncio
async def test_seed_demo_data_round_trips_through_config_api(tmp_path, monkeypatch):
    subprocess.run(
        [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path)],
        cwd=ROOT,
        check=True,
        text=True,
        capture_output=True,
    )
    monkeypatch.setattr(runtime, "get_data_dir", lambda: str(tmp_path))

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get("/api/config/user-configs")

    assert response.status_code == 200
    payload = response.json()
    assert payload["errors"] == {}
    configs = payload["configs"]
    assert {f"meridian:{name}" for name in DEMO_CONFIG_NAMES} <= set(configs)
    assert configs["meridian:visibleTabs"]["retirement"] is True
    assert configs["meridian:visibleTabs"]["portfolio"] is True
    assert configs["meridian:dataSource"]["value"] == "yfinance"
    assert "meridian:budget" not in configs
    assert payload["retiredKeys"] == ["meridian:budget"]
    budget = configs["meridian:budget-catalog-preview"]
    assert payload["budgetPreview"] == {
        "status": "ready",
        "key": "meridian:budget-catalog-preview",
        "datasetId": budget["_budgetDataset"]["id"],
    }
    assert budget["fxRatesByDate"] == {}
    assert budget["years"]["2026"]["valueItemIds"] == {
        "Groceries": "budget-item-groceries-demo",
        "Investing": "budget-item-investing-demo",
        "Rent": "budget-item-rent-demo",
        "Salary": "budget-item-salary-demo",
        "Travel": "budget-item-travel-demo",
    }
    assert budget["years"]["2026"]["groups"][0]["updatedAt"] == "2026-01-01T00:00:00.000Z"
    assert budget["years"]["2026"]["staticValueMeta"]["Salary"] == ["2026-01-01T00:00:00.000Z"] * 12
    for key, value in configs.items():
        assert key.startswith("meridian:")
        assert value
        assert value["_meta"]["deviceId"] == "demo-seed"


@pytest.mark.parametrize("failure", ["missing-receipt", "mismatched-receipt", "legacy-only"])
def test_seed_budget_never_replaces_missing_or_conflicting_identity(tmp_path, failure):
    command = [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path)]
    subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
    directory = tmp_path / "configs"
    canonical = directory / "budget-catalog-preview.json"
    receipt = directory / "budget-catalog-preview.identity.json"
    if failure == "missing-receipt":
        receipt.unlink()
    elif failure == "mismatched-receipt":
        receipt.write_text("{}", encoding="utf-8")
    else:
        canonical.rename(directory / "budget.json")
        receipt.unlink()
    before = {path.name: path.read_bytes() for path in directory.iterdir()}
    for flags in ([], ["--force"]):
        result = subprocess.run([*command, *flags], cwd=ROOT, capture_output=True, text=True)
        assert result.returncode == 2
        assert "Refusing Budget seed" in result.stderr
        assert {path.name: path.read_bytes() for path in directory.iterdir()} == before


def test_seed_budget_force_preserves_generator_identity_and_ordinary_reseed_preserves_edits(tmp_path):
    command = [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path)]
    subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
    directory = tmp_path / "configs"
    canonical = directory / "budget-catalog-preview.json"
    receipt = directory / "budget-catalog-preview.identity.json"
    original = canonical.read_bytes()
    identity = receipt.read_bytes()
    edited = json.loads(original)
    edited["decimals"] = 2
    canonical.write_text(json.dumps(edited), encoding="utf-8")
    edited_bytes = canonical.read_bytes()
    subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
    assert canonical.read_bytes() == edited_bytes
    subprocess.run([*command, "--force"], cwd=ROOT, check=True, capture_output=True, text=True)
    assert canonical.read_bytes() == original
    assert receipt.read_bytes() == identity


def test_reset_demo_data_removes_only_generated_demo_files(tmp_path):
    extra_config = tmp_path / "configs" / "custom.json"
    subprocess.run(
        [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path)],
        cwd=ROOT,
        check=True,
        text=True,
        capture_output=True,
    )
    extra_config.write_text('{"keep": true}\n')

    result = subprocess.run(
        [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path), "--reset"],
        cwd=ROOT,
        check=True,
        text=True,
        capture_output=True,
    )

    assert "Reset demo data" in result.stdout
    assert not (tmp_path / "DEMO_DATA.md").exists()
    assert extra_config.exists()
    for name in DEMO_CONFIG_FILES:
        assert not (tmp_path / "configs" / name).exists()
    assert not list((tmp_path / "cache" / "yahoo").glob("*.csv"))
    assert not list((tmp_path / "cache" / "yahoo").glob("*.manifest.json"))
    assert not list((tmp_path / "cache" / "inflation").glob("*.csv"))


def test_reset_demo_data_refuses_without_manifest_sentinel(tmp_path):
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir(parents=True)
    real_config = configs_dir / "budget.json"
    real_config.write_text('{"real": true}\n')

    result = subprocess.run(
        [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path), "--reset"],
        cwd=ROOT,
        text=True,
        capture_output=True,
    )

    assert result.returncode == 2
    assert "Refusing to reset" in result.stderr
    assert real_config.exists()


def test_reset_demo_data_refuses_with_wrong_manifest_sentinel(tmp_path):
    configs_dir = tmp_path / "configs"
    configs_dir.mkdir(parents=True)
    real_config = configs_dir / "budget.json"
    manifest = tmp_path / "DEMO_DATA.md"
    real_config.write_text('{"real": true}\n')
    manifest.write_text("# Owner data\n\nNot generated by Meridian's demo seed.\n")

    result = subprocess.run(
        [sys.executable, "tools/seed_demo_data.py", "--data-dir", str(tmp_path), "--reset"],
        cwd=ROOT,
        text=True,
        capture_output=True,
    )

    assert result.returncode == 2
    assert "Refusing to reset" in result.stderr
    assert real_config.exists()
    assert manifest.exists()


MUTATION_STATUS_PROBE = """
import sys
from fastapi.testclient import TestClient
from server.api import app
client = TestClient(app, base_url="http://127.0.0.1:8000")
for origin in sys.argv[1:]:
    print(client.post("/api/cluster/fund-assets", json={"tickers": []}, headers={"Origin": origin}).status_code)
"""
E2E_PROXY_ORIGIN_PROBE = """
const { default: config } = await import(`${process.cwd()}/vite.config.js`);
let rewrite;
config.server.proxy["/api"].configure({ on: (event, handler) => { if (event === "proxyReq") rewrite = handler; } });
rewrite({ setHeader: (name, value) => console.log(value) }, { headers: { origin: "http://127.0.0.1:41234" } });
"""


def _make_dev_mutation_statuses(tmp_path, vite_port: str, origins: list[str], explicit_origins: str | None = None):
    uvicorn = tmp_path / "bin/uvicorn"
    npx = tmp_path / "bin/npx"
    uvicorn.parent.mkdir()
    uvicorn.write_text('#!/bin/sh\nprintf "%s" "$CORS_ORIGINS" > "$CORS_RECORD"\n')
    npx.write_text("#!/bin/sh\nexit 0\n")
    uvicorn.chmod(0o755)
    npx.chmod(0o755)
    record = tmp_path / "cors-origins"
    env = {k: v for k, v in os.environ.items() if k != "CORS_ORIGINS"}
    env |= {"PATH": f"{uvicorn.parent}{os.pathsep}{env['PATH']}", "CORS_RECORD": str(record)}
    if explicit_origins:
        env["CORS_ORIGINS"] = explicit_origins
    subprocess.run(
        ["make", "--no-print-directory", "dev", f"UVICORN={uvicorn}", f"VITE_PORT={vite_port}"],
        cwd=ROOT,
        env=env,
        check=True,
        capture_output=True,
    )
    probe = subprocess.run(
        [sys.executable, "-c", MUTATION_STATUS_PROBE, *origins],
        cwd=ROOT,
        env=env | {"CORS_ORIGINS": record.read_text(), "HOME": str(tmp_path), "DATA_DIR": str(tmp_path / "data")},
        check=True,
        capture_output=True,
        text=True,
    )
    return probe.stdout.split()


@pytest.mark.parametrize(
    ("explicit_origins", "accepted_port", "rejected_port"),
    [(None, "5199", "5288"), ("http://localhost:5288, http://127.0.0.1:5288", "5288", "5199")],
)
def test_make_dev_api_accepts_mutations_from_both_loopback_names_of_the_ui_origin(
    tmp_path, explicit_origins, accepted_port, rejected_port
):
    origins = [
        f"http://127.0.0.1:{accepted_port}",
        f"http://localhost:{accepted_port}",
        f"http://127.0.0.1:{rejected_port}",
    ]

    statuses = _make_dev_mutation_statuses(tmp_path, "5199", origins, explicit_origins)

    assert statuses == ["422", "422", "403"]


def test_browser_gate_proxy_origin_is_accepted_by_the_make_dev_api(tmp_path):
    rewritten = subprocess.run(
        ["node", "--input-type=module", "-e", E2E_PROXY_ORIGIN_PROBE],
        cwd=ROOT,
        env=os.environ | {"VITE_E2E_COMPOSE": "1", "VITE_PORT": "41234"},
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()

    assert _make_dev_mutation_statuses(tmp_path, "41234", [rewritten]) == ["422"]
