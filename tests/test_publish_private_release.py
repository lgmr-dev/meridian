from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from tools import publish_private_release as publisher

BOT = {
    "id": publisher.GITHUB_ACTIONS_BOT_ID,
    "login": publisher.GITHUB_ACTIONS_BOT_LOGIN,
}


def _asset_pair(
    tmp_path: Path,
    contents: bytes = b"package",
    name: str = "Meridian-test.deb",
) -> tuple[Path, Path]:
    package = tmp_path / name
    package.write_bytes(contents)
    sidecar = tmp_path / f"{package.name}.sha256"
    sidecar.write_text(f"{hashlib.sha256(contents).hexdigest()}  {package.name}\n", encoding="ascii")
    return package, sidecar


def test_validate_assets_accepts_a_matching_package_and_sidecar(tmp_path: Path):
    package, sidecar = _asset_pair(tmp_path)

    assert publisher._validate_assets([sidecar, package]) == [package, sidecar]


def test_validate_assets_rejects_a_checksum_mismatch(tmp_path: Path):
    package, sidecar = _asset_pair(tmp_path)
    sidecar.write_text(f"{'0' * 64}  {package.name}\n", encoding="ascii")

    with pytest.raises(ValueError, match="checksum mismatch"):
        publisher._validate_assets([package, sidecar])


def test_validate_assets_rejects_a_sidecar_for_a_different_filename(tmp_path: Path):
    package, sidecar = _asset_pair(tmp_path)
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    sidecar.write_text(f"{digest}  other.deb\n", encoding="ascii")

    with pytest.raises(ValueError, match="invalid checksum sidecar format"):
        publisher._validate_assets([package, sidecar])


