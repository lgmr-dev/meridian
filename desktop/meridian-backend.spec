# -*- mode: python ; coding: utf-8 -*-

import os
import runpy
import sys
from pathlib import Path

block_cipher = None
interpreter_options = [("X utf8", None, "OPTION")]
project_root = Path(SPECPATH).parent
is_macos = sys.platform == "darwin"
codesign_identity = os.environ.get("APPLE_SIGNING_IDENTITY") if is_macos else None
strategy_manifest_path = project_root / "desktop" / "strategy-source-manifest.json"
strategy_manifest_tools = runpy.run_path(str(project_root / "desktop" / "generate-strategy-source-manifest.py"))
strategy_manifest_tools["verify_manifest"](project_root, strategy_manifest_path)

a = Analysis(
    [str(project_root / "desktop" / "backend_entry.py")],
    pathex=[str(project_root)],
    binaries=[],
    datas=[
        (str(project_root / "server" / "stock_selection_identity.json"), "server"),
        (str(strategy_manifest_path), "desktop"),
    ],
    hiddenimports=[
        "uvicorn",
        "uvicorn.logging",
        "uvicorn.loops",
        "uvicorn.loops.auto",
        "uvicorn.protocols",
        "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan",
        "uvicorn.lifespan.on",
        "fastapi",
        "starlette",
        "starlette.responses",
        "starlette.routing",
        "starlette.middleware",
        "starlette.middleware.cors",
        "anyio",
        "anyio._backends",
        "anyio._backends._asyncio",
        "pydantic",
        "pydantic_core",
        "numpy",
        "numpy._core",
        "scipy",
        "scipy.optimize",
        "scipy.cluster",
        "scipy.cluster.hierarchy",
        "scipy.spatial",
        "scipy.spatial.distance",
        "pandas",
        "pandas.io.formats.style",
        "openpyxl",
        "yfinance",
        "httpx",
        "httpx._transports",
        "httpx._transports.default",
        "bs4",
        "pandas_datareader",
        "server",
        "server.api",
        "server.features.retirement.engine",
        "server.features.strategy.backtest",
        "server.features.strategy.optimizer",
        "server.features.retirement.realestate",
        "server.features.stock_selection.valuation",
        "server.features.stock_selection.stock_screening",
        "server.features.stock_selection.index_constituents",
        "server.features.strategy.clustering",
        "server.plugins.cli",
        "server.plugins.routes",
        "multiprocessing",
        "multiprocessing.resource_tracker",
        "multiprocessing.popen_spawn_posix",
        "email.mime.text",
        "email.mime.multipart",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "PIL",
        "Pillow",
        "PyQt5",
        "PyQt6",
        "PySide2",
        "PySide6",
        "IPython",
        "notebook",
        "sphinx",
        "pytest",
    ],
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

if is_macos:
    exe = EXE(
        pyz,
        a.scripts,
        interpreter_options,
        exclude_binaries=True,
        name="meridian-backend",
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=True,
        upx_exclude=[],
        console=True,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=codesign_identity,
        entitlements_file=None,
    )
    coll = COLLECT(
        exe,
        a.binaries,
        a.datas,
        strip=False,
        upx=True,
        upx_exclude=[],
        name="meridian-backend",
    )
else:
    exe = EXE(
        pyz,
        a.scripts,
        a.binaries,
        a.datas,
        interpreter_options,
        name="meridian-backend",
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=True,
        upx_exclude=[],
        runtime_tmpdir=None,
        console=True,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
    )
