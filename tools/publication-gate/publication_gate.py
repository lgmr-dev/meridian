#!/usr/bin/env python3
"""Path-and-marker publication gate.

The `text` mode scans standard input for the markers. The `tree` mode does the rest.

The gate scans the tree of one commit and the build artifacts of that commit. With
--base, it also scans the message and the new files of each commit after the merge
base, because a later commit does not remove them from the history. It fails on a
private-manifest path and on a content marker that the allowance file does not
permit. It prints rule numbers, marker numbers and public paths only. It never
prints a marker text or a manifest entry.

The --inputs file (the PUBLICATION_GATE_INPUTS secret in CI) has three sections:

    [manifest]
    <group> TAB <glob>
    [markers]
    <number> TAB <group> TAB <i|c> TAB <text>
    [allowances-bootstrap-sha256]
    <SHA-256 of the approved initial allowance file>

Exit codes: 0 pass, 1 a gate rule failed, 2 an input error.
"""

from __future__ import annotations

import argparse
import bz2
import contextlib
import hashlib
import io
import json
import lzma
import os
import posixpath
import re
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import types
import zipfile
import zlib
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from html import unescape
from pathlib import Path, PurePosixPath
from typing import Protocol
from unicodedata import normalize
from urllib.parse import unquote_to_bytes

ESCAPE_RE = re.compile(
    rb"\\u(?P<character>[0-9a-fA-F]{4})|\\x(?P<byte>[0-9a-fA-F]{2})|\\(?P<symbol>[!-/:-@\[-`{-~])|\\(?P<space>[nrt])"
    rb"|(?P<entity>&#?[0-9A-Za-z]{2,31};)"
    rb"|\x1b\[[0-9;]*[A-Za-z]|\xc2\xad|\xe2\x80[\x8b-\x8f]|\xe2\x81\xa0|\xef\xbb\xbf"
)
MAX_ESCAPE_DEPTH = 4
ALLOWANCES_PATH = "tools/publication-gate/allowances.json"
GATE_SCRIPT_PATH = "tools/publication-gate/publication_gate.py"
MAX_ARCHIVE_DEPTH = 5
ZIP_END_SEARCH_BYTES = 22 + 65_535
XZ_PADDING_UNIT = 4
GIT_SYMLINK_MODE = "120000"
PYZ_HEADER_BYTES = 17
CARCHIVE_COOKIE = struct.Struct("!8sIIII64s")
MAX_MEMBERS = 200_000
MAX_UNCOMPRESSED_BYTES = 8 * 1024**3
PYINSTALLER_COOKIE = b"MEI\014\013\012\013\016"
UNSUPPORTED_ARCHIVE_MAGICS = (
    b"070701",
    b"070702",
    b"070707",
    b"!<arch>\n",
    b"7z\xbc\xaf\x27\x1c",
    b"Rar!\x1a\x07",
    b"\x28\xb5\x2f\xfd",
    b"MSCF",
    b"xar!",
)

RULE_PRIVATE_PATH = 1
RULE_TREE_MARKER = 2
RULE_ARTIFACT_PATH = 3
RULE_ARTIFACT_MARKER = 4
RULE_STALE_ALLOWANCE = 5
RULE_BOOTSTRAP_DIGEST = 6
RULE_ALLOWANCE_GROWTH = 7
RULE_ARCHIVE = 8


class Decompressor(Protocol):
    eof: bool
    unused_data: bytes

    def decompress(self, data: bytes, max_length: int = -1) -> bytes: ...


class InputError(Exception):
    pass


class ArchiveRefused(Exception):
    pass


@dataclass(frozen=True)
class Marker:
    number: int
    group: str
    case_sensitive: bool
    text: str
    needles: tuple[bytes, ...]


@dataclass(frozen=True)
class ManifestEntry:
    group: str
    pattern: re.Pattern[str]


@dataclass(frozen=True)
class Allowances:
    groups: frozenset[str]
    hits: frozenset[tuple[str, int]]
    entries: frozenset[str]


@dataclass
class Inputs:
    manifest: list[ManifestEntry]
    markers: list[Marker]
    bootstrap_sha256: str | None


@dataclass
class Report:
    markers: list[Marker]
    manifest: list[ManifestEntry]
    failures: list[str] = field(default_factory=list)
    notices: list[str] = field(default_factory=list)

    def redact(self, text: str) -> str:
        text = re.sub(
            r"[^\s!:,()]+",
            lambda token: path_id(token[0]) if manifest_groups([token[0]], self.manifest) else token[0],
            text,
        )
        for marker in self.markers:
            flags = 0 if marker.case_sensitive else re.IGNORECASE
            text = re.sub(re.escape(marker.text), f"<marker {marker.number}>", text, flags=flags)
        text = re.sub(r"[^\s!:,()]+", lambda token: self._hide_encoded(token[0]), text)
        return self._hide_encoded(text)

    def _hide_encoded(self, text: str) -> str:
        return path_id(text) if marker_hits(text.encode("utf-8", errors="surrogateescape"), self.markers) else text

    def fail(self, rule: int, message: str) -> None:
        self.failures.append(f"rule {rule}: {self.redact(message)}")

    def notice(self, message: str) -> None:
        self.notices.append(self.redact(message))