def test_existing_release_must_target_the_exact_commit(monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    monkeypatch.setattr(
        publisher,
        "_release_for_tag",
        lambda *_args: {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "target_commitish": "b" * 40,
            "prerelease": True,
        },
    )

    with pytest.raises(RuntimeError, match="different commit"):
        publisher._ensure_release("https://api.github.test", "owner/repo", sha, "token")


def test_new_release_is_created_as_a_draft(monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    requests = []
    monkeypatch.setattr(publisher, "_release_for_tag", lambda *_args: None)

    def fake_request(method, url, token, payload=None):
        requests.append((method, url, token, payload))
        return {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "target_commitish": sha,
            "draft": True,
            "prerelease": True,
            "author": BOT,
        }

    monkeypatch.setattr(publisher, "_request_json", fake_request)

    publisher._ensure_release("https://api.github.test", "owner/repo", sha, "token")

    assert requests[0][0] == "POST"
    assert requests[0][3]["draft"] is True
    assert requests[0][3]["prerelease"] is True
    assert requests[0][3]["make_latest"] == "false"


def test_expected_assets_cover_the_enabled_platform_and_checksum():
    sha = "a" * 40

    assert publisher._expected_asset_names(sha) == {
        "Meridian-aaaaaaaaaaaa-macos-arm64.app.zip",
        "Meridian-aaaaaaaaaaaa-macos-arm64.app.zip.sha256",
    }


def test_publish_finalizes_only_after_all_verified_assets(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    sha = "a" * 40
    package, sidecar = _asset_pair(
        tmp_path,
        name=f"Meridian-{sha[:12]}-macos-arm64.app.zip",
    )
    expected_names = publisher._expected_asset_names(sha)
    remote_assets = [
        {
            "id": index,
            "name": name,
            "size": (path.stat().st_size if (path := {package.name: package, sidecar.name: sidecar}.get(name)) else 1),
            "digest": (f"sha256:{hashlib.sha256(path.read_bytes()).hexdigest()}" if path else f"sha256:{'0' * 64}"),
            "uploader": BOT,
        }
        for index, name in enumerate(sorted(expected_names), start=1)
    ]
    calls = []
    monkeypatch.setenv("GITHUB_TOKEN", "token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "owner/repo")
    monkeypatch.setenv("GITHUB_SHA", sha)
    monkeypatch.setattr(
        publisher,
        "_ensure_release",
        lambda *_args: {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "target_commitish": sha,
            "draft": True,
            "prerelease": True,
            "upload_url": "https://uploads.github.com/repos/owner/repo/releases/7/assets{?name,label}",
        },
    )
    monkeypatch.setattr(publisher, "_release_assets", lambda *_args: remote_assets)
    monkeypatch.setattr(publisher, "_maybe_dispatch_stable_candidate", lambda *_args: None)

    def fake_request(method, url, token, payload=None):
        calls.append((method, url, token, payload))
        return {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "draft": False,
            "prerelease": True,
        }

    monkeypatch.setattr(publisher, "_request_json", fake_request)

    publisher.publish([package, sidecar])

    assert calls == [
        (
            "PATCH",
            "https://api.github.com/repos/owner/repo/releases/7",
            "token",
            {"draft": False, "prerelease": True, "make_latest": "false"},
        )
    ]


def test_published_release_is_verification_only(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    sha = "a" * 40
    package, sidecar = _asset_pair(
        tmp_path,
        name=f"Meridian-{sha[:12]}-macos-arm64.app.zip",
    )
    remote_assets = [
        {
            "id": index,
            "name": name,
            "size": (path.stat().st_size if (path := {package.name: package, sidecar.name: sidecar}.get(name)) else 1),
            "digest": (f"sha256:{hashlib.sha256(path.read_bytes()).hexdigest()}" if path else f"sha256:{'0' * 64}"),
            "uploader": BOT,
        }
        for index, name in enumerate(sorted(publisher._expected_asset_names(sha)), start=1)
    ]
    monkeypatch.setenv("GITHUB_TOKEN", "token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "owner/repo")
    monkeypatch.setenv("GITHUB_SHA", sha)
    monkeypatch.setattr(
        publisher,
        "_ensure_release",
        lambda *_args: {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "draft": False,
            "prerelease": True,
            "upload_url": "https://uploads.github.com/repos/owner/repo/releases/7/assets{?name,label}",
        },
    )
    monkeypatch.setattr(publisher, "_release_assets", lambda *_args: remote_assets)
    monkeypatch.setattr(publisher, "_maybe_dispatch_stable_candidate", lambda *_args: None)
    monkeypatch.setattr(
        publisher,
        "_request_json",
        lambda *_args, **_kwargs: pytest.fail("published assets must not be mutated"),
    )
    monkeypatch.setattr(
        publisher,
        "_upload_asset",
        lambda *_args, **_kwargs: pytest.fail("published assets must not be uploaded"),
    )

    publisher.publish([package, sidecar])


def test_release_created_by_a_collaborator_is_rejected(monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    monkeypatch.setattr(
        publisher,
        "_release_for_tag",
        lambda *_args: {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "target_commitish": sha,
            "draft": True,
            "prerelease": True,
            "author": {"id": 123, "login": "collaborator"},
        },
    )

    with pytest.raises(RuntimeError, match="not created by GitHub Actions"):
        publisher._ensure_release("https://api.github.test", "owner/repo", sha, "token")


def test_complete_draft_rejects_a_collaborator_uploaded_asset(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    sha = "a" * 40
    package, sidecar = _asset_pair(
        tmp_path,
        name=f"Meridian-{sha[:12]}-macos-arm64.app.zip",
    )
    remote_assets = [
        {
            "id": index,
            "name": name,
            "size": (path.stat().st_size if (path := {package.name: package, sidecar.name: sidecar}.get(name)) else 1),
            "digest": (f"sha256:{hashlib.sha256(path.read_bytes()).hexdigest()}" if path else f"sha256:{'0' * 64}"),
            "uploader": BOT if name != "Meridian-aaaaaaaaaaaa-macos-arm64.app.zip" else {"id": 123, "login": "friend"},
        }
        for index, name in enumerate(sorted(publisher._expected_asset_names(sha)), start=1)
    ]
    monkeypatch.setenv("GITHUB_TOKEN", "token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "owner/repo")
    monkeypatch.setenv("GITHUB_SHA", sha)
    monkeypatch.setattr(
        publisher,
        "_ensure_release",
        lambda *_args: {
            "id": 7,
            "tag_name": f"private-{sha[:12]}",
            "draft": True,
            "prerelease": True,
            "upload_url": "https://uploads.github.com/repos/owner/repo/releases/7/assets{?name,label}",
        },
    )
    monkeypatch.setattr(publisher, "_release_assets", lambda *_args: remote_assets)
    monkeypatch.setattr(publisher, "_request_json", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(publisher, "_upload_asset", lambda *_args, **_kwargs: None)

    with pytest.raises(RuntimeError, match="not uploaded by GitHub Actions"):
        publisher.publish([package, sidecar])


def test_publish_rejects_an_untrusted_api_origin(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    package, sidecar = _asset_pair(tmp_path)
    monkeypatch.setenv("GITHUB_TOKEN", "token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "owner/repo")
    monkeypatch.setenv("GITHUB_SHA", "a" * 40)
    monkeypatch.setenv("GITHUB_API_URL", "https://attacker.example")

    with pytest.raises(ValueError, match="GITHUB_API_URL"):
        publisher.publish([package, sidecar])


def test_publish_rejects_an_invalid_repository_slug(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    package, sidecar = _asset_pair(tmp_path)
    monkeypatch.setenv("GITHUB_TOKEN", "token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "owner/repo?token=steal")
    monkeypatch.setenv("GITHUB_SHA", "a" * 40)
    monkeypatch.setenv("GITHUB_API_URL", "https://api.github.com")

    with pytest.raises(ValueError, match="GITHUB_REPOSITORY"):
        publisher.publish([package, sidecar])


def test_upload_rejects_a_non_github_host_before_opening_the_asset(tmp_path: Path):
    package, _sidecar = _asset_pair(tmp_path)

    with pytest.raises(RuntimeError, match="invalid release upload URL"):
        publisher._upload_asset("https://attacker.example/assets{?name,label}", package, "token")


def test_version_bump_dispatches_exact_commit_for_stable_verification(
    monkeypatch: pytest.MonkeyPatch,
):
    sha = "a" * 40
    calls = []
    monkeypatch.setattr(publisher, "read_release_version", lambda _root: "1.0.5")
    monkeypatch.setattr(
        publisher.subprocess,
        "run",
        lambda *_args, **_kwargs: type("Result", (), {"returncode": 0, "stdout": '{"version":"1.0.4"}'})(),
    )
    monkeypatch.setattr(publisher, "_release_for_tag", lambda *_args: None)
    monkeypatch.setattr(
        publisher,
        "_request_json",
        lambda method, url, token, payload=None: calls.append((method, url, token, payload)),
    )

    publisher._maybe_dispatch_stable_candidate("https://api.github.com", "owner/repo", sha, "token")

    assert calls == [
        (
            "POST",
            "https://api.github.com/repos/owner/repo/dispatches",
            "token",
            {
                "event_type": "stable-release-candidate",
                "client_payload": {
                    "sha": sha,
                    "version": "1.0.5",
                },
            },
        )
    ]


def test_ordinary_main_commit_does_not_dispatch_stable_verification(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(publisher, "read_release_version", lambda _root: "1.0.4")
    monkeypatch.setattr(
        publisher.subprocess,
        "run",
        lambda *_args, **_kwargs: type("Result", (), {"returncode": 0, "stdout": '{"version":"1.0.4"}'})(),
    )
    monkeypatch.setattr(
        publisher,
        "_request_json",
        lambda *_args, **_kwargs: pytest.fail("ordinary commits must not dispatch promotion"),
    )

    publisher._maybe_dispatch_stable_candidate("https://api.github.com", "owner/repo", "a" * 40, "token")


def test_existing_stable_release_does_not_suppress_exact_commit_verification(
    monkeypatch: pytest.MonkeyPatch,
):
    calls = []
    monkeypatch.setattr(publisher, "read_release_version", lambda _root: "1.0.5")
    monkeypatch.setattr(
        publisher.subprocess,
        "run",
        lambda *_args, **_kwargs: type("Result", (), {"returncode": 0, "stdout": '{"version":"1.0.4"}'})(),
    )
    monkeypatch.setattr(
        publisher,
        "_request_json",
        lambda method, url, token, payload=None: calls.append((method, url, token, payload)),
    )

    publisher._maybe_dispatch_stable_candidate("https://api.github.com", "owner/repo", "a" * 40, "token")

    assert calls[0][0:3] == (
        "POST",
        "https://api.github.com/repos/owner/repo/dispatches",
        "token",
    )
