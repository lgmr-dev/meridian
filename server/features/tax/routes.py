import logging
import re
from email.message import Message
from email.parser import BytesParser
from email.policy import HTTP

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from server.plugins import contract, registry
from server.plugins.client import Content, PluginProblem, loads_strict
from server.plugins.errors import PluginError
from server.plugins.market import RegistryUnavailable, registered_entry
from server.plugins.service import host

logger = logging.getLogger(__name__)

router = APIRouter()

DEFAULT_TERRITORY = "DE"
MAX_JSON_BYTES = 1024 * 1024
MAX_SOURCE_BYTES = 50 * 1024 * 1024
MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
_TERRITORY = re.compile(r"[A-Z]{2}")
_SOURCE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
_REFERENCE_PATH = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_./-]{0,511}")
_JSON_OPERATIONS = frozenset(contract.OPERATIONS["tax"]) - {"putSource", "getSourceContent"}


def _fail(status: int, code: str) -> HTTPException:
    return HTTPException(status_code=status, detail=code)


def _territory(territory: str) -> str:
    if _TERRITORY.fullmatch(territory) is None:
        raise _fail(404, "territory_invalid")
    return territory


def _analysis_territory(analysis: object) -> str | None:
    if not isinstance(analysis, dict):
        return None
    value = analysis.get("territory")
    if value is None or value == "":
        return DEFAULT_TERRITORY
    return value if isinstance(value, str) and _TERRITORY.fullmatch(value) else None


def _check_analyses(body: dict, territory: str) -> None:
    analyses = []
    if "analysis" in body:
        analyses.append(body["analysis"])
    if "analyses" in body:
        if not isinstance(body["analyses"], list):
            raise _fail(422, "invalid_request")
        analyses.extend(body["analyses"])
    for analysis in analyses:
        found = _analysis_territory(analysis)
        if found is None:
            raise _fail(422, "territory_invalid")
        if found != territory:
            raise _fail(422, "territory_mismatch")


def _plugin_entry(territory: str) -> registry.Entry:
    try:
        entry = registered_entry("tax", {"territory": territory})
    except RegistryUnavailable as exc:
        raise _fail(503, "registry_unavailable") from exc
    if entry is None:
        raise _fail(404, "plugin_not_registered")
    return entry


def _call(territory: str, operation: str, body: dict | Content) -> object:
    entry = _plugin_entry(territory)
    plugin_id = entry.id
    try:
        return host.call(plugin_id, operation, body, entry_sha256=entry.entry_sha256)
    except PluginProblem as exc:
        logger.warning("Tax %s of %s gave the problem %s (%s)", operation, plugin_id, exc.code, exc.http_status)
        status = exc.http_status if 400 <= exc.http_status < 500 and exc.http_status != 401 else 502
        raise _fail(status, exc.code) from exc
    except PluginError as exc:
        logger.warning("Tax %s of %s failed: %s", operation, plugin_id, exc.code)
        raise _fail(exc.status_code, exc.code) from exc


async def _body(request: Request, limit: int) -> bytes:
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > limit:
            raise _fail(413, "request_too_large")
    return bytes(data)


def _json_object(data: bytes) -> dict:
    try:
        body = loads_strict(data)
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise _fail(422, "invalid_json") from exc
    if not isinstance(body, dict):
        raise _fail(422, "invalid_json")
    return body


def _upload_parts(content_type: str, data: bytes) -> list[tuple[Message, int]]:
    envelope = BytesParser(policy=HTTP).parsebytes(f"Content-Type: {content_type}\r\n\r\n".encode("latin-1", "replace"))
    boundary = envelope.get_param("boundary")
    if envelope.get_content_type() != "multipart/form-data" or not isinstance(boundary, str) or not boundary:
        raise _fail(422, "invalid_multipart")
    marker = b"--" + boundary.encode("latin-1", "replace")
    separator = b"\r\n" + marker
    found = data.find(marker)
    if found != 0 and (found < 0 or data[found - 2 : found] != b"\r\n"):
        raise _fail(422, "invalid_multipart")
    position = found + len(marker)
    parts = []
    while not data.startswith(b"--", position):
        header_end = data.find(b"\r\n\r\n", position)
        if not data.startswith(b"\r\n", position) or header_end < 0:
            raise _fail(422, "invalid_multipart")
        headers = BytesParser(policy=HTTP).parsebytes(data[position + 2 : header_end + 4])
        part_end = data.find(separator, header_end + 4)
        if part_end < 0:
            raise _fail(422, "invalid_multipart")
        parts.append((headers, part_end - header_end - 4))
        position = part_end + len(separator)
    return parts


def _check_upload(content_type: str, data: bytes) -> None:
    parts = _upload_parts(content_type, data)
    if not parts:
        raise _fail(422, "invalid_multipart")
    for headers, size in parts:
        name = headers.get_filename()
        if headers.get_param("name", header="content-disposition") != "files" or not isinstance(name, str):
            raise _fail(422, "invalid_multipart")
        if _SOURCE_NAME.fullmatch(name) is None or ".." in name or len(name) > 255:
            raise _fail(400, "invalid_source_name")
        if size > MAX_SOURCE_BYTES:
            raise _fail(413, "file_too_large")


@router.post("/api/territories/{territory}/tax/putSource")
async def put_source(territory: str, request: Request):
    territory = _territory(territory)
    content_type = request.headers.get("content-type", "")
    data = await _body(request, MAX_UPLOAD_BYTES)
    await run_in_threadpool(_check_upload, content_type, data)
    return await run_in_threadpool(_call, territory, "putSource", Content(content_type, data))


@router.get("/api/territories/{territory}/tax/sources/{name}/content")
def source_content(territory: str, name: str):
    territory = _territory(territory)
    if _SOURCE_NAME.fullmatch(name) is None or ".." in name:
        raise _fail(400, "invalid_source_name")
    content = _call(territory, "getSourceContent", {"name": name})
    return Response(
        content=content.data,
        media_type="application/pdf",
        headers={"Content-Disposition": "inline", "Cache-Control": "no-store"},
    )


@router.post("/api/territories/{territory}/tax/{operation}")
async def tax_operation(territory: str, operation: str, request: Request):
    territory = _territory(territory)
    if operation not in _JSON_OPERATIONS:
        raise _fail(404, "unknown_operation")
    body = _json_object(await _body(request, MAX_JSON_BYTES))
    _check_analyses(body, territory)
    if operation == "referenceDoc":
        path = body.get("path")
        if not isinstance(path, str) or _REFERENCE_PATH.fullmatch(path) is None or ".." in path:
            raise _fail(422, "invalid_reference_path")
    return JSONResponse(await run_in_threadpool(_call, territory, operation, body))
