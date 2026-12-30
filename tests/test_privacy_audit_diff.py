from __future__ import annotations

from pathlib import Path

from tools import privacy_audit_diff as pad

GH_TOKEN = "ghp_" + "A" * 36
OTHER_TOKEN = "ghp_" + "B" * 36


def _content_finding(path: str, line: int, detail: str = "GitHub token shape") -> dict:
    return {
        "path": path,
        "category": "github_token",
        "source": "content",
        "detail": detail,
        "line": line,
        "location": f"{path}:{line}",
    }


def _path_finding(path: str, category: str = "real_data_filename", detail: str = "Sensitive filename") -> dict:
    return {
        "path": path,
        "category": category,
        "source": "path",
        "detail": detail,
        "line": None,
        "location": path,
    }


def _write(repo: Path, rel: str, text: str) -> None:
    target = repo / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


def _new_keys(tmp_path: Path, base_findings, head_findings, base_files, head_files, rename_map=None):
    base_repo, head_repo = tmp_path / "base", tmp_path / "head"
    for rel, text in base_files.items():
        _write(base_repo, rel, text)
    for rel, text in head_files.items():
        _write(head_repo, rel, text)
    new_keys, *_ = pad.diff_new_findings(
        base_repo,
        head_repo,
        {"findings": base_findings},
        {"findings": head_findings},
        rename_map or {},
    )
    return new_keys


def test_rename_safe_file_into_sensitive_path_is_flagged(tmp_path):
    new = _new_keys(
        tmp_path,
        base_findings=[],
        head_findings=[_path_finding(".env")],
        base_files={"notes.txt": "hello\n"},
        head_files={".env": "hello\n"},
        rename_map={"notes.txt": ".env"},
    )
    assert new, "renaming a safe file into a sensitive path must be a NEW path finding"
    assert any(key[0] == ".env" and key[2] == "path" for key in new)


def test_content_secret_that_merely_moves_is_not_flagged(tmp_path):
    new = _new_keys(
        tmp_path,
        base_findings=[_content_finding("a.txt", 1)],
        head_findings=[_content_finding("b.txt", 1)],
        base_files={"a.txt": f"token = {GH_TOKEN}\n"},
        head_files={"b.txt": f"token = {GH_TOKEN}\n"},
        rename_map={"a.txt": "b.txt"},
    )
    assert new == [], f"a merely-moved secret must not be flagged; got {new}"


def test_new_secret_in_renamed_file_is_flagged(tmp_path):
    new = _new_keys(
        tmp_path,
        base_findings=[_content_finding("a.txt", 1)],
        head_findings=[_content_finding("b.txt", 1), _content_finding("b.txt", 2)],
        base_files={"a.txt": f"t = {GH_TOKEN}\n"},
        head_files={"b.txt": f"t = {GH_TOKEN}\nu = {OTHER_TOKEN}\n"},
        rename_map={"a.txt": "b.txt"},
    )
    assert len(new) == 1, f"only the NEW secret introduced by the rename should be flagged; got {new}"


def test_unchanged_modification_is_not_flagged(tmp_path):
    new = _new_keys(
        tmp_path,
        base_findings=[_content_finding("c.txt", 1)],
        head_findings=[_content_finding("c.txt", 1)],
        base_files={"c.txt": f"k = {GH_TOKEN}\n"},
        head_files={"c.txt": f"k = {GH_TOKEN}\n"},
    )
    assert new == []


def test_renaming_sensitive_path_to_another_fails_closed(tmp_path):
    new = _new_keys(
        tmp_path,
        base_findings=[_path_finding("old.env")],
        head_findings=[_path_finding("new.env")],
        base_files={"old.env": "x\n"},
        head_files={"new.env": "x\n"},
        rename_map={"old.env": "new.env"},
    )
    assert any(key[0] == "new.env" for key in new), "a new sensitive path must fail closed (be flagged)"


def test_new_sensitive_file_added_is_flagged(tmp_path):
    new = _new_keys(
        tmp_path,
        base_findings=[],
        head_findings=[_path_finding("data/secrets.csv")],
        base_files={},
        head_files={"data/secrets.csv": "a,b\n"},
    )
    assert any(key[0] == "data/secrets.csv" for key in new)
