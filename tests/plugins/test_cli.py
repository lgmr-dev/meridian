import hashlib
import io
import json
import os
import stat
import subprocess
import sys
import tarfile
from concurrent.futures import ThreadPoolExecutor

import pytest

from server.plugins import cli, paths, registry
from tests.plugins.support import build_fixture_archive

MARKET = "meridian-fixture-market"


class Terminal(io.StringIO):
    def isatty(self) -> bool:
        return True


@pytest.fixture
def home(tmp_path, monkeypatch):
    path = tmp_path / "plugin-home"
    monkeypatch.setenv(paths.REGISTRY_ENV, str(path / "registry.json"))
    return path


@pytest.fixture
def market_archive(tmp_path):
    return build_fixture_archive("market-data", tmp_path / "archives")


def _run(argv, answer="yes\n", stdin_class=Terminal):
    out = io.StringIO()
    code = cli.main(argv, stdin=stdin_class(answer), out=out)
    return code, out.getvalue()


def _install(archive, digest, answer="yes\n"):
    return _run(["install", str(archive), "--sha256", digest], answer)


def _document(home):
    return json.loads((home / "registry.json").read_text(encoding="utf-8"))


def test_install_writes_a_confirmed_entry_with_private_modes(home, market_archive):
    archive, digest = market_archive
    code, out = _install(archive, digest)
    assert code == 0, out
    assert "runs with the rights of your user account" in out
    (entry,) = _document(home)["plugins"]
    parsed = registry.parse_entry(entry)
    assert parsed.confirmed and parsed.id == MARKET
    assert stat.S_IMODE(os.stat(home / "registry.json").st_mode) == 0o600
    assert stat.S_IMODE(os.stat(home).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(home / MARKET / "cache").st_mode) == 0o700
    assert parsed.command[0].startswith(str(home / MARKET / "1.0.0"))
    assert [p.name for p in home.iterdir() if p.name.startswith(".staging")] == []


def test_install_needs_a_terminal(home, market_archive):
    archive, digest = market_archive
    code, _ = _run(["install", str(archive), "--sha256", digest], stdin_class=io.StringIO)
    assert code == 1
    assert not (home / "registry.json").exists()


def test_install_needs_the_digest(market_archive):
    archive, _ = market_archive
    with pytest.raises(SystemExit) as raised:
        _run(["install", str(archive)])
    assert raised.value.code == 2


def test_install_refuses_a_wrong_digest_before_extraction(home, market_archive):
    archive, _ = market_archive
    code, _ = _install(archive, "0" * 64)
    assert code == 1
    assert not home.exists() or list(home.iterdir()) == []


def test_an_answer_other_than_yes_changes_nothing(home, market_archive):
    archive, digest = market_archive
    code, _ = _install(archive, digest, answer="y\n")
    assert code == 1
    assert not (home / "registry.json").exists()
    assert not (home / MARKET).exists()
    assert [p.name for p in home.iterdir() if p.name.startswith(".staging")] == []


def test_the_same_version_is_not_installed_twice(home, market_archive):
    archive, digest = market_archive
    assert _install(archive, digest)[0] == 0
    assert _install(archive, digest)[0] == 1


def _hostile_archive(tmp_path, member: tarfile.TarInfo, data: bytes = b"") -> tuple:
    path = tmp_path / "hostile.tar.gz"
    with tarfile.open(path, "w:gz") as bundle:
        bundle.addfile(member, io.BytesIO(data) if member.isfile() else None)
    return path, hashlib.sha256(path.read_bytes()).hexdigest()


def _member(name, kind=tarfile.REGTYPE, linkname=""):
    member = tarfile.TarInfo(name)
    member.type = kind
    member.linkname = linkname
    return member


@pytest.mark.parametrize(
    "member",
    [
        _member("/etc/plugin.json"),
        _member("bin/../../plugin.json"),
        _member("dev", tarfile.CHRTYPE),
        _member("fifo", tarfile.FIFOTYPE),
        _member("hard", tarfile.LNKTYPE, "plugin.json"),
        _member("bin/escape", tarfile.SYMTYPE, "../../outside"),
        _member("bin/absolute", tarfile.SYMTYPE, "/etc/passwd"),
    ],
)
def test_unsafe_archive_members_are_refused(home, tmp_path, member, capsys):
    archive, digest = _hostile_archive(tmp_path, member)
    code, _ = _install(archive, digest)
    assert code == 1
    assert f"archive {'link' if member.issym() else 'member'} {member.name!r}" in capsys.readouterr().err
    assert not (home / "registry.json").exists()


def test_an_archive_for_another_target_is_refused(home, market_archive, monkeypatch, capsys):
    archive, digest = market_archive
    monkeypatch.setattr(cli, "host_target", lambda: "x86_64-unknown-other")
    assert _install(archive, digest)[0] == 1
    assert "differs from this platform" in capsys.readouterr().err


def test_an_invalid_registry_is_not_overwritten(home, market_archive):
    archive, digest = market_archive
    home.mkdir(mode=0o700)
    (home / "registry.json").write_text("{broken", encoding="utf-8")
    assert _install(archive, digest)[0] == 1
    assert (home / "registry.json").read_text(encoding="utf-8") == "{broken"
    assert not (home / MARKET).exists()


def test_confirm_restores_the_confirmation_after_an_edit(home, market_archive):
    archive, digest = market_archive
    _install(archive, digest)
    document = _document(home)
    document["plugins"][0]["grants"] = []
    (home / "registry.json").write_text(json.dumps(document), encoding="utf-8")
    assert not registry.read_registry().entries[MARKET].confirmed
    code, out = _run(["confirm", MARKET])
    assert code == 0, out
    assert registry.read_registry().entries[MARKET].confirmed


