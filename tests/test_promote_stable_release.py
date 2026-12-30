from __future__ import annotations

import base64
import hashlib
import io
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import pytest

from tools import promote_stable_release as promotion
from tools import publish_private_release as publisher

ROOT = Path(__file__).resolve().parents[1]

BOT = {
    "id": publisher.GITHUB_ACTIONS_BOT_ID,
    "login": publisher.GITHUB_ACTIONS_BOT_LOGIN,
}


def _asset_dict(asset_id: int, name: str, contents: bytes) -> dict:
    return {
        "id": asset_id,
        "name": name,
        "size": len(contents),
        "digest": f"sha256:{hashlib.sha256(contents).hexdigest()}",
        "uploader": BOT,
    }


def _local_assets(tmp_path: Path, sha: str) -> tuple[list[Path], dict[str, dict]]:
    paths = []
    remote = {}
    for index, name in enumerate(
        sorted(
            publisher._expected_asset_names(sha)
            - {name for name in publisher._expected_asset_names(sha) if name.endswith(".sha256")}
        ),
        start=1,
    ):
        contents = f"package:{name}".encode()
        package = tmp_path / name
        package.write_bytes(contents)
        sidecar = tmp_path / f"{name}.sha256"
        sidecar_contents = f"{hashlib.sha256(contents).hexdigest()}  {name}\n".encode()
        sidecar.write_bytes(sidecar_contents)
        paths.extend([package, sidecar])
        remote[name] = _asset_dict(index * 2, name, contents)
        remote[sidecar.name] = _asset_dict(index * 2 + 1, sidecar.name, sidecar_contents)
    return paths, remote


