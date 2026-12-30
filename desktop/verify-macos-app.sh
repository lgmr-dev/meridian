#!/usr/bin/env bash

set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || {
    echo "ERROR: verify-macos-app.sh requires macOS" >&2
    exit 1
}

APP=${1:-}
[ -d "$APP" ] || {
    echo "ERROR: pass the signed .app path as the first argument" >&2
    exit 1
}

for attribute in com.apple.FinderInfo com.apple.ResourceFork; do
    if xattr -p "$attribute" "$APP" >/dev/null 2>&1; then
        xattr -d "$attribute" "$APP"
    fi
    xattr -dr "$attribute" "$APP"
done

codesign --verify --deep --strict --verbose=4 "$APP"