def test_use_returns_to_an_installed_version(home, tmp_path, market_archive, monkeypatch):
    archive, digest = market_archive
    _install(archive, digest)
    monkeypatch.setattr("desktop.fixture_plugin.archive.VERSION", "1.1.0")
    newer, newer_digest = build_fixture_archive("market-data", tmp_path / "newer")
    assert _install(newer, newer_digest)[0] == 0
    assert registry.read_registry().entries[MARKET].version == "1.1.0"
    code, out = _run(["use", MARKET, "1.0.0"])
    assert code == 0, out
    entry = registry.read_registry().entries[MARKET]
    assert (entry.version, entry.confirmed) == ("1.0.0", True)
    assert (home / MARKET / "1.1.0").is_dir()


def test_concurrent_installs_keep_both_entries(home, tmp_path):
    archives = [build_fixture_archive(family, tmp_path / family) for family in ("tax", "market-data")]
    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = list(pool.map(lambda item: _install(*item)[0], archives))
    assert codes == [0, 0]
    assert {entry["id"] for entry in _document(home)["plugins"]} == {MARKET, "meridian-fixture-tax"}


def test_another_id_with_the_same_binding_is_refused(home, market_archive, capsys):
    archive, digest = market_archive
    _install(archive, digest)
    document = _document(home)
    document["plugins"][0]["id"] = "meridian-other-market"
    (home / "registry.json").write_text(json.dumps(document), encoding="utf-8")
    os.rename(home / MARKET / "1.0.0", home / MARKET / "moved")
    assert _install(archive, digest)[0] == 1
    assert "already has this binding" in capsys.readouterr().err
    assert sorted(path.name for path in (home / MARKET).iterdir()) == ["cache", "moved"]


def test_a_declined_install_can_be_repeated(home, market_archive):
    archive, digest = market_archive
    assert _install(archive, digest, answer="no\n")[0] == 1
    assert _install(archive, digest)[0] == 0
    assert registry.read_registry().entries[MARKET].confirmed


def test_the_module_command_installs_on_a_pseudo_terminal(tmp_path, market_archive):
    archive, digest = market_archive
    home = tmp_path / "home"
    home.mkdir()
    result = subprocess.run(
        [
            sys.executable,
            "desktop/fixture_plugin/pty_run.py",
            sys.executable,
            "-m",
            "server.plugins",
            "install",
            str(archive),
            "--sha256",
            digest,
        ],
        capture_output=True,
        timeout=120,
        env={"PATH": os.environ["PATH"], "HOME": str(home), "PYTHONPATH": os.getcwd()},
    )
    assert result.returncode == 0, result.stdout + result.stderr
    entries = json.loads((home / ".meridian" / "plugins" / "registry.json").read_text(encoding="utf-8"))["plugins"]
    assert [entry["id"] for entry in entries] == [MARKET]
    assert registry.parse_entry(entries[0]).confirmed


@pytest.mark.parametrize(
    ("machine", "system", "target"),
    [
        ("arm64", "Darwin", "aarch64-apple-darwin"),
        ("x86_64", "Linux", "x86_64-unknown-linux-gnu"),
        ("aarch64", "Linux", "aarch64-unknown-linux-gnu"),
        ("AMD64", "Linux", "x86_64-unknown-linux-gnu"),
    ],
)
def test_the_host_target_uses_the_release_target_names(monkeypatch, machine, system, target):
    monkeypatch.setattr(cli.platform, "machine", lambda: machine)
    monkeypatch.setattr(cli.platform, "system", lambda: system)
    assert cli.host_target() == target


def test_an_unsupported_platform_has_no_target(monkeypatch):
    monkeypatch.setattr(cli.platform, "system", lambda: "Windows")
    with pytest.raises(cli.CliError):
        cli.host_target()


def test_confirm_a_url_entry_without_an_inventory(home, tmp_path):
    token_file = tmp_path / "token"
    token_file.write_text("c" * 64, encoding="utf-8")
    entry = {
        "id": "meridian-developer-market",
        "family": "market-data",
        "binding": {"provider_id": "developer"},
        "contract_version": "1.0.0",
        "contract_revision": "r1",
        "version": "0.1.0",
        "command": None,
        "url": "http://127.0.0.1:9123",
        "token_file": str(token_file),
        "inventory_sha256": None,
        "grants": ["plugin_cache"],
        "credentials": {"api_key": {"secret": "developer_api_key", "env": "DEVELOPER_API_KEY"}},
        "confirmed": None,
    }
    home.mkdir(mode=0o700)
    (home / "registry.json").write_text(json.dumps({"schema_version": 1, "plugins": [entry]}), encoding="utf-8")
    code, out = _run(["confirm", "meridian-developer-market"])
    assert code == 0, out
    assert "c" * 64 not in out
    assert "http://127.0.0.1:9123" in out and str(token_file) in out
    assert "api_key: developer_api_key (environment DEVELOPER_API_KEY)" in out
    assert registry.read_registry().entries["meridian-developer-market"].confirmed


def test_a_plugin_json_with_a_huge_integer_is_refused(home, tmp_path, capsys):
    content = ('{"id": ' + "1" * 5000 + "}").encode()
    member = _member("plugin.json")
    member.size = len(content)
    archive, digest = _hostile_archive(tmp_path, member, content)
    assert _install(archive, digest)[0] == 1
    assert "plugin.json is missing or is not UTF-8 JSON" in capsys.readouterr().err
    assert not (home / "registry.json").exists()
