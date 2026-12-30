#!/usr/bin/env python3
"""Ratchet gate over osv-scanner findings against a reviewed allowlist.

osv-scanner reports *every* known advisory in the lock files; almost all of ours
are unavoidable Tauri 2 / GTK3-rs Linux-desktop transitives. A blanket "ignore"
would hide a genuinely new, fixable vulnerability. Instead this is a ratchet,
exactly like ``tools/check_warnings.py``:

- Parse osv-scanner JSON into findings keyed by (id, ecosystem, package, version).
- Compare against ``docs/security/vuln-allowlist.json``.
- FAIL on:
  - **new**: a finding not in the allowlist (the whole point — catch new vulns).
  - **disappeared**: an allowlist entry no longer found (stale list -> re-review).
  - **expired**: an allowlist entry past its ``review_by`` date (force periodic
    re-review of "accepted" risk).
  - **unreviewed**: an allowlist entry with an empty or generated TODO reason.
- PASS only when the found set == the allowlisted set and every active entry is
  dated and reviewed with a real reason.

``--update`` re-baselines the allowlist from the current scan, preserving the
``reason``/``review_by`` of entries that persist (new entries get a placeholder
reason that MUST be edited before commit). This mirrors the warning ratchet's
``--update``/``--prune`` ergonomics so accepting a new advisory is a reviewed,
diffable change — never a silent CLI flag.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import sys
from pathlib import Path

ALLOWLIST_DEFAULT = Path("docs/security/vuln-allowlist.json")
_PLACEHOLDER = "TODO: review this advisory and write the acceptance rationale before commit"


def _key(finding: dict) -> tuple[str, str, str, str]:
    return (
        str(finding.get("id")),
        str(finding.get("ecosystem")),
        str(finding.get("package")),
        str(finding.get("version")),
    )


def parse_osv(osv: dict) -> list[dict]:
    findings: dict[tuple, dict] = {}
    for result in osv.get("results", []):
        source = result.get("source", {}).get("path", "")
        for pkg in result.get("packages", []):
            package = pkg.get("package", {})
            for vuln in pkg.get("vulnerabilities", []):
                ids = [vuln.get("id")] + list(vuln.get("aliases", []))
                for vid in filter(None, ids):
                    finding = {
                        "id": vid,
                        "ecosystem": package.get("ecosystem", ""),
                        "package": package.get("name", ""),
                        "version": package.get("version", ""),
                        "source": source,
                    }
                    findings[_key(finding)] = finding
    return sorted(findings.values(), key=_key)


def load_allowlist(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return json.loads(path.read_text(encoding="utf-8")).get("allow", [])


def _unreviewed_reason(reason: object) -> bool:
    if not isinstance(reason, str) or not reason.strip():
        return True
    stripped = reason.strip()
    if stripped.startswith(_PLACEHOLDER) or stripped.startswith("TODO:"):
        return True
    return stripped.casefold() in {"placeholder", "tbd", "n/a", "na", "xxx"}


def evaluate(found: list[dict], allow: list[dict], today: _dt.date) -> dict:
    found_keys = {_key(f) for f in found}
    allow_by_key = {_key(a): a for a in allow}
    allow_keys = set(allow_by_key)

    new = sorted(found_keys - allow_keys)
    disappeared = sorted(allow_keys - found_keys)
    expired = []
    undated = []
    unreviewed = []
    for key, entry in allow_by_key.items():
        rb = entry.get("review_by")
        if not rb:
            undated.append(key)
        else:
            try:
                if _dt.date.fromisoformat(rb) < today:
                    expired.append(key)
            except ValueError:
                undated.append(key)
        if _unreviewed_reason(entry.get("reason")):
            unreviewed.append(key)
    return {
        "new": new,
        "disappeared": disappeared,
        "expired": sorted(expired),
        "undated": sorted(undated),
        "unreviewed": sorted(unreviewed),
        "ok": not (new or disappeared or expired or undated or unreviewed),
    }


def _detail(found: list[dict], key: tuple) -> str:
    for f in found:
        if _key(f) == key:
            return f"{key[2]} {key[3]} ({key[1]}) {key[0]}  in {f.get('source', '?')}"
    return f"{key[2]} {key[3]} ({key[1]}) {key[0]}"


def cmd_check(args) -> int:
    osv = json.loads(Path(args.osv_json).read_text(encoding="utf-8")) if args.osv_json else json.load(sys.stdin)
    found = parse_osv(osv)
    allow = load_allowlist(Path(args.allowlist))
    today = _dt.date.fromisoformat(args.today) if args.today else _dt.date.today()
    verdict = evaluate(found, allow, today)

    if verdict["ok"]:
        print(f"[vuln-gate] {len(found)} known advisory finding(s), all reviewed and within review_by.")
        return 0

    if verdict["new"]:
        print(
            f"[vuln-gate] {len(verdict['new'])} NEW dependency vulnerability finding(s) not in the allowlist:",
            file=sys.stderr,
        )
        for key in verdict["new"]:
            print(f"  + {_detail(found, key)}", file=sys.stderr)
        print("  -> fix the dependency, or (if genuinely unavoidable) run `make audit-vulns-update`,", file=sys.stderr)
        print("     write a real reason + review_by, and commit docs/security/vuln-allowlist.json.", file=sys.stderr)
    if verdict["disappeared"]:
        print(
            f"[vuln-gate] {len(verdict['disappeared'])} allowlisted finding(s) no longer present (stale — re-baseline):",
            file=sys.stderr,
        )
        for key in verdict["disappeared"]:
            print(f"  - {key[2]} {key[3]} ({key[1]}) {key[0]}", file=sys.stderr)
    if verdict["expired"]:
        print(
            f"[vuln-gate] {len(verdict['expired'])} allowlisted finding(s) past review_by (re-review required):",
            file=sys.stderr,
        )
        for key in verdict["expired"]:
            print(f"  ! {key[2]} {key[3]} ({key[1]}) {key[0]}", file=sys.stderr)
    if verdict["undated"]:
        print(
            f"[vuln-gate] {len(verdict['undated'])} allowlist entr(y/ies) missing a valid review_by date:",
            file=sys.stderr,
        )
        for key in verdict["undated"]:
            print(f"  ? {key[2]} {key[3]} ({key[1]}) {key[0]}", file=sys.stderr)
    if verdict["unreviewed"]:
        print(
            f"[vuln-gate] {len(verdict['unreviewed'])} allowlist entr(y/ies) missing a real review reason:",
            file=sys.stderr,
        )
        for key in verdict["unreviewed"]:
            print(f"  ? {key[2]} {key[3]} ({key[1]}) {key[0]}", file=sys.stderr)
    return 1


def cmd_update(args) -> int:
    osv = json.loads(Path(args.osv_json).read_text(encoding="utf-8")) if args.osv_json else json.load(sys.stdin)
    found = parse_osv(osv)
    path = Path(args.allowlist)
    existing = {_key(a): a for a in load_allowlist(path)}
    default_review = args.today and _dt.date.fromisoformat(args.today) or _dt.date.today()
    default_review = (
        default_review.replace(year=default_review.year + (1 if default_review.month <= 6 else 0))
    ).isoformat()

    allow = []
    for f in found:
        key = _key(f)
        prev = existing.get(key)
        allow.append(
            {
                "id": f["id"],
                "ecosystem": f["ecosystem"],
                "package": f["package"],
                "version": f["version"],
                "source": f.get("source", ""),
                "reason": (prev or {}).get("reason", _PLACEHOLDER),
                "review_by": (prev or {}).get("review_by", default_review),
            }
        )
    doc = {
        "_README": (
            json.loads(path.read_text(encoding="utf-8")).get("_README")
            if path.exists()
            else "Reviewed, accepted dependency vulnerabilities; see docs/security/vuln-scanning.md."
        ),
        "allow": allow,
    }
    path.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    placeholders = sum(1 for a in allow if a["reason"] == _PLACEHOLDER)
    print(
        f"[vuln-gate] re-baselined {path} with {len(allow)} entr(y/ies)"
        + (f"; {placeholders} need a real reason before commit." if placeholders else ".")
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--osv-json", help="osv-scanner --format json output file (default: stdin)")
    ap.add_argument("--allowlist", default=str(ALLOWLIST_DEFAULT))
    ap.add_argument("--today", help="override today's date (YYYY-MM-DD) for testing")
    ap.add_argument("--update", action="store_true", help="re-baseline the allowlist from the current scan")
    args = ap.parse_args(argv)
    return cmd_update(args) if args.update else cmd_check(args)


if __name__ == "__main__":
    raise SystemExit(main())
