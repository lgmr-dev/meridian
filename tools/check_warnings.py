#!/usr/bin/env python3
"""Fail CI surfaces that emit warnings outside the reviewed baseline."""

from __future__ import annotations

import argparse
import json
import os
import re
import select
import shlex
import subprocess
import sys
from collections import Counter
from pathlib import Path
from typing import Any

DEFAULT_BASELINE = Path("docs/ci/warning-baseline.json")
SCHEMA_VERSION = 1

ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
ESLINT_WARNING_RE = re.compile(r"^\s*(?P<loc>\d+:\d+)\s+warning\s+(?P<message>.+?)(?:\s{2,}(?P<rule>[@\w/-]+))?$")
GENERIC_WARNING_RE = re.compile(r"^(?P<message>(?:Warning|warning)(?:\[[^\]]+\])?:\s+.+)$")
NODE_WARNING_RE = re.compile(r"^\(node:\d+\)\s+(?P<category>[\w.]*Warning|Warning):\s+(?P<message>.+)$")
PYTHON_WARNING_RE = re.compile(r"^\s*(?P<path>.+?):(?P<line>\d+):\s+(?P<category>[\w.]*Warning):\s+(?P<message>.+)$")
VITE_WARNING_RE = re.compile(r"^\(!\)\s+(?P<message>.+)$")
FILE_URL_PATH_RE = re.compile(r"\bfile:///(?:[^\s'\"<>|]+/)+[^\s'\"<>|):,]+")
POSIX_ABS_PATH_RE = re.compile(r"(?<![\w:>])/(?:[^/\s'\"<>|^$*?+(){}\[\]]+/)+[^/\s'\"<>|^$*?+(){}\[\]:,]+")
WINDOWS_ABS_PATH_RE = re.compile(r"\b[A-Za-z]:\\(?:[^\\\s'\"<>|]+\\)+[^\\\s'\"<>|):,]+")
HEX_ADDRESS_RE = re.compile(r"\b0x[0-9a-fA-F]+\b")
LONG_HEX_RE = re.compile(r"\b[0-9a-fA-F]{12,}\b")
LOCALHOST_PORT_RE = re.compile(r"\b(?P<host>localhost|127\.0\.0\.1):\d+\b")
VOLATILE_LABEL_RE = re.compile(
    r"\b(?P<label>attempt|count|counter|pid|port|process|retry|run|seed|thread|worker)"
    r"(?P<sep>\s*[:=#-]?\s*)\d+\b",
    re.IGNORECASE,
)
COUNT_RE = re.compile(r"\b\d+\s+(?P<noun>chunks?|errors?|files?|modules?|tests?|warnings?)\b", re.IGNORECASE)
DURATION_RE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:milliseconds|millisecond|msecs?|secs?|seconds?|ms)\b", re.IGNORECASE)
REPO_RELATIVE_PATH_PREFIXES = (
    ".github/",
    "desktop/",
    "docs/",
    "public/",
    "server/",
    "src/",
    "tests/",
    "tools/",
)


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


