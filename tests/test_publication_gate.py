import bz2
import gzip
import hashlib
import importlib.util
import io
import json
import lzma
import marshal
import os
import stat
import struct
import subprocess
import sys
import tarfile
import zipfile
import zlib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
GATE = ROOT / "tools/publication-gate/publication_gate.py"
ALLOWANCES = "tools/publication-gate/allowances.json"
ALPHA = "zz-alpha-private"
BETA = "ZzBetaPrivate"
MANIFEST = "alpha\talpha_private/**\nbeta\tbeta_private.txt\n"
MARKERS = f"1\talpha\ti\t{ALPHA}\n2\tbeta\tc\t{BETA}\n"


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-c", "user.email=meridian-test.invalid", "-c", "user.name=Gate Test", *args],
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def _allowances(groups: list[str], hits: list[tuple[str, int]]) -> str:
    return json.dumps(
        {
            "version": 1,
            "groups": [{"group": group, "owner": "PR-test"} for group in groups],
            "hits": [{"path": path, "marker": marker, "owner": "PR-test"} for path, marker in hits],
        }
    )


def _commit(repo: Path, files: dict[str, str | bytes | None]) -> str:
    for name, content in files.items():
        path = repo / name
        if content is None:
            path.unlink()
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "--allow-empty", "-q", "-m", "change")
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    return repo


def _inputs(tmp_path: Path, bootstrap: str | None = None) -> Path:
    path = tmp_path / "inputs.txt"
    text = f"[manifest]\n{MANIFEST}[markers]\n{MARKERS}"
    if bootstrap:
        text += f"[allowances-bootstrap-sha256]\n{bootstrap}\n"
    path.write_text(text, encoding="utf-8")
    return path


def _gate(repo: Path, inputs: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GATE), "tree", "--inputs", str(inputs), "--repo", str(repo), *args],
        capture_output=True,
        text=True,
    )


def _assert_private_text_hidden(result: subprocess.CompletedProcess[str]) -> None:
    output = result.stdout + result.stderr
    for private in (ALPHA, BETA, "alpha_private", "beta_private"):
        assert private.lower() not in output.lower()


def test_bootstrap_accepts_only_the_approved_initial_allowance_file(repo: Path, tmp_path: Path) -> None:
    base = _commit(repo, {"README.md": "public\n", "beta_private.txt": BETA})
    initial = _allowances(["beta"], [])
    _commit(repo, {"tools/publication-gate/publication_gate.py": "gate\n", ALLOWANCES: initial})
    inputs = _inputs(tmp_path, hashlib.sha256(initial.encode()).hexdigest())

    assert _gate(repo, inputs, "--base", base).returncode == 0

    _commit(repo, {"README.md": BETA, ALLOWANCES: _allowances(["beta"], [("README.md", 2)])})
    result = _gate(repo, inputs, "--base", base)
    assert result.returncode == 1
    assert "rule 6:" in result.stderr


def test_shrink_check_rejects_an_added_entry_and_accepts_removed_entries(repo: Path, tmp_path: Path) -> None:
    base = _commit(
        repo,
        {
            "tools/publication-gate/publication_gate.py": "gate\n",
            "beta_private.txt": BETA,
            "public.txt": BETA,
            ALLOWANCES: _allowances(["beta"], [("public.txt", 2)]),
        },
    )
    inputs = _inputs(tmp_path)

    _commit(repo, {"other.txt": BETA, ALLOWANCES: _allowances(["beta"], [("public.txt", 2), ("other.txt", 2)])})
    grown = _gate(repo, inputs, "--base", base)
    assert grown.returncode == 1
    assert "rule 7:" in grown.stderr

    _git(repo, "reset", "-q", "--hard", base)
    _commit(repo, {"public.txt": "public\n", ALLOWANCES: _allowances(["beta"], [])})
    assert _gate(repo, inputs, "--base", base).returncode == 0

    _commit(repo, {"beta_private.txt": None, ALLOWANCES: None})
    assert _gate(repo, inputs, "--base", base).returncode == 0


