from pathlib import Path

import pytest

from server.platform import config_store, runtime


def _simulate_ascii_process_locale(monkeypatch: pytest.MonkeyPatch) -> None:
    original_read_text = Path.read_text

    def read_text_with_ascii_default(path: Path, encoding: str | None = None, errors: str | None = None) -> str:
        return original_read_text(path, encoding=encoding or "ascii", errors=errors)

    monkeypatch.setattr(Path, "read_text", read_text_with_ascii_default)


def test_config_json_readers_decode_app_written_unicode_as_utf8(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "unicode.json"
    path.write_bytes(b'{"name":"Conta S\xc3\xa3o Jos\xc3\xa9"}')
    _simulate_ascii_process_locale(monkeypatch)

    assert runtime._read_json_object(path, "Meridian config") == {"name": "Conta São José"}
    assert config_store._read_user_config_json(path) == {"name": "Conta São José"}


def test_config_json_decode_failure_preserves_original_bytes(tmp_path: Path) -> None:
    path = tmp_path / "invalid.json"
    original = b'{"name":"\xff"}'
    path.write_bytes(original)

    with pytest.raises(config_store.ConfigStoreError, match="could not be read as JSON"):
        config_store._read_user_config_json(path)

    with pytest.raises(RuntimeError, match="could not be read as JSON"):
        runtime._read_json_object(path, "Meridian config")

    assert path.read_bytes() == original