def normalize_text(text: str, repo_root: Path) -> str:
    normalized = strip_ansi(text).replace(os.fspath(repo_root), "<repo>")
    normalized = re.sub(r"\(node:\d+\)", "(node:<pid>)", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def normalize_message(message: str, repo_root: Path) -> str:
    normalized = normalize_text(message, repo_root)
    normalized = FILE_URL_PATH_RE.sub("file://<abs-path>", normalized)
    normalized = WINDOWS_ABS_PATH_RE.sub("<abs-path>", normalized)
    normalized = POSIX_ABS_PATH_RE.sub("<abs-path>", normalized)
    normalized = LOCALHOST_PORT_RE.sub(r"\g<host>:<port>", normalized)
    normalized = HEX_ADDRESS_RE.sub("0x<hex>", normalized)
    normalized = LONG_HEX_RE.sub("<hash>", normalized)
    normalized = VOLATILE_LABEL_RE.sub(r"\g<label>\g<sep><num>", normalized)
    normalized = COUNT_RE.sub(r"<count> \g<noun>", normalized)
    normalized = DURATION_RE.sub("<duration>", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def normalize_path(pathish: str, repo_root: Path) -> str:
    normalized = normalize_text(pathish, repo_root)
    prefix = "<repo>/"
    if normalized.startswith(prefix):
        normalized = normalized.removeprefix(prefix)
    normalized = re.sub(r"\.venv/lib/python\d+\.\d+/", ".venv/lib/python<version>/", normalized)
    venv_pos = normalized.find(".venv/lib/python<version>/")
    if venv_pos > 0:
        normalized = normalized[venv_pos:]
    normalized_posix = normalized.replace("\\", "/")
    for path_prefix in REPO_RELATIVE_PATH_PREFIXES:
        if normalized_posix.startswith(path_prefix):
            return normalized_posix
        marker = f"/{path_prefix}"
        marker_pos = normalized_posix.find(marker)
        while marker_pos >= 0:
            candidate = normalized_posix[marker_pos + 1 :]
            if (repo_root / candidate).exists():
                return candidate
            marker_pos = normalized_posix.find(marker, marker_pos + 1)
    return normalized


def looks_like_file_header(line: str, repo_root: Path) -> bool:
    stripped = line.strip()
    if not stripped or stripped.startswith(("(", "[", "{")) or " " in stripped:
        return False
    normalized = normalize_path(stripped, repo_root)
    return bool(Path(normalized).suffix)


def extract_warnings(output: str, repo_root: Path) -> Counter[str]:
    warnings: Counter[str] = Counter()
    current_file: str | None = None

    for raw_line in output.splitlines():
        line = strip_ansi(raw_line).rstrip()
        stripped = line.strip()
        if not stripped:
            continue

        if looks_like_file_header(line, repo_root):
            current_file = normalize_path(stripped, repo_root)

        eslint_match = ESLINT_WARNING_RE.match(line)
        if eslint_match and current_file:
            loc = eslint_match.group("loc")
            rule = eslint_match.group("rule") or "<no-rule>"
            message = normalize_message(eslint_match.group("message"), repo_root)
            warnings[f"eslint|{current_file}|{loc}|{rule}|{message}"] += 1
            continue

        python_match = PYTHON_WARNING_RE.match(line)
        if python_match:
            path = normalize_path(python_match.group("path"), repo_root)
            line_no = python_match.group("line")
            category = python_match.group("category")
            message = normalize_message(python_match.group("message"), repo_root)
            warnings[f"python|{path}|{line_no}|{category}|{message}"] += 1
            continue

        node_match = NODE_WARNING_RE.match(line)
        if node_match:
            category = node_match.group("category")
            message = normalize_message(node_match.group("message"), repo_root)
            warnings[f"node|{category}|{message}"] += 1
            continue

        vite_match = VITE_WARNING_RE.match(line)
        if vite_match:
            message = normalize_message(vite_match.group("message"), repo_root)
            warnings[f"vite|{message}"] += 1
            continue

        generic_match = GENERIC_WARNING_RE.match(stripped)
        if generic_match:
            message = normalize_message(generic_match.group("message"), repo_root)
            warnings[f"generic|{message}"] += 1

    return warnings


def load_baseline(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"schema_version": SCHEMA_VERSION, "surfaces": {}}
    with path.open(encoding="utf-8") as fh:
        data = json.load(fh)
    if data.get("schema_version") != SCHEMA_VERSION:
        raise SystemExit(f"{path}: unsupported schema_version {data.get('schema_version')!r}")
    if not isinstance(data.get("surfaces"), dict):
        raise SystemExit(f"{path}: expected top-level 'surfaces' object")
    return data


def save_baseline(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, sort_keys=True)
        fh.write("\n")


def allowed_for_surface(data: dict[str, Any], surface: str) -> dict[str, int | str]:
    surface_data = data.get("surfaces", {}).get(surface, {})
    allowed = surface_data.get("allowed", {})
    if not isinstance(allowed, dict):
        raise SystemExit(f"baseline surface {surface!r}: expected 'allowed' object")
    parsed: dict[str, int | str] = {}
    for fingerprint, count in allowed.items():
        if count == "*":
            parsed[fingerprint] = count
            continue
        if not isinstance(count, int) or count < 0:
            raise SystemExit(f"baseline surface {surface!r}: invalid count for {fingerprint!r}: {count!r}")
        parsed[fingerprint] = count
    return parsed


def compare_warnings(
    observed: Counter[str], allowed: dict[str, int | str]
) -> tuple[list[tuple[str, int, int | str]], list[tuple[str, int, int]]]:
    unexpected: list[tuple[str, int, int | str]] = []
    resolved: list[tuple[str, int, int]] = []

    for fingerprint, count in observed.items():
        allowed_count = allowed.get(fingerprint, 0)
        if allowed_count == "*":
            continue
        if count > allowed_count:
            unexpected.append((fingerprint, count, allowed_count))

    for fingerprint, allowed_count in allowed.items():
        if allowed_count == "*":
            continue
        observed_count = observed.get(fingerprint, 0)
        if observed_count < allowed_count:
            resolved.append((fingerprint, observed_count, allowed_count))

    unexpected.sort(key=lambda item: item[0])
    resolved.sort(key=lambda item: item[0])
    return unexpected, resolved


_stdout_dead = False


def _emit(text: str) -> None:
    global _stdout_dead
    if _stdout_dead:
        return
    try:
        fd = sys.stdout.fileno()
    except (AttributeError, OSError, ValueError):
        try:
            sys.stdout.write(text)
        except (BrokenPipeError, BlockingIOError):
            _stdout_dead = True
        return
    data = text.encode(sys.stdout.encoding or "utf-8", "replace")
    while data:
        try:
            data = data[os.write(fd, data) :]
        except BlockingIOError:
            select.select([], [fd], [])
        except OSError:
            _stdout_dead = True
            return


def run_command(command: list[str]) -> tuple[int, str]:
    proc = subprocess.Popen(
        command,
        stderr=subprocess.STDOUT,
        stdout=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    captured: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        captured.append(line)
        _emit(line)
    return proc.wait(), "".join(captured)


def print_unexpected(surface: str, unexpected: list[tuple[str, int, int | str]], baseline: Path) -> None:
    print(f"[warning-gate] {surface}: {len(unexpected)} unexpected warning fingerprint(s).", file=sys.stderr)
    for fingerprint, observed, allowed in unexpected[:30]:
        print(f"  observed={observed} allowed={allowed} {fingerprint}", file=sys.stderr)
    if len(unexpected) > 30:
        print(f"  ... {len(unexpected) - 30} more", file=sys.stderr)
    print(
        f"[warning-gate] Review the output. If intentional, update {baseline} with --update and document why.",
        file=sys.stderr,
    )


def print_prune_refusal(surface: str, unexpected: list[tuple[str, int, int | str]], baseline: Path) -> None:
    print(
        f"[warning-gate] {surface}: --prune refused because observed output has new warning fingerprints. "
        "Review them with --update before pruning resolved entries.",
        file=sys.stderr,
    )
    print_unexpected(surface, unexpected, baseline)


def _write_surface_allowed(
    data: dict[str, Any],
    surface: str,
    command: list[str],
    allowed: dict[str, int | str],
) -> None:
    surfaces = data.setdefault("surfaces", {})
    surface_data = surfaces.get(surface, {})
    if not isinstance(surface_data, dict):
        surface_data = {}
    surface_data["command"] = shlex.join(command)
    surface_data["allowed"] = {fingerprint: allowed[fingerprint] for fingerprint in sorted(allowed)}
    surfaces[surface] = surface_data


def update_surface(
    data: dict[str, Any],
    surface: str,
    command: list[str],
    observed: Counter[str],
) -> None:
    existing_allowed = allowed_for_surface(data, surface)
    allowed: dict[str, int | str] = dict(existing_allowed)
    for fingerprint, count in observed.items():
        allowed_count = existing_allowed.get(fingerprint)
        if allowed_count == "*":
            continue
        if isinstance(allowed_count, int):
            allowed[fingerprint] = max(allowed_count, count)
        else:
            allowed[fingerprint] = count

    _write_surface_allowed(data, surface, command, allowed)


def prune_surface(
    data: dict[str, Any],
    surface: str,
    command: list[str],
    observed: Counter[str],
) -> None:
    existing_allowed = allowed_for_surface(data, surface)
    allowed: dict[str, int | str] = {}
    for fingerprint, allowed_count in existing_allowed.items():
        observed_count = observed.get(fingerprint, 0)
        if not observed_count:
            continue
        if allowed_count == "*":
            allowed[fingerprint] = allowed_count
        else:
            allowed[fingerprint] = min(allowed_count, observed_count)

    _write_surface_allowed(data, surface, command, allowed)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE)
    parser.add_argument("--surface", required=True, help="Stable surface name, e.g. check, test-be, test-fe, build")
    parser.add_argument(
        "--update",
        action="store_true",
        help="Add newly observed fingerprints/count increases to this surface's baseline without removing entries",
    )
    parser.add_argument(
        "--prune",
        action="store_true",
        help="Remove resolved fingerprints and tighten decreased counts without adding new entries",
    )
    parser.add_argument("command", nargs=argparse.REMAINDER, help="Command to run after --")
    args = parser.parse_args(argv)
    if args.command[:1] == ["--"]:
        args.command = args.command[1:]
    if not args.command:
        parser.error("missing command after --")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path.cwd().resolve()
    baseline = load_baseline(args.baseline)

    return_code, output = run_command(args.command)
    observed = extract_warnings(output, repo_root)

    if args.update or args.prune:
        if return_code != 0:
            print(
                f"[warning-gate] {args.surface}: command exited {return_code}; baseline was not updated.",
                file=sys.stderr,
            )
            return return_code
        if args.prune and not args.update:
            allowed = allowed_for_surface(baseline, args.surface)
            unexpected, _resolved = compare_warnings(observed, allowed)
            if unexpected:
                print_prune_refusal(args.surface, unexpected, args.baseline)
                return 1 if return_code == 0 else return_code
        if args.update:
            update_surface(baseline, args.surface, args.command, observed)
        if args.prune:
            prune_surface(baseline, args.surface, args.command, observed)
        save_baseline(args.baseline, baseline)
        action = "updated"
        if args.update and args.prune:
            action = "updated and pruned"
        elif args.prune:
            action = "pruned"
        _emit(
            f"[warning-gate] {args.surface}: {action} {sum(observed.values())} warning occurrence(s) "
            f"across {len(observed)} fingerprint(s) in {args.baseline}.\n"
        )
        return return_code

    allowed = allowed_for_surface(baseline, args.surface)
    unexpected, resolved = compare_warnings(observed, allowed)
    if unexpected:
        print_unexpected(args.surface, unexpected, args.baseline)
        return 1 if return_code == 0 else return_code

    if observed:
        _emit(
            f"[warning-gate] {args.surface}: {sum(observed.values())} warning occurrence(s) "
            f"matched the reviewed baseline.\n"
        )
    else:
        _emit(f"[warning-gate] {args.surface}: no warning output observed.\n")

    if resolved:
        print(
            f"[warning-gate] {args.surface}: {len(resolved)} baseline fingerprint(s) were not observed; "
            "tighten the baseline with --prune after reviewing the removal.",
            file=sys.stderr,
        )
        return 1 if return_code == 0 else return_code
    return return_code


def _exit_with_verdict(code: int) -> None:
    try:
        sys.stdout.flush()
    except (BrokenPipeError, BlockingIOError):
        pass
    sys.exit(code)


if __name__ == "__main__":
    _exit_with_verdict(main())
