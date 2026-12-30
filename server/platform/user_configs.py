import logging
import os
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field

from server.features.budget import config as budget_config
from server.features.budget import preview as budget_preview
from server.features.budget.catalog import BudgetCatalogMetadataConflict
from server.features.budget.config import (
    BudgetCatalogMergeConflict,
    BudgetConfigMergeConflict,
    BudgetConfigValidationError,
)
from server.features.budget.deletion import BudgetRowDeletionConflict
from server.features.networth import config as networth_config
from server.features.tax import config as tax_config
from server.platform import config_store, runtime
from server.platform.config_store import ConfigLockTimeout, ConfigStoreError

logger = logging.getLogger(__name__)

router = APIRouter()


_PERSISTED_KEYS = {
    "meridian:retirement",
    "meridian:realestate",
    "meridian:backtest",
    "meridian:optimize",
    "meridian:explore",
    "meridian:stockselection",
    "meridian:networth",
    "meridian:budget",
    budget_config._BUDGET_PREVIEW_KEY,
    "meridian:visibleTabs",
    "meridian:dataSource",
    "meridian:denomination",
    "meridian:tax",
}
_USER_CONFIGS_MAX_BODY_BYTES = 64 * 1024 * 1024


class _BoundedUserConfigsRoute(APIRoute):
    def get_route_handler(self):
        route_handler = super().get_route_handler()

        async def bounded_route_handler(request: Request):
            raw_length = request.headers.get("content-length")
            if raw_length:
                try:
                    content_length = int(raw_length)
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail="Invalid Content-Length header.") from exc
                if content_length < 0:
                    raise HTTPException(status_code=400, detail="Invalid Content-Length header.")
                if content_length > _USER_CONFIGS_MAX_BODY_BYTES:
                    raise HTTPException(status_code=413, detail="Configuration request is too large.")

            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > _USER_CONFIGS_MAX_BODY_BYTES:
                    raise HTTPException(status_code=413, detail="Configuration request is too large.")
            request._body = bytes(body)
            return await route_handler(request)

        return bounded_route_handler


_user_configs_router = APIRouter(route_class=_BoundedUserConfigsRoute)


def _validate_persisted_config(key: str, value: object) -> None:
    if key == "meridian:networth":
        networth_config._validate_networth_config(config_store._strip_config_meta(value))


_STRATEGY_CONFIG_KEYS = {"meridian:backtest", "meridian:optimize"}


def _keep_eur_risk_free_rate_from_older_client(current: object, incoming: object) -> object:
    if (
        isinstance(current, dict)
        and isinstance(incoming, dict)
        and "riskFreeRateEur" in current
        and "riskFreeRateEur" not in incoming
    ):
        return {**incoming, "riskFreeRateEur": current["riskFreeRateEur"]}
    return incoming


def _merge_user_config_blob(key: str, current, incoming):
    if key in budget_config._BUDGET_KEYS:
        try:
            return budget_config._merge_budget_configs(current, incoming)
        except BudgetRowDeletionConflict as exc:
            raise BudgetCatalogMergeConflict("conflicting Budget row deletion identity") from exc
    if key == "meridian:tax":
        return tax_config._merge_tax_configs(current, incoming)
    if key == "meridian:networth":
        return networth_config._merge_networth(current, incoming)
    if not config_store._should_take_incoming(
        config_store._config_blob_meta(current), config_store._config_blob_meta(incoming)
    ):
        return current
    if key in _STRATEGY_CONFIG_KEYS:
        return _keep_eur_risk_free_rate_from_older_client(current, incoming)
    return incoming


class SavedConfigInvalidError(ValueError):
    pass


class SavedConfigUnreadableError(ValueError):
    pass


