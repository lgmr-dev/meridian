#!/usr/bin/env bash
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || {
    echo "ERROR: sign-macos-app.sh requires macOS" >&2
    exit 1
}

APP=${1:-}
[ -d "$APP" ] || {
    echo "ERROR: pass the generated .app path as the first argument" >&2
    exit 1
}
OUTPUT=${2:-$APP}
case "$OUTPUT" in
    *.app) ;;
    *)
        echo "ERROR: the output path must name the app bundle, for example \$HOME/Downloads/Meridian.app" >&2
        exit 1
        ;;
esac

APP=$(cd "$(dirname "$APP")" && pwd)/$(basename "$APP")
APP_PARENT=$(dirname "$APP")
APP_NAME=$(basename "$APP")
OUTPUT_PARENT=$(dirname "$OUTPUT")
mkdir -p "$OUTPUT_PARENT"
OUTPUT=$(cd "$OUTPUT_PARENT" && pwd)/$(basename "$OUTPUT")
STAGING=$(mktemp -d "${TMPDIR:-/tmp}/meridian-macos-sign.XXXXXX")
BACKUP="${OUTPUT_PARENT}/.$(basename "$OUTPUT").previous.$$"

cleanup() {
    rm -rf "$STAGING"
    if [ -d "$BACKUP" ] && [ -d "$OUTPUT" ]; then
        rm -rf "$BACKUP"
    fi
}
trap cleanup EXIT

COPYFILE_DISABLE=1 tar -cf "$STAGING/app.tar" -C "$APP_PARENT" "$APP_NAME"
mkdir "$STAGING/unpacked"
COPYFILE_DISABLE=1 tar -xf "$STAGING/app.tar" -C "$STAGING/unpacked"
NORMALIZED="$STAGING/unpacked/$APP_NAME"
xattr -cr "$NORMALIZED"

if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
    codesign --force --deep --options runtime --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$NORMALIZED"
else
    codesign --force --deep --sign - "$NORMALIZED"
fi
codesign --verify --deep --strict --verbose=4 "$NORMALIZED"

if [ -e "$OUTPUT" ]; then
    mv "$OUTPUT" "$BACKUP"
fi
if ! mv "$NORMALIZED" "$OUTPUT"; then
    if [ -e "$BACKUP" ]; then
        mv "$BACKUP" "$OUTPUT"
    fi
    echo "ERROR: failed to install the verified macOS app bundle" >&2
    exit 1
fi
if ! bash "$(dirname "$0")/verify-macos-app.sh" "$OUTPUT"; then
    rm -rf "$OUTPUT"
    if [ -e "$BACKUP" ]; then
        mv "$BACKUP" "$OUTPUT"
    fi
    echo "ERROR: installed macOS app bundle failed strict verification" >&2
    exit 1
fi
echo "==> macOS app signature verified."
