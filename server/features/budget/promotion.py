from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import uuid
from pathlib import Path

ARTIFACTS = ("budget.json", "budget-catalog-preview.json", "budget-catalog-preview.identity.json")
BACKUP_DIRECTORY = "budget-retirement-backup"
JOURNAL = "budget-retirement.json"


class BudgetRetirementError(RuntimeError):
    pass


def _directory(path: Path) -> None:
    if path.resolve() != path or not stat.S_ISDIR(path.lstat().st_mode):
        raise BudgetRetirementError("Budget directory must be a real, non-aliased directory")


def _read(path: Path) -> bytes:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or path.resolve() != path:
        raise BudgetRetirementError("Budget artifact must be a distinct regular file")
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or path.resolve() != path:
            raise BudgetRetirementError("Budget artifact must be a distinct regular file")
        with os.fdopen(os.dup(descriptor), "rb") as stream:
            raw = stream.read()
        after = os.fstat(descriptor)
        current = path.lstat()

        def signature(info: os.stat_result) -> tuple:
            return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_nlink

        if signature(before) != signature(after) or signature(after) != signature(current):
            raise BudgetRetirementError("Budget artifact changed during inspection")
        return raw
    finally:
        os.close(descriptor)


def _digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _fsync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _backup(path: Path, raw: bytes) -> None:
    if path.exists() or path.is_symlink():
        if _read(path) != raw:
            raise BudgetRetirementError("Existing Budget backup differs from approved bytes")
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        _fsync_directory(path.parent)
        return
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        _fsync_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def retire_legacy_budget(configs_dir: Path, expected_fingerprints: dict[str, str]) -> dict:
    from server.features.budget import config as budget_config
    from server.features.budget import preview as budget_preview
    from server.platform import config_store

    if set(expected_fingerprints) != set(ARTIFACTS) or any(
        not isinstance(value, str) or re.fullmatch(r"[a-f0-9]{64}", value) is None
        for value in expected_fingerprints.values()
    ):
        raise BudgetRetirementError("Exactly three approved SHA-256 fingerprints are required")
    configs_dir = Path(configs_dir).absolute()
    _directory(configs_dir)
    source, canonical, receipt = (configs_dir / name for name in ARTIFACTS)
    journal = configs_dir / JOURNAL
    backup_dir = configs_dir / BACKUP_DIRECTORY
    try:
        for target in (source, canonical):
            lock = target.with_suffix(".lock")
            if config_store._user_config_exists(lock):
                info = lock.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or lock.resolve() != lock:
                    raise BudgetRetirementError("Budget lock must be a distinct regular file")
        with (
            config_store._config_write_lock(source, "budget-retirement"),
            config_store._config_write_lock(canonical, "budget-retirement"),
        ):
            previous = None
            if config_store._user_config_exists(journal):
                previous = json.loads(_read(journal))
                if (
                    not isinstance(previous, dict)
                    or set(previous) != {"schemaVersion", "fingerprints", "status"}
                    or type(previous["schemaVersion"]) is not int
                    or previous["schemaVersion"] != 1
                    or previous["fingerprints"] != expected_fingerprints
                    or previous["status"] not in {"prepared", "complete"}
                ):
                    raise BudgetRetirementError("Retirement journal does not match this approval")
            if config_store._user_config_exists(backup_dir):
                _directory(backup_dir)
            elif previous is not None:
                raise BudgetRetirementError("Retirement backups are missing")

            source_exists = config_store._user_config_exists(source)
            if not source_exists and previous is None:
                raise BudgetRetirementError("Missing Current without a retirement journal")
            raw = {
                name: _read(configs_dir / name if name != ARTIFACTS[0] or source_exists else backup_dir / name)
                for name in ARTIFACTS
            }
            if {name: _digest(value) for name, value in raw.items()} != expected_fingerprints:
                raise BudgetRetirementError("Budget fingerprints changed; approval must be repeated")
            budget_config._prepare_budget_user_config(budget_config._BUDGET_KEY, json.loads(raw[ARTIFACTS[0]]))
            value = budget_preview._read_budget_preview(canonical)
            if value["_budgetDataset"] != json.loads(raw[ARTIFACTS[2]]):
                raise BudgetRetirementError("Canonical identity receipt mismatch")
            if previous is not None:
                for name in ARTIFACTS:
                    if _read(backup_dir / name) != raw[name]:
                        raise BudgetRetirementError("Retirement backup differs from approved bytes")
                    _backup(backup_dir / name, raw[name])
                config_store._sync_existing_file_durably(journal)
                if previous["status"] == "complete":
                    if source_exists:
                        raise BudgetRetirementError("Current reappeared after completed retirement")
                    return previous
            else:
                backup_dir.mkdir(mode=0o700, exist_ok=True)
                _directory(backup_dir)
                _fsync_directory(configs_dir)
                for name in ARTIFACTS:
                    _backup(backup_dir / name, raw[name])
                previous = {"schemaVersion": 1, "fingerprints": dict(expected_fingerprints), "status": "prepared"}
                config_store._atomic_write_json(journal, previous)

            for name in ARTIFACTS[1:]:
                if _read(configs_dir / name) != raw[name]:
                    raise BudgetRetirementError("Canonical Budget changed during retirement")
            if source_exists:
                if _read(source) != raw[ARTIFACTS[0]]:
                    raise BudgetRetirementError("Current changed during retirement")
                source.unlink()
                _fsync_directory(configs_dir)
            completed = {**previous, "status": "complete"}
            config_store._atomic_write_json(journal, completed)
            return completed
    except (OSError, ValueError, config_store.ConfigStoreError, budget_preview.BudgetPreviewError) as exc:
        raise BudgetRetirementError("Budget retirement stopped; preserve its journal and backups") from exc