@router.get("/api/config/user-configs")
def get_user_configs():
    configs_dir = Path(runtime.get_data_dir()) / "configs"
    result = {}
    issues = {}
    errors = {}
    try:
        if configs_dir.is_dir():
            for f in configs_dir.iterdir():
                if f.suffix == ".json":
                    key = f"meridian:{f.stem}"
                    if key == budget_config._BUDGET_KEY:
                        continue
                    if key in _PERSISTED_KEYS:
                        if not f.is_file():
                            issues[key] = config_store._config_error_detail(key)
                            errors[key] = {"code": "saved_config_unreadable"}
                            continue
                        try:
                            value = (
                                budget_preview._read_budget_preview(budget_preview._budget_preview_path())
                                if key == budget_config._BUDGET_PREVIEW_KEY
                                else config_store._read_user_config_json(f)
                            )
                            if key in budget_config._BUDGET_KEYS:
                                value = _prepare_user_config(key, value, stored=True)
                            _validate_persisted_config(key, value)
                            if key == "meridian:networth":
                                value = networth_config._migrate_networth_config(value)
                            _validate_persisted_config(key, value)
                            result[key] = value
                        except (ConfigStoreError, ValueError, TypeError, budget_preview.BudgetPreviewError) as exc:
                            issues[key] = config_store._config_error_detail(key)
                            errors[key] = {
                                "code": "saved_config_invalid"
                                if isinstance(exc, BudgetConfigValidationError)
                                else "saved_config_unreadable"
                            }
    except OSError as exc:
        logger.error("User config read rejected: %s", type(exc.__cause__ or exc).__name__)
        raise HTTPException(
            status_code=500,
            detail="Saved configurations could not be read safely; config files were left unchanged.",
        ) from exc
    preview = result.get(budget_config._BUDGET_PREVIEW_KEY)
    preview_status = (
        "corrupt" if budget_config._BUDGET_PREVIEW_KEY in errors else "missing" if preview is None else "ready"
    )
    return {
        "namespaceId": runtime._data_namespace_id(),
        "configs": result,
        "issues": issues,
        "errors": errors,
        "retiredKeys": [budget_config._BUDGET_KEY],
        "budgetPreview": budget_preview._budget_preview_descriptor(preview, status=preview_status),
    }


class UserConfigsRequest(BaseModel):
    configs: dict
    namespaceId: Annotated[str, Field(pattern=r"^dir:v1:[a-f0-9]{64}$")]
    deviceId: str | None = None
    versions: dict[str, int] | None = None
    repairKeys: list[str] = Field(default_factory=list)


def _prepare_user_config(key, value, *, stored=False):
    if key in budget_config._BUDGET_KEYS:
        return budget_config._prepare_budget_user_config(key, value, stored=stored)
    _validate_persisted_config(key, value)
    if key == "meridian:networth":
        value = networth_config._migrate_networth_config(value)
    _validate_persisted_config(key, value)
    if key == "meridian:networth" and not stored:
        networth_config._validate_networth_write_config(value)
    return value


@contextmanager
def _budget_preview_http_errors():
    try:
        yield
    except budget_preview.BudgetPreviewError as exc:
        raise HTTPException(status_code=409, detail={"code": exc.code}) from exc


def _commit_user_config(filepath, key, value, incoming_meta, *, repair=False, dataset_id=None):
    value = _prepare_user_config(key, value)
    incoming = config_store._with_config_meta(value, incoming_meta)
    with config_store._config_write_lock(filepath, incoming_meta["deviceId"]):
        if key == budget_config._BUDGET_PREVIEW_KEY:
            with _budget_preview_http_errors():
                existing_preview = budget_preview._read_budget_preview(filepath)
            if (
                existing_preview["_budgetDataset"]["id"] != dataset_id
                or existing_preview["_budgetDataset"] != value["_budgetDataset"]
            ):
                raise HTTPException(status_code=409, detail={"code": "budget_preview_identity_changed"})
        existing = None
        budget_requires_normalization = False
        if config_store._user_config_exists(filepath):
            try:
                if not filepath.is_file():
                    raise ConfigStoreError("saved config path is not a readable file")
                existing = config_store._read_user_config_json(filepath)
                prepared = _prepare_user_config(key, existing, stored=True)
                budget_requires_normalization = (
                    key in budget_config._BUDGET_KEYS and not config_store._config_payloads_equal(existing, prepared)
                )
                existing = prepared
            except (ConfigStoreError, ValueError, TypeError) as exc:
                if not repair or not filepath.is_file():
                    if key in budget_config._BUDGET_KEYS:
                        error_type = (
                            SavedConfigInvalidError
                            if isinstance(exc, BudgetConfigValidationError)
                            else SavedConfigUnreadableError
                        )
                        raise error_type("saved Budget requires explicit repair") from exc
                    raise HTTPException(status_code=409, detail=config_store._config_error_detail(key)) from exc
                config_store._quarantine_corrupt_config(filepath)
                existing = None
        if existing is None:
            value = incoming
        elif repair:
            value = (
                incoming
                if config_store._should_take_incoming(config_store._config_blob_meta(existing), incoming_meta)
                else existing
            )
        else:
            value = _merge_user_config_blob(key, existing, incoming)
        value = _prepare_user_config(key, value)
        repair_order_advanced = repair and existing is not None and existing != value
        if (
            existing is None
            or budget_requires_normalization
            or repair_order_advanced
            or not config_store._config_payloads_equal(existing, value)
        ):
            config_store._atomic_write_json(filepath, value)
        else:
            config_store._sync_existing_file_durably(filepath)
            value = existing
        return value


