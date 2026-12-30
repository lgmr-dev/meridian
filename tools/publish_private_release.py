#!/usr/bin/env python3
"""Assemble and freeze checksum-verified assets in an exact-commit prerelease."""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

if __package__:
    from tools.release_metadata import package_version_from_text, read_release_version, semver_tuple
else:
    from release_metadata import package_version_from_text, read_release_version, semver_tuple

API_VERSION = "2022-11-28"
USER_AGENT = "meridian-private-release"
GITHUB_ACTIONS_BOT_ID = 41898282
GITHUB_ACTIONS_BOT_LOGIN = "github-actions[bot]"
PLATFORM_ASSET_NAMES = ("Meridian-{short_sha}-macos-arm64.app.zip",)
ROOT = Path(__file__).resolve().parents[1]


class GitHubError(RuntimeError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"GitHub API returned HTTP {status}: {message[:500]}")
        self.status = status


def _headers(token: str) -> dict[str, str]:
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "User-Agent": USER_AGENT,
        "X-GitHub-Api-Version": API_VERSION,
    }


def _request_json(method: str, url: str, token: str, payload: dict[str, Any] | None = None) -> Any:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = _headers(token)
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
    except urllib.error.HTTPError as exc:
        body = exc.read(4096).decode("utf-8", errors="replace")
        raise GitHubError(exc.code, body) from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"GitHub API request failed: {exc.reason}") from exc
    return json.loads(body) if body else None


def _validate_assets(paths: list[Path]) -> list[Path]:
    assets = sorted(paths, key=lambda path: path.name)
    if not assets:
        raise ValueError("at least one package plus its .sha256 sidecar is required")
    if len({path.name for path in assets}) != len(assets):
        raise ValueError("asset basenames must be unique")
    for path in assets:
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"asset is not a regular file: {path}")

    packages = [path for path in assets if path.suffix != ".sha256"]
    sidecars = {path.name: path for path in assets if path.suffix == ".sha256"}
    if not packages:
        raise ValueError("no package asset was provided")
    if len(assets) != 2 * len(packages):
        raise ValueError("every package must have exactly one .sha256 sidecar")

    for package in packages:
        sidecar = sidecars.get(f"{package.name}.sha256")
        if sidecar is None:
            raise ValueError(f"missing checksum sidecar for {package.name}")
        fields = sidecar.read_text(encoding="ascii").strip().split()
        if len(fields) != 2 or fields[1] != package.name:
            raise ValueError(f"invalid checksum sidecar format for {package.name}")
        expected = fields[0].lower()
        if len(expected) != 64 or any(char not in "0123456789abcdef" for char in expected):
            raise ValueError(f"invalid SHA-256 digest for {package.name}")
        digest = hashlib.sha256()
        with package.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        actual = digest.hexdigest()
        if actual != expected:
            raise ValueError(f"checksum mismatch for {package.name}")
    return assets


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _expected_asset_names(sha: str) -> frozenset[str]:
    packages = {template.format(short_sha=sha[:12]) for template in PLATFORM_ASSET_NAMES}
    return frozenset(packages | {f"{name}.sha256" for name in packages})


def _remote_asset_matches(asset: dict[str, Any], path: Path) -> bool:
    return (
        asset.get("name") == path.name
        and asset.get("size") == path.stat().st_size
        and asset.get("digest") == f"sha256:{_sha256(path)}"
        and asset.get("uploader", {}).get("id") == GITHUB_ACTIONS_BOT_ID
        and asset.get("uploader", {}).get("login") == GITHUB_ACTIONS_BOT_LOGIN
    )


def _release_for_tag(api_url: str, repository: str, tag: str, token: str) -> dict[str, Any] | None:
    encoded_tag = urllib.parse.quote(tag, safe="")
    try:
        return _request_json("GET", f"{api_url}/repos/{repository}/releases/tags/{encoded_tag}", token)
    except GitHubError as exc:
        if exc.status != 404:
            raise
    releases = _request_json("GET", f"{api_url}/repos/{repository}/releases?per_page=100", token)
    matches = [release for release in releases if release.get("tag_name") == tag]
    if len(matches) > 1:
        raise RuntimeError(f"multiple releases use tag {tag}")
    return matches[0] if matches else None


