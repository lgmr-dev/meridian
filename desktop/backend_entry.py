from __future__ import annotations

import argparse
import ipaddress
import sys


class _LazyApp:
    def __init__(self) -> None:
        self._app = None

    async def __call__(self, scope, receive, send) -> None:
        if self._app is None:
            from server.api import app

            self._app = app
        await self._app(scope, receive, send)


def _loopback_host(value: str) -> str:
    candidate = value.strip()
    if candidate == "localhost":
        return candidate
    try:
        if ipaddress.ip_address(candidate).is_loopback:
            return candidate
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("host must be localhost or a loopback IP address")


def _tcp_port(value: str) -> int:
    try:
        port = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("port must be an integer") from exc
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("port must be between 1 and 65535")
    return port


def main() -> int | None:
    if sys.argv[1:2] == ["plugin"]:
        from server.plugins.cli import main as plugin_main

        return plugin_main(sys.argv[2:])
    parser = argparse.ArgumentParser(description="Meridian backend sidecar")
    parser.add_argument("--port", type=_tcp_port, default=18321, help="Port to listen on")
    parser.add_argument("--host", type=_loopback_host, default="127.0.0.1", help="Loopback host to bind to")
    args = parser.parse_args()

    import uvicorn

    if sys.platform == "darwin":
        app = _LazyApp()
        macos_server_options = {"loop": "asyncio", "http": "h11", "lifespan": "off"}
    else:
        from server.api import app

        macos_server_options = {}

    uvicorn.run(app, host=args.host, port=args.port, log_level="info", **macos_server_options)


if __name__ == "__main__":
    sys.exit(main() or 0)
