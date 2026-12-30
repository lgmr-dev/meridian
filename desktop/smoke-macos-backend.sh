#!/usr/bin/env bash

set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || {
    echo "ERROR: smoke-macos-backend.sh requires macOS" >&2
    exit 1
}

PYTHON_BIN=${PYTHON_BIN:-python3}
BIN="desktop/dist/meridian-backend/meridian-backend"
MAX_TCP_SECONDS=30
MAX_HEALTH_SECONDS=120
MAX_DEEP_SECONDS=600

[ -x "$BIN" ] || {
    echo "ERROR: macOS one-folder backend not found at $BIN" >&2
    exit 1
}

PORT=$(
    "$PYTHON_BIN" -c \
        'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
)
LOG=$(mktemp "${TMPDIR:-/tmp}/meridian-backend-warm.XXXXXX")
DEEP=$(mktemp "${TMPDIR:-/tmp}/meridian-backend-deep.XXXXXX")
SMOKE_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/meridian-backend-runtime.XXXXXX")
SMOKE_HOME="$SMOKE_ROOT/home"
SMOKE_DATA="$SMOKE_ROOT/data"
SMOKE_TMP="$SMOKE_ROOT/tmp"
mkdir -p "$SMOKE_HOME" "$SMOKE_DATA" "$SMOKE_TMP"
chmod 700 "$SMOKE_ROOT" "$SMOKE_HOME" "$SMOKE_DATA" "$SMOKE_TMP"
PID=""

cleanup() {
    if [ -n "$PID" ]; then
        kill "$PID" 2>/dev/null || true
        wait "$PID" 2>/dev/null || true
    fi
    rm -f "$LOG" "$DEEP"
    rm -rf "$SMOKE_ROOT"
}
trap cleanup EXIT

echo "==> Launching, warming, and deep-smoke-testing the macOS backend..."
SECONDS=0
/usr/bin/env -i \
    HOME="$SMOKE_HOME" \
    PATH="/usr/bin:/bin:/usr/sbin:/sbin" \
    TMPDIR="$SMOKE_TMP/" \
    XDG_CACHE_HOME="$SMOKE_ROOT/cache" \
    XDG_CONFIG_HOME="$SMOKE_ROOT/config" \
    XDG_DATA_HOME="$SMOKE_ROOT/share" \
    DATA_DIR="$SMOKE_DATA" \
    CORS_ORIGINS="http://127.0.0.1:${PORT}" \
    "$BIN" --host 127.0.0.1 --port "$PORT" >"$LOG" 2>&1 &
PID=$!

tcp_ready=0
while ((SECONDS < MAX_TCP_SECONDS)); do
    if ! kill -0 "$PID" 2>/dev/null; then
        echo "ERROR: macOS backend exited before binding its port" >&2
        sed -n '1,120p' "$LOG" >&2
        exit 1
    fi
    if /usr/bin/nc -z 127.0.0.1 "$PORT" 2>/dev/null; then
        tcp_ready=1
        break
    fi
    sleep 0.25
done

if [ "$tcp_ready" != "1" ]; then
    echo "ERROR: macOS backend did not bind within ${MAX_TCP_SECONDS}s" >&2
    sed -n '1,120p' "$LOG" >&2
    exit 1
fi
tcp_seconds=$SECONDS

health_ready=0
health_deadline=$((SECONDS + MAX_HEALTH_SECONDS))
while ((SECONDS < health_deadline)); do
    if ! kill -0 "$PID" 2>/dev/null; then
        echo "ERROR: macOS backend exited before /health" >&2
        sed -n '1,120p' "$LOG" >&2
        exit 1
    fi
    if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "http://127.0.0.1:${PORT}/health" || true)" = "200" ]; then
        health_ready=1
        break
    fi
    sleep 0.25
done

if [ "$health_ready" != "1" ]; then
    echo "ERROR: macOS backend /health was not ready within ${MAX_HEALTH_SECONDS}s after bind" >&2
    sed -n '1,120p' "$LOG" >&2
    exit 1
fi
health_seconds=$SECONDS

deep_code=$(curl -s -o "$DEEP" -w '%{http_code}' --max-time "$MAX_DEEP_SECONDS" "http://127.0.0.1:${PORT}/health/deep" || true)
if ! kill -0 "$PID" 2>/dev/null; then
    echo "ERROR: macOS backend died during /health/deep" >&2
    sed -n '1,120p' "$LOG" >&2
    exit 1
fi
if [ "$deep_code" != "200" ]; then
    echo "ERROR: macOS backend /health/deep returned ${deep_code}" >&2
    sed -n '1,120p' "$DEEP" >&2
    sed -n '1,120p' "$LOG" >&2
    exit 1
fi

TAX_PROBE="$SMOKE_ROOT/tax-probe.json"
tax_code=$(curl -sS -o "$TAX_PROBE" -w '%{http_code}' --max-time 30 \
    -H 'Content-Type: application/json' \
    --data '{"locale":"en"}' \
    "http://127.0.0.1:${PORT}/api/territories/DE/tax/listSources" || true)
if [ "$tax_code" != "404" ] || ! grep -q '"plugin_not_registered"' "$TAX_PROBE"; then
    echo "ERROR: macOS backend without a tax plug-in returned ${tax_code} for the tax proxy" >&2
    sed -n '1,120p' "$LOG" >&2
    exit 1
fi

echo "==> macOS backend bound in ${tcp_seconds}s, healthy in ${health_seconds}s; deep health and the tax proxy probe without a plug-in passed."
