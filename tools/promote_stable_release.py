#!/usr/bin/env python3
"""Authorize, verify, and promote an exact-commit private desktop release."""

from __future__ import annotations

import argparse
import base64
import os
import shutil
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

if __package__:
    from tools import publish_private_release as publisher
    from tools.release_metadata import (
        SEMVER_RE,
        VERSION_PATHS,
        package_version_from_text,
        read_release_version,
        read_release_version_texts,
        semver_tuple,
    )
else:
    import publish_private_release as publisher
    from release_metadata import (
        SEMVER_RE,
        VERSION_PATHS,
        package_version_from_text,
        read_release_version,
        read_release_version_texts,
        semver_tuple,
    )

ROOT = Path(__file__).resolve().parents[1]
BOT_TAGGER = {
    "name": publisher.GITHUB_ACTIONS_BOT_LOGIN,
    "email": "41898282+github-actions[bot]@users.noreply.github.com",
}
PLATFORM_PACKAGES = {
    "macos-arm64": "Meridian-{short_sha}-macos-arm64.app.zip",
}


def _validate_context(sha: str, version: str) -> tuple[str, str, str]:
    token = os.environ["GITHUB_TOKEN"]
    repository = os.environ["GITHUB_REPOSITORY"]
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    allowed = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.")
    parts = repository.split("/")
    if api_url != "https://api.github.com":
        raise ValueError("GITHUB_API_URL must be https://api.github.com")
    if len(parts) != 2 or any(not part or part in {".", ".."} or not set(part) <= allowed for part in parts):
        raise ValueError("GITHUB_REPOSITORY must be an owner/repository slug")
    if len(sha) != 40 or any(char not in "0123456789abcdef" for char in sha.lower()):
        raise ValueError("release SHA must be a full commit SHA")
    if SEMVER_RE.fullmatch(version) is None:
        raise ValueError("release version must be x.y.z SemVer")
    return api_url, repository, token


def _is_actions_bot(subject: dict[str, Any]) -> bool:
    return (
        subject.get("id") == publisher.GITHUB_ACTIONS_BOT_ID
        and subject.get("login") == publisher.GITHUB_ACTIONS_BOT_LOGIN
    )