@pytest.mark.parametrize(
    ("path", "content", "rule"),
    [("notes.txt", ALPHA, "rule 2:"), ("alpha_private/data.txt", "data\n", "rule 1:")],
)
def test_a_private_file_that_a_later_commit_removes_still_fails(
    repo: Path, tmp_path: Path, path: str, content: str, rule: str
) -> None:
    base = _commit(repo, {"README.md": "public\n", "tools/publication-gate/publication_gate.py": "gate\n"})
    leak = _commit(repo, {path: content})
    _commit(repo, {path: None})
    inputs = _inputs(tmp_path)

    result = _gate(repo, inputs, "--base", base)
    assert result.returncode == 1
    assert rule in result.stderr
    assert leak[:12] in result.stderr
    _assert_private_text_hidden(result)
    assert _gate(repo, inputs, "--base", leak).returncode == 0


def test_a_marker_in_a_commit_message_fails(repo: Path, tmp_path: Path) -> None:
    base = _commit(repo, {"README.md": "public\n", "tools/publication-gate/publication_gate.py": "gate\n"})
    _git(repo, "commit", "--allow-empty", "-q", "-m", f"change\n\n{ALPHA}")

    result = _gate(repo, _inputs(tmp_path), "--base", base)
    assert result.returncode == 1
    assert "rule 2:" in result.stderr
    _assert_private_text_hidden(result)


def test_the_ci_script_scans_a_text_from_standard_input(tmp_path: Path) -> None:
    def scan(text: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", "tools/publication-gate/run-ci.sh", sys.executable, "--text"],
            cwd=ROOT,
            env={
                **os.environ,
                "RUNNER_TEMP": str(tmp_path),
                "PUBLICATION_GATE_INPUTS": _inputs(tmp_path).read_text(encoding="utf-8"),
            },
            input=text,
            capture_output=True,
            text=True,
        )

    result = scan(f"title\n{ALPHA}\n")
    assert result.returncode == 1
    assert "text: marker 1" in result.stderr
    _assert_private_text_hidden(result)
    assert scan("title\nbody\n").returncode == 0