def glob_pattern(glob: str) -> re.Pattern[str]:
    parts: list[str] = []
    index = 0
    while index < len(glob):
        if glob.startswith("**", index):
            parts.append(".*")
            index += 2
        elif glob[index] == "*":
            parts.append("[^/]*")
            index += 1
        else:
            parts.append(re.escape(glob[index]))
            index += 1
    return re.compile("".join(parts) + r"\Z", re.IGNORECASE | re.DOTALL)


def parse_manifest(lines: Iterable[str]) -> list[ManifestEntry]:
    entries = []
    for number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        fields = line.rstrip("\n").split("\t")
        if len(fields) != 2 or not re.fullmatch(r"[a-z][a-z0-9-]*", fields[0]) or not fields[1].strip():
            raise InputError(f"manifest line {number} is not '<group>\\t<glob>'")
        entries.append(ManifestEntry(fields[0], glob_pattern(fields[1].strip())))
    if not entries:
        raise InputError("the manifest is missing or empty")
    return entries


def parse_markers(lines: Iterable[str]) -> list[Marker]:
    markers = []
    groups: dict[int, str] = {}
    for number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        fields = line.rstrip("\n").split("\t")
        if (
            len(fields) != 4
            or not fields[0].isdigit()
            or not re.fullmatch(r"[a-z][a-z0-9-]*", fields[1])
            or fields[2] not in {"i", "c"}
            or not fields[3]
            or fields[3] != fields[3].strip()
        ):
            raise InputError(f"markers line {number} is not '<number>\\t<group>\\t<i|c>\\t<text>'")
        marker_number = int(fields[0])
        if groups.setdefault(marker_number, fields[1]) != fields[1]:
            raise InputError(f"marker {marker_number} has two groups")
        case_sensitive = fields[2] == "c"
        if not case_sensitive and not fields[3].isascii():
            raise InputError(f"marker {marker_number} is not ASCII, so its case must be exact")
        text = fields[3] if case_sensitive else fields[3].lower()
        spellings = {text, re.sub(r"[\s*_.-]+", " ", text)} if " " in text else {text}
        needles = tuple(
            normalize(form, spelling).encode(encoding)
            for spelling in spellings
            for form in ("NFC", "NFD")
            for encoding in ("utf-8", "utf-16-le", "utf-16-be", "utf-32-le", "utf-32-be")
        )
        markers.append(Marker(marker_number, fields[1], case_sensitive, text, needles))
    if not markers:
        raise InputError("the markers are missing or empty")
    return markers


def parse_inputs_file(path: Path) -> Inputs:
    sections: dict[str, list[str]] = {}
    current: str | None = None
    for line in read_input_text(path).splitlines():
        header = re.fullmatch(r"\[([a-z0-9-]+)\]", line.strip())
        if header:
            current = header.group(1)
            if current in sections:
                raise InputError(f"inputs section [{current}] occurs twice")
            sections[current] = []
        elif current is not None:
            sections[current].append(line)
        elif line.strip() and not line.startswith("#"):
            raise InputError("inputs text before the first section")
    unknown = set(sections) - {"manifest", "markers", "allowances-bootstrap-sha256"}
    if unknown:
        raise InputError(f"unknown inputs sections: {sorted(unknown)}")
    digest_lines = [line.strip() for line in sections.get("allowances-bootstrap-sha256", []) if line.strip()]
    digest = digest_lines[0] if digest_lines else None
    if len(digest_lines) > 1 or (digest is not None and not re.fullmatch(r"[0-9a-f]{64}", digest)):
        raise InputError("[allowances-bootstrap-sha256] must hold one SHA-256 hex digest")
    return Inputs(
        parse_manifest(sections.get("manifest", [])),
        parse_markers(sections.get("markers", [])),
        digest,
    )


def read_input_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError as error:
        raise InputError(f"input file {path} cannot be read") from error