@_user_configs_router.post("/api/config/user-configs")
def save_user_configs(req: UserConfigsRequest):
    namespace_id = runtime._data_namespace_id()
    if req.namespaceId != namespace_id:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "data_namespace_changed",
                "message": "The active data directory changed; reload before saving.",
            },
        )
    configs_dir = Path(runtime.get_data_dir()) / "configs"
    saved, committed, errors = [], {}, {}
    for key, value in req.configs.items():
        if key == budget_config._BUDGET_KEY:
            errors[key] = {"code": "budget_current_retired"}
            continue
        name = key.replace("meridian:", "", 1)
        if (
            key not in _PERSISTED_KEYS
            or not config_store._SAFE_KEY.match(name)
            or key == budget_config._BUDGET_PREVIEW_KEY
        ):
            errors[key] = {"code": "unsupported_config_key"}
            continue
        try:
            configs_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            configs_dir.chmod(0o700)
            incoming_meta = config_store._incoming_config_meta(key, value, req.deviceId, req.versions)
            value = _commit_user_config(
                configs_dir / f"{name}.json", key, value, incoming_meta, repair=key in req.repairKeys
            )
        except BudgetConfigValidationError:
            errors[key] = {"code": "budget_config_invalid"}
            continue
        except BudgetCatalogMergeConflict:
            errors[key] = {"code": "budget_catalog_conflict"}
            continue
        except BudgetConfigMergeConflict:
            errors[key] = {"code": "budget_base_currency_conflict"}
            continue
        except SavedConfigInvalidError:
            errors[key] = {"code": "saved_config_invalid"}
            continue
        except SavedConfigUnreadableError:
            errors[key] = {"code": "saved_config_unreadable"}
            continue
        except HTTPException as exc:
            if len(req.configs) == 1:
                raise
            errors[key] = exc.detail
            continue
        except (ValueError, TypeError) as exc:
            if len(req.configs) == 1:
                raise HTTPException(
                    status_code=422, detail=config_store._config_error_detail(key, "config_invalid")
                ) from exc
            errors[key] = config_store._config_error_detail(key, "config_invalid")
            continue
        except (OSError, ConfigStoreError) as exc:
            logger.error("User config update rejected for %s: %s", key, type(exc).__name__)
            code = "config_busy" if isinstance(exc, ConfigLockTimeout) else "config_write_failed"
            if len(req.configs) == 1 and key != "meridian:budget":
                raise HTTPException(status_code=503, detail=config_store._config_error_detail(key, code)) from exc
            errors[key] = config_store._config_error_detail(key, code)
            continue
        saved.append(key)
        committed[key] = value
    return {"namespaceId": namespace_id, "saved": saved, "configs": committed, "errors": errors}


class CreateBudgetPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    namespaceId: Annotated[str, Field(pattern=r"^dir:v1:[a-f0-9]{64}$")]
    initialConfig: dict | None = None


class SaveBudgetPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    namespaceId: Annotated[str, Field(pattern=r"^dir:v1:[a-f0-9]{64}$")]
    datasetId: Annotated[str, Field(pattern=r"^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$")]
    config: dict
    deviceId: Annotated[str, Field(max_length=128)] | None = None
    version: Annotated[int, Field(strict=True, ge=0, le=2**31 - 1)] = 0


def _require_budget_preview_namespace(namespace_id: str) -> None:
    if namespace_id != runtime._data_namespace_id():
        raise HTTPException(status_code=409, detail={"code": "data_namespace_changed"})


def _budget_preview_acknowledgement(value: dict) -> dict:
    return {
        "namespaceId": runtime._data_namespace_id(),
        "saved": [budget_config._BUDGET_PREVIEW_KEY],
        "configs": {budget_config._BUDGET_PREVIEW_KEY: value},
        "errors": {},
        "budgetPreview": budget_preview._budget_preview_descriptor(value),
    }


def _create_budget_copy_file(path: Path, value: dict) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        reserved = os.fstat(descriptor)
        current = path.lstat()
        if (reserved.st_dev, reserved.st_ino) != (current.st_dev, current.st_ino):
            raise ConfigStoreError("preview reservation changed")
        config_store._atomic_write_json(path, value)
    finally:
        os.close(descriptor)


