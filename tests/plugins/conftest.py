import pytest

from tests.plugins.support import install_fixture, kill_all


@pytest.fixture
def installed(tmp_path, monkeypatch):
    fixture = install_fixture(tmp_path)
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(fixture.registry_path))
    yield fixture
    kill_all([pid for plugin_id in fixture.entries for pid in fixture.pids(plugin_id)])