def parse_allowances(raw: bytes | None, inputs: Inputs) -> Allowances:
    if raw is None:
        return Allowances(frozenset(), frozenset(), frozenset())
    try:
        document = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise InputError("the allowance file is not valid UTF-8 JSON") from error
    if (
        not isinstance(document, dict)
        or set(document) != {"version", "groups", "hits"}
        or type(document["version"]) is not int
        or document["version"] != 1
        or not isinstance(document["groups"], list)
        or not isinstance(document["hits"], list)
    ):
        raise InputError("the allowance file must be {version: 1, groups: [...], hits: [...]}")
    known_groups = {entry.group for entry in inputs.manifest} | {marker.group for marker in inputs.markers}
    known_markers = {marker.number for marker in inputs.markers}
    groups: set[str] = set()
    hits: set[tuple[str, int]] = set()
    entries: set[str] = set()
    for index, entry in enumerate(document["groups"]):
        if (
            not isinstance(entry, dict)
            or set(entry) != {"group", "owner"}
            or not isinstance(entry["group"], str)
            or not isinstance(entry["owner"], str)
            or entry["group"] not in known_groups
        ):
            raise InputError(f"allowance group entry {index} is not {{group: <known group>, owner: <text>}}")
        groups.add(entry["group"])
        entries.add(json.dumps(entry, sort_keys=True))
    for index, entry in enumerate(document["hits"]):
        if (
            not isinstance(entry, dict)
            or set(entry) != {"path", "marker", "owner"}
            or not isinstance(entry["path"], str)
            or not isinstance(entry["owner"], str)
            or type(entry["marker"]) is not int
            or entry["marker"] not in known_markers
        ):
            raise InputError(
                f"allowance hit entry {index} is not {{path: <text>, marker: <known number>, owner: <text>}}"
            )
        if any(item.pattern.match(entry["path"]) for item in inputs.manifest):
            raise InputError(f"allowance hit entry {index} names a manifest path")
        hits.add((entry["path"], entry["marker"]))
        entries.add(json.dumps(entry, sort_keys=True))
    if len(entries) != len(document["groups"]) + len(document["hits"]):
        raise InputError("the allowance file has a duplicate entry")
    return Allowances(frozenset(groups), frozenset(hits), frozenset(entries))


def git(repo: Path, *args: str) -> bytes:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, check=False)
    if result.returncode != 0:
        raise InputError(f"git {args[0]} failed with exit code {result.returncode}")
    return result.stdout


def git_file(repo: Path, rev: str, path: str) -> bytes | None:
    result = subprocess.run(["git", "-C", str(repo), "show", f"{rev}:{path}"], capture_output=True, check=False)
    return result.stdout if result.returncode == 0 else None


def tree_entries(repo: Path, rev: str) -> list[tuple[str, str, str]]:
    listing = git(repo, "ls-tree", "-r", "-z", "--full-tree", rev).split(b"\0")
    objects: list[tuple[str, str, str]] = []
    for item in listing:
        if not item:
            continue
        meta, path = item.split(b"\t", 1)
        mode, kind, sha = meta.decode().split()
        if kind != "blob":
            raise InputError(f"the tree holds a {kind} entry; the gate scans blobs only")
        objects.append((path.decode("utf-8", errors="surrogateescape"), mode, sha))
    return objects


