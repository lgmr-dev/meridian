from __future__ import annotations

import hashlib
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from tools import privacy_audit  # noqa: E402

_CONTENT_RULES = {rule.name: rule for rule in privacy_audit.TEXT_RULES}


def matched_snippet_fingerprint(repo: Path, finding: dict) -> str:
    if finding.get("source") != "content" or not finding.get("line"):
        return "path"

    rule = _CONTENT_RULES.get(finding.get("category"))
    if rule is None:
        return "unknown-rule"

    try:
        lines = (repo / finding["path"]).read_text(encoding="utf-8", errors="replace").splitlines()
        line = lines[int(finding["line"]) - 1]
    except (IndexError, OSError, TypeError, ValueError):
        return "unavailable"

    match = rule.regex.search(line)
    if match is None:
        return "unmatched-line"
    return hashlib.sha256(match.group(0).encode("utf-8", "replace")).hexdigest()


def finding_key(repo: Path, finding: dict, rename_map: dict[str, str]) -> tuple[str, str, str, str, str]:
    path = str(finding.get("path"))
    if finding.get("source") == "content":
        path = rename_map.get(path, path)
    return (
        path,
        str(finding.get("category")),
        str(finding.get("source")),
        str(finding.get("detail")),
        matched_snippet_fingerprint(repo, finding),
    )


def load_report(path: Path) -> dict:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def load_rename_map(path: Path) -> dict[str, str]:
    mapping: dict[str, str] = {}
    if not path.exists():
        return mapping
    for raw in path.read_text(encoding="utf-8").splitlines():
        if not raw:
            continue
        old, sep, new = raw.partition("\t")
        if sep and old and new:
            mapping[old] = new
    return mapping


def diff_new_findings(
    base_repo: Path,
    head_repo: Path,
    base_report: dict,
    head_report: dict,
    rename_map: dict[str, str],
) -> tuple[list[tuple], Counter, Counter, dict]:
    base_counts: Counter = Counter(finding_key(base_repo, finding, rename_map) for finding in base_report["findings"])
    head_counts: Counter = Counter(finding_key(head_repo, finding, {}) for finding in head_report["findings"])
    head_examples: dict = defaultdict(list)
    for finding in head_report["findings"]:
        head_examples[finding_key(head_repo, finding, {})].append(finding)

    new_keys = sorted(key for key, count in head_counts.items() if count > base_counts.get(key, 0))
    return new_keys, head_counts, base_counts, head_examples


def main(argv: list[str]) -> int:
    base_repo, head_repo, base_report_path, head_report_path, rename_map_path = map(Path, argv)
    rename_map = load_rename_map(rename_map_path)
    base_report = load_report(base_report_path)
    head_report = load_report(head_report_path)

    new_keys, head_counts, base_counts, head_examples = diff_new_findings(
        base_repo, head_repo, base_report, head_report, rename_map
    )

    if not new_keys:
        print(f"[privacy-audit] changed tracked files: {sum(head_counts.values())} finding(s), all present in base.")
        return 0

    print(
        "[privacy-audit] changed tracked files introduced "
        f"{sum(head_counts[key] - base_counts.get(key, 0) for key in new_keys)} new finding(s).",
        file=sys.stderr,
    )
    for key in new_keys[:50]:
        delta = head_counts[key] - base_counts.get(key, 0)
        finding = head_examples[key][0]
        print(
            f"  +{delta} {finding['category']} {finding['location']} ({finding['source']}) - {finding['detail']}",
            file=sys.stderr,
        )
    if len(new_keys) > 50:
        print(f"  ... {len(new_keys) - 50} more finding key(s)", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
