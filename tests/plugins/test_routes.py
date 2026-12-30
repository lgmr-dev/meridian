import os
import subprocess
import sys

import pytest
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.platform import runtime
from server.plugins import paths
from server.plugins import routes as plugin_routes

MARKET = "meridian-fixture-market"
LISTED_KEYS = {"id", "family", "binding", "version", "contract_version", "contract_revision", "state"}


@pytest.fixture
def client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture
def served(installed, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(installed.data_dir))
    yield installed
    plugin_routes.host.stop_all()


async def test_the_list_has_only_the_whitelisted_fields_and_starts_nothing(served, client):
    response = await client.get("/api/plugins")
    assert response.status_code == 200
    plugins = response.json()["plugins"]
    assert {item["id"] for item in plugins} == {MARKET, "meridian-fixture-tax"}
    assert all(set(item) == LISTED_KEYS for item in plugins)
    text = response.text
    for secret_or_path in (str(served.home), "inventory_sha256", "sha256", "command", "credentials"):
        assert secret_or_path not in text
    assert {item["state"] for item in plugins} == {"confirmed"}
    assert served.pids(MARKET) == []


async def test_without_a_registry_the_list_is_empty_and_nothing_is_created(tmp_path, monkeypatch, client):
    home = tmp_path / "plugins"
    monkeypatch.setenv(paths.REGISTRY_ENV, str(home / "registry.json"))
    response = await client.get("/api/plugins")
    assert response.json() == {"plugins": [], "registry": "readable"}
    assert not home.exists()


async def test_the_health_route_starts_the_plugin(served, client):
    response = await client.get(f"/api/plugins/{MARKET}/health")
    assert response.json() == {"id": MARKET, "state": "ready"}
    assert len(served.pids(MARKET)) == 1
    listed = {item["id"]: item["state"] for item in (await client.get("/api/plugins")).json()["plugins"]}
    assert listed[MARKET] == "ready"


async def test_the_health_route_reports_a_failure_state(served, client):
    served.update(MARKET, confirm=False)
    response = await client.get(f"/api/plugins/{MARKET}/health")
    assert response.json() == {"id": MARKET, "state": "unconfirmed"}
    assert (await client.get("/api/plugins/unknown-plugin/health")).status_code == 404


@pytest.mark.parametrize(
    "path",
    ["/api/plugins", f"/api/plugins/{MARKET}/health", "/api/territories/ZZ/tax/sources"],
)
async def test_a_cross_site_get_is_rejected(served, client, path):
    response = await client.get(path, headers={"Sec-Fetch-Site": "cross-site"})
    assert response.status_code == 403
    foreign = await client.get(path, headers={"Origin": "https://attacker.example"})
    assert foreign.status_code == 403
    assert served.pids(MARKET) == []


async def test_a_get_from_the_app_origin_passes(served, client):
    response = await client.get(
        f"/api/plugins/{MARKET}/health",
        headers={"Origin": "http://localhost:5173", "Sec-Fetch-Site": "same-site"},
    )
    assert response.status_code == 200
    unrouted = await client.get("/api/territories/ZZ/unrouted", headers={"Origin": "http://localhost:5173"})
    assert unrouted.status_code == 404


async def test_a_data_directory_inside_the_plugin_home_is_refused(served, client, monkeypatch):
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setattr(runtime, "MERIDIAN_RC", served.home.parent / "meridian.json")
    target = served.home / "data"
    response = await client.post("/api/config/data-dir", json={"path": str(target)})
    assert response.status_code == 400
    assert response.json() == {"detail": "data_dir_inside_plugin_home"}
    assert not target.exists()
    assert not (served.home.parent / "meridian.json").exists()


def test_the_server_refuses_to_start_with_a_data_directory_inside_the_plugin_home(tmp_path):
    home = tmp_path / "plugins"
    result = subprocess.run(
        [sys.executable, "-c", "import server.api"],
        capture_output=True,
        text=True,
        timeout=120,
        env={
            **os.environ,
            "PYTHONPATH": os.getcwd(),
            "HOME": str(tmp_path),
            paths.REGISTRY_ENV: str(home / "registry.json"),
            "DATA_DIR": str(home / "data"),
        },
    )
    assert result.returncode != 0
    assert "is inside the plug-in home" in result.stderr


async def test_the_health_route_checks_a_running_plugin_only_once(served, client):
    for _ in range(3):
        response = await client.get(f"/api/plugins/{MARKET}/health")
        assert response.json()["state"] == "ready"
    calls = (served.cache_dir(MARKET) / "health_calls").read_text(encoding="utf-8").split()
    assert calls == ["1"]
    assert len(served.pids(MARKET)) == 1