def read_blobs(repo: Path, objects: Iterable[tuple[str, str, str]]) -> Iterator[tuple[str, str, bytes]]:
    process = subprocess.Popen(
        ["git", "-C", str(repo), "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    )
    assert process.stdin and process.stdout
    try:
        for path, mode, sha in objects:
            process.stdin.write(sha.encode() + b"\n")
            process.stdin.flush()
            header = process.stdout.readline().split()
            size = int(header[2])
            data = process.stdout.read(size)
            process.stdout.read(1)
            yield path, mode, data
    finally:
        process.stdin.close()
        process.wait()


@dataclass
class Budget:
    members: int = 0
    uncompressed: int = 0

    def take(self, size: int) -> None:
        self.members += 1
        self.uncompressed += size
        if self.members > MAX_MEMBERS:
            raise ArchiveRefused(f"more than {MAX_MEMBERS} members")
        if self.uncompressed > MAX_UNCOMPRESSED_BYTES:
            raise ArchiveRefused("more than 8 GiB uncompressed")

    def remaining(self) -> int:
        return MAX_UNCOMPRESSED_BYTES - self.uncompressed


@dataclass(frozen=True)
class Member:
    name: str
    source_paths: tuple[str, ...]
    text: bytes


def module_source_paths(module: str, is_package: bool) -> tuple[str, ...]:
    base = module.replace(".", "/")
    return (f"{base}/__init__.py",) if is_package else (f"{base}.py",)


def safe_member_name(name: str) -> bool:
    path = PurePosixPath(name)
    return not path.is_absolute() and ".." not in path.parts


def link_stays_inside(member: str, target: str) -> bool:
    if target.startswith("/"):
        return False
    parts: list[str] = []
    for part in [*PurePosixPath(member).parent.parts, *PurePosixPath(target).parts]:
        if part in {"", "."}:
            continue
        if part == "..":
            if not parts:
                return False
            parts.pop()
        else:
            parts.append(part)
    return True


def bounded_decompress(
    name: str,
    new_decompressor: Callable[[], Decompressor],
    data: bytes,
    budget: Budget,
    padding_unit: int | None = None,
) -> bytes:
    output = bytearray()
    remaining = data
    while remaining:
        decompressor = new_decompressor()
        output += decompressor.decompress(remaining, max_length=budget.remaining() - len(output) + 1)
        if len(output) > budget.remaining():
            raise ArchiveRefused(f"{name}: more than 8 GiB uncompressed")
        if not decompressor.eof:
            raise ArchiveRefused(f"{name}: a compressed stream ends early")
        remaining = decompressor.unused_data
        padding = len(remaining) - len(remaining.lstrip(b"\0"))
        if padding_unit is not None and padding % padding_unit:
            raise ArchiveRefused(f"{name}: stream padding is not a multiple of {padding_unit} bytes")
        remaining = remaining[padding:]
    return bytes(output)


class Scanner:
    def __init__(self, budget: Budget) -> None:
        self.budget = budget

    def scan(self, name: str, data: bytes, depth: int = 0, source_paths: tuple[str, ...] = ()) -> Iterator[Member]:
        yield Member(name, source_paths or (name,), name.encode("utf-8", errors="surrogateescape") + b"\n" + data)
        kind = self.archive_kind(data)
        if kind is None:
            return
        if depth >= MAX_ARCHIVE_DEPTH:
            raise ArchiveRefused(f"{name}: archive depth over {MAX_ARCHIVE_DEPTH}")
        if kind == "unsupported":
            raise ArchiveRefused(f"{name}: archive format that the gate cannot open")
        try:
            members = getattr(self, f"members_{kind}")(name, data, depth)
            yield from members
        except ArchiveRefused:
            raise
        except Exception as error:
            raise ArchiveRefused(f"{name}: the {kind} archive does not open ({type(error).__name__})") from error

    @staticmethod
    def archive_kind(data: bytes) -> str | None:
        if data.startswith((b"PK\x03\x04", b"PK\x05\x06")):
            return "zip"
        if data.startswith(b"\x1f\x8b"):
            return "gzip"
        if data.startswith(b"BZh") and len(data) > 4 and data[3:4].isdigit():
            return "bzip2"
        if data.startswith(b"\xfd7zXZ\x00"):
            return "xz"
        if PYINSTALLER_COOKIE in data[-4096:] or (
            data.startswith((b"\x7fELF", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")) and PYINSTALLER_COOKIE in data
        ):
            return "carchive"
        if data.startswith(b"PYZ\x00"):
            return "pyz"
        if data[257:262] == b"ustar" or is_tar_header(data):
            return "tar"
        if data.startswith(UNSUPPORTED_ARCHIVE_MAGICS):
            return "unsupported"
        if b"PK\x05\x06" in data[-ZIP_END_SEARCH_BYTES:] and zipfile.is_zipfile(io.BytesIO(data)):
            return "zip"
        return None

    def members_zip(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for info in archive.infolist():
                member = f"{name}!{info.filename}"
                self.budget.take(info.file_size)
                if not safe_member_name(info.filename):
                    raise ArchiveRefused(f"{member}: member name leaves the archive")
                mode = info.external_attr >> 16
                if stat.S_ISCHR(mode) or stat.S_ISBLK(mode) or stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode):
                    raise ArchiveRefused(f"{member}: device or special file")
                if stat.S_ISLNK(mode):
                    target = archive.read(info).decode("utf-8", errors="replace")
                    if not link_stays_inside(info.filename, target):
                        raise ArchiveRefused(f"{member}: link leaves the archive")
                    yield link_member(member, info.filename, target)
                    continue
                if info.is_dir():
                    if info.file_size:
                        raise ArchiveRefused(f"{member}: a directory entry holds data")
                    yield Member(member, (info.filename,), member.encode("utf-8", errors="surrogateescape"))
                    continue
                yield from self.scan(member, archive.read(info), depth + 1, (info.filename,))

    def members_tar(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
            yield from self.tar_members(name, archive, depth)
            if data[archive.offset :].strip(b"\0"):
                raise ArchiveRefused(f"{name}: data after the last tar member that the gate cannot read")

    def tar_members(self, name: str, archive: tarfile.TarFile, depth: int) -> Iterator[Member]:
        for info in archive:
            member = f"{name}!{info.name}"
            self.budget.take(info.size)
            if not safe_member_name(info.name):
                raise ArchiveRefused(f"{member}: member name leaves the archive")
            if info.ischr() or info.isblk() or info.isfifo() or info.isdev():
                raise ArchiveRefused(f"{member}: device or special file")
            if (info.issym() and not link_stays_inside(info.name, info.linkname)) or (
                info.islnk() and not safe_member_name(info.linkname)
            ):
                raise ArchiveRefused(f"{member}: link leaves the archive")
            if info.issym() or info.islnk():
                yield link_member(member, info.name, info.linkname, relative_to_parent=info.issym())
                continue
            if info.isdir():
                yield Member(member, (info.name + "/",), member.encode("utf-8", errors="surrogateescape"))
                continue
            handle = archive.extractfile(info)
            if handle is None:
                raise ArchiveRefused(f"{member}: a tar member that the gate cannot read")
            yield from self.scan(member, handle.read(), depth + 1, (info.name,))

    def members_compressed(
        self,
        name: str,
        data: bytes,
        depth: int,
        new_decompressor: Callable[[], Decompressor],
        padding_unit: int | None = None,
    ) -> Iterator[Member]:
        payload = bounded_decompress(name, new_decompressor, data, self.budget, padding_unit)
        self.budget.take(len(payload))
        inner = name.removesuffix(".gz").removesuffix(".bz2").removesuffix(".xz")
        yield from self.scan(f"{name}!{PurePosixPath(inner).name}", payload, depth + 1, (inner,))

    def members_gzip(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        yield from self.members_compressed(name, data, depth, lambda: zlib.decompressobj(16 + zlib.MAX_WBITS))

    def members_bzip2(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        yield from self.members_compressed(name, data, depth, bz2.BZ2Decompressor)

    def members_xz(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        yield from self.members_compressed(name, data, depth, lzma.LZMADecompressor, XZ_PADDING_UNIT)

    def members_pyz(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        yield from self.pyz_members(name, data)

    def pyz_members(self, name: str, data: bytes) -> Iterator[Member]:
        with spooled(data) as path:
            toc = pyinstaller_readers().ZlibArchiveReader(path, 0).toc
        (toc_offset,) = struct.unpack("!i", data[8:12])
        require_contiguous(name, [(offset, length) for _, offset, length in toc.values()], PYZ_HEADER_BYTES, toc_offset)
        for module, (typecode, offset, length) in sorted(toc.items()):
            member = f"{name}!{module}"
            if typecode == 3:
                self.budget.take(0)
                if length:
                    raise ArchiveRefused(f"{member}: a namespace package entry holds data")
                yield Member(member, module_source_paths(module, True), module.encode())
                continue
            raw = bounded_decompress(member, zlib.decompressobj, data[offset : offset + length], self.budget)
            self.budget.take(len(raw))
            yield Member(member, module_source_paths(module, typecode == 1), module.encode() + b"\n" + raw)

    def members_carchive(self, name: str, data: bytes, depth: int) -> Iterator[Member]:
        with spooled(data) as path:
            archive = pyinstaller_readers().CArchiveReader(path)
            package = archive.raw_pkg_data()
        toc_offset = CARCHIVE_COOKIE.unpack(package[-CARCHIVE_COOKIE.size :])[2]
        require_contiguous(name, [(offset, length) for offset, length, *_ in archive.toc.values()], 0, toc_offset)
        for option in archive.options:
            self.budget.take(len(option))
            yield Member(f"{name}!option", (), option.encode())
        for entry, (offset, length, size, compressed, typecode) in sorted(archive.toc.items()):
            member = f"{name}!{entry}"
            if size > self.budget.remaining():
                raise ArchiveRefused(f"{member}: more than 8 GiB uncompressed")
            payload = package[offset : offset + length]
            if compressed:
                payload = bounded_decompress(member, zlib.decompressobj, payload, self.budget)
            if len(payload) != size:
                raise ArchiveRefused(f"{member}: the entry size differs from its declared size")
            self.budget.take(size)
            if typecode == "n":
                target = payload.decode("utf-8", errors="replace")
                if not link_stays_inside(entry, target):
                    raise ArchiveRefused(f"{member}: link leaves the archive")
                yield link_member(member, entry, target)
            elif typecode == "z":
                if not payload.startswith(b"PYZ\x00"):
                    raise ArchiveRefused(f"{member}: a PYZ entry without the PYZ format")
                yield from self.scan(member, payload, depth + 1, (entry,))
            elif typecode in {"m", "M", "s"}:
                module = entry.removesuffix(".pyc")
                yield Member(member, module_source_paths(module, typecode == "M"), entry.encode() + b"\n" + payload)
            else:
                yield from self.scan(member, payload, depth + 1, (entry,))


@contextlib.contextmanager
def spooled(data: bytes) -> Iterator[str]:
    with tempfile.NamedTemporaryFile(prefix="publication-gate-") as handle:
        handle.write(data)
        handle.flush()
        yield handle.name


def is_tar_header(data: bytes) -> bool:
    try:
        tarfile.TarInfo.frombuf(data[:512], "utf-8", "surrogateescape")
    except tarfile.HeaderError:
        return False
    return True


def require_contiguous(name: str, spans: list[tuple[int, int]], start: int, end: int) -> None:
    position = start
    for offset, length in sorted(spans):
        if offset != position:
            raise ArchiveRefused(f"{name}: the archive entries leave a gap or overlap")
        position = offset + length
    if position != end:
        raise ArchiveRefused(f"{name}: the archive entries leave a gap or overlap")


def link_member(member: str, name: str, target: str, relative_to_parent: bool = True) -> Member:
    base = PurePosixPath(name).parent if relative_to_parent else PurePosixPath()
    resolved = posixpath.normpath((base / target).as_posix())
    return Member(
        member, (name, resolved, resolved + "/"), f"{member}\n{target}".encode("utf-8", errors="surrogateescape")
    )


def from_server(member: Member) -> bool:
    return any("server" in PurePosixPath(path).parts for path in member.source_paths)


def pyinstaller_readers() -> types.ModuleType:
    try:
        import PyInstaller.archive.readers as readers
    except ImportError as error:
        raise ArchiveRefused("a PyInstaller archive needs the hash-pinned PyInstaller readers") from error
    return readers


def _unescaped(match: re.Match[bytes]) -> bytes:
    if match["character"]:
        return chr(int(match["character"], 16)).encode(errors="replace")
    if match["byte"]:
        return bytes([int(match["byte"], 16)])
    if match["entity"]:
        return unescape(match["entity"].decode()).encode(errors="replace")
    return match["symbol"] or (match[0] if match["space"] else b"")


def _decoded(text: bytes, *, one_line: bool = False) -> bytes:
    """Return the text without escapes, terminal codes and invisible characters."""
    for _ in range(MAX_ESCAPE_DEPTH):
        before = text
        if one_line:
            text = text.replace(b"+", b" ")
        text = ESCAPE_RE.sub(
            lambda match: b" " if one_line and match["space"] else _unescaped(match),
            unquote_to_bytes(text) if b"%" in text else text,
        )
        if text == before:
            break
    return (
        re.sub(rb"(?:[\r\n][\s#*>/;|-]*|[\s*_.-]|\xc2\xa0|\xe2\x80[\x80-\x95\xaf])+", b" ", text) if one_line else text
    )


def marker_hits(text: bytes, markers: list[Marker]) -> set[int]:
    text = b"\n".join({text, _decoded(text), _decoded(text, one_line=True)})
    folded = text.lower()
    return {
        marker.number
        for marker in markers
        if any(needle in (text if marker.case_sensitive else folded) for needle in marker.needles)
    }


def manifest_groups(paths: Iterable[str], manifest: list[ManifestEntry]) -> set[str]:
    groups: set[str] = set()
    for path in paths:
        parts = PurePosixPath(path).parts
        ending = "/" if path.endswith("/") else ""
        for start in range(len(parts)):
            suffix = "/".join(parts[start:]) + ending
            groups.update(entry.group for entry in manifest if entry.pattern.match(suffix))
    return groups


def path_id(path: str) -> str:
    return "sha256:" + hashlib.sha256(path.encode("utf-8", errors="surrogateescape")).hexdigest()[:16]


def scan_blobs(
    blobs: Iterable[tuple[str, str, bytes]],
    place: str,
    budget: Budget,
    inputs: Inputs,
    allowances: Allowances,
    report: Report,
) -> tuple[set[str], set[tuple[str, int]]]:
    groups_in_tree: set[str] = set()
    hits_in_tree: set[tuple[str, int]] = set()
    marker_group = {marker.number: marker.group for marker in inputs.markers}
    for path, mode, data in blobs:
        group = next((entry.group for entry in inputs.manifest if entry.pattern.match(path)), None)
        if mode == GIT_SYMLINK_MODE:
            target = link_member(path, path, data.decode("utf-8", errors="surrogateescape"))
            for denied in sorted(manifest_groups(target.source_paths[1:], inputs.manifest) - allowances.groups):
                report.fail(RULE_PRIVATE_PATH, f"link in {place} to a private path, group {denied}, {path_id(path)}")
        if group is not None:
            groups_in_tree.add(group)
            if group not in allowances.groups:
                report.fail(RULE_PRIVATE_PATH, f"private path in {place}, group {group}, {path_id(path)}")
                continue
        try:
            for member in Scanner(budget).scan(path, data):
                member_groups = manifest_groups(member.source_paths, inputs.manifest) if member.name != path else set()
                for denied in sorted(member_groups - allowances.groups):
                    report.fail(
                        RULE_PRIVATE_PATH,
                        f"archive member from a private path in {place}, group {denied}, {path_id(member.name)}",
                    )
                shown = path_id(member.name) if group is not None or member_groups else member.name
                for number in sorted(marker_hits(member.text, inputs.markers)):
                    if group is not None:
                        permitted = marker_group[number] in allowances.groups
                    else:
                        hits_in_tree.add((path, number))
                        permitted = (path, number) in allowances.hits
                    if not permitted:
                        report.fail(
                            RULE_TREE_MARKER, f"{shown}: marker {number} (group {marker_group[number]}) in {place}"
                        )
        except ArchiveRefused as error:
            report.fail(RULE_ARCHIVE, f"{error} in {place}")
    return groups_in_tree, hits_in_tree


def scan_tree(repo: Path, rev: str, inputs: Inputs, allowances: Allowances, report: Report) -> None:
    blobs = read_blobs(repo, tree_entries(repo, rev))
    groups_in_tree, hits_in_tree = scan_blobs(blobs, "the tree", Budget(), inputs, allowances, report)
    for group in sorted(allowances.groups - groups_in_tree):
        report.fail(RULE_STALE_ALLOWANCE, f"group entry {group} permits no manifest path in the tree")
    for path, number in sorted(allowances.hits - hits_in_tree):
        report.fail(RULE_STALE_ALLOWANCE, f"hit entry {path} marker {number} matches no hit in the tree")


def scan_new_commits(repo: Path, rev: str, base: str, inputs: Inputs, allowances: Allowances, report: Report) -> None:
    merge_base = git(repo, "merge-base", base, rev).decode().strip()
    commits = git(repo, "rev-list", "--reverse", rev, f"^{base}").decode().split()
    print(f"publication-gate: {len(commits)} new commits")
    scanned = {*tree_entries(repo, merge_base), *tree_entries(repo, rev)}
    budget = Budget()
    for commit in commits:
        place = f"commit {commit[:12]}"
        metadata = git(repo, "show", "-s", "--format=%an%n%ae%n%cn%n%ce%n%B", commit)
        for number in sorted(marker_hits(metadata, inputs.markers)):
            report.fail(RULE_TREE_MARKER, f"metadata of {place}: marker {number}")
        new = [entry for entry in tree_entries(repo, commit) if entry not in scanned]
        scanned.update(new)
        scan_blobs(read_blobs(repo, new), place, budget, inputs, allowances, report)


def artifact_files(root: Path, report: Report) -> Iterator[tuple[str, tuple[str, ...], Path | None]]:
    if not root.exists():
        report.fail(RULE_ARCHIVE, f"artifact {root} is missing")
        return
    if root.is_file():
        yield root.name, (root.name, root.resolve().as_posix()), root.resolve()
        return
    resolved_root = root.resolve()

    def unreadable(error: OSError) -> None:
        report.fail(RULE_ARCHIVE, f"{root.name}/{Path(error.filename).relative_to(root).as_posix()}: cannot be read")

    for directory, dirnames, filenames in os.walk(root, onerror=unreadable, followlinks=False):
        for entry in sorted([*dirnames, *filenames]):
            path = Path(directory) / entry
            relative = path.relative_to(root).as_posix()
            mode = path.lstat().st_mode
            if stat.S_ISLNK(mode):
                try:
                    target = path.resolve(strict=False)
                except (OSError, RuntimeError):
                    report.fail(RULE_ARCHIVE, f"{root.name}/{relative}: link that cannot be resolved")
                    continue
                if target != resolved_root and resolved_root not in target.parents:
                    report.fail(RULE_ARCHIVE, f"{root.name}/{relative}: link leaves the artifact")
                    continue
                yield f"{root.name}/{relative}", (relative,), path
                continue
            if stat.S_ISDIR(mode):
                yield f"{root.name}/{relative}", (relative + "/",), None
                continue
            if not stat.S_ISREG(mode):
                report.fail(RULE_ARCHIVE, f"{root.name}/{relative}: device or special file")
                continue
            yield f"{root.name}/{relative}", (relative,), path


def scan_artifacts(roots: list[Path], inputs: Inputs, allowances: Allowances, report: Report) -> None:
    budget = Budget()
    marker_group = {marker.number: marker.group for marker in inputs.markers}
    outside_server: dict[tuple[str, int], int] = {}
    for root in roots:
        for name, sources, path in artifact_files(root, report):
            try:
                if path is None:
                    budget.take(0)
                    members: Iterable[Member] = [Member(name, sources, name.encode("utf-8", errors="surrogateescape"))]
                elif path.is_symlink():
                    budget.take(0)
                    target = os.readlink(path)
                    resolved = path.resolve().relative_to(root.resolve()).as_posix()
                    members = [
                        Member(
                            name,
                            (*sources, resolved, resolved + "/"),
                            f"{name}\n{target}".encode("utf-8", errors="surrogateescape"),
                        )
                    ]
                else:
                    budget.take(path.stat().st_size)
                    members = Scanner(budget).scan(name, path.read_bytes(), 0, sources)
                for member in members:
                    groups = manifest_groups(member.source_paths, inputs.manifest)
                    for denied in sorted(groups - allowances.groups):
                        report.fail(
                            RULE_ARTIFACT_PATH,
                            f"artifact member from a private path, group {denied}, {path_id(member.name)}",
                        )
                    shown = path_id(member.name) if groups else member.name
                    for number in sorted(marker_hits(member.text, inputs.markers)):
                        hit_group = marker_group[number]
                        if hit_group not in allowances.groups:
                            report.fail(RULE_ARTIFACT_MARKER, f"{shown}: marker {number} (group {hit_group})")
                        elif not from_server(member):
                            outside_server[(hit_group, number)] = outside_server.get((hit_group, number), 0) + 1
                            report.notice(f"artifact hit outside server.*: {shown}: marker {number}")
            except ArchiveRefused as error:
                report.fail(RULE_ARCHIVE, str(error))
            except OSError:
                report.fail(RULE_ARCHIVE, f"{name}: cannot be read")
    for (group, number), count in sorted(outside_server.items()):
        report.notice(f"artifact hits outside server.*: group {group}, marker {number}, {count} members")


def shrink_check(
    repo: Path, rev: str, base: str, allowances_path: str, inputs: Inputs, head_raw: bytes | None, report: Report
) -> None:
    merge_base = git(repo, "merge-base", base, rev).decode().strip()
    print(f"publication-gate: shrink check against merge base {merge_base}")
    if git_file(repo, merge_base, GATE_SCRIPT_PATH) is None:
        if inputs.bootstrap_sha256 is None:
            raise InputError("the merge base has no gate script, and the inputs hold no bootstrap digest")
        digest = hashlib.sha256(head_raw or b"").hexdigest()
        if digest != inputs.bootstrap_sha256:
            report.fail(RULE_BOOTSTRAP_DIGEST, "the allowance file is not the approved initial file")
        return
    base_entries = parse_allowances(git_file(repo, merge_base, allowances_path), inputs).entries
    head_entries = parse_allowances(head_raw, inputs).entries
    for entry in sorted(head_entries - base_entries):
        report.fail(RULE_ALLOWANCE_GROWTH, f"allowance entry that the merge base does not have: {entry}")


def load_inputs(args: argparse.Namespace) -> Inputs:
    if args.inputs is not None:
        if args.manifest is not None or args.markers is not None:
            raise InputError("use --inputs or --manifest with --markers, not both")
        inputs = parse_inputs_file(args.inputs)
    else:
        if args.manifest is None or args.markers is None:
            raise InputError("the gate needs --inputs, or --manifest and --markers")
        inputs = Inputs(
            parse_manifest(read_input_text(args.manifest).splitlines()),
            parse_markers(read_input_text(args.markers).splitlines()),
            None,
        )
    return inputs


def run(args: argparse.Namespace) -> int:
    repo = args.repo.resolve()
    inputs = load_inputs(args)
    if args.mode == "text":
        hits = sorted(marker_hits(sys.stdin.buffer.read(), inputs.markers))
        for number in hits:
            print(f"FAIL rule {RULE_TREE_MARKER}: text: marker {number}", file=sys.stderr)
        return 1 if hits else 0
    report = Report(inputs.markers, inputs.manifest)
    rev = git(repo, "rev-parse", "--verify", f"{args.rev}^{{commit}}").decode().strip()
    head_raw = git_file(repo, rev, args.allowances)
    allowances = parse_allowances(head_raw, inputs)
    print(
        f"publication-gate: tree {rev}, {len(inputs.manifest)} manifest entries, "
        f"{len({marker.number for marker in inputs.markers})} markers"
    )
    print(
        f"publication-gate: allowances {len(allowances.entries)} entries, "
        f"sha256 {hashlib.sha256(head_raw or b'').hexdigest()}"
    )
    if args.base:
        shrink_check(repo, rev, args.base, args.allowances, inputs, head_raw, report)
        scan_new_commits(repo, rev, args.base, inputs, allowances, report)
    else:
        print("publication-gate: no --base, so no shrink check and no scan of new commits")
    if git(repo, "cat-file", "-t", args.rev).decode().strip() == "tag":
        for number in sorted(marker_hits(git(repo, "cat-file", "tag", args.rev), inputs.markers)):
            report.fail(RULE_TREE_MARKER, f"metadata of the tag: marker {number}")
    for number in sorted(marker_hits((args.ref_name or "").encode(), inputs.markers)):
        report.fail(RULE_TREE_MARKER, f"name of the pushed ref: marker {number}")
    scan_tree(repo, rev, inputs, allowances, report)
    scan_artifacts(args.artifact, inputs, allowances, report)
    for line in report.notices:
        print(f"notice: {line}")
    for line in report.failures:
        print(f"FAIL {line}", file=sys.stderr)
    if report.failures:
        print(f"publication-gate: {len(report.failures)} failures", file=sys.stderr)
        return 1
    print("publication-gate: PASS")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mode", choices=["tree", "text"])
    parser.add_argument("--inputs", type=Path, help="one file with the [manifest], [markers] and bootstrap sections")
    parser.add_argument("--manifest", type=Path, help="manifest lines: <group> TAB <glob>")
    parser.add_argument("--markers", type=Path, help="marker lines: <number> TAB <group> TAB <i|c> TAB <text>")
    parser.add_argument("--allowances", default=ALLOWANCES_PATH, help="repository path of the allowance file")
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--rev", default="HEAD", help="the commit whose tree the gate scans")
    parser.add_argument("--ref-name", help="scan the name of the ref that a push writes")
    parser.add_argument("--base", help="scan each commit after this one and compare the allowance file")
    parser.add_argument("--artifact", type=Path, action="append", default=[], help="a build output file or directory")
    args = parser.parse_args(argv)
    try:
        return run(args)
    except InputError as error:
        print(f"publication-gate: input error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
