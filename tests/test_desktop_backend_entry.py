import sys

import pytest
import uvicorn

from desktop import backend_entry


def test_macos_backend_binds_with_lazy_asgi_app(monkeypatch):
    captured = {}

    monkeypatch.delitem(sys.modules, "server.api", raising=False)
    monkeypatch.setattr(backend_entry.sys, "platform", "darwin")
    monkeypatch.setattr(
        backend_entry.sys,
        "argv",
        ["meridian-backend", "--host", "127.0.0.1", "--port", "19321"],
    )

    def capture_run(app, **options):
        captured["app"] = app
        captured["options"] = options

    monkeypatch.setattr(uvicorn, "run", capture_run)

    backend_entry.main()

    assert isinstance(captured["app"], backend_entry._LazyApp)
    assert "server.api" not in sys.modules
    assert captured["options"] == {
        "host": "127.0.0.1",
        "port": 19321,
        "log_level": "info",
        "loop": "asyncio",
        "http": "h11",
        "lifespan": "off",
    }


@pytest.mark.parametrize("host", ["0.0.0.0", "::", "192.0.2.10", "example.com"])
def test_backend_entry_rejects_non_loopback_hosts(monkeypatch, host):
    monkeypatch.setattr(backend_entry.sys, "argv", ["meridian-backend", "--host", host])
    with pytest.raises(SystemExit) as exc:
        backend_entry.main()
    assert exc.value.code == 2


@pytest.mark.parametrize("port", ["0", "65536"])
def test_backend_entry_rejects_invalid_ports(monkeypatch, port):
    monkeypatch.setattr(backend_entry.sys, "argv", ["meridian-backend", "--port", port])
    with pytest.raises(SystemExit) as exc:
        backend_entry.main()
    assert exc.value.code == 2


def test_backend_entry_dispatches_plugin_commands_without_starting_the_server(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(tmp_path / "plugins" / "registry.json"))
    monkeypatch.setattr(
        backend_entry.sys,
        "argv",
        ["meridian-backend", "plugin", "install", str(tmp_path / "missing.tar.gz"), "--sha256", "0" * 64],
    )
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: pytest.fail("the server started"))
    monkeypatch.delitem(sys.modules, "server.api", raising=False)

    assert backend_entry.main() == 1
    assert "stdin is not a terminal" in capsys.readouterr().err
    assert "server.api" not in sys.modules
