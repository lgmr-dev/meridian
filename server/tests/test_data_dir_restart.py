import json

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from server import api
from server.platform import data_dir as data_dir_routes
from server.platform import runtime, user_configs


def test_data_directory_change_is_restart_gated_and_keeps_writes_in_active_namespace(tmp_path, monkeypatch):
    active = tmp_path / "active"
    configured = tmp_path / "configured"
    active.mkdir()
    rc_path = tmp_path / "meridian.json"
    monkeypatch.setattr(runtime, "MERIDIAN_RC", rc_path)
    monkeypatch.setattr(runtime._state, "data_dir", str(active))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)
    monkeypatch.delenv("DATA_DIR", raising=False)

    response = data_dir_routes.set_data_dir_endpoint(data_dir_routes.DataDirRequest(path=str(configured)))

    assert response == {
        "path": str(configured.resolve()),
        "activePath": str(active.resolve()),
        "configuredPath": str(configured.resolve()),
        "source": "rc",
        "restartRequired": True,
    }
    assert runtime.get_data_dir() == str(active)
    assert json.loads(rc_path.read_text()) == {"data_dir": str(configured.resolve())}
    assert runtime._resolve_data_dir() == str(configured.resolve())

    user_configs.save_user_configs(
        user_configs.UserConfigsRequest(
            configs={"meridian:visibleTabs": ["networth"]},
            namespaceId=runtime._data_namespace_id(),
            deviceId="synthetic-device",
            versions={"meridian:visibleTabs": 1},
        )
    )

    assert (active / "configs" / "visibleTabs.json").is_file()
    assert not (configured / "configs" / "visibleTabs.json").exists()
    status = data_dir_routes.get_data_dir_endpoint()
    assert status["path"] == str(active.resolve())
    assert status["configuredPath"] == str(configured.resolve())
    assert status["restartRequired"] is True
    saved_bytes = (active / "configs" / "visibleTabs.json").read_bytes()
    with TestClient(api.app) as client:
        blocked = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:visibleTabs": []}, "namespaceId": runtime._data_namespace_id()},
        )
    assert blocked.status_code == 409
    assert blocked.json()["detail"] == "data_directory_restart_required"
    assert (active / "configs" / "visibleTabs.json").read_bytes() == saved_bytes


def test_data_directory_environment_override_remains_immutable(tmp_path, monkeypatch):
    active = tmp_path / "environment-owned"
    requested = tmp_path / "requested"
    active.mkdir()
    rc_path = tmp_path / "meridian.json"
    monkeypatch.setattr(runtime, "MERIDIAN_RC", rc_path)
    monkeypatch.setattr(runtime._state, "data_dir", str(active))
    monkeypatch.setenv("DATA_DIR", str(active))

    with pytest.raises(HTTPException) as error:
        data_dir_routes.set_data_dir_endpoint(data_dir_routes.DataDirRequest(path=str(requested)))

    assert error.value.status_code == 409
    assert not rc_path.exists()
    assert runtime.get_data_dir() == str(active)


def test_user_config_requests_are_bound_to_the_active_data_namespace(tmp_path, monkeypatch):
    active = tmp_path / "active"
    active.mkdir()
    monkeypatch.setattr(runtime._state, "data_dir", str(active))

    response = user_configs.get_user_configs()
    namespace_id = response["namespaceId"]

    assert namespace_id.startswith("dir:v1:")
    assert len(namespace_id) == len("dir:v1:") + 64

    with TestClient(api.app) as client:
        missing = client.post(
            "/api/config/user-configs",
            json={"configs": {"meridian:visibleTabs": ["networth"]}},
        )

    assert missing.status_code == 422
    assert not (active / "configs").exists()

    with pytest.raises(HTTPException) as error:
        user_configs.save_user_configs(
            user_configs.UserConfigsRequest(
                configs={"meridian:visibleTabs": ["networth"]},
                deviceId="synthetic-device",
                versions={"meridian:visibleTabs": 1},
                namespaceId=f"dir:v1:{'0' * 64}",
            )
        )

    assert error.value.status_code == 409
    assert not (active / "configs" / "visibleTabs.json").exists()

    saved = user_configs.save_user_configs(
        user_configs.UserConfigsRequest(
            configs={"meridian:visibleTabs": ["networth"]},
            deviceId="synthetic-device",
            versions={"meridian:visibleTabs": 1},
            namespaceId=namespace_id,
        )
    )

    assert saved["namespaceId"] == namespace_id
    assert (active / "configs" / "visibleTabs.json").is_file()
