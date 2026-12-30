#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

OUT=${1:?usage: build-fixture-plugin.sh <output directory>}
command -v pyinstaller >/dev/null 2>&1 || {
    echo "ERROR: pyinstaller not found in PATH" >&2
    exit 1
}

WORK="$OUT/fixture-build"
mkdir -p "$WORK"
pyinstaller desktop/fixture_plugin/fixture_plugin.py \
    --onedir \
    --name fixture-plugin \
    --distpath "$WORK/dist" \
    --workpath "$WORK/build" \
    --specpath "$WORK" \
    --noconfirm \
    --log-level WARN >&2

for family in tax market-data; do
    python -m desktop.fixture_plugin.archive \
        --family "$family" \
        --payload "$WORK/dist/fixture-plugin" \
        --out "$OUT"
done
