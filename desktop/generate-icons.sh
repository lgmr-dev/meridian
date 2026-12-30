#!/usr/bin/env bash

set -euo pipefail

if [ $# -lt 1 ]; then
    echo "Usage: $0 <source-image.png>"
    echo "  Source should be a 1024x1024 PNG with transparency."
    exit 1
fi

cd "$(dirname "$0")/.."

icon_output="$(mktemp -d)"
trap 'rm -rf "$icon_output"' EXIT
cargo tauri icon "$1" --output "$icon_output"

mkdir -p src-tauri/icons
for asset in 32x32.png 128x128.png 128x128@2x.png icon.png icon.icns; do
    [ -f "$icon_output/$asset" ] || {
        echo "ERROR: Tauri icon generation did not produce $asset" >&2
        exit 1
    }
    install -m 644 "$icon_output/$asset" "src-tauri/icons/$asset"
done

echo "==> macOS/Linux icons generated in src-tauri/icons/"
