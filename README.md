# Meridian

Meridian is a local-first personal finance application. It has six tabs:
Retirement, Strategy, Stock Selection, Net Worth, Budget and Tax. A React
frontend calls a FastAPI backend on the loopback interface. A Tauri shell
packages both as a desktop app for macOS ARM64. See [SUPPORT.md](SUPPORT.md)
for the supported platforms.

The repository holds only generated synthetic data. Meridian does not give
financial or tax advice.

## Run the app

Install the dependencies, then start the backend and the frontend:

```bash
make install
make dev
```

`make dev` starts FastAPI on port 8000 and Vite on port 5173, both on
127.0.0.1. Do not start Vite alone for normal work. The frontend loads the
saved config from the backend. Without the backend, the UI uses browser
`localStorage` only. `make ui` starts this UI-only mode on purpose.

Run `make help` to see all targets. New contributors start with
[docs/setup/contributor.md](docs/setup/contributor.md).

Keep `VITE_API_URL` empty. The web build then sends API requests to the same
origin, and Vite forwards `/api` to the backend. The desktop build loads
`.env.desktop`, and the app gets the sidecar port from Tauri at startup.
`CORS_ORIGINS` is a comma-separated list. The backend accepts only loopback
http(s) origins and the exact Tauri app origins.

### Containers

Use `make dev-container-synthetic`. `make dev-container` uses the real data
directory of the desktop app. See
[docs/setup/container.md](docs/setup/container.md) and the
[demo data](docs/setup/contributor.md#demo-data).

## Data directory

The backend reads the data directory from the first of these sources:

1. The `DATA_DIR` environment variable.
2. The `data_dir` field of `~/.meridian.json`.
3. `./data`.

When `DATA_DIR` is set, the UI cannot change the data directory. A new data
directory applies only after a restart. Until the restart, the backend
refuses all API work except `/health` and `/api/config/data-dir`. Meridian
does not copy or merge data from the old directory into the new one.

API keys come from environment variables or from `.secrets.json` in the data
directory. `SHARADAR_API_KEY` has priority over the stored key.

The backend sets the process umask to `077`, so only the owner can read the
files that it creates.

The desktop app does not set `DATA_DIR` for its backend, so the user can change
the data directory in the app. On the first start, the app writes its app data
directory to `~/.meridian.json` only when that file does not exist.

## Market data

A Retirement or Strategy run downloads the market data that it needs into the
data directory. To fetch the prices and the U.S. CPI before a run, call the
API:

```bash
curl -X POST http://localhost:8000/api/download \
  -H "Content-Type: application/json" \
  -d '{"tickers": ["SPY", "AGG"], "start_date": "1990-01-01", "download_inflation": true}'
```

`data_source` is `yfinance` (the default) or `sharadar`.

A price CSV is fresh for 24 hours, but only in the month (UTC) of its download.
It also stays fresh when it holds the final close of the latest completed month
and Meridian fetched it at least 6 hours after that month ended (UTC). Each
price workflow excludes the current month.

## Plug-ins

Some data comes from plug-ins:

- [`meridian-provider-sharadar`](https://github.com/lgmr-dev/meridian-provider-sharadar):
  Sharadar data
- [`meridian-provider-fii`](https://github.com/lgmr-dev/meridian-provider-fii):
  the FundsExplorer fields of Brazilian FIIs
- the Tax tab: a tax plug-in for the territory. No public tax plug-in exists.

To install one, quit Meridian and run the install command with the SHA-256
digest of the release asset:

```bash
.venv/bin/python -m server.plugins install <archive> --sha256 <digest>
```

In the packaged macOS app, run `Contents/MacOS/meridian-backend plugin install`
inside the installed bundle with the same arguments. The command writes
the registry to the absolute path in `MERIDIAN_PLUGIN_REGISTRY`, or by default
to `~/.meridian/plugins/registry.json`. The plug-in contract and the trust model
are in [contracts/README.md](contracts/README.md).

A `sharadar` request fails with these status codes:

- 503: the plug-in is not installed or not ready.
- 502: the plug-in crashed.
- 422: the host cannot resolve a Sharadar key from the environment or the
  stored secrets.

Without a tax plug-in, the Tax tab shows that the plug-in is missing and shows
no tax amount.

## Desktop app

Build the desktop app on macOS ARM64 or Linux x64:

```bash
make desktop
```

On macOS, the build signs the app ad hoc, verifies it and installs it at
`~/Applications/Meridian.app`. On Linux, it makes a `.deb` package.

To build a test copy and keep the installed app, set `SIGNED_MACOS_APP` to a
path that ends in `.app`:

```bash
SIGNED_MACOS_APP="$HOME/Developer/Test/Meridian.app" make desktop
```

The test copy uses the same data directory and the same WebKit storage as the
installed app. It also has the same single-instance lock. Quit the installed
app before you open the test copy. Delete the test copy after the test,
because the Dock can start an old copy with the same bundle identifier.

The release process and the current version are in
[docs/releases/current.md](docs/releases/current.md). The CI rules are in
[docs/ci/github-actions.md](docs/ci/github-actions.md).

On macOS, the app waits 30 seconds for the backend health check, and
`desktop/smoke-macos-backend.sh` fails when the backend does not open its port
in 30 seconds. Change the two limits together. Linux waits 120 seconds.

With `MERIDIAN_LAUNCH_SMOKE=1`, the app does not take the single-instance lock
and keeps the webview storage in memory. The launch smoke uses this, so it does
not touch the installed app.

On macOS, the backend sidecar opens its port before it imports the API, and it
starts Uvicorn with `lifespan="off"`. A FastAPI startup or shutdown handler does
not run in the macOS app.

### Release signing

No installer is published. The [release
path](docs/security/branch-protection.md#release-path) lists what a public
installer needs first.

The macOS desktop job seals the bundle resources with an ad hoc signature and
verifies the bundle before the launch smoke. Without the seal, macOS reports a
downloaded app as damaged.

Do not run `xattr -c` on the app after you sign it. The shell-script sidecar
launcher keeps its code signature in extended attributes.
`desktop/verify-macos-app.sh` removes only `com.apple.FinderInfo` and
`com.apple.ResourceFork`.

## Documentation

- [Retirement methodology](docs/retirement.md)
- [Strategy methodology](docs/strategy.md)
- [Stock Selection contract](docs/stock-selection.md)
- [Budget data contract](docs/budget-contract.md)
- [Budget invariants](docs/budget-assumptions.md)
- [Net Worth invariants](docs/networth-assumptions.md)
- [Period navigation](docs/period-navigation.md)
- [Contributing](CONTRIBUTING.md), [support](SUPPORT.md) and [security
  policy](SECURITY.md)
- [Runtime trust boundary](docs/security/public-repository.md)

## License

Copyright (C) 2026 Luis Ribeiro.

Meridian is free software under the GNU Affero General Public License, version 3
only. See [LICENSE](LICENSE). The files in `contracts/` are under the Apache
License 2.0 instead. See [contracts/LICENSE](contracts/LICENSE).
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) covers the copied third-party
material.
