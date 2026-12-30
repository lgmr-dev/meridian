#!/usr/bin/env bash
set -euo pipefail

os_name="${1:-$(uname -s)}"
architecture="${2:-$(uname -m)}"

case "${os_name}:${architecture}" in
  Darwin:arm64)
    echo "aarch64-apple-darwin app"
    ;;
  Linux:x86_64)
    echo "x86_64-unknown-linux-gnu deb"
    ;;
  *)
    echo "ERROR: Meridian desktop supports only macOS ARM64 and Linux x64; got ${os_name}/${architecture}" >&2
    exit 1
    ;;
esac