def test_the_ci_script_scans_the_pushed_tag_and_its_name(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    (repo / "tools").mkdir()
    (repo / "tools/publication-gate").symlink_to(ROOT / "tools/publication-gate")
    _git(repo, "tag", "-a", "v1", "-m", ALPHA)
    _git(repo, "tag", ALPHA)

    for ref, finding in (("refs/tags/v1", "metadata of the tag"), (f"refs/tags/{ALPHA}", "name of the pushed ref")):
        result = subprocess.run(
            ["bash", "tools/publication-gate/run-ci.sh", sys.executable],
            cwd=repo,
            env={
                **os.environ,
                "RUNNER_TEMP": str(tmp_path),
                "PUBLICATION_GATE_INPUTS": _inputs(tmp_path).read_text(encoding="utf-8"),
                "PUBLICATION_GATE_REF": ref,
            },
            capture_output=True,
            text=True,
        )
        assert result.returncode == 1
        assert f"{finding}: marker 1" in result.stderr
        _assert_private_text_hidden(result)


def test_a_marker_that_ignores_case_must_be_ascii(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    inputs = _inputs(tmp_path)
    inputs.write_text(inputs.read_text(encoding="utf-8") + "3\tbeta\ti\tsynth\u00e9tique\n", encoding="utf-8")

    result = _gate(repo, inputs)
    assert result.returncode == 2
    assert "synth" not in result.stderr


@pytest.mark.parametrize(
    "text",
    [
        "https://site.example/?q=ZZ%20two%20words",
        "https://site.example/?q=ZZ+two+words",
        '{"name": "ZZ\\u0020two\\u0020words"}',
        "ZZ&nbsp;two&#32;words",
        "ZZ two \x1b[31mwords",
        "a line with ZZ two\nwords",
        "# a comment with ZZ two\n# words",
        "> a quote with ZZ\n> two words",
        "ZZ%2520two%2520words",
        "fix/zz-two-words",
        "ZZ\u2011two\u202fwords",
        "**ZZ** two_words",
        "ZZ\\x20two\\x20words",
        '{"name": "ZZ\\r\\ntwo\\twords"}',
    ],
)
def test_an_encoded_marker_fails(repo: Path, tmp_path: Path, text: str) -> None:
    inputs = _inputs(tmp_path)
    inputs.write_text(inputs.read_text(encoding="utf-8") + "3\tbeta\ti\tzz two words\n", encoding="utf-8")
    _commit(repo, {"README.md": f"{text}\n"})

    result = _gate(repo, inputs)
    assert result.returncode == 1
    assert "README.md: marker 3" in result.stderr


def test_a_marker_in_the_other_unicode_form_fails(repo: Path, tmp_path: Path) -> None:
    inputs = _inputs(tmp_path)
    inputs.write_text(inputs.read_text(encoding="utf-8") + "3\tbeta\tc\tZz\u00e9ta\n", encoding="utf-8")
    _commit(repo, {"README.md": "Zze\u0301ta\n"})

    result = _gate(repo, inputs)
    assert result.returncode == 1
    assert "README.md: marker 3" in result.stderr


@pytest.mark.parametrize("name", ["ZZ%20two%20words.txt", "ZZ+two+words.txt", "ZZ%2C,%20two.txt", "ZZ%2C,%20two.zip"])
def test_an_encoded_marker_in_a_file_name_fails_and_is_hidden(repo: Path, tmp_path: Path, name: str) -> None:
    inputs = _inputs(tmp_path)
    markers = "3\tbeta\ti\tzz two words\n4\tbeta\ti\tzz,, two\n"
    inputs.write_text(inputs.read_text(encoding="utf-8") + markers, encoding="utf-8")
    _commit(repo, {name: "public\n"})

    result = _gate(repo, inputs)
    assert result.returncode == 1
    assert "sha256:" in result.stderr
    assert "two" not in result.stdout + result.stderr


def test_a_git_error_does_not_show_the_name_of_the_ref(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})

    result = _gate(repo, _inputs(tmp_path), "--rev", f"refs/tags/{ALPHA}")
    assert result.returncode == 2
    assert "git rev-parse failed" in result.stderr
    _assert_private_text_hidden(result)


def test_a_marker_in_a_tag_message_fails(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    _git(repo, "tag", "-a", "v1", "-m", ALPHA)

    result = _gate(repo, _inputs(tmp_path), "--rev", "v1")
    assert result.returncode == 1
    assert "metadata of the tag: marker 1" in result.stderr
    _assert_private_text_hidden(result)


def test_tree_keeps_an_allowed_group_and_rejects_a_restored_private_path(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"beta_private.txt": BETA, ALLOWANCES: _allowances(["beta"], [])})
    inputs = _inputs(tmp_path)
    assert _gate(repo, inputs).returncode == 0

    _commit(repo, {"Alpha_Private/Engine.py": f"NAME = '{ALPHA}'\n"})
    result = _gate(repo, inputs)
    assert result.returncode == 1
    assert "rule 1: private path in the tree, group alpha, sha256:" in result.stderr
    _assert_private_text_hidden(result)


def test_tree_marker_needs_a_hit_entry_and_a_stale_entry_fails(repo: Path, tmp_path: Path) -> None:
    inputs = _inputs(tmp_path)
    _commit(
        repo,
        {"beta_private.txt": BETA, "docs/notes.md": f"see {ALPHA.upper()}\n", ALLOWANCES: _allowances(["beta"], [])},
    )
    unlisted = _gate(repo, inputs)
    assert unlisted.returncode == 1
    assert "rule 2: docs/notes.md: marker 1 (group alpha)" in unlisted.stderr
    _assert_private_text_hidden(unlisted)

    _commit(repo, {ALLOWANCES: _allowances(["beta"], [("docs/notes.md", 1)])})
    assert _gate(repo, inputs).returncode == 0

    _commit(repo, {"docs/notes.md": "clean\n"})
    stale = _gate(repo, inputs)
    assert stale.returncode == 1
    assert "rule 5: hit entry docs/notes.md marker 1" in stale.stderr


def test_artifact_marker_fails_once_its_group_has_no_entry(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"beta_private.txt": BETA, ALLOWANCES: _allowances(["beta"], [])})
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "assets/index.js").write_text(f'const a = "{BETA}";\n', encoding="utf-8")
    inputs = _inputs(tmp_path)

    allowed = _gate(repo, inputs, "--artifact", str(dist))
    assert allowed.returncode == 0
    assert "group beta, marker 2, 1 members" in allowed.stdout

    (dist / "assets/map.js").write_text(f'fetch("/{ALPHA}/x");\n', encoding="utf-8")
    rejected = _gate(repo, inputs, "--artifact", str(dist))
    assert rejected.returncode == 1
    assert "rule 4: dist/assets/map.js: marker 1 (group alpha)" in rejected.stderr
    _assert_private_text_hidden(rejected)