def _ensure_release(api_url: str, repository: str, sha: str, token: str) -> dict[str, Any]:
    tag = f"private-{sha[:12]}"
    release = _release_for_tag(api_url, repository, tag, token)
    if release is None:
        payload = {
            "tag_name": tag,
            "target_commitish": sha,
            "name": f"Private Meridian build {sha[:12]}",
            "body": (
                f"Private test packages built and launch-smoked from exact commit {sha}. "
                "macOS is ad hoc signed. Linux publication is temporarily suspended. "
                "Verify each SHA-256 sidecar before use."
            ),
            "draft": True,
            "prerelease": True,
            "make_latest": "false",
        }
        try:
            release = _request_json("POST", f"{api_url}/repos/{repository}/releases", token, payload)
        except GitHubError as exc:
            if exc.status != 422:
                raise
            for _ in range(10):
                time.sleep(1)
                release = _release_for_tag(api_url, repository, tag, token)
                if release is not None:
                    break
            else:
                raise RuntimeError(f"release {tag} was created concurrently but could not be read") from exc

    if release.get("tag_name") != tag:
        raise RuntimeError(f"release tag mismatch: expected {tag!r}")
    if release.get("target_commitish") != sha:
        raise RuntimeError(f"release {tag} targets a different commit")
    if not release.get("prerelease"):
        raise RuntimeError(f"release {tag} is not a prerelease")
    author = release.get("author", {})
    if author.get("id") != GITHUB_ACTIONS_BOT_ID or author.get("login") != GITHUB_ACTIONS_BOT_LOGIN:
        raise RuntimeError(f"release {tag} was not created by GitHub Actions")
    return release


def _release_assets(api_url: str, repository: str, release_id: int, token: str) -> list[dict[str, Any]]:
    assets = _request_json(
        "GET",
        f"{api_url}/repos/{repository}/releases/{release_id}/assets?per_page=100",
        token,
    )
    if not isinstance(assets, list):
        raise RuntimeError("GitHub returned an invalid release asset list")
    return assets


