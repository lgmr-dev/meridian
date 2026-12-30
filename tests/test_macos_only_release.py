from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from tools import promote_stable_release as promotion
from tools import publish_private_release as publisher

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("asset_case", ["macos", "missing-checksum", "linux-only", "old-four-assets", "duplicate"])
def test_candidate_contract_rejects_incomplete_extra_or_duplicate_assets(
    monkeypatch: pytest.MonkeyPatch, asset_case: str
) -> None:
    sha = "a" * 40
    macos = "Meridian-aaaaaaaaaaaa-macos-arm64.app.zip"
    linux = "Meridian-aaaaaaaaaaaa-linux-x64.deb"
    names = {
        "macos": [macos, f"{macos}.sha256"],
        "missing-checksum": [macos],
        "linux-only": [linux, f"{linux}.sha256"],
        "old-four-assets": [macos, f"{macos}.sha256", linux, f"{linux}.sha256"],
        "duplicate": [macos, f"{macos}.sha256", macos],
    }[asset_case]
    bot = {"id": publisher.GITHUB_ACTIONS_BOT_ID, "login": publisher.GITHUB_ACTIONS_BOT_LOGIN}

    def request(method: str, url: str, _token: str) -> dict | list:
        assert method == "GET", "candidate validation must never mutate a release"
        if url.endswith("/releases/tags/private-aaaaaaaaaaaa"):
            return {
                "id": 1,
                "tag_name": "private-aaaaaaaaaaaa",
                "target_commitish": sha,
                "draft": False,
                "prerelease": True,
                "author": bot,
            }
        assert "/releases/1/assets" in url
        return [{"name": name, "digest": f"sha256:{'0' * 64}", "uploader": bot} for name in names]

    monkeypatch.setattr(publisher, "_request_json", request)
    if asset_case == "macos":
        _release, assets = promotion._candidate_release("https://api.github.com", "owner/repo", sha, "token")
        assert set(assets) == {macos, f"{macos}.sha256"}
    else:
        with pytest.raises(RuntimeError, match="exact enabled-platform asset set"):
            promotion._candidate_release("https://api.github.com", "owner/repo", sha, "token")


def test_ci_builds_the_toolchain_image_that_compose_uses() -> None:
    compose = yaml.safe_load((ROOT / "compose.yaml").read_text())
    image = compose["services"]["meridian"]["image"]
    steps = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]["ci"]["steps"]
    commands = [step.get("run") for step in steps]
    build = commands.index(f"docker build --file Dockerfile.toolchain --tag {image} .")
    assert build < commands.index("make pr-ready")


def test_linux_jobs_cannot_queue_or_block_stable_publication() -> None:
    desktop = yaml.safe_load((ROOT / ".github/workflows/desktop-linux.yml").read_text())
    assert all(job["if"] == "false" for job in desktop["jobs"].values())
    promotion = yaml.safe_load((ROOT / ".github/workflows/promote-stable.yml").read_text())
    assert promotion["jobs"]["verify-linux"]["if"] == "false"
    assert promotion["jobs"]["publish"]["needs"] == ["authorize", "verify-macos"]