def test_pyinstaller_archive_reveals_compiled_compressed_modules(repo: Path, tmp_path: Path) -> None:
    writers = pytest.importorskip("PyInstaller.archive.writers")
    _commit(repo, {"beta_private.txt": BETA, ALLOWANCES: _allowances(["beta"], [])})
    sources = tmp_path / "sources"
    (sources / "server").mkdir(parents=True)
    (sources / "alpha_private").mkdir()
    (sources / "server/api.py").write_text(f"ROUTE = '/api/{ALPHA}'\n", encoding="utf-8")
    (sources / "alpha_private/tool.py").write_text("VALUE = 1\n", encoding="utf-8")
    pyz = tmp_path / "PYZ.pyz"
    modules = {"server.api": sources / "server/api.py", "alpha_private.tool": sources / "alpha_private/tool.py"}
    writers.ZlibArchiveWriter(
        str(pyz),
        [(name, str(path), "PYMODULE") for name, path in modules.items()],
        {name: compile(path.read_text(encoding="utf-8"), str(path), "exec") for name, path in modules.items()},
    )
    executable = tmp_path / "bundle" / "meridian-backend"
    executable.parent.mkdir()
    writers.CArchiveWriter(str(executable), [("PYZ.pyz", str(pyz), False, "z")], "libpython3.12.so")
    assert ALPHA.encode() not in executable.read_bytes()

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(executable.parent))

    assert result.returncode == 1
    assert "rule 4: bundle/meridian-backend!PYZ.pyz!server.api: marker 1 (group alpha)" in result.stderr
    assert "rule 3: artifact member from a private path, group alpha" in result.stderr
    _assert_private_text_hidden(result)


def _zip(members: dict[str, str]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in members.items():
            archive.writestr(name, content)
    return buffer.getvalue()


def test_tree_archive_member_from_a_private_path_fails(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"fixtures/bundle.zip": _zip({"alpha_private/notes.txt": "public text"})})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "rule 1: archive member from a private path in the tree, group alpha, sha256:" in result.stderr
    _assert_private_text_hidden(result)


@pytest.mark.parametrize(
    "content",
    [
        gzip.compress(b"public") + gzip.compress(f"see {ALPHA}".encode()),
        f"see {ALPHA}".encode("utf-16-le"),
        b"#!/bin/sh\nexit 0\n" + _zip({"notes.txt": f"see {ALPHA}"}),
        f"see {ALPHA}".encode("utf-32-be"),
        f"see {ALPHA}".encode("utf-16-be"),
        bz2.compress(f"see {ALPHA}".encode()),
        lzma.compress(f"see {ALPHA}".encode()),
    ],
    ids=["second-gzip-stream", "utf-16", "zip-after-a-script", "utf-32", "utf-16-be", "bzip2", "xz"],
)
def test_tree_finds_a_marker_in_a_later_stream_a_wide_encoding_or_a_prefixed_zip(
    repo: Path, tmp_path: Path, content: bytes
) -> None:
    _commit(repo, {"fixtures/data.bin": content})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "rule 2: fixtures/data.bin" in result.stderr
    assert "marker 1 (group alpha)" in result.stderr


