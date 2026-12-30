#!/usr/bin/env bash

set -euo pipefail

cd "$(dirname "$0")/.."

export PATH="/usr/bin:/usr/sbin:$PATH"

command -v pyinstaller >/dev/null 2>&1 || {
    echo "ERROR: pyinstaller not found in PATH" >&2
    echo "  Install with: pip install pyinstaller" >&2
    exit 1
}

target_info="$(bash desktop/resolve-native-target.sh)"
read -r TARGET_TRIPLE _ <<<"$target_info"
echo "==> Target triple: ${TARGET_TRIPLE}"

echo "==> Running PyInstaller..."
pyinstaller desktop/meridian-backend.spec \
    --distpath desktop/dist \
    --workpath desktop/build \
    --noconfirm

BINARIES_DIR="src-tauri/binaries"
mkdir -p "$BINARIES_DIR"

DEST="${BINARIES_DIR}/meridian-backend-${TARGET_TRIPLE}"

if [[ "$TARGET_TRIPLE" == *"apple-darwin"* ]]; then
    PAYLOAD_DIR="desktop/dist/meridian-backend"
    PAYLOAD_BIN="${PAYLOAD_DIR}/meridian-backend"
    if [ ! -d "$PAYLOAD_DIR" ] || [ ! -x "$PAYLOAD_BIN" ]; then
        echo "ERROR: PyInstaller one-folder output not found at ${PAYLOAD_DIR}" >&2
        exit 1
    fi
    install -m 755 desktop/macos-backend-launcher.sh "$DEST"
    echo "==> macOS backend payload: ${PAYLOAD_DIR} ($(du -sh "$PAYLOAD_DIR" | cut -f1))"
else
    SRC="desktop/dist/meridian-backend"
    if [ ! -f "$SRC" ]; then
        echo "ERROR: PyInstaller output not found at ${SRC}" >&2
        exit 1
    fi
    cp "$SRC" "$DEST"
fi

chmod +x "$DEST"
echo "==> Sidecar binary: ${DEST} ($(du -h "$DEST" | cut -f1))"

if [[ "$(uname -s)" == "Darwin" && -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
    echo "==> macOS payload built with signing identity: ${APPLE_SIGNING_IDENTITY}"
fi

if [[ "$TARGET_TRIPLE" == *"apple-darwin"* ]]; then
    echo "==> Done. Test with: ${PAYLOAD_BIN} --port 18321"
else
    echo "==> Done. Test with: ${DEST} --port 18321"
fi