def _upload_asset(upload_url: str, path: Path, token: str) -> dict[str, Any]:
    base_url = upload_url.split("{", 1)[0]
    parsed = urllib.parse.urlsplit(base_url)
    if (
        parsed.scheme != "https"
        or parsed.hostname != "uploads.github.com"
        or parsed.port not in (None, 443)
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise RuntimeError("GitHub returned an invalid release upload URL")
    target = f"{parsed.path}?{urllib.parse.urlencode({'name': path.name})}"
    headers = _headers(token)
    headers.update({"Content-Type": "application/octet-stream", "Content-Length": str(path.stat().st_size)})
    connection = http.client.HTTPSConnection(parsed.hostname, parsed.port or 443, timeout=300)
    try:
        with path.open("rb") as stream:
            connection.request("POST", target, body=stream, headers=headers)
            response = connection.getresponse()
            body = response.read()
        if response.status != 201:
            raise GitHubError(response.status, body.decode("utf-8", errors="replace"))
        result = json.loads(body)
    finally:
        connection.close()
    if (
        result.get("name") != path.name
        or result.get("size") != path.stat().st_size
        or result.get("digest") != f"sha256:{_sha256(path)}"
        or result.get("uploader", {}).get("id") != GITHUB_ACTIONS_BOT_ID
        or result.get("uploader", {}).get("login") != GITHUB_ACTIONS_BOT_LOGIN
    ):
        raise RuntimeError(f"uploaded asset verification failed for {path.name}")
    return result


def _maybe_dispatch_stable_candidate(
    api_url: str,
    repository: str,
    sha: str,
    token: str,
) -> None:
    version = read_release_version(ROOT)
    parent_package = subprocess.run(
        ["git", "show", f"{sha}^:package.json"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    if parent_package.returncode != 0:
        raise RuntimeError("could not verify release intent against the parent commit")
    parent_version = package_version_from_text(parent_package.stdout)
    if version == parent_version:
        return
    if semver_tuple(version) <= semver_tuple(parent_version):
        raise RuntimeError(f"release version {version} is not newer than parent {parent_version}")

    _request_json(
        "POST",
        f"{api_url}/repos/{repository}/dispatches",
        token,
        {
            "event_type": "stable-release-candidate",
            "client_payload": {
                "sha": sha,
                "version": version,
            },
        },
    )
    print(f"Dispatched native stable verification for v{version} from exact commit {sha}")


def publish(paths: list[Path]) -> None:
    assets = _validate_assets(paths)
    token = os.environ["GITHUB_TOKEN"]
    repository = os.environ["GITHUB_REPOSITORY"]
    sha = os.environ["GITHUB_SHA"]
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    repository_parts = repository.split("/")
    allowed_repository_chars = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.")
    if api_url != "https://api.github.com":
        raise ValueError("GITHUB_API_URL must be https://api.github.com")
    if len(repository_parts) != 2 or any(
        not part or part in {".", ".."} or not set(part) <= allowed_repository_chars for part in repository_parts
    ):
        raise ValueError("GITHUB_REPOSITORY must be an owner/repository slug")
    if len(sha) != 40 or any(char not in "0123456789abcdef" for char in sha.lower()):
        raise ValueError("GITHUB_SHA must be a full commit SHA")

    expected_names = _expected_asset_names(sha)
    local_names = {asset.name for asset in assets}
    if not local_names <= expected_names:
        unexpected = ", ".join(sorted(local_names - expected_names))
        raise ValueError(f"unexpected exact-commit asset name(s): {unexpected}")

    release = _ensure_release(api_url, repository, sha, token)
    release_id = int(release["id"])
    existing = _release_assets(api_url, repository, release_id, token)
    existing_by_name = {asset["name"]: asset for asset in existing}
    unexpected_remote = set(existing_by_name) - expected_names
    if unexpected_remote:
        names = ", ".join(sorted(unexpected_remote))
        raise RuntimeError(f"release contains unexpected asset(s): {names}")

    for asset in assets:
        remote = existing_by_name.get(asset.name)
        if remote is not None and _remote_asset_matches(remote, asset):
            print(f"Verified existing {asset.name} on {release['tag_name']}")
            continue
        if not release.get("draft"):
            raise RuntimeError(f"immutable release asset does not match local {asset.name}")
        if remote is not None:
            _request_json(
                "DELETE",
                f"{api_url}/repos/{repository}/releases/assets/{int(remote['id'])}",
                token,
            )
        _upload_asset(release["upload_url"], asset, token)
        print(f"Uploaded {asset.name} to draft {release['tag_name']}")

    complete_assets = _release_assets(api_url, repository, release_id, token)
    complete_by_name = {asset["name"]: asset for asset in complete_assets}
    unexpected_remote = set(complete_by_name) - expected_names
    if unexpected_remote:
        names = ", ".join(sorted(unexpected_remote))
        raise RuntimeError(f"release contains unexpected asset(s): {names}")
    if set(complete_by_name) != expected_names:
        remaining = ", ".join(sorted(expected_names - set(complete_by_name)))
        if not release.get("draft"):
            raise RuntimeError(f"immutable release is incomplete; missing: {remaining}")
        print(f"Draft {release['tag_name']} is waiting for: {remaining}")
        return
    untrusted_uploaders = sorted(
        name
        for name, asset in complete_by_name.items()
        if asset.get("uploader", {}).get("id") != GITHUB_ACTIONS_BOT_ID
        or asset.get("uploader", {}).get("login") != GITHUB_ACTIONS_BOT_LOGIN
    )
    if untrusted_uploaders:
        names = ", ".join(untrusted_uploaders)
        raise RuntimeError(f"release contains asset(s) not uploaded by GitHub Actions: {names}")
    invalid_digests = sorted(
        name
        for name, asset in complete_by_name.items()
        if not isinstance(asset.get("digest"), str)
        or not asset["digest"].startswith("sha256:")
        or len(asset["digest"]) != 71
        or any(char not in "0123456789abcdef" for char in asset["digest"][7:])
    )
    if invalid_digests:
        names = ", ".join(invalid_digests)
        raise RuntimeError(f"release contains asset(s) without a valid GitHub SHA-256 digest: {names}")
    if not release.get("draft"):
        print(f"Verified immutable release {release['tag_name']}")
        _maybe_dispatch_stable_candidate(api_url, repository, sha, token)
        return

    try:
        published = _request_json(
            "PATCH",
            f"{api_url}/repos/{repository}/releases/{release_id}",
            token,
            {"draft": False, "prerelease": True, "make_latest": "false"},
        )
    except GitHubError as exc:
        if exc.status != 422:
            raise
        published = _release_for_tag(api_url, repository, release["tag_name"], token)
    if published is None or published.get("draft") or not published.get("prerelease"):
        raise RuntimeError(f"release {release['tag_name']} was not finalized as a prerelease")
    print(f"Published immutable exact-commit prerelease {release['tag_name']}")
    _maybe_dispatch_stable_candidate(api_url, repository, sha, token)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", nargs="+", type=Path)
    args = parser.parse_args()
    publish(args.assets)


if __name__ == "__main__":
    main()