@_user_configs_router.post("/api/config/budget-preview/create")
def create_budget_preview(req: CreateBudgetPreviewRequest) -> dict:
    _require_budget_preview_namespace(req.namespaceId)
    with _budget_preview_http_errors():
        path = budget_preview._budget_preview_path()
    receipt = path.with_name("budget-catalog-preview.identity.json")
    source = path.with_name("budget.json")
    try:
        if budget_preview._budget_creation_recorded(path):
            raise HTTPException(status_code=409, detail={"code": "budget_preview_exists"})
        if config_store._user_config_exists(source):
            budget_preview._read_legacy_budget_source(source)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (
            config_store._config_write_lock(source, "preview-read"),
            config_store._config_write_lock(path, "preview-create"),
        ):
            if budget_preview._budget_creation_recorded(path):
                raise HTTPException(status_code=409, detail={"code": "budget_preview_exists"})
            if config_store._user_config_exists(source):
                if req.initialConfig is not None:
                    raise HTTPException(status_code=409, detail={"code": "budget_legacy_source_present"})
                value = budget_preview._read_legacy_budget_source(source)
            else:
                value = _prepare_user_config(
                    budget_config._BUDGET_KEY,
                    req.initialConfig
                    if req.initialConfig is not None
                    else {"years": {}, "baseCurrency": "EUR", "fxRates": {}, "decimals": 0},
                )
            fingerprint = budget_config._budget_source_fingerprint(value)
            value = config_store._strip_config_meta(value)
            from server.features.budget.catalog import capture_budget_financial_baselines

            value = capture_budget_financial_baselines(value, mapping_id=f"canonical-promotion-v1:{fingerprint}")
            value["_budgetDataset"] = {
                "schemaVersion": 1,
                "kind": "catalog-preview",
                "id": str(uuid.uuid4()),
                "sourceFingerprint": fingerprint,
                "createdAt": config_store._config_now_iso(),
            }
            value = _prepare_user_config(budget_config._BUDGET_PREVIEW_KEY, value)
            _create_budget_copy_file(receipt, value["_budgetDataset"])
            _create_budget_copy_file(path, value)
            return _budget_preview_acknowledgement(value)
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail={"code": "budget_preview_exists"}) from exc
    except (BudgetConfigValidationError, BudgetCatalogMetadataConflict, ConfigStoreError, OSError) as exc:
        raise HTTPException(status_code=409, detail={"code": "budget_preview_create_failed"}) from exc


@_user_configs_router.post("/api/config/budget-preview")
def save_budget_preview(req: SaveBudgetPreviewRequest) -> dict:
    _require_budget_preview_namespace(req.namespaceId)
    with _budget_preview_http_errors():
        path = budget_preview._budget_preview_path()
    try:
        meta = config_store._incoming_config_meta(
            budget_config._BUDGET_PREVIEW_KEY,
            req.config,
            req.deviceId,
            {budget_config._BUDGET_PREVIEW_KEY: req.version},
        )
        value = _commit_user_config(path, budget_config._BUDGET_PREVIEW_KEY, req.config, meta, dataset_id=req.datasetId)
        return _budget_preview_acknowledgement(value)
    except BudgetConfigValidationError as exc:
        raise HTTPException(status_code=422, detail={"code": "budget_config_invalid"}) from exc
    except BudgetCatalogMergeConflict as exc:
        raise HTTPException(status_code=409, detail={"code": "budget_catalog_conflict"}) from exc
    except BudgetConfigMergeConflict as exc:
        raise HTTPException(status_code=409, detail={"code": "budget_base_currency_conflict"}) from exc
    except (ConfigStoreError, OSError) as exc:
        raise HTTPException(status_code=503, detail={"code": "config_write_failed"}) from exc


router.include_router(_user_configs_router)


class RepairUserConfigRequest(BaseModel):
    namespaceId: Annotated[str, Field(pattern=r"^dir:v1:[a-f0-9]{64}$")]
    key: str
    action: Literal["reset"]


@router.post("/api/config/user-configs/repair")
def repair_user_config(req: RepairUserConfigRequest):
    if req.namespaceId != runtime._data_namespace_id():
        raise HTTPException(status_code=409, detail={"code": "data_namespace_changed"})
    if req.key != "meridian:budget":
        raise HTTPException(status_code=400, detail="unsupported_config_key")
    raise HTTPException(status_code=410, detail={"code": "budget_current_retired"})
