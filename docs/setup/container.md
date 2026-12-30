# Container development

This page explains the container targets and the limits that the scripts do
not show.

| Target | Who | API | Data |
| --- | --- | --- | --- |
| `make dev-container-synthetic` | Contributors | In the container | A named volume with synthetic data |
| `make dev-container` | Owner only | On the host | The directory that `~/.meridian.json` or `DATA_DIR` selects |

Both targets listen only on `127.0.0.1` of the host. The API has no
authentication. Do not publish a port on another interface, and do not widen
the CORS or `Host` checks.

## Owner mode

`make dev-container` starts FastAPI on the host and Vite in the container. The
host API reads and writes the same data directory as the desktop app. The
container does not mount owner data.

- On macOS, Vite reaches the API through `host.docker.internal`.
- On native Linux, `compose.owner.linux.yaml` adds host networking, because a
  bridge container cannot reach a loopback API.

Owner mode writes real data. It is not a read-only preview. An agent that may
only read owner data must not make the app read-only. Test saves with synthetic
data, and let the owner test saves on real data.

Do not bind-mount a macOS cloud File Provider directory into Docker Desktop.
Even a read-only mount can hang Docker file sharing.

The owner container is a trusted runtime, not a sandbox. Access to rootful
Docker is equal to root access on the host. Do not run untrusted source or
dependencies in it.

## View the app from another computer

Keep Meridian on loopback and use an SSH tunnel from a trusted computer:

```bash
ssh -N -T -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:5173:127.0.0.1:5173 dev-user@dev-host
```

Verify the SSH host key and use key-based login. Then open
`http://localhost:5173` on that computer. Vite forwards `/api`, so
you do not need to forward port 8000. The browser on that computer can keep
financial data in local storage, so use a trusted device.

Keep Docker Engine at 28.0.0 or later. Earlier versions can expose a
loopback-published port to the LAN
([Docker docs](https://docs.docker.com/engine/network/port-publishing/)).

## Docker or Podman

`make dev-container`, `make dev-container-synthetic` and
`make doctor-container` run with Docker or Podman. `tools/container-engine.sh`
selects the engine. Set `CONTAINER_ENGINE=docker` or `CONTAINER_ENGINE=podman`
in the environment or in `Makefile.local` to choose one. All other targets,
the browser gate and CI use Docker only.

- Docker and Podman keep separate named volumes. After you change the engine,
  the first start installs the dependencies again, and the synthetic data
  volume is empty.
- Podman needs the Docker Compose v2 provider. `podman-compose` is not
  supported.
- Owner mode needs Docker Compose 2.24.4 or later, because the owner overlays
  use `!override`.
- On Linux, enable the Podman API socket once:

  ```bash
  systemctl --user enable --now podman.socket
  ```

- On Ubuntu, Compose with Podman can print `Error while Stopping` after
  Ctrl-C. The container still stops.
- Podman on macOS and rootless Docker are not tested.

## Parallel worktrees

Export a different `COMPOSE_PROJECT_NAME` in each worktree, so that the named
volumes stay separate.

## CI toolchain image

`ci` builds `Dockerfile.toolchain` in the job and tags it
`meridian-ci-toolchain:local`, the tag that `compose.yaml` uses. There is no
published image.

`Dockerfile.toolchain` does not pin the Debian package versions, because the apt
repository removes old point versions. The weekly `cold-build` job of
`security-health.yml` rebuilds the image on a new GitHub-hosted runner, so it
reuses no cached apt layer.