def test_authorize_requires_successful_exact_commit_ci(monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    monkeypatch.setattr(
        promotion,
        "_validate_context",
        lambda *_args: ("https://api.github.com", "owner/repo", "token"),
    )

    def fake_request(_method, url, _token, _payload=None):
        if "/compare/" in url:
            return {"status": "identical", "base_commit": {"sha": sha}}
        if "check-runs" in url:
            return {
                "check_runs": [
                    {
                        "name": "ci",
                        "status": "completed",
                        "conclusion": "failure",
                        "app": {"slug": "github-actions"},
                    }
                ]
            }
        pytest.fail(f"unexpected request: {url}")

    monkeypatch.setattr(publisher, "_request_json", fake_request)

    with pytest.raises(RuntimeError, match="main CI"):
        promotion.authorize(sha, "1.0.4")


def test_authorize_waits_for_pending_exact_commit_ci(monkeypatch: pytest.MonkeyPatch):
    responses = iter(
        [
            {"check_runs": [{"name": "ci", "status": "queued", "app": {"slug": "github-actions"}}]},
            {
                "check_runs": [
                    {
                        "name": "ci",
                        "status": "completed",
                        "conclusion": "success",
                        "app": {"slug": "github-actions"},
                    }
                ]
            },
        ]
    )
    sleeps = []
    monkeypatch.setattr(publisher, "_request_json", lambda *_args: next(responses))
    monkeypatch.setattr(promotion.time, "monotonic", lambda: 0)
    monkeypatch.setattr(promotion.time, "sleep", sleeps.append)

    promotion._wait_for_successful_ci("https://api.github.com", "owner/repo", "a" * 40, "token", 30)

    assert sleeps == [15]


def test_authorize_rejects_a_synchronized_version_downgrade(monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    parent_sha = "b" * 40
    monkeypatch.setattr(
        promotion,
        "_validate_context",
        lambda *_args: ("https://api.github.com", "owner/repo", "token"),
    )
    monkeypatch.setattr(promotion, "_wait_for_successful_ci", lambda *_args: None)
    monkeypatch.setattr(
        publisher,
        "_request_json",
        lambda _method, url, _token, _payload=None: (
            {"status": "identical", "base_commit": {"sha": sha}}
            if "/compare/" in url
            else {"parents": [{"sha": parent_sha}]}
        ),
    )
    monkeypatch.setattr(promotion, "read_release_version_texts", lambda _texts: "1.0.3")
    monkeypatch.setattr(
        promotion,
        "_remote_file",
        lambda _api, _repo, path, ref, _token: (
            '{"version": "1.0.4"}' if path == "package.json" and ref == parent_sha else "{}"
        ),
    )

    with pytest.raises(RuntimeError, match="newer synchronized version"):
        promotion.authorize(sha, "1.0.3")


def test_remote_file_accepts_github_wrapped_base64(monkeypatch: pytest.MonkeyPatch):
    encoded = base64.b64encode(b'{"version": "1.0.4"}').decode("ascii")
    wrapped = f"{encoded[:8]}\n{encoded[8:]}\n"
    monkeypatch.setattr(
        publisher,
        "_request_json",
        lambda *_args: {"encoding": "base64", "content": wrapped},
    )

    assert (
        promotion._remote_file("https://api.github.com", "owner/repo", "package.json", "a" * 40, "token")
        == '{"version": "1.0.4"}'
    )


def test_download_candidate_verifies_selected_macos_package_and_sidecar(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    sha = "a" * 40
    package_name = f"Meridian-{sha[:12]}-macos-arm64.app.zip"
    package_contents = b"package"
    sidecar_contents = f"{hashlib.sha256(package_contents).hexdigest()}  {package_name}\n".encode()
    remote = {
        package_name: _asset_dict(1, package_name, package_contents),
        f"{package_name}.sha256": _asset_dict(2, f"{package_name}.sha256", sidecar_contents),
    }
    monkeypatch.setattr(
        promotion,
        "_validate_context",
        lambda *_args: ("https://api.github.com", "owner/repo", "token"),
    )
    monkeypatch.setattr(promotion, "read_release_version", lambda _root: "1.0.4")
    monkeypatch.setattr(promotion, "_candidate_release", lambda *_args: ({"id": 7}, remote))

    def fake_download(_api, _repo, asset, destination, _token):
        contents = package_contents if asset["name"] == package_name else sidecar_contents
        destination.write_bytes(contents)

    monkeypatch.setattr(promotion, "_download_asset", fake_download)

    output = tmp_path / "candidate"
    promotion.download_candidate(sha, "1.0.4", "macos-arm64", output)

    assert {path.name for path in output.iterdir()} == {
        package_name,
        f"{package_name}.sha256",
    }


def test_download_rejects_an_untrusted_github_asset_redirect(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    error = urllib.error.HTTPError(
        "https://api.github.com/repos/owner/repo/releases/assets/7",
        302,
        "Found",
        {"Location": "https://attacker.example/package"},
        None,
    )
    opener = type("Opener", (), {"open": lambda *_args, **_kwargs: (_ for _ in ()).throw(error)})()
    monkeypatch.setattr(urllib.request, "build_opener", lambda *_args: opener)

    with pytest.raises(RuntimeError, match="untrusted origin"):
        promotion._download_asset(
            "https://api.github.com",
            "owner/repo",
            {"id": 7},
            tmp_path / "package",
            "workflow-token",
        )


def test_download_does_not_forward_token_to_trusted_redirect(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    error = urllib.error.HTTPError(
        "https://api.github.com/repos/owner/repo/releases/assets/7",
        302,
        "Found",
        {"Location": "https://objects.githubusercontent.com/package?signature=synthetic"},
        None,
    )
    opener = type("Opener", (), {"open": lambda *_args, **_kwargs: (_ for _ in ()).throw(error)})()
    monkeypatch.setattr(urllib.request, "build_opener", lambda *_args: opener)
    redirected = []

    def fake_urlopen(request, timeout):
        redirected.append((request, timeout))
        return io.BytesIO(b"verified package bytes")

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    destination = tmp_path / "package"

    promotion._download_asset(
        "https://api.github.com",
        "owner/repo",
        {"id": 7},
        destination,
        "workflow-token",
    )

    assert destination.read_bytes() == b"verified package bytes"
    assert redirected[0][0].get_header("Authorization") is None
    assert redirected[0][1] == 300


def test_publish_stable_reuses_exact_candidate_bytes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    _paths, candidate_assets = _local_assets(tmp_path, sha)
    uploaded: list[dict] = []
    requests = []
    publication_order = []
    release = {
        "id": 9,
        "tag_name": "v1.0.4",
        "target_commitish": sha,
        "draft": True,
        "prerelease": False,
        "author": BOT,
        "upload_url": "https://uploads.github.com/repos/owner/repo/releases/9/assets{?name,label}",
    }
    monkeypatch.setattr(
        promotion,
        "_validate_context",
        lambda *_args: ("https://api.github.com", "owner/repo", "token"),
    )
    monkeypatch.setattr(promotion, "read_release_version", lambda _root: "1.0.4")
    monkeypatch.setattr(promotion, "_candidate_release", lambda *_args: ({"id": 7}, candidate_assets))

    def fake_ensure_release(*_args):
        publication_order.append("release")
        return release

    def fake_verify_tag(*_args):
        publication_order.append("tag")

    monkeypatch.setattr(promotion, "_ensure_stable_release", fake_ensure_release)
    monkeypatch.setattr(promotion, "_verify_tag", fake_verify_tag)
    monkeypatch.setattr(
        publisher,
        "_release_assets",
        lambda *_args: list(uploaded),
    )

    def fake_upload(_url, path, _token):
        remote = candidate_assets[path.name]
        uploaded.append(remote)
        return remote

    def fake_request(method, url, token, payload=None):
        requests.append((method, url, token, payload))
        return {**release, "draft": False}

    monkeypatch.setattr(publisher, "_upload_asset", fake_upload)
    monkeypatch.setattr(publisher, "_request_json", fake_request)

    promotion.publish_stable(sha, "1.0.4", tmp_path)

    assert {asset["name"] for asset in uploaded} == publisher._expected_asset_names(sha)
    assert publication_order == ["tag", "release"]
    assert requests == [
        (
            "PATCH",
            "https://api.github.com/repos/owner/repo/releases/9",
            "token",
            {"draft": False, "prerelease": False, "make_latest": "true"},
        )
    ]


def test_lightweight_stable_tag_must_target_exact_commit(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        promotion,
        "_tag_ref",
        lambda *_args: {"object": {"type": "commit", "sha": "a" * 40}},
    )

    promotion._verify_tag("https://api.github.com", "owner/repo", "v1.0.4", "a" * 40, "token")

    with pytest.raises(RuntimeError, match="exact commit"):
        promotion._verify_tag("https://api.github.com", "owner/repo", "v1.0.4", "b" * 40, "token")


@pytest.fixture
def stable_tag_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    owner = {"id": 7, "login": "owner"}
    state = {
        "sha": sha,
        "version": promotion.read_release_version(ROOT),
        "repository": {"owner": owner, "private": True},
        "viewer": {**owner, "plan": {"name": "free"}},
        "ci": "success",
        "reachable": True,
        "ref": None,
        "requests": [],
    }
    _paths, assets = _local_assets(tmp_path, sha)
    candidate = {
        "id": 9,
        "tag_name": f"private-{sha[:12]}",
        "target_commitish": sha,
        "draft": False,
        "prerelease": True,
        "author": BOT,
    }
    monkeypatch.setenv("GITHUB_TOKEN", "synthetic-owner-token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "owner/repo")
    monkeypatch.setenv("GITHUB_API_URL", "https://api.github.com")

    def fake_request(method, url, token, payload=None):
        state["requests"].append((method, url, token, payload))
        if url.endswith("/repos/owner/repo"):
            return state["repository"]
        if url.endswith("/user"):
            return state["viewer"]
        if url.endswith("/user/memberships/orgs/owner"):
            return state["membership"]
        if "/rulesets" in url:
            raise publisher.GitHubError(403, "Rulesets require a paid private-repository plan")
        if "/compare/" in url:
            return {"status": "identical" if state["reachable"] else "diverged", "base_commit": {"sha": sha}}
        if "check-runs" in url:
            return {
                "check_runs": [
                    {
                        "name": "ci",
                        "status": "queued" if state["ci"] == "queued" else "completed",
                        "conclusion": None if state["ci"] == "queued" else state["ci"],
                        "app": {"slug": "github-actions"},
                    }
                ]
            }
        if url.endswith(f"/commits/{sha}"):
            return {"parents": [{"sha": "b" * 40}]}
        if "/contents/" in url:
            parsed = urllib.parse.urlsplit(url)
            relative = parsed.path.split("/contents/", 1)[1]
            ref = urllib.parse.parse_qs(parsed.query)["ref"][0]
            text = '{"version":"0.0.0"}' if ref == "b" * 40 else (ROOT / relative).read_text()
            return {"encoding": "base64", "content": base64.b64encode(text.encode()).decode()}
        if url.endswith(f"/releases/tags/private-{sha[:12]}"):
            return candidate
        if url.endswith("/releases/9/assets?per_page=100"):
            return list(assets.values())
        if url.endswith(f"/releases/tags/v{state['version']}"):
            raise publisher.GitHubError(404, "Release not found")
        if url.endswith("/releases?per_page=100"):
            return [candidate]
        if "/git/ref/tags/" in url:
            if state["ref"] is None:
                raise publisher.GitHubError(404, "Tag not found")
            return state["ref"]
        if method == "POST" and url.endswith("/git/refs"):
            state["ref"] = {"object": {"type": "commit", "sha": payload["sha"]}}
            return state["ref"]
        raise AssertionError(url)

    monkeypatch.setattr(publisher, "_request_json", fake_request)
    return state


def test_create_stable_tag_works_on_private_free_without_ruleset_access(stable_tag_api):
    state = stable_tag_api

    promotion.create_stable_tag(state["sha"], state["version"])

    assert [request for request in state["requests"] if request[0] != "GET"] == [
        (
            "POST",
            "https://api.github.com/repos/owner/repo/git/refs",
            "synthetic-owner-token",
            {"ref": f"refs/tags/v{state['version']}", "sha": state["sha"]},
        )
    ]
    assert not any("/rulesets" in request[1] for request in state["requests"])


def test_create_stable_tag_rejects_nonowner_before_authorization(stable_tag_api):
    state = stable_tag_api
    state["viewer"] = {"id": 8, "login": "collaborator"}

    with pytest.raises(RuntimeError, match="repository owner's credential"):
        promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])
    assert not any("check-runs" in request[1] for request in state["requests"])


def _organization_owned(state, membership):
    organization = {"id": 70, "login": "owner", "type": "Organization"}
    state["repository"]["owner"] = organization
    state["viewer"] = {"id": 7, "login": "person"}
    state["membership"] = {"organization": organization, **membership}


def test_create_stable_tag_accepts_an_active_admin_of_the_owning_organization(stable_tag_api):
    state = stable_tag_api
    _organization_owned(state, {"state": "active", "role": "admin"})

    promotion.create_stable_tag(state["sha"], state["version"])

    assert [request[0] for request in state["requests"]].count("POST") == 1


@pytest.mark.parametrize(
    "membership",
    [
        {"state": "active", "role": "member"},
        {"state": "pending", "role": "admin"},
        {"state": "active", "role": "admin", "organization": {"id": 71, "login": "owner"}},
    ],
)
def test_create_stable_tag_rejects_a_nonadmin_of_the_owning_organization(stable_tag_api, membership):
    state = stable_tag_api
    _organization_owned(state, membership)

    with pytest.raises(RuntimeError, match="repository owner's credential"):
        promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])


@pytest.mark.parametrize("owner", [{}, {"id": 7, "login": ""}, {"id": True, "login": "owner"}])
def test_create_stable_tag_rejects_matching_but_invalid_owner_identity(stable_tag_api, owner):
    state = stable_tag_api
    state["repository"]["owner"] = owner
    state["viewer"] = owner.copy()

    with pytest.raises(RuntimeError, match="repository owner's credential"):
        promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])


