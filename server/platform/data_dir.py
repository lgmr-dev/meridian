import logging
import os
import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from server.platform import config_store, runtime
from server.plugins import paths as plugin_paths

logger = logging.getLogger(__name__)

router = APIRouter()


async def _require_restart_after_data_directory_change(request: Request, call_next):
    if runtime._state.pending_data_dir is not None and request.url.path not in {
        "/health",
        "/api/config/data-dir",
    }:
        return JSONResponse(
            status_code=409,
            content={"detail": "data_directory_restart_required"},
        )
    return await call_next(request)


@router.get("/api/config/data-dir")
def get_data_dir_endpoint():
    active = str(Path(runtime.get_data_dir()).resolve())
    env = os.environ.get("DATA_DIR", "").strip()
    configured = active
    if env:
        source = "env"
    else:
        source = "default"
        if runtime.MERIDIAN_RC.exists():
            rc = runtime._read_json_object(runtime.MERIDIAN_RC, "Meridian config")
            configured = rc.get("data_dir", "")
            if isinstance(configured, str) and configured.strip():
                source = "rc"
                configured = str(Path(configured.strip()).expanduser().resolve())
            else:
                configured = active
    exists = Path(active).is_dir()
    writable = os.access(active, os.W_OK) if exists else False
    return {
        "path": active,
        "configuredPath": configured,
        "source": source,
        "exists": exists,
        "writable": writable,
        "restartRequired": configured != active,
    }


_DESKTOP_PICKER_ENV_KEYS = frozenset(
    {
        "DBUS_SESSION_BUS_ADDRESS",
        "DISPLAY",
        "HOME",
        "LANG",
        "LC_ALL",
        "PATH",
        "TEMP",
        "TMP",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "XDG_RUNTIME_DIR",
    }
)


def _desktop_picker_env(**extra: str) -> dict[str, str]:
    env = {key: os.environ[key] for key in _DESKTOP_PICKER_ENV_KEYS if key in os.environ}
    env.update(extra)
    return env


@router.post("/api/config/pick-directory")
def pick_directory():
    import platform

    initial = str(Path(runtime.get_data_dir()).resolve())

    system = platform.system()
    if system == "Darwin":
        script = (
            "on run argv\n"
            "set defaultDir to POSIX file (item 1 of argv)\n"
            "try\n"
            '  set chosenFolder to POSIX path of (choose folder with prompt "Choose Meridian Data Directory" default location defaultDir)\n'
            "  return chosenFolder\n"
            "on error\n"
            '  return ""\n'
            "end try\n"
            "end run"
        )
        proc = subprocess.run(
            ["osascript", "-e", script, "--", initial],
            capture_output=True,
            text=True,
            timeout=120,
            env=_desktop_picker_env(),
        )
        chosen = proc.stdout.strip().rstrip("/")
    elif system == "Linux":
        for cmd in [
            ["zenity", "--file-selection", "--directory", f"--filename={initial}/"],
            ["kdialog", "--getexistingdirectory", initial],
        ]:
            try:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=120,
                    env=_desktop_picker_env(),
                )
                if proc.returncode == 0:
                    chosen = proc.stdout.strip()
                    break
            except FileNotFoundError:
                continue
        else:
            raise HTTPException(
                status_code=501,
                detail="No folder picker available. Install zenity or kdialog, or type the path manually.",
            )
    else:
        raise HTTPException(
            status_code=501,
            detail=f"Directory picker is unsupported on {system}; Meridian supports macOS and Linux.",
        )

    return {"path": chosen}


class DataDirRequest(BaseModel):
    path: str = Field(min_length=1, max_length=4096)


@router.post("/api/config/data-dir")
def set_data_dir_endpoint(req: DataDirRequest):
    raw = req.path.strip()
    if not raw:
        raise HTTPException(status_code=422, detail="Path cannot be empty")

    env = os.environ.get("DATA_DIR", "").strip()
    if env:
        raise HTTPException(
            status_code=409,
            detail="Data directory is set via DATA_DIR environment variable. Unset it to change.",
        )

    resolved = str(Path(raw).expanduser().resolve())
    if plugin_paths.is_inside_plugin_home(resolved):
        raise HTTPException(status_code=400, detail="data_dir_inside_plugin_home")

    try:
        base = Path(resolved)
        private_dirs = [base, base / "configs"]
        for sub in ["yahoo", "sharadar", "inflation", "screening", "fii", "indices"]:
            private_dirs.append(base / "cache" / sub)
        for directory in private_dirs:
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            directory.chmod(0o700)
    except OSError as exc:
        logger.warning("Data directory setup failed: %s", type(exc).__name__)
        raise HTTPException(status_code=400, detail="Cannot create data directory") from exc

    if not os.access(resolved, os.W_OK):
        raise HTTPException(status_code=400, detail="Directory is not writable")

    try:
        rc = runtime._read_json_object(runtime.MERIDIAN_RC, "Meridian config") if runtime.MERIDIAN_RC.exists() else {}
    except RuntimeError as exc:
        raise HTTPException(
            status_code=500,
            detail="Meridian config is invalid; refusing to overwrite it",
        ) from exc
    rc["data_dir"] = resolved
    config_store._atomic_write_json(runtime.MERIDIAN_RC, rc, mode=0o600)

    active = str(Path(runtime.get_data_dir()).resolve())
    runtime._state.pending_data_dir = None if resolved == active else resolved
    return {
        "path": resolved,
        "activePath": active,
        "configuredPath": resolved,
        "source": "rc",
        "restartRequired": resolved != active,
    }
