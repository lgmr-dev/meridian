import hashlib
import json
import os
import signal
import sys
import tarfile
import time
from dataclasses import dataclass
from pathlib import Path

from desktop.fixture_plugin import archive as fixture_archive
from server.plugins import registry


@dataclass
class Installed:
    home: Path
    registry_path: Path
    data_dir: Path
    entries: dict[str, dict]

    def version_dir(self, plugin_id: str) -> Path:
        return self.home / plugin_id / fixture_archive.VERSION

    def cache_dir(self, plugin_id: str) -> Path:
        return self.home / plugin_id / "cache"

    def pids(self, plugin_id: str) -> list[int]:
        path = self.cache_dir(plugin_id) / "pids"
        if not path.exists():
            return []
        return [int(line) for line in path.read_text(encoding="utf-8").split()]

    def set_fault(self, plugin_id: str, **fault) -> None:
        (self.cache_dir(plugin_id) / "fault.json").write_text(json.dumps(fault), encoding="utf-8")

    def write(self, entries: list[dict] | None = None, *, schema_version: int = 1) -> None:
        plugins = list(self.entries.values()) if entries is None else entries
        payload = {"schema_version": schema_version, "plugins": plugins}
        self.registry_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def update(self, plugin_id: str, *, confirm: bool = True, **changes) -> None:
        entry = {key: value for key, value in self.entries[plugin_id].items() if key != "confirmed"}
        entry.update(changes)
        entry["confirmed"] = None
        if confirm:
            entry["confirmed"] = {"at": "2026-01-01T00:00:00Z", "entry_sha256": registry.entry_sha256(entry)}
        self.entries[plugin_id] = entry
        self.write()


def build_fixture_archive(family: str, out: Path) -> tuple[Path, str]:
    return fixture_archive.build(family, out, python=sys.executable)


def install_fixture(root: Path, families=("tax", "market-data")) -> Installed:
    home = root / "plugin-home"
    data_dir = root / "data"
    home.mkdir(mode=0o700)
    data_dir.mkdir(mode=0o700)
    entries = {}
    for family in families:
        archive, _ = build_fixture_archive(family, root / "archives")
        with tarfile.open(archive, "r:gz") as bundle:
            plugin = json.load(bundle.extractfile("plugin.json"))
            target = home / plugin["id"] / plugin["version"]
            bundle.extractall(target, filter="data")
        cache = home / plugin["id"] / "cache"
        cache.mkdir(mode=0o700)
        inventory_sha256 = hashlib.sha256((target / "SHA256SUMS").read_bytes()).hexdigest()
        entry = {
            "id": plugin["id"],
            "family": plugin["family"],
            "binding": plugin["binding"],
            "contract_version": plugin["contract_version"],
            "contract_revision": plugin["contract_revision"],
            "version": plugin["version"],
            "command": [str(target / plugin["command"][0]), *plugin["command"][1:]],
            "url": None,
            "token_file": None,
            "inventory_sha256": inventory_sha256,
            "grants": plugin["grants"],
            "credentials": plugin["credentials"],
            "confirmed": None,
        }
        entry["confirmed"] = {"at": "2026-01-01T00:00:00Z", "entry_sha256": registry.entry_sha256(entry)}
        entries[plugin["id"]] = entry
    installed = Installed(home=home, registry_path=home / "registry.json", data_dir=data_dir, entries=entries)
    installed.write()
    return installed


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    try:
        finished, _ = os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        return _not_zombie(pid)
    return finished == 0


def _not_zombie(pid: int) -> bool:
    status = Path(f"/proc/{pid}/status")
    try:
        return "\nState:\tZ" not in status.read_text(encoding="utf-8")
    except FileNotFoundError:
        return not Path("/proc").is_dir()
    except ProcessLookupError:
        return False


def wait_dead(pid: int, seconds: float = 10.0) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if not alive(pid):
            return True
        time.sleep(0.05)
    return False


def kill_all(pids: list[int]) -> None:
    for pid in pids:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