def test_an_embedded_pyz_from_a_private_path_fails(repo: Path, tmp_path: Path) -> None:
    writers = pytest.importorskip("PyInstaller.archive.writers")
    _commit(repo, {"README.md": "public\n"})
    pyz = tmp_path / "empty.pyz"
    writers.ZlibArchiveWriter(str(pyz), [], {})
    executable = tmp_path / "bundle" / "meridian-backend"
    executable.parent.mkdir()
    writers.CArchiveWriter(str(executable), [("alpha_private/PYZ.pyz", str(pyz), False, "z")], "libpython3.12.so")

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(executable.parent))

    assert result.returncode == 1
    assert "rule 3: artifact member from a private path, group alpha" in result.stderr


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads a directory without read permission")
def test_an_unreadable_artifact_directory_fails(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    locked = tmp_path / "dist" / "locked"
    locked.mkdir(parents=True)
    locked.chmod(0)
    try:
        result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "dist"))
    finally:
        locked.chmod(0o700)

    assert result.returncode == 1
    assert "rule 8: dist/locked: cannot be read" in result.stderr


def _zip_link(name: str, target: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        info = zipfile.ZipInfo(name)
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(info, target)
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("target", "rule"),
    [(f"{ALPHA}-notes.txt", "rule 2:"), ("alpha_private/engine.py", "rule 1:")],
    ids=["marker-in-target", "private-target"],
)
def test_a_zip_link_target_meets_the_name_checks(repo: Path, tmp_path: Path, target: str, rule: str) -> None:
    _commit(repo, {"fixtures/bundle.zip": _zip_link("link", target)})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert rule in result.stderr
    _assert_private_text_hidden(result)


def test_an_artifact_link_target_meets_the_marker_check(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "link.js").symlink_to(f"./{ALPHA}-nope.txt")

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(dist))

    assert result.returncode == 1
    assert "rule 4: dist/link.js: marker 1 (group alpha)" in result.stderr


def test_an_artifact_root_link_is_scanned_through_its_target(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    target = tmp_path / "bundle.js"
    target.write_text(f"see {ALPHA}\n", encoding="utf-8")
    (tmp_path / "link.js").symlink_to(target)

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "link.js"))

    assert result.returncode == 1
    assert "rule 4: link.js: marker 1 (group alpha)" in result.stderr


def test_a_zip_directory_entry_with_data_fails(repo: Path, tmp_path: Path) -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(zipfile.ZipInfo("somedir/"), f"see {ALPHA}")
    _commit(repo, {"fixtures/bundle.zip": buffer.getvalue()})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "a directory entry holds data" in result.stderr


def test_a_carchive_entry_hidden_by_a_duplicate_name_fails(repo: Path, tmp_path: Path) -> None:
    writers = pytest.importorskip("PyInstaller.archive.writers")
    _commit(repo, {"README.md": "public\n"})
    hidden = tmp_path / "hidden.txt"
    hidden.write_text(f"see {ALPHA}\n", encoding="utf-8")
    shown = tmp_path / "shown.txt"
    shown.write_text("public\n", encoding="utf-8")
    executable = tmp_path / "bundle" / "meridian-backend"
    executable.parent.mkdir()
    writers.CArchiveWriter(
        str(executable),
        [("data.txt", str(hidden), True, "x"), ("data.txt", str(shown), False, "x")],
        "libpython3.12.so",
    )

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(executable.parent))

    assert result.returncode == 1
    assert "the archive entries leave a gap or overlap" in result.stderr


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads a file without read permission")
def test_an_unreadable_artifact_file_fails_without_a_traceback(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    locked = tmp_path / "dist" / "locked.js"
    locked.parent.mkdir()
    locked.write_text("public\n", encoding="utf-8")
    locked.chmod(0)
    try:
        result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "dist"))
    finally:
        locked.chmod(0o600)

    assert result.returncode == 1
    assert "rule 8: dist/locked.js: cannot be read" in result.stderr
    assert "Traceback" not in result.stderr