@pytest.mark.parametrize("private", [False, None, "true", 1])
def test_create_stable_tag_requires_explicitly_private_repository(stable_tag_api, private):
    state = stable_tag_api
    state["repository"]["private"] = private

    with pytest.raises(RuntimeError, match="repository must remain private"):
        promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])


@pytest.mark.parametrize("ci", ["failure", "queued"])
def test_create_stable_tag_keeps_exact_commit_ci_gate(stable_tag_api, ci):
    state = stable_tag_api
    state["ci"] = ci

    with pytest.raises(RuntimeError, match="main CI"):
        promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])


def test_create_stable_tag_rejects_candidate_outside_main(stable_tag_api):
    state = stable_tag_api
    state["reachable"] = False

    with pytest.raises(RuntimeError, match="not reachable"):
        promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])


@pytest.mark.parametrize("existing_sha", ["a" * 40, "c" * 40])
def test_create_stable_tag_never_moves_an_existing_tag(stable_tag_api, existing_sha):
    state = stable_tag_api
    state["ref"] = {"object": {"type": "commit", "sha": existing_sha}}

    if existing_sha == state["sha"]:
        promotion.create_stable_tag(state["sha"], state["version"])
    else:
        with pytest.raises(RuntimeError, match="does not target the exact commit"):
            promotion.create_stable_tag(state["sha"], state["version"])

    assert all(request[0] == "GET" for request in state["requests"])


