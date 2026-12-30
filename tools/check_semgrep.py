#!/usr/bin/env python3
"""Per-finding ratchet over Semgrep findings against a reviewed allowlist.

Findings are keyed by a stable fingerprint, not by ``(rule, path)`` counts.
Prefer Semgrep's own ``extra.fingerprint`` when present; otherwise derive a
deterministic fallback from the rule, path, message, matched source text and
usable lexical context. Equivalent block paths bind to their full-source
structural occurrence. Unrelated line insertions within the same occurrence do
not invalidate a reviewed finding. A match without distinguishing context uses
a conservative location-bound identity so relocations and swaps fail closed.
This FAILS on:

- **new**: a finding fingerprint not in the allowlist;
- **disappeared**: an allowlisted fingerprint no longer present (stale — tighten);
- **changed**: a fingerprint whose allowlisted rule/path metadata no longer
  matches the scan output;
- **expired** / **undated**: an allowlist entry past / missing a ``review_by`` date;
- **unreviewed**: an active allowlist entry with a missing/TODO reason.

Accepting a finding is a reviewed, diffable edit to the allowlist — never an
inline ``# nosemgrep`` graveyard and never a count bucket that can hide swaps.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

ALLOWLIST_DEFAULT = Path("docs/security/semgrep-allowlist.json")
_PLACEHOLDER = "TODO: review and write the acceptance rationale before commit"
_UNUSABLE_NATIVE_FINGERPRINTS = {"requires login"}


def _rule(check_id: str) -> str:
    return check_id.split(".")[-1] if check_id else check_id


def _line(result: dict, key: str) -> int:
    value = result.get(key, {}).get("line", 0)
    return int(value or 0)


def _message(result: dict) -> str:
    return str(result.get("extra", {}).get("message", ""))


def _source_span(result: dict, source_root: Path) -> tuple[bytes, int, int] | None:
    relative = Path(str(result.get("path", "")))
    if not relative.parts or relative.is_absolute() or ".." in relative.parts:
        return None
    root = source_root.resolve()
    source = (root / relative).resolve()
    try:
        source.relative_to(root)
        raw = source.read_bytes()
    except (OSError, ValueError):
        return None
    start_offset = result.get("start", {}).get("offset")
    end_offset = result.get("end", {}).get("offset")
    if not isinstance(start_offset, int) or not isinstance(end_offset, int):
        return None
    if start_offset < 0 or end_offset <= start_offset or end_offset > len(raw):
        return None
    return raw, start_offset, end_offset


def _normalized_match(result: dict, source_root: Path) -> str | None:
    reported = result.get("extra", {}).get("lines")
    if isinstance(reported, str) and reported.strip().casefold() not in _UNUSABLE_NATIVE_FINGERPRINTS:
        normalized = " ".join(reported.split())
        if normalized:
            return normalized

    span = _source_span(result, source_root)
    if span is None:
        return None
    raw, start_offset, end_offset = span
    try:
        matched = raw[start_offset:end_offset].decode("utf-8")
    except UnicodeDecodeError:
        return None
    normalized = " ".join(matched.split())
    return normalized or None


def _indent(line: str) -> int:
    expanded = line.expandtabs(8)
    return len(expanded) - len(expanded.lstrip())


def _opens_block(normalized_line: str) -> bool:
    return normalized_line.endswith((":", "{"))


def _enclosing_context(
    lines: list[str], *, match_indent: int, matched_source: str | None
) -> tuple[tuple[int, str], ...]:
    return tuple(
        (indentation, normalized)
        for _, indentation, normalized in _indexed_enclosing_context(
            lines,
            match_indent=match_indent,
            matched_source=matched_source,
        )
    )


def _indexed_enclosing_context(
    lines: list[str], *, match_indent: int, matched_source: str | None
) -> tuple[tuple[int, int, str], ...]:
    ancestors = []
    ceiling = match_indent
    for line_index in range(len(lines) - 1, -1, -1):
        line = lines[line_index]
        normalized = " ".join(line.split())
        if (
            not normalized
            or (matched_source is not None and normalized == matched_source)
            or not _opens_block(normalized)
        ):
            continue
        indentation = _indent(line)
        if indentation < ceiling:
            ancestors.append((line_index, indentation, normalized))
            ceiling = indentation
            if ceiling == 0:
                break
    return tuple(reversed(ancestors))


def _source_context(
    result: dict, source_root: Path, matched_source: str | None
) -> tuple[str, str, tuple[tuple[int, str], ...]] | None:
    span = _source_span(result, source_root)
    if span is None:
        return None
    raw, start_offset, end_offset = span
    start_line = raw.rfind(b"\n", 0, start_offset) + 1
    end_line = raw.find(b"\n", end_offset)
    if end_line < 0:
        end_line = len(raw)
    try:
        before = raw[:start_line].decode("utf-8").splitlines()
        raw_prefix = raw[start_line:start_offset].decode("utf-8")
        prefix = " ".join(raw_prefix.split())
        suffix = " ".join(raw[end_offset:end_line].decode("utf-8").split())
    except UnicodeDecodeError:
        return None
    context = (
        prefix,
        suffix,
        _enclosing_context(before, match_indent=_indent(raw_prefix), matched_source=matched_source),
    )
    return context if any(context) else None


def _context_occurrence(
    result: dict,
    source_root: Path,
    matched_source: str | None,
    source_context: tuple[str, str, tuple[tuple[int, str], ...]] | None,
) -> tuple[int, int] | None:
    if source_context is None or not source_context[2]:
        return None
    span = _source_span(result, source_root)
    if span is None:
        return None
    raw, start_offset, _ = span
    start_line = raw.rfind(b"\n", 0, start_offset) + 1
    try:
        lines = raw.decode("utf-8").splitlines()
        before = raw[:start_line].decode("utf-8").splitlines()
        raw_prefix = raw[start_line:start_offset].decode("utf-8")
    except UnicodeDecodeError:
        return None

    indexed_ancestors = _indexed_enclosing_context(
        before,
        match_indent=_indent(raw_prefix),
        matched_source=matched_source,
    )
    if not indexed_ancestors:
        return None
    current_block_line = indexed_ancestors[-1][0]
    target_path = source_context[2]
    equivalent_blocks = []
    for line_index, line in enumerate(lines):
        normalized = " ".join(line.split())
        if not normalized or not _opens_block(normalized):
            continue
        indentation = _indent(line)
        candidate_path = (
            *_enclosing_context(
                lines[:line_index],
                match_indent=indentation,
                matched_source=matched_source,
            ),
            (indentation, normalized),
        )
        if candidate_path == target_path:
            equivalent_blocks.append(line_index)

    try:
        return equivalent_blocks.index(current_block_line), len(equivalent_blocks)
    except ValueError:
        return None


def _fallback_fingerprint(
    rule: str,
    path: str,
    start_line: int,
    end_line: int,
    message: str,
) -> str:
    payload = {
        "version": 1,
        "rule": rule,
        "path": path,
        "start_line": start_line,
        "end_line": end_line,
        "message": message,
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
    return f"semgrep-fallback-sha256:{digest}"


def _anchored_fallback_fingerprint(
    rule: str,
    path: str,
    message: str,
    matched_source: str,
    *,
    anchor_kind: str,
    anchor: object,
) -> str:
    payload = {
        "version": 3,
        "rule": rule,
        "path": path,
        "message": message,
        "matched_source": matched_source,
        "anchor_kind": anchor_kind,
        "anchor": anchor,
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
    return f"semgrep-fallback-sha256:{digest}"


def _integer_coordinate(result: dict, endpoint: str, field: str) -> int | None:
    value = result.get(endpoint, {}).get(field)
    return value if isinstance(value, int) else None


def _line_anchor(result: dict) -> tuple[int | None, int | None, int | None, int | None]:
    return (
        _integer_coordinate(result, "start", "line"),
        _integer_coordinate(result, "start", "col"),
        _integer_coordinate(result, "end", "line"),
        _integer_coordinate(result, "end", "col"),
    )


def _offset_anchor(result: dict) -> tuple[int | None, int | None, int | None, int | None, int | None, int | None]:
    return (
        *_line_anchor(result),
        _integer_coordinate(result, "start", "offset"),
        _integer_coordinate(result, "end", "offset"),
    )


def _usable_line_anchor(anchor: tuple[int | None, int | None, int | None, int | None]) -> bool:
    start_line, _, end_line, _ = anchor
    return start_line is not None and start_line > 0 and end_line is not None and end_line >= start_line


def _usable_offset_anchor(
    anchor: tuple[int | None, int | None, int | None, int | None, int | None, int | None],
) -> bool:
    start_offset, end_offset = anchor[-2:]
    return start_offset is not None and start_offset >= 0 and end_offset is not None and end_offset > start_offset


def _native_fingerprint(result: dict) -> str | None:
    semgrep_fingerprint = result.get("extra", {}).get("fingerprint")
    if not isinstance(semgrep_fingerprint, str) or not semgrep_fingerprint.strip():
        return None
    normalized = semgrep_fingerprint.strip()
    return None if normalized.casefold() in _UNUSABLE_NATIVE_FINGERPRINTS else normalized


def _fingerprint(result: dict, fallback: str) -> str:
    return _native_fingerprint(result) or fallback


def parse_semgrep(report: dict, source_root: Path = Path(".")) -> list[dict]:
    prepared: list[dict] = []
    for result in report.get("results", []):
        matched_source = _normalized_match(result, source_root)
        prepared.append(
            {
                "result": result,
                "rule": _rule(result.get("check_id", "")),
                "path": str(result.get("path", "")),
                "start_line": _line(result, "start"),
                "end_line": _line(result, "end"),
                "message": _message(result),
                "matched_source": matched_source,
                "source_context": _source_context(result, source_root, matched_source),
            }
        )
        prepared[-1]["context_occurrence"] = _context_occurrence(
            result,
            source_root,
            matched_source,
            prepared[-1]["source_context"],
        )
    prepared.sort(
        key=lambda row: (
            row["rule"],
            row["path"],
            row["message"],
            row["matched_source"] or "",
            row["source_context"] or (),
            row["context_occurrence"] or (),
            row["start_line"],
            row["end_line"],
        )
    )

    context_counts = Counter(
        (row["rule"], row["path"], row["message"], row["matched_source"], row["source_context"])
        for row in prepared
        if row["matched_source"] is not None and row["source_context"] is not None
    )
    scoped_context_counts = Counter(
        (
            row["rule"],
            row["path"],
            row["message"],
            row["matched_source"],
            row["source_context"],
            row["context_occurrence"],
        )
        for row in prepared
        if row["matched_source"] is not None
        and row["source_context"] is not None
        and row["context_occurrence"] is not None
    )
    ambiguous = [
        row
        for row in prepared
        if row["matched_source"] is not None
        and (
            row["source_context"] is None
            or (
                context_counts[
                    (
                        row["rule"],
                        row["path"],
                        row["message"],
                        row["matched_source"],
                        row["source_context"],
                    )
                ]
                > 1
                and (
                    row["context_occurrence"] is None
                    or scoped_context_counts[
                        (
                            row["rule"],
                            row["path"],
                            row["message"],
                            row["matched_source"],
                            row["source_context"],
                            row["context_occurrence"],
                        )
                    ]
                    > 1
                )
            )
        )
    ]
    line_counts = Counter(
        (row["rule"], row["path"], row["message"], row["matched_source"], _line_anchor(row["result"]))
        for row in ambiguous
        if _usable_line_anchor(_line_anchor(row["result"]))
    )
    offset_counts = Counter(
        (row["rule"], row["path"], row["message"], row["matched_source"], _offset_anchor(row["result"]))
        for row in ambiguous
        if _usable_offset_anchor(_offset_anchor(row["result"]))
    )

    findings: list[dict] = []
    for row in prepared:
        source_key = (row["rule"], row["path"], row["message"], row["matched_source"])
        context_key = (*source_key, row["source_context"])
        scoped_context_key = (*context_key, row["context_occurrence"])
        line_key = (*source_key, _line_anchor(row["result"]))
        offset_key = (*source_key, _offset_anchor(row["result"]))
        if row["matched_source"] is None:
            fallback = _fallback_fingerprint(
                row["rule"],
                row["path"],
                row["start_line"],
                row["end_line"],
                row["message"],
            )
        elif (
            row["source_context"] is not None
            and context_counts[context_key] == 1
            and (row["context_occurrence"] is None or row["context_occurrence"][1] == 1)
        ):
            fallback = _anchored_fallback_fingerprint(
                row["rule"],
                row["path"],
                row["message"],
                row["matched_source"],
                anchor_kind="context",
                anchor=row["source_context"],
            )
        elif (
            row["source_context"] is not None
            and row["context_occurrence"] is not None
            and scoped_context_counts[scoped_context_key] == 1
        ):
            fallback = _anchored_fallback_fingerprint(
                row["rule"],
                row["path"],
                row["message"],
                row["matched_source"],
                anchor_kind="context-occurrence",
                anchor=(row["source_context"], row["context_occurrence"][0]),
            )
        elif _usable_line_anchor(_line_anchor(row["result"])) and line_counts[line_key] == 1:
            fallback = _anchored_fallback_fingerprint(
                row["rule"],
                row["path"],
                row["message"],
                row["matched_source"],
                anchor_kind="location",
                anchor=_line_anchor(row["result"]),
            )
        elif _usable_offset_anchor(_offset_anchor(row["result"])) and offset_counts[offset_key] == 1:
            fallback = _anchored_fallback_fingerprint(
                row["rule"],
                row["path"],
                row["message"],
                row["matched_source"],
                anchor_kind="byte-location",
                anchor=_offset_anchor(row["result"]),
            )
        elif _native_fingerprint(row["result"]) is None:
            raise ValueError(
                "Semgrep fallback identity is ambiguous: identical findings share source, context, and location"
            )
        else:
            fallback = _anchored_fallback_fingerprint(
                row["rule"],
                row["path"],
                row["message"],
                row["matched_source"],
                anchor_kind="native-fingerprint",
                anchor=_native_fingerprint(row["result"]),
            )
        findings.append(
            {
                "fingerprint": _fingerprint(row["result"], fallback),
                "fallback_fingerprint": fallback,
                "rule": row["rule"],
                "path": row["path"],
            }
        )
    for identity_field in ("fingerprint", "fallback_fingerprint"):
        identities = Counter(finding[identity_field] for finding in findings)
        if any(count > 1 for count in identities.values()):
            raise ValueError(f"Semgrep {identity_field} is ambiguous: multiple findings share one identity")
    return sorted(findings, key=_finding_sort_key)


def load_allow(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return json.loads(path.read_text(encoding="utf-8")).get("allow", [])


def _finding_sort_key(finding: dict) -> tuple[str, str, str]:
    return (str(finding.get("rule", "")), str(finding.get("path", "")), str(finding.get("fingerprint", "")))


def _format_entry(entry: dict) -> str:
    return f"{entry.get('rule', '?')}  {entry.get('path', '?')}  [{entry.get('fingerprint', '?')}]"


def _unreviewed_reason(reason: object) -> bool:
    if not isinstance(reason, str) or not reason.strip():
        return True
    stripped = reason.strip()
    if stripped.startswith(_PLACEHOLDER) or stripped.startswith("TODO:"):
        return True
    return stripped.casefold() in {"placeholder", "tbd", "n/a", "na", "xxx"}


def evaluate(found: list[dict], allow: list[dict], today: _dt.date) -> dict:
    found_by_fp = {}
    for finding in found:
        found_by_fp[finding["fingerprint"]] = finding
        found_by_fp.setdefault(finding["fallback_fingerprint"], finding)
    allow_by_fp = {a["fingerprint"]: a for a in allow}
    allow_keys = set(allow_by_fp)

    new = sorted(
        (
            finding
            for finding in found
            if finding["fingerprint"] not in allow_keys and finding["fallback_fingerprint"] not in allow_keys
        ),
        key=_finding_sort_key,
    )
    disappeared = sorted((allow_by_fp[k] for k in allow_keys if k not in found_by_fp), key=_finding_sort_key)
    changed = sorted(
        (
            allow_by_fp[k]
            for k in allow_keys
            if k in found_by_fp
            if allow_by_fp[k].get("rule") != found_by_fp[k].get("rule")
            or allow_by_fp[k].get("path") != found_by_fp[k].get("path")
        ),
        key=_finding_sort_key,
    )
    expired, undated, unreviewed = [], [], []
    for entry in allow_by_fp.values():
        rb = entry.get("review_by")
        try:
            if not rb or _dt.date.fromisoformat(rb) < today:
                (undated if not rb else expired).append(entry)
        except ValueError:
            undated.append(entry)
        if _unreviewed_reason(entry.get("reason")):
            unreviewed.append(entry)
    return {
        "new": new,
        "disappeared": disappeared,
        "changed": changed,
        "expired": sorted(expired, key=_finding_sort_key),
        "undated": sorted(undated, key=_finding_sort_key),
        "unreviewed": sorted(unreviewed, key=_finding_sort_key),
        "ok": not (new or disappeared or changed or expired or undated or unreviewed),
    }


def cmd_check(args) -> int:
    report = (
        json.loads(Path(args.semgrep_json).read_text(encoding="utf-8")) if args.semgrep_json else json.load(sys.stdin)
    )
    found = parse_semgrep(report)
    allow = load_allow(Path(args.allowlist))
    today = _dt.date.fromisoformat(args.today) if args.today else _dt.date.today()
    v = evaluate(found, allow, today)

    if v["ok"]:
        print(f"[semgrep-gate] {len(found)} finding(s), all reviewed and within review_by.")
        return 0
    if v["new"]:
        print(f"[semgrep-gate] {len(v['new'])} NEW finding(s) not in the allowlist:", file=sys.stderr)
        for entry in v["new"]:
            print(f"  + {_format_entry(entry)}", file=sys.stderr)
    if v["disappeared"]:
        print(
            f"[semgrep-gate] {len(v['disappeared'])} allowlisted finding(s) no longer present (stale — tighten):",
            file=sys.stderr,
        )
        for entry in v["disappeared"]:
            print(f"  - {_format_entry(entry)}", file=sys.stderr)
    if v["changed"]:
        print(
            f"[semgrep-gate] {len(v['changed'])} allowlisted finding(s) changed rule/path metadata:",
            file=sys.stderr,
        )
        for entry in v["changed"]:
            print(f"  ~ {_format_entry(entry)}", file=sys.stderr)
    if v["expired"] or v["undated"]:
        for entry in v["expired"] + v["undated"]:
            print(f"  ! {_format_entry(entry)}  (review_by expired/missing)", file=sys.stderr)
    if v["unreviewed"]:
        print(
            f"[semgrep-gate] {len(v['unreviewed'])} allowlisted finding(s) missing a real review reason:",
            file=sys.stderr,
        )
        for entry in v["unreviewed"]:
            print(f"  ? {_format_entry(entry)}", file=sys.stderr)
    print(
        "  -> fix the finding, or run `make audit-semgrep-update` and write a real reason + review_by.", file=sys.stderr
    )
    return 1


def cmd_update(args) -> int:
    report = (
        json.loads(Path(args.semgrep_json).read_text(encoding="utf-8")) if args.semgrep_json else json.load(sys.stdin)
    )
    found = parse_semgrep(report)
    path = Path(args.allowlist)
    existing = load_allow(path)
    prev_by_fp = {
        a["fingerprint"]: a for a in existing if isinstance(a.get("fingerprint"), str) and a["fingerprint"].strip()
    }
    legacy_prev_by_rule_path = {(a.get("rule"), a.get("path")): a for a in existing if "fingerprint" not in a}
    default_review = _dt.date.fromisoformat(args.today) if args.today else _dt.date.today()
    default_review = default_review.replace(
        year=default_review.year + (1 if default_review.month <= 6 else 0)
    ).isoformat()
    allow = []
    for finding in found:
        e = (
            prev_by_fp.get(finding["fingerprint"])
            or prev_by_fp.get(finding["fallback_fingerprint"])
            or legacy_prev_by_rule_path.get((finding["rule"], finding["path"]))
            or {}
        )
        allow.append(
            {
                "fingerprint": finding["fingerprint"],
                "rule": finding["rule"],
                "path": finding["path"],
                "reason": e.get("reason", _PLACEHOLDER),
                "review_by": e.get("review_by", default_review),
            }
        )
    readme = (
        json.loads(path.read_text(encoding="utf-8")).get("_README") if path.exists() else "Reviewed Semgrep findings."
    )
    path.write_text(
        json.dumps({"_README": readme, "allow": allow}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    placeholders = sum(1 for a in allow if _unreviewed_reason(a.get("reason")))
    print(
        f"[semgrep-gate] re-baselined {path} with {len(allow)} finding(s)"
        + (f"; {placeholders} need a real reason before commit." if placeholders else ".")
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--semgrep-json", help="semgrep --json output (default: stdin)")
    ap.add_argument("--allowlist", default=str(ALLOWLIST_DEFAULT))
    ap.add_argument("--today", help="override today (YYYY-MM-DD) for testing")
    ap.add_argument("--update", action="store_true", help="re-baseline the allowlist from the report")
    args = ap.parse_args(argv)
    return cmd_update(args) if args.update else cmd_check(args)


if __name__ == "__main__":
    raise SystemExit(main())