def test_a_link_meets_the_group_of_its_name_and_of_its_target(repo: Path, tmp_path: Path) -> None:
    _commit(
        repo,
        {
            "beta_private.txt": BETA,
            "fixtures/bundle.tar": _tar_link("beta_private.txt", "alpha_private/engine.py"),
            ALLOWANCES: _allowances(["beta"], []),
        },
    )

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "rule 1: archive member from a private path in the tree, group alpha" in result.stderr


def test_a_pyz_entry_without_the_pyz_format_fails(repo: Path, tmp_path: Path) -> None:
    writers = pytest.importorskip("PyInstaller.archive.writers")
    _commit(repo, {"README.md": "public\n"})
    fake = tmp_path / "fake.pyz"
    fake.write_bytes(b"not a pyz")
    executable = tmp_path / "bundle" / "meridian-backend"
    executable.parent.mkdir()
    writers.CArchiveWriter(str(executable), [("PYZ.pyz", str(fake), False, "z")], "libpython3.12.so")

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(executable.parent))

    assert result.returncode == 1
    assert "a PYZ entry without the PYZ format" in result.stderr


def test_a_pyz_entry_hidden_by_a_duplicate_name_fails(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    blobs = [
        zlib.compress(marshal.dumps(compile(f"NAME = '{ALPHA}'", "goodmod.py", "exec"))),
        zlib.compress(marshal.dumps(compile("NAME = 'public'", "goodmod.py", "exec"))),
    ]
    header_bytes = 17
    offsets = [header_bytes, header_bytes + len(blobs[0])]
    toc_offset = offsets[1] + len(blobs[1])
    toc = marshal.dumps([("goodmod", (0, offset, len(blob))) for offset, blob in zip(offsets, blobs, strict=True)])
    header = b"PYZ\x00" + importlib.util.MAGIC_NUMBER + struct.pack("!i", toc_offset)
    (tmp_path / "dist").mkdir()
    (tmp_path / "dist" / "PYZ.pyz").write_bytes(header.ljust(header_bytes, b"\0") + b"".join(blobs) + toc)

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "dist"))

    assert result.returncode == 1
    assert "the archive entries leave a gap or overlap" in result.stderr


def test_a_link_to_a_private_path_fails_in_the_tree_and_as_an_artifact_root(repo: Path, tmp_path: Path) -> None:
    os.symlink("alpha_private/engine.py", repo / "link.py")
    _commit(repo, {})
    target = tmp_path / "alpha_private" / "engine.py"
    target.parent.mkdir()
    target.write_text("public\n", encoding="utf-8")
    (tmp_path / "bundle.js").symlink_to(target)

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "bundle.js"))

    assert result.returncode == 1
    assert "rule 1: link in the tree to a private path, group alpha" in result.stderr
    assert "rule 3: artifact member from a private path, group alpha" in result.stderr


def test_an_artifact_link_loop_fails_without_a_traceback(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "a").symlink_to("b")
    (dist / "b").symlink_to("a")

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(dist))

    assert result.returncode == 1
    assert "Traceback" not in result.stderr
    assert "rule 8:" in result.stderr


def test_zero_padding_between_streams_is_valid(repo: Path, tmp_path: Path) -> None:
    _commit(
        repo,
        {
            "fixtures/data.gz": gzip.compress(b"one") + bytes(8) + gzip.compress(b"two"),
            "fixtures/data.xz": lzma.compress(b"one") + bytes(8) + lzma.compress(b"two"),
        },
    )

    assert _gate(repo, _inputs(tmp_path)).returncode == 0


def test_xz_stream_padding_must_be_whole_four_byte_units(repo: Path, tmp_path: Path) -> None:
    stream = lzma.compress(b"public")
    _commit(repo, {"fixtures/data.xz": stream + bytes(4) + stream})
    assert _gate(repo, _inputs(tmp_path)).returncode == 0

    _commit(repo, {"fixtures/data.xz": stream + bytes(1)})
    result = _gate(repo, _inputs(tmp_path))
    assert result.returncode == 1
    assert "stream padding is not a multiple of 4 bytes" in result.stderr


