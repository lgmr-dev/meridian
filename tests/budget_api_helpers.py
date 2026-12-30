from __future__ import annotations

from fastapi.testclient import TestClient
from httpx import AsyncClient, Response

from server.platform import runtime

KEY = "meridian:budget-catalog-preview"


def create_budget(client: TestClient, config: dict | None = None) -> dict:
    body = {"namespaceId": runtime._data_namespace_id()}
    if config is not None:
        body["initialConfig"] = config
    response = client.post("/api/config/budget-preview/create", json=body)
    assert response.status_code == 200, response.text
    return response.json()["configs"][KEY]


def budget_save_body(config: dict, identity: dict, *, device_id: str = "synthetic", version: int = 1) -> dict:
    return {
        "namespaceId": runtime._data_namespace_id(),
        "datasetId": identity["id"],
        "config": {**config, "_budgetDataset": identity},
        "deviceId": device_id,
        "version": version,
    }


def save_budget(client: TestClient, config: dict, identity: dict, **kwargs: object):
    return client.post("/api/config/budget-preview", json=budget_save_body(config, identity, **kwargs))


async def async_create_budget(client: AsyncClient, config: dict | None = None) -> dict:
    body = {"namespaceId": runtime._data_namespace_id()}
    if config is not None:
        body["initialConfig"] = config
    response = await client.post("/api/config/budget-preview/create", json=body)
    assert response.status_code == 200, response.text
    return response.json()["configs"][KEY]


async def async_save_budget(client: AsyncClient, config: dict, identity: dict, **kwargs: object) -> Response:
    return await client.post("/api/config/budget-preview", json=budget_save_body(config, identity, **kwargs))
