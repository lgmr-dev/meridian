#!/bin/sh

set -eu

launcher_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
backend="$launcher_dir/../Resources/meridian-backend-bundle/meridian-backend"

if [ ! -x "$backend" ]; then
    echo "Meridian backend payload is missing or not executable: $backend" >&2
    exit 127
fi

PATH="$PATH:/opt/homebrew/bin" exec "$backend" "$@"
