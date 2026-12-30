#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

RUST_PIN="$(grep -m1 -oE '[0-9]+\.[0-9]+\.[0-9]+' rust-toolchain.toml)"
NODE_PIN="$(tr -d '[:space:]' < .nvmrc)"
PY_MINOR="$(cut -d. -f1,2 < .python-version)"
TAURI_PIN="$(tr -d '[:space:]' < desktop/tauri-cli.version)"

echo "==> Provisioning Linux desktop-build host as '$(id -un)' (HOME=$HOME)"
echo "    pins: rust $RUST_PIN | node $NODE_PIN | python $PY_MINOR | tauri-cli $TAURI_PIN"

# shellcheck disable=SC1091
os_id="$(. /etc/os-release 2>/dev/null && echo "${ID:-}-${VERSION_ID:-}")"
[ "$os_id" = "ubuntu-24.04" ] || {
  echo "ERROR: runner is '$os_id', not the required ubuntu-24.04" >&2
  exit 1
}
[ "$(uname -m)" = "x86_64" ] || {
  echo "ERROR: runner architecture is '$(uname -m)', not the required x86_64" >&2
  exit 1
}

echo "==> apt packages (sudo)"
sudo apt-get update
sudo apt-get install -y \
  python3.12 python3.12-venv \
  libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev \
  file build-essential dpkg-dev pkg-config \
  dbus-user-session dbus-x11 xvfb \
  curl unzip docker.io docker-compose-v2

runner_user="$(id -un)"
sudo usermod -aG docker "$runner_user"
sudo systemctl enable --now docker
sudo docker info >/dev/null
sudo docker compose version >/dev/null
group_members="$(getent group docker | cut -d: -f4)"
case ",$group_members," in
  *,"$runner_user",*) ;;
  *) echo "ERROR: runner user '$runner_user' was not added to the docker group" >&2; exit 1 ;;
esac

if [ ! -x "$HOME/.cargo/bin/rustup" ]; then
  echo "==> installing rustup"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
fi
# shellcheck disable=SC1091
. "$HOME/.cargo/env"
rustup toolchain install "$RUST_PIN"

if ! "$HOME/.cargo/bin/cargo-tauri" --version 2>/dev/null | grep -q "tauri-cli $TAURI_PIN"; then
  echo "==> installing tauri-cli $TAURI_PIN"
  cargo install tauri-cli --version "=$TAURI_PIN" --locked
fi

if ! command -v fnm >/dev/null 2>&1 && [ ! -x "$HOME/.local/share/fnm/fnm" ]; then
  echo "==> installing fnm"
  curl -fsSL https://fnm.vercel.app/install | bash
fi
export PATH="$HOME/.local/share/fnm:$HOME/.local/bin:$PATH"
eval "$(fnm env --shell bash 2>/dev/null || true)"
fnm install "$NODE_PIN"

echo "==> verifying"
python3.12 -c 'import sys; assert sys.version_info[:2]==('"${PY_MINOR%%.*}"','"${PY_MINOR##*.}"'), sys.version' && echo "  python OK"
"$HOME/.cargo/bin/rustup" run "$RUST_PIN" rustc --version >/dev/null && echo "  rust $RUST_PIN OK"
"$HOME/.cargo/bin/cargo-tauri" --version | grep -q "tauri-cli $TAURI_PIN" && echo "  tauri-cli $TAURI_PIN OK"
fnm_bin="$(command -v fnm || echo "$HOME/.local/share/fnm/fnm")"
[ -x "$fnm_bin" ] && echo "  fnm OK ($fnm_bin)"
for pc in gtk+-3.0 webkit2gtk-4.1 javascriptcoregtk-4.1 librsvg-2.0; do
  pkg-config --exists "$pc" && echo "  pkg $pc OK"
done
command -v dbus-run-session >/dev/null && echo "  dbus-run-session OK"
command -v Xvfb >/dev/null && echo "  Xvfb OK"
sudo docker info >/dev/null && echo "  Docker engine OK"
sudo docker compose version >/dev/null && echo "  Docker Compose OK"

echo "==> Done. Restart the runner (so it sees the new PATH), then re-run its native Linux gate."
