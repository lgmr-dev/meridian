import dataclasses

import pytest
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.features.tax import routes as tax_routes
from server.platform import http as origin_policy
from server.platform import runtime
from server.plugins import routes as plugin_routes

TAX = "meridian-fixture-tax"
FORM = "/api/territories/DE/tax/analysisForm"
ORIGIN = {"Origin": origin_policy._cors_origins[0]}
PDF = b"%PDF-1.4 synthetic\n"


@pytest.fixture
def client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8000", headers=ORIGIN)


@pytest.fixture
def tax(installed, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(installed.data_dir))
    installed.update(TAX, binding={"territory": "DE"})
    yield installed
    plugin_routes.host.stop_all()


def _upload(name: str, data: bytes = PDF) -> tuple[str, bytes]:
    boundary = "synthetic-boundary"
    body = (
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{name}"\r\n'
            "Content-Type: application/pdf\r\n\r\n"
        ).encode()
        + data
        + f"\r\n--{boundary}--\r\n".encode()
    )
    return f"multipart/form-data; boundary={boundary}", body


async def test_without_a_tax_plugin_the_proxy_answers_not_installed(tmp_path, monkeypatch, client):
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(tmp_path / "home" / "registry.json"))
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    response = await client.post("/api/territories/DE/tax/listSources", json={"locale": "en"})

    assert (response.status_code, response.json()) == (404, {"detail": "plugin_not_registered"})


async def test_the_core_has_no_in_tree_tax_routes(client):
    paths = (await client.get("/openapi.json")).json()["paths"]

    assert not [path for path in paths if path.startswith("/api/tax")]
    assert "/api/territories/{territory}/tax/{operation}" in paths


@pytest.mark.parametrize("analysis", [{}, {"territory": ""}])
async def test_an_analysis_without_another_territory_reaches_the_de_plugin(tax, client, analysis):
    response = await client.post(FORM, json={"analysis": analysis, "locale": "en"})

    assert response.status_code == 200
    assert response.json()["fields"][0]["label"] == "Synthetic rate"


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({"analysis": {"territory": "AT"}, "locale": "en"}, "territory_mismatch"),
        ({"analysis": {"territory": "de"}, "locale": "en"}, "territory_invalid"),
        ({"analysis": {"territory": 49}, "locale": "en"}, "territory_invalid"),
        (
            {"analyses": [{"territory": "DE"}, {"territory": "AT"}], "analysis_ids": [], "locale": "en"},
            "territory_mismatch",
        ),
        ({"analyses": [{}, "not an analysis"], "analysis_ids": [], "locale": "en"}, "territory_invalid"),
        ({"analyses": {"a": {}}, "analysis_ids": [], "locale": "en"}, "invalid_request"),
    ],
)
async def test_a_body_with_another_territory_never_reaches_the_plugin(tax, client, body, code):
    response = await client.post(FORM, json=body)

    assert (response.status_code, response.json()) == (422, {"detail": code})
    assert tax.pids(TAX) == []


@pytest.mark.parametrize(
    "raw",
    [b'{"analysis": {}, "locale": "en", "x": NaN}', b'{"x": Infinity}', b'{"x": 1e999}', b"[]", b"\xff"],
)
async def test_a_body_that_is_not_a_finite_json_object_is_refused(tax, client, raw):
    response = await client.post(FORM, content=raw, headers={"Content-Type": "application/json"})

    assert (response.status_code, response.json()) == (422, {"detail": "invalid_json"})
    assert tax.pids(TAX) == []


async def test_a_json_body_over_one_mebibyte_is_refused(tax, client):
    response = await client.post(FORM, json={"analysis": {}, "locale": "en", "pad": "x" * (1024 * 1024)})

    assert (response.status_code, response.json()) == (413, {"detail": "request_too_large"})
    assert tax.pids(TAX) == []


@pytest.mark.parametrize(
    ("path", "status", "code"),
    [
        ("/api/territories/DE/tax/putSource", 422, "invalid_multipart"),
        ("/api/territories/DE/tax/getSourceContent", 404, "unknown_operation"),
        ("/api/territories/de/tax/analysisForm", 404, "territory_invalid"),
    ],
)
async def test_only_contract_operations_of_a_valid_territory_are_routed(tax, client, path, status, code):
    response = await client.post(path, json={"locale": "en"})

    assert (response.status_code, response.json()) == (status, {"detail": code})


async def test_an_operation_outside_the_manifest_is_refused_without_a_request(tax, client):
    response = await client.post("/api/territories/DE/tax/listSources", json={"locale": "en"})

    assert (response.status_code, response.json()) == (501, {"detail": "unsupported_operation"})