def _nested_zip(depth: int) -> bytes:
    payload = b"public"
    for level in range(depth):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr(f"level{level}.bin", payload)
        payload = buffer.getvalue()
    return payload


def _escaping_zip() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("../outside.txt", "public")
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        (_escaping_zip(), "member name leaves the archive"),
        (b"7z\xbc\xaf\x27\x1c" + b"\0" * 32, "archive format that the gate cannot open"),
        (_nested_zip(7), "archive depth over 5"),
        (b"!<arch>\ndebian-binary   ", "archive format that the gate cannot open"),
        (b"070701" + b"0" * 104, "archive format that the gate cannot open"),
        (gzip.compress(b"public text" * 100)[:-12], "a compressed stream ends early"),
    ],
)
def test_archives_that_leave_or_cannot_open_fail_closed(
    repo: Path, tmp_path: Path, content: bytes, reason: str
) -> None:
    _commit(repo, {"fixtures/data.bin": content})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "rule 8:" in result.stderr
    assert reason in result.stderr


def test_an_allowed_private_path_may_not_hold_a_marker_of_a_retired_group(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"beta_private.txt": f"{BETA} and {ALPHA}", ALLOWANCES: _allowances(["beta"], [])})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "marker 1 (group alpha)" in result.stderr
    assert "marker 2" not in result.stderr
    _assert_private_text_hidden(result)


def test_a_standalone_artifact_file_from_a_private_path_fails(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    artifact = tmp_path / "out" / "beta_private.txt"
    artifact.parent.mkdir()
    artifact.write_text("public\n", encoding="utf-8")

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(artifact))

    assert result.returncode == 1
    assert "rule 3: artifact member from a private path, group beta" in result.stderr
    _assert_private_text_hidden(result)


def test_an_archive_error_hides_a_private_member_name(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"fixtures/bundle.zip": _zip({"alpha_private/inner.zip": "PK\x03\x04broken"})})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "rule 8: fixtures/bundle.zip!sha256:" in result.stderr
    _assert_private_text_hidden(result)


def _v7_tar(name: str, content: bytes) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        info = tarfile.TarInfo(name)
        info.size = len(content)
        archive.addfile(info, io.BytesIO(content))
    data = bytearray(buffer.getvalue())
    data[257:265] = bytes(8)
    data[148:156] = b" " * 8
    data[148:156] = f"{sum(data[:512]):06o}\0 ".encode()
    return bytes(data)


def _tar(members: list[tarfile.TarInfo], contents: list[bytes]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for info, content in zip(members, contents, strict=True):
            info.size = len(content)
            archive.addfile(info, io.BytesIO(content) if content else None)
    return buffer.getvalue()


def _tar_link(name: str, target: str) -> bytes:
    info = tarfile.TarInfo(name)
    info.type = tarfile.SYMTYPE
    info.linkname = target
    return _tar([info], [b""])


def _tar_after_a_bad_header() -> bytes:
    data = _tar(
        [tarfile.TarInfo("first.txt"), tarfile.TarInfo("second.gz")],
        [b"x" * 512, gzip.compress(f"see {ALPHA}".encode())],
    )
    return data[:1024] + b"\x01" * 512 + data[1024:]


def _tar_unknown_type() -> bytes:
    info = tarfile.TarInfo("data.bin")
    info.type = b"Z"
    return _tar([info], [gzip.compress(f"see {ALPHA}".encode())])


def _zip_directory(name: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(zipfile.ZipInfo(name), b"")
    return buffer.getvalue()


@pytest.mark.parametrize(
    "content",
    [
        _v7_tar("alpha_private/engine.py", b"VALUE = 1\n"),
        _zip_directory("alpha_private/"),
        _zip_directory("alpha_private/new\nline/"),
        _tar_link("link", "alpha_private/engine.py"),
        _tar_link("link", "alpha_private"),
    ],
    ids=["v7-tar", "zip-directory", "newline-in-name", "tar-link", "tar-link-to-a-directory"],
)
def test_tree_archive_entry_names_meet_the_manifest_check(repo: Path, tmp_path: Path, content: bytes) -> None:
    _commit(repo, {"fixtures/bundle.bin": content})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert "rule 1: archive member from a private path in the tree, group alpha" in result.stderr


def test_an_empty_artifact_directory_name_is_scanned(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    (tmp_path / "dist" / f"{ALPHA}-empty").mkdir(parents=True)

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "dist"))

    assert result.returncode == 1
    assert "rule 4: dist/<marker 1>-empty: marker 1 (group alpha)" in result.stderr


def test_zero_padding_after_a_gzip_stream_is_valid(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"fixtures/data.gz": gzip.compress(b"public") + bytes(16)})

    assert _gate(repo, _inputs(tmp_path)).returncode == 0