def test_new_stable_release_uses_the_preverified_exact_commit_tag(monkeypatch: pytest.MonkeyPatch):
    sha = "a" * 40
    release = {
        "id": 9,
        "tag_name": "v1.0.4",
        "target_commitish": "main",
        "draft": True,
        "prerelease": False,
        "author": BOT,
    }
    requests = []
    monkeypatch.setattr(publisher, "_release_for_tag", lambda *_args: None)

    def fake_request(method, url, token, payload=None):
        requests.append((method, url, token, payload))
        return release

    monkeypatch.setattr(publisher, "_request_json", fake_request)

    assert (
        promotion._ensure_stable_release(
            "https://api.github.com",
            "owner/repo",
            sha,
            "1.0.4",
            "token",
        )
        == release
    )
    assert requests == [
        (
            "POST",
            "https://api.github.com/repos/owner/repo/releases",
            "token",
            {
                "tag_name": "v1.0.4",
                "name": "Meridian v1.0.4",
                "body": (
                    f"Private stable release promoted from private-{sha[:12]} after "
                    "native consumer verification on macOS. Linux publication is temporarily suspended. "
                    f"Every asset is bound to exact commit {sha}; verify its SHA-256 sidecar."
                ),
                "draft": True,
                "prerelease": False,
                "make_latest": "false",
            },
        )
    ]