async def test_a_source_goes_in_as_multipart_and_comes_back_as_pdf(tax, client):
    content_type, body = _upload("U0000001.2025.PWC_DE.pdf")

    stored = await client.post(
        "/api/territories/DE/tax/putSource", content=body, headers={"Content-Type": content_type}
    )
    read = await client.get("/api/territories/DE/tax/sources/U0000001.2025.PWC_DE.pdf/content")

    assert stored.status_code == 200
    assert stored.json()["results"][0]["status"] == "stored"
    assert (read.status_code, read.headers["content-type"], read.content) == (200, "application/pdf", PDF)


@pytest.mark.parametrize(
    ("name", "size", "status", "code"),
    [
        ("../escape.pdf", 1, 400, "invalid_source_name"),
        ("a..b.pdf", 1, 400, "invalid_source_name"),
        ("large.pdf", 50 * 1024 * 1024 + 1, 413, "file_too_large"),
    ],
)
async def test_an_upload_part_with_a_bad_name_or_size_never_reaches_the_plugin(tax, client, name, size, status, code):
    content_type, body = _upload(name, b"x" * size)

    response = await client.post(
        "/api/territories/DE/tax/putSource", content=body, headers={"Content-Type": content_type}
    )

    assert (response.status_code, response.json()) == (status, {"detail": code})
    assert tax.pids(TAX) == []


@pytest.mark.parametrize("path", ["de/../estg/32d", "/etc/passwd", "", 7, "x" * 513])
async def test_a_reference_path_outside_the_contract_never_reaches_the_plugin(tax, client, path):
    response = await client.post("/api/territories/DE/tax/referenceDoc", json={"path": path, "locale": "en"})

    assert (response.status_code, response.json()) == (422, {"detail": "invalid_reference_path"})
    assert tax.pids(TAX) == []


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b'--synthetic-boundary\r\nContent-Disposition: form-data; name="files"; filename="a.pdf"\r\n\r\nx',
        b"--synthetic-boundary--\r\n",
        b'--synthetic-boundary\r\nContent-Disposition: form-data; name="other"; filename="a.pdf"\r\n\r\nx'
        b"\r\n--synthetic-boundary--\r\n",
    ],
)
async def test_a_malformed_upload_never_reaches_the_plugin(tax, client, body):
    response = await client.post(
        "/api/territories/DE/tax/putSource",
        content=body,
        headers={"Content-Type": "multipart/form-data; boundary=synthetic-boundary"},
    )

    assert (response.status_code, response.json()) == (422, {"detail": "invalid_multipart"})
    assert tax.pids(TAX) == []


async def test_a_source_name_with_two_dots_is_not_read(tax, client):
    response = await client.get("/api/territories/DE/tax/sources/a..b.pdf/content")

    assert (response.status_code, response.json()) == (400, {"detail": "invalid_source_name"})


@pytest.mark.parametrize(
    ("fault", "status", "code"),
    [
        ("source_unavailable", 502, "source_unavailable"),
        ("free_text_code", 502, "plugin_problem"),
        ("nan", 502, "invalid_json"),
    ],
)
async def test_a_plugin_failure_gives_only_a_stable_code(tax, client, fault, status, code):
    response = await client.post(FORM, json={"analysis": {}, "locale": "en", "fault": fault})

    assert (response.status_code, response.json()) == (status, {"detail": code})


async def test_a_plugin_refusal_gives_only_its_code_to_the_browser_and_to_the_server_log(tax, client, caplog):
    with caplog.at_level("WARNING", logger="server.features.tax.routes"):
        response = await client.post(FORM, json={"analysis": {}, "locale": "en", "fault": "refused"})

    assert (response.status_code, response.json()) == (400, {"detail": "synthetic_refusal"})
    assert "synthetic_refusal" in caplog.text
    for private in ("U0000001", "Synthetic Person"):
        assert private not in response.text
        assert private not in caplog.text


async def test_a_registry_change_between_the_lookup_and_the_call_stops_the_request(tax, client, monkeypatch):
    found = tax_routes.registered_entry("tax", {"territory": "DE"})
    replaced = dataclasses.replace(found, entry_sha256="0" * 64)
    monkeypatch.setattr(tax_routes, "registered_entry", lambda family, binding: replaced)

    response = await client.post(FORM, json={"analysis": {}, "locale": "en"})

    assert (response.status_code, response.json()) == (409, {"detail": "registry_changed"})


async def test_a_cross_site_tax_request_is_refused_before_the_plugin_starts(tax, client):
    response = await client.post(
        FORM,
        json={"analysis": {}, "locale": "en"},
        headers={"Origin": "https://example.invalid", "Sec-Fetch-Site": "cross-site"},
    )

    assert response.status_code == 403
    assert tax.pids(TAX) == []
