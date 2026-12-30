import contextlib
import logging

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from server.platform import runtime
from server.platform.config_store import ConfigStoreError
from server.plugins import paths, registry, secrets
from server.plugins.client import PluginProblem
from server.plugins.errors import PluginError
from server.plugins.service import host

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/api/plugins")
def list_plugins():
    plugins, readable = host.listing()
    return {"plugins": plugins, "registry": "readable" if readable else "unreadable"}


@router.get("/api/plugins/{plugin_id}/health")
def plugin_health(plugin_id: str):
    if not paths.valid_id(plugin_id) or plugin_id not in {item["id"] for item in host.status()}:
        raise HTTPException(status_code=404, detail="plugin_not_registered")
    state = host.ensure_started(plugin_id)
    if state == "not_registered":
        raise HTTPException(status_code=404, detail="plugin_not_registered")
    return {"id": plugin_id, "state": state}


CREDENTIAL_ERROR_CODES = frozenset({"key_rejected", "key_invalid_or_expired", "no_subscription_data"})
MAX_CREDENTIAL_CHARACTERS = 4096


async def _candidate(request: Request) -> str:
    try:
        body = await request.json()
    except (ValueError, RecursionError) as exc:
        raise HTTPException(status_code=422, detail="credential_invalid") from exc
    value = body.get("value") if isinstance(body, dict) and set(body) == {"value"} else None
    candidate = value.strip() if isinstance(value, str) else ""
    if not candidate or len(candidate) > MAX_CREDENTIAL_CHARACTERS or not candidate.isprintable():
        raise HTTPException(status_code=422, detail="credential_invalid")
    return candidate


def _entry(plugin_id: str) -> registry.Entry | None:
    if not paths.valid_id(plugin_id):
        raise HTTPException(status_code=404, detail="plugin_not_registered")
    snapshot = registry.read_registry()
    if not snapshot.valid:
        raise HTTPException(status_code=503, detail="registry_unavailable")
    return snapshot.entries.get(plugin_id)


def _writable_credential(plugin_id: str) -> tuple[registry.Entry, str, dict]:
    entry = _entry(plugin_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="plugin_not_registered")
    if entry.url is not None:
        raise HTTPException(status_code=409, detail="developer_entry")
    if len(entry.credentials) != 1:
        raise HTTPException(status_code=409, detail="credential_not_supported")
    ((name, spec),) = entry.credentials.items()
    return entry, name, spec


def _store_for_unchanged_entry(plugin_id: str, entry: registry.Entry, secret: str, value: str | None) -> None:
    with contextlib.ExitStack() as stack:
        try:
            stack.enter_context(registry.shared_lock())
        except OSError as exc:
            logger.warning("Registry lock of %s cannot be held: %s", plugin_id, type(exc).__name__)
            raise HTTPException(status_code=503, detail="registry_unavailable") from exc
        current = _entry(plugin_id)
        if current is None or current.entry_sha256 != entry.entry_sha256 or not current.confirmed:
            raise HTTPException(status_code=409, detail="registry_changed")
        try:
            secrets.write_secret(runtime.get_data_dir(), secret, value)
        except secrets.SecretsFileInvalid as exc:
            raise HTTPException(status_code=500, detail="secrets_invalid") from exc
        except (ConfigStoreError, OSError) as exc:
            logger.warning("Credential write of %s failed: %s", plugin_id, type(exc).__name__)
            raise HTTPException(status_code=503, detail="secrets_unavailable") from exc


@router.get("/api/plugins/{plugin_id}/credentials")
def credential_status(plugin_id: str):
    entry = _entry(plugin_id)
    if entry is None:
        return {"configured": None, "source": None}
    if entry.url is not None:
        return {"configured": True, "source": "developer"}
    if len(entry.credentials) != 1:
        raise HTTPException(status_code=409, detail="credential_not_supported")
    try:
        present = secrets.resolve(entry, runtime.get_data_dir())
    except secrets.SecretsFileInvalid as exc:
        raise HTTPException(status_code=500, detail="secrets_invalid") from exc
    ((name, _spec),) = entry.credentials.items()
    if name in present:
        return {"configured": True, "source": present[name][1]}
    return {"configured": False, "source": None}


@router.put("/api/plugins/{plugin_id}/credentials")
async def save_credential(plugin_id: str, request: Request):
    entry, name, spec = await run_in_threadpool(_writable_credential, plugin_id)
    candidate = await _candidate(request)
    try:
        answer = await run_in_threadpool(
            host.call,
            entry.id,
            "validateCredentials",
            {"secret_name": name, "candidate": candidate},
            entry_sha256=entry.entry_sha256,
        )
    except PluginProblem as exc:
        detail = "source_unavailable" if exc.code == "source_unavailable" else "plugin_problem"
        logger.warning("Credential check of %s failed: problem %s", entry.id, detail)
        raise HTTPException(status_code=502, detail=detail) from exc
    except PluginError as exc:
        logger.warning("Credential check of %s failed: %s", entry.id, exc.code)
        raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc
    if (
        not isinstance(answer, dict)
        or set(answer) != {"valid", "code"}
        or not isinstance(answer["valid"], bool)
        or not (answer["code"] is None or isinstance(answer["code"], str))
        or (answer["valid"] and answer["code"] is not None)
    ):
        raise HTTPException(status_code=502, detail="plugin_protocol_error")
    if not answer["valid"]:
        code = answer["code"]
        raise HTTPException(status_code=401, detail=code if code in CREDENTIAL_ERROR_CODES else "credential_rejected")
    await run_in_threadpool(_store_for_unchanged_entry, plugin_id, entry, spec["secret"], candidate)
    await run_in_threadpool(host.stop, entry.id)
    return {"status": "ok", "source": "file"}


@router.delete("/api/plugins/{plugin_id}/credentials")
def delete_credential(plugin_id: str):
    entry, _name, spec = _writable_credential(plugin_id)
    try:
        present = secrets.resolve(entry, runtime.get_data_dir())
    except secrets.SecretsFileInvalid as exc:
        raise HTTPException(status_code=500, detail="secrets_invalid") from exc
    if any(source == "env" for _value, source in present.values()):
        raise HTTPException(status_code=409, detail="credential_from_environment")
    _store_for_unchanged_entry(plugin_id, entry, spec["secret"], None)
    host.stop(entry.id)
    return {"status": "ok"}
