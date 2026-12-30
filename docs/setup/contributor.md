# Contributor setup

This page shows how a contributor starts Meridian with synthetic data. The
pull request rules are in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Start the app

```bash
gh repo fork lgmr-dev/meridian --clone
cd meridian
make dev-container-synthetic
```

Open `http://localhost:5173`. For the container details, see
[Container development](container.md).

The container keeps its data in the `meridian-data` volume. A
`make seed-demo-data` on the host does not reach this volume. Seed it from a
shell in the container. Docker and Podman keep separate volumes, so use the
engine that started the app.

With Docker:

```bash
make shell-container
make seed-demo-data
```

With Podman, call `podman compose` yourself, because `make shell-container`
always calls `docker compose`. Rootless Podman needs `HOST_UID=0 HOST_GID=0`,
as `tools/container-engine.sh` sets. With rootful Podman, use `$(id -u)` and
`$(id -g)`:

```bash
HOST_UID=0 HOST_GID=0 podman compose run --rm meridian bash
make seed-demo-data
```

## Demo data

`make seed-demo-data` writes generated synthetic data to `$DATA_DIR`, or to
`.container-data` when `DATA_DIR` is not set. Do not replace it with anonymized
real data, exports, screenshots or tax files.

- The seed does not overwrite existing demo config and market-data files. It
  writes `DEMO_DATA.md` again after each successful run. Use
  `.venv/bin/python tools/seed_demo_data.py --force` to write them again.
  `--force` overwrites an existing Budget only when its identity matches the
  generator and the directory has the `DEMO_DATA.md` of the generator.
- Seed and reset only a disposable synthetic data directory.
- `make reset-demo-data` deletes the known demo config and market-data paths,
  also when you edited those files after the seed. It stops when the
  directory has no `DEMO_DATA.md` written by `tools/seed_demo_data.py`. A
  seed writes that file next to the files that were already there, so the
  check does not protect real files in a seeded directory.
- The synthetic spot-FX quotes apply only in a directory with that
  `DEMO_DATA.md` file. They never replace missing live FX in a real data
  directory.

Never mount, request, copy or commit owner data. For a change that can affect
persisted data, tax, net worth, Budget or financial calculations, the owner
tests real data before the merge.
