import stat
from pathlib import Path

from server.features.budget import config as budget_config
from server.features.budget.config import BudgetConfigValidationError
from server.platform import config_store, runtime
from server.platform.config_store import ConfigStoreError


class BudgetPreviewError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _budget_preview_path() -> Path:
    root = Path(runtime.get_data_dir()).expanduser().resolve()
    directory = root / "configs"
    if directory.is_symlink() or directory.resolve() != directory:
        raise BudgetPreviewError("budget_preview_target_invalid")
    return directory / "budget-catalog-preview.json"


def _read_budget_preview(path: Path) -> dict:
    try:
        info = path.lstat()
    except FileNotFoundError as exc:
        raise BudgetPreviewError("budget_preview_missing") from exc
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or path.resolve() != path:
        raise BudgetPreviewError("budget_preview_target_invalid")
    try:
        value = budget_config._prepare_budget_user_config(
            budget_config._BUDGET_PREVIEW_KEY, config_store._read_user_config_json(path), stored=True
        )
        receipt = path.with_name("budget-catalog-preview.identity.json")
        receipt_info = receipt.lstat()
        if not stat.S_ISREG(receipt_info.st_mode) or receipt_info.st_nlink != 1 or receipt.resolve() != receipt:
            raise ConfigStoreError("preview receipt is not a distinct regular file")
        identity = config_store._read_user_config_json(receipt)
        budget_config._validate_budget_dataset_key(budget_config._BUDGET_PREVIEW_KEY, {"_budgetDataset": identity})
        if identity != value["_budgetDataset"]:
            raise ConfigStoreError("preview receipt does not match its dataset")
        return value
    except (ConfigStoreError, ValueError, TypeError, OSError) as exc:
        raise BudgetPreviewError("budget_preview_corrupt") from exc


def _budget_preview_descriptor(preview: dict | None, *, status: str = "ready") -> dict:
    descriptor = {"status": status, "key": budget_config._BUDGET_PREVIEW_KEY}
    if status == "missing":
        try:
            path = _budget_preview_path()
            descriptor["canCreate"] = not _budget_creation_recorded(path)
            if descriptor["canCreate"]:
                legacy = path.with_name("budget.json")
                if config_store._user_config_exists(legacy):
                    _read_legacy_budget_source(legacy)
                    descriptor["source"] = "legacy"
                else:
                    descriptor["source"] = "empty"
        except (BudgetPreviewError, ConfigStoreError, BudgetConfigValidationError, OSError):
            descriptor["canCreate"] = False
    if preview is not None:
        descriptor["datasetId"] = preview["_budgetDataset"]["id"]
    return descriptor


def _budget_creation_recorded(path: Path) -> bool:
    from server.features.budget.promotion import BACKUP_DIRECTORY, JOURNAL

    return any(
        config_store._user_config_exists(path.with_name(name))
        for name in (path.name, "budget-catalog-preview.identity.json", JOURNAL, BACKUP_DIRECTORY)
    )


def _read_legacy_budget_source(path: Path) -> dict:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or path.resolve() != path:
        raise ConfigStoreError("legacy Budget is not a distinct regular file")
    return budget_config._prepare_budget_user_config(
        budget_config._BUDGET_KEY, config_store._read_user_config_json(path)
    )