def _candidate_release(
    api_url: str, repository: str, sha: str, token: str
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    tag = f"private-{sha[:12]}"
    release = publisher._release_for_tag(api_url, repository, tag, token)
    if release is None:
        raise RuntimeError(f"private release {tag} does not exist")
    if release.get("tag_name") != tag or release.get("target_commitish") != sha:
        raise RuntimeError(f"private release {tag} is not bound to the exact commit")
    if release.get("draft") or not release.get("prerelease"):
        raise RuntimeError(f"private release {tag} is not an immutable prerelease")
    if not _is_actions_bot(release.get("author", {})):
        raise RuntimeError(f"private release {tag} was not created by GitHub Actions")

    assets = publisher._release_assets(api_url, repository, int(release["id"]), token)
    expected_names = publisher._expected_asset_names(sha)
    by_name = {str(asset.get("name")): asset for asset in assets}
    if len(by_name) != len(assets) or set(by_name) != expected_names:
        raise RuntimeError(f"private release {tag} does not contain the exact enabled-platform asset set")
    for name, asset in by_name.items():
        digest = asset.get("digest")
        if not _is_actions_bot(asset.get("uploader", {})):
            raise RuntimeError(f"private asset {name} was not uploaded by GitHub Actions")
        if (
            not isinstance(digest, str)
            or len(digest) != 71
            or not digest.startswith("sha256:")
            or any(char not in "0123456789abcdef" for char in digest[7:])
        ):
            raise RuntimeError(f"private asset {name} has no valid GitHub SHA-256 digest")
    return release, by_name


def _remote_file(api_url: str, repository: str, path: str, ref: str, token: str) -> str:
    encoded_path = urllib.parse.quote(path, safe="/")
    encoded_ref = urllib.parse.quote(ref, safe="")
    payload = publisher._request_json(
        "GET", f"{api_url}/repos/{repository}/contents/{encoded_path}?ref={encoded_ref}", token
    )
    if (
        not isinstance(payload, dict)
        or payload.get("encoding") != "base64"
        or not isinstance(payload.get("content"), str)
    ):
        raise RuntimeError(f"GitHub returned invalid content for {path} at {ref}")
    try:
        encoded_content = "".join(payload["content"].split())
        return base64.b64decode(encoded_content, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError) as exc:
        raise RuntimeError(f"GitHub returned undecodable content for {path} at {ref}") from exc


def _wait_for_successful_ci(
    api_url: str,
    repository: str,
    sha: str,
    token: str,
    wait_seconds: int,
) -> None:
    deadline = time.monotonic() + wait_seconds
    while True:
        checks = publisher._request_json(
            "GET",
            f"{api_url}/repos/{repository}/commits/{sha}/check-runs?filter=latest&check_name=ci",
            token,
        )
        ci_checks = [
            check
            for check in checks.get("check_runs", [])
            if check.get("name") == "ci" and check.get("app", {}).get("slug") == "github-actions"
        ]
        if len(ci_checks) == 1 and ci_checks[0].get("status") == "completed":
            if ci_checks[0].get("conclusion") == "success":
                return
            raise RuntimeError("exact-commit main CI completed without success")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("exact-commit main CI has not completed successfully")
        time.sleep(min(15, remaining))


def authorize(sha: str, version: str, wait_for_ci_seconds: int = 0) -> None:
    api_url, repository, token = _validate_context(sha, version)
    comparison = publisher._request_json("GET", f"{api_url}/repos/{repository}/compare/{sha}...main", token)
    if comparison.get("status") not in {"ahead", "identical"} or comparison.get("base_commit", {}).get("sha") != sha:
        raise RuntimeError("release candidate is not reachable from main")
    _wait_for_successful_ci(api_url, repository, sha, token, wait_for_ci_seconds)

    commit = publisher._request_json("GET", f"{api_url}/repos/{repository}/commits/{sha}", token)
    parents = commit.get("parents", [])
    if len(parents) != 1 or not isinstance(parents[0].get("sha"), str):
        raise RuntimeError("release intent requires one linear parent")
    parent_sha = parents[0]["sha"]
    texts = {path: _remote_file(api_url, repository, path, sha, token) for path in VERSION_PATHS}
    if read_release_version_texts(texts) != version:
        raise RuntimeError("dispatched version does not match synchronized release metadata")
    parent_version = package_version_from_text(_remote_file(api_url, repository, "package.json", parent_sha, token))
    if semver_tuple(version) <= semver_tuple(parent_version):
        raise RuntimeError("candidate commit does not introduce a newer synchronized version")

    _candidate_release(api_url, repository, sha, token)
    stable = publisher._release_for_tag(api_url, repository, f"v{version}", token)
    if stable is not None:
        _verify_tag(api_url, repository, f"v{version}", sha, token)
        _validate_stable_release(stable, version)
    print(f"Authorized v{version} from exact main commit {sha}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def _download_asset(
    api_url: str,
    repository: str,
    asset: dict[str, Any],
    destination: Path,
    token: str,
) -> None:
    asset_id = int(asset["id"])
    api_asset_url = f"{api_url}/repos/{repository}/releases/assets/{asset_id}"
    headers = publisher._headers(token)
    headers["Accept"] = "application/octet-stream"
    request = urllib.request.Request(api_asset_url, headers=headers)
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        response = opener.open(request, timeout=60)
    except urllib.error.HTTPError as exc:
        if exc.code not in {301, 302, 303, 307, 308}:
            body = exc.read(4096).decode("utf-8", errors="replace")
            raise publisher.GitHubError(exc.code, body) from exc
        location = exc.headers.get("Location")
        if not location:
            raise RuntimeError("GitHub asset download redirect had no location") from exc
        parsed = urllib.parse.urlsplit(location)
        if (
            parsed.scheme != "https"
            or parsed.hostname is None
            or not parsed.hostname.endswith(".githubusercontent.com")
            or parsed.port not in (None, 443)
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise RuntimeError("GitHub asset download redirected to an untrusted origin") from exc
        response = urllib.request.urlopen(urllib.request.Request(location), timeout=300)

    partial = destination.with_name(f".{destination.name}.partial")
    try:
        with response, partial.open("xb") as output:
            shutil.copyfileobj(response, output, length=1024 * 1024)
        partial.replace(destination)
    except Exception:
        partial.unlink(missing_ok=True)
        raise


def download_candidate(sha: str, version: str, platform: str, output: Path) -> None:
    api_url, repository, token = _validate_context(sha, version)
    if read_release_version(ROOT) != version:
        raise RuntimeError("checked-out release metadata does not match the requested version")
    _release, remote = _candidate_release(api_url, repository, sha, token)
    if output.exists():
        if output.is_symlink() or not output.is_dir() or any(output.iterdir()):
            raise ValueError("download output must be a new or empty regular directory")
    else:
        output.mkdir(parents=False)

    package_names = (
        sorted(name for name in remote if not name.endswith(".sha256"))
        if platform == "all"
        else [PLATFORM_PACKAGES[platform].format(short_sha=sha[:12])]
    )
    names = sorted(package_names + [f"{name}.sha256" for name in package_names])
    paths = []
    for name in names:
        path = output / name
        _download_asset(api_url, repository, remote[name], path, token)
        paths.append(path)
    publisher._validate_assets(paths)
    for path in paths:
        if not publisher._remote_asset_matches(remote[path.name], path):
            raise RuntimeError(f"downloaded asset does not match GitHub metadata: {path.name}")
    print(f"Downloaded and verified {len(paths)} private release assets for {platform}")


def _validate_stable_release(release: dict[str, Any], version: str) -> None:
    tag = f"v{version}"
    if release.get("tag_name") != tag:
        raise RuntimeError(f"stable release {tag} is not attached to the exact tag")
    if release.get("prerelease"):
        raise RuntimeError(f"stable release {tag} is marked as a prerelease")
    if not _is_actions_bot(release.get("author", {})):
        raise RuntimeError(f"stable release {tag} was not created by GitHub Actions")


def _tag_ref(api_url: str, repository: str, tag: str, token: str) -> dict[str, Any] | None:
    encoded = urllib.parse.quote(tag, safe="")
    try:
        return publisher._request_json("GET", f"{api_url}/repos/{repository}/git/ref/tags/{encoded}", token)
    except publisher.GitHubError as exc:
        if exc.status == 404:
            return None
        raise


def _verify_tag(api_url: str, repository: str, tag: str, sha: str, token: str) -> None:
    ref = _tag_ref(api_url, repository, tag, token)
    if ref is None:
        raise RuntimeError(f"stable tag {tag} is missing")
    ref_object = ref.get("object", {})
    if ref_object.get("type") == "commit":
        if ref_object.get("sha") != sha:
            raise RuntimeError(f"stable tag {tag} does not target the exact commit")
        return
    if ref_object.get("type") != "tag":
        raise RuntimeError(f"stable tag {tag} has an invalid object type")
    tag_object_sha = ref.get("object", {}).get("sha")
    tag_object = publisher._request_json("GET", f"{api_url}/repos/{repository}/git/tags/{tag_object_sha}", token)
    if tag_object.get("tag") != tag or tag_object.get("object", {}).get("sha") != sha:
        raise RuntimeError(f"stable tag {tag} does not target the exact commit")
    tagger = tag_object.get("tagger", {})
    if tagger.get("name") != BOT_TAGGER["name"] or tagger.get("email") != BOT_TAGGER["email"]:
        raise RuntimeError(f"stable tag {tag} was not created by the release bot")


def _verify_owner_stable_tag_creation(
    api_url: str,
    repository: str,
    token: str,
) -> dict[str, Any]:
    repo = publisher._request_json("GET", f"{api_url}/repos/{repository}", token)
    if repo.get("private") is not True:
        raise RuntimeError("release repository must remain private")
    owner = repo.get("owner", {})
    viewer = publisher._request_json("GET", f"{api_url}/user", token)
    if (
        not isinstance(owner.get("id"), int)
        or isinstance(owner.get("id"), bool)
        or owner["id"] <= 0
        or not isinstance(owner.get("login"), str)
        or not owner["login"].strip()
    ):
        raise RuntimeError("stable version tags must be created with the repository owner's credential")
    if owner.get("type") == "Organization":
        membership = publisher._request_json("GET", f"{api_url}/user/memberships/orgs/{owner['login']}", token)
        is_owner = (
            membership.get("state") == "active"
            and membership.get("role") == "admin"
            and membership.get("organization", {}).get("id") == owner["id"]
        )
    else:
        is_owner = viewer.get("id") == owner["id"] and viewer.get("login") == owner["login"]
    if not is_owner:
        raise RuntimeError("stable version tags must be created with the repository owner's credential")
    return owner


def create_stable_tag(sha: str, version: str) -> None:
    api_url, repository, token = _validate_context(sha, version)
    _verify_owner_stable_tag_creation(api_url, repository, token)
    authorize(sha, version)
    tag = f"v{version}"
    if _tag_ref(api_url, repository, tag, token) is None:
        publisher._request_json(
            "POST",
            f"{api_url}/repos/{repository}/git/refs",
            token,
            {"ref": f"refs/tags/{tag}", "sha": sha},
        )
    _verify_tag(api_url, repository, tag, sha, token)
    print(f"Verified owner-created stable tag {tag} at exact commit {sha}")


def _ensure_stable_release(api_url: str, repository: str, sha: str, version: str, token: str) -> dict[str, Any]:
    tag = f"v{version}"
    release = publisher._release_for_tag(api_url, repository, tag, token)
    if release is None:
        release = publisher._request_json(
            "POST",
            f"{api_url}/repos/{repository}/releases",
            token,
            {
                "tag_name": tag,
                "name": f"Meridian {tag}",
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
    _validate_stable_release(release, version)
    return release


def publish_stable(sha: str, version: str, assets_dir: Path) -> None:
    api_url, repository, token = _validate_context(sha, version)
    if read_release_version(ROOT) != version:
        raise RuntimeError("checked-out release metadata does not match the requested version")
    paths = publisher._validate_assets(list(assets_dir.iterdir()))
    if {path.name for path in paths} != publisher._expected_asset_names(sha):
        raise ValueError("stable publication requires the exact enabled-platform candidate assets")
    _candidate, candidate_assets = _candidate_release(api_url, repository, sha, token)
    for path in paths:
        if not publisher._remote_asset_matches(candidate_assets[path.name], path):
            raise RuntimeError(f"local stable asset differs from private candidate: {path.name}")

    tag = f"v{version}"
    _verify_tag(api_url, repository, tag, sha, token)
    release = _ensure_stable_release(api_url, repository, sha, version, token)
    release_id = int(release["id"])
    remote_assets = publisher._release_assets(api_url, repository, release_id, token)
    remote = {asset["name"]: asset for asset in remote_assets}
    unexpected = set(remote) - publisher._expected_asset_names(sha)
    if unexpected:
        raise RuntimeError(f"stable draft contains unexpected assets: {', '.join(sorted(unexpected))}")

    for path in paths:
        existing = remote.get(path.name)
        if existing is not None:
            if not publisher._remote_asset_matches(existing, path):
                raise RuntimeError(f"stable asset does not match verified candidate: {path.name}")
            continue
        if not release.get("draft"):
            raise RuntimeError(f"immutable stable release is missing {path.name}")
        publisher._upload_asset(release["upload_url"], path, token)

    complete = publisher._release_assets(api_url, repository, release_id, token)
    complete_by_name = {asset["name"]: asset for asset in complete}
    if set(complete_by_name) != publisher._expected_asset_names(sha):
        raise RuntimeError("stable release did not assemble the exact enabled-platform asset set")
    for path in paths:
        if not publisher._remote_asset_matches(complete_by_name[path.name], path):
            raise RuntimeError(f"stable upload verification failed for {path.name}")

    if not release.get("draft"):
        print(f"Verified immutable stable release {tag}")
        return
    published = publisher._request_json(
        "PATCH",
        f"{api_url}/repos/{repository}/releases/{release_id}",
        token,
        {"draft": False, "prerelease": False, "make_latest": "true"},
    )
    _validate_stable_release(published, version)
    if published.get("draft"):
        raise RuntimeError(f"stable release {tag} remained a draft")
    print(f"Published immutable stable release {tag} from exact commit {sha}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    authorize_parser = subparsers.add_parser("authorize")
    authorize_parser.add_argument("--sha", required=True)
    authorize_parser.add_argument("--version", required=True)
    authorize_parser.add_argument("--wait-for-ci-seconds", type=int, default=0)

    download_parser = subparsers.add_parser("download")
    download_parser.add_argument("--sha", required=True)
    download_parser.add_argument("--version", required=True)
    download_parser.add_argument("--platform", choices=[*PLATFORM_PACKAGES, "all"], required=True)
    download_parser.add_argument("--output", type=Path, required=True)

    publish_parser = subparsers.add_parser("publish")
    publish_parser.add_argument("--sha", required=True)
    publish_parser.add_argument("--version", required=True)
    publish_parser.add_argument("--assets-dir", type=Path, required=True)

    tag_parser = subparsers.add_parser("create-tag")
    tag_parser.add_argument("--sha", required=True)
    tag_parser.add_argument("--version", required=True)

    args = parser.parse_args()
    if args.command == "authorize":
        if args.wait_for_ci_seconds < 0:
            parser.error("--wait-for-ci-seconds must be non-negative")
        authorize(args.sha, args.version, args.wait_for_ci_seconds)
    elif args.command == "download":
        download_candidate(args.sha, args.version, args.platform, args.output)
    elif args.command == "publish":
        publish_stable(args.sha, args.version, args.assets_dir)
    else:
        create_stable_tag(args.sha, args.version)


if __name__ == "__main__":
    main()