@pytest.mark.parametrize(
    "allowances",
    [
        json.dumps({"version": True, "groups": [], "hits": []}),
        json.dumps({"version": 1, "groups": {}, "hits": []}),
        json.dumps({"version": 1, "groups": [{"group": ALPHA, "owner": "PR-test"}], "hits": []}),
        json.dumps({"version": 1, "groups": [], "hits": ["x"]}),
        json.dumps({"version": 1, "groups": [{"group": ["beta"], "owner": "PR-test"}], "hits": []}),
        json.dumps({"version": 1, "groups": [], "hits": [{"path": "README.md", "marker": True, "owner": "PR-test"}]}),
    ],
    ids=["boolean-version", "object-groups", "unknown-group", "text-hit", "list-group", "boolean-marker"],
)
def test_a_malformed_allowance_file_is_an_input_error_without_its_values(
    repo: Path, tmp_path: Path, allowances: str
) -> None:
    _commit(repo, {ALLOWANCES: allowances})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 2
    _assert_private_text_hidden(result)


def test_marker_in_a_path_name_fails_in_the_tree_and_in_an_artifact(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {f"docs/{ALPHA}-notes.txt": "public\n"})
    dist = tmp_path / "dist" / f"{ALPHA}-assets"
    dist.mkdir(parents=True)
    (dist / "index.js").write_text("public\n", encoding="utf-8")

    result = _gate(repo, _inputs(tmp_path), "--artifact", str(tmp_path / "dist"))

    assert result.returncode == 1
    assert "rule 2: docs/<marker 1>-notes.txt: marker 1 (group alpha)" in result.stderr
    assert "rule 4: dist/<marker 1>-assets/index.js: marker 1 (group alpha)" in result.stderr
    _assert_private_text_hidden(result)


def test_missing_manifest_or_markers_fail_closed(repo: Path, tmp_path: Path) -> None:
    _commit(repo, {"README.md": "public\n"})
    empty_markers = tmp_path / "inputs.txt"
    empty_markers.write_text(f"[manifest]\n{MANIFEST}[markers]\n", encoding="utf-8")
    spaced_marker = tmp_path / "spaced.txt"
    spaced_marker.write_text(f"[manifest]\n{MANIFEST}[markers]\n1\talpha\ti\t{ALPHA} \n", encoding="utf-8")

    missing = subprocess.run([sys.executable, str(GATE), "tree", "--repo", str(repo)], capture_output=True, text=True)
    empty = _gate(repo, empty_markers)
    spaced = _gate(repo, spaced_marker)

    assert missing.returncode == 2
    assert empty.returncode == 2
    assert "the markers are missing or empty" in empty.stderr
    assert spaced.returncode == 2


@pytest.mark.parametrize(
    ("content", "rule"),
    [(_tar_after_a_bad_header(), "rule 8:"), (_tar_unknown_type(), "rule 2:")],
    ids=["bad-header", "unknown-type"],
)
def test_tar_content_that_tarfile_skips_still_fails(repo: Path, tmp_path: Path, content: bytes, rule: str) -> None:
    _commit(repo, {"fixtures/bundle.tar": content})

    result = _gate(repo, _inputs(tmp_path))

    assert result.returncode == 1
    assert rule in result.stderr
