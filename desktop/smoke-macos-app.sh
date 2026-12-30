#!/usr/bin/env bash
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || {
    echo "ERROR: smoke-macos-app.sh requires macOS" >&2
    exit 1
}

APP=${1:-}
PYTHON_BIN=${PYTHON_BIN:-python3}
MAX_TCP_SECONDS=30
MAX_HEALTH_SECONDS=120
MAX_DEEP_SECONDS=600

[ -d "$APP" ] || {
    echo "ERROR: pass the Meridian.app path as the first argument" >&2
    exit 1
}
[ -x "$APP/Contents/MacOS/meridian" ] || {
    echo "ERROR: app executable missing" >&2
    exit 1
}
[ -x "$APP/Contents/MacOS/meridian-backend" ] || {
    echo "ERROR: backend launcher missing" >&2
    exit 1
}
[ -x "$APP/Contents/Resources/meridian-backend-bundle/meridian-backend" ] || {
    echo "ERROR: one-folder backend payload missing" >&2
    exit 1
}

PORT=$(
    "$PYTHON_BIN" -c \
        'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
)
TMP_BASE=${TMPDIR:-/tmp}
TMP_BASE=${TMP_BASE%/}
LOG=$(mktemp "$TMP_BASE/meridian-app-smoke.XXXXXX")
SMOKE_ROOT=$(mktemp -d "$TMP_BASE/meridian-app-runtime.XXXXXX")
SMOKE_HOME="$SMOKE_ROOT/home"
SMOKE_DATA="$SMOKE_ROOT/data"
SMOKE_TMP="$SMOKE_ROOT/tmp"
mkdir -p "$SMOKE_HOME" "$SMOKE_DATA" "$SMOKE_TMP"
chmod 700 "$SMOKE_ROOT" "$SMOKE_HOME" "$SMOKE_DATA" "$SMOKE_TMP"
PLUGIN_HOME="$SMOKE_HOME/.meridian/plugins"
FIXTURE_OUT="$SMOKE_ROOT/fixture"
FIXTURE_IDS="meridian-fixture-tax meridian-fixture-market"
PYTHON_PATH=$(command -v "$PYTHON_BIN")
APP_PID=""

fixture_pids() {
    cat "$PLUGIN_HOME"/*/cache/pids 2>/dev/null || true
}

fixture_running() {
    ps -ww -p "$1" -o command= 2>/dev/null | grep -qF "$PLUGIN_HOME/"
}

cleanup() {
    for fixture_pid in $(fixture_pids); do
        if fixture_running "$fixture_pid"; then
            kill -9 "$fixture_pid" 2>/dev/null || true
        fi
    done
    if [ -n "$APP_PID" ]; then
        for child_pid in $(pgrep -P "$APP_PID" 2>/dev/null || true); do
            kill "$child_pid" 2>/dev/null || true
        done
        kill "$APP_PID" 2>/dev/null || true
        wait "$APP_PID" 2>/dev/null || true
    fi
    rm -f "$LOG"
    rm -rf "$SMOKE_ROOT"
}
trap cleanup EXIT

echo "==> Building the fixture plug-in as a one-folder archive..."
mkdir -p "$FIXTURE_OUT"
/usr/bin/env -i \
    HOME="$SMOKE_HOME" \
    PATH="$PATH" \
    TMPDIR="$SMOKE_TMP/" \
    bash desktop/build-fixture-plugin.sh "$FIXTURE_OUT" >"$FIXTURE_OUT/archives.txt"
[ "$(wc -l <"$FIXTURE_OUT/archives.txt" | tr -d ' ')" = "2" ] || {
    echo "ERROR: the fixture build did not give two archives" >&2
    exit 1
}

echo "==> Installing the fixture plug-ins with the frozen CLI on a pseudo-terminal..."
while read -r archive digest; do
    if ! /usr/bin/env -i \
        HOME="$SMOKE_HOME" \
        PATH="/usr/bin:/bin:/usr/sbin:/sbin" \
        TMPDIR="$SMOKE_TMP/" \
        "$PYTHON_PATH" desktop/fixture_plugin/pty_run.py \
        "$APP/Contents/MacOS/meridian-backend" plugin install "$archive" --sha256 "$digest" >>"$LOG" 2>&1; then
        echo "ERROR: the frozen plugin install failed for $archive" >&2
        sed -n '1,160p' "$LOG" >&2
        exit 1
    fi
done <"$FIXTURE_OUT/archives.txt"
if ! "$PYTHON_PATH" - "$PLUGIN_HOME" "$SMOKE_ROOT" $FIXTURE_IDS <<'PY'
import hashlib
import json
import os
import stat
import sys
from pathlib import Path

home, root, *ids = sys.argv[1:]
registry = Path(home) / "registry.json"
assert Path(home).resolve().is_relative_to(Path(root).resolve()), "the plug-in home is outside the smoke root"
assert stat.S_IMODE(os.stat(registry).st_mode) == 0o600, "registry.json is not mode 0600"
assert stat.S_IMODE(os.stat(home).st_mode) == 0o700, "the plug-in home is not mode 0700"
entries = {entry["id"]: entry for entry in json.loads(registry.read_text(encoding="utf-8"))["plugins"]}
assert sorted(entries) == sorted(ids), sorted(entries)
for entry in entries.values():
    unconfirmed = {key: value for key, value in entry.items() if key != "confirmed"}
    digest = hashlib.sha256(json.dumps(unconfirmed, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    assert entry["confirmed"]["entry_sha256"] == digest, f"{entry['id']} is not confirmed"
    assert Path(entry["command"][0]).is_relative_to(Path(home) / entry["id"]), entry["command"][0]
PY
then
    echo "ERROR: the registry that the frozen CLI wrote is invalid" >&2
    exit 1
fi

echo "==> Launch-smoke-testing the signed macOS app..."
SECONDS=0
/usr/bin/env -i \
    HOME="$SMOKE_HOME" \
    PATH="/usr/bin:/bin:/usr/sbin:/sbin" \
    TMPDIR="$SMOKE_TMP/" \
    XDG_CACHE_HOME="$SMOKE_ROOT/cache" \
    XDG_CONFIG_HOME="$SMOKE_ROOT/config" \
    XDG_DATA_HOME="$SMOKE_ROOT/share" \
    DATA_DIR="$SMOKE_DATA" \
    RUST_LOG=info \
    MERIDIAN_BACKEND_PORT="$PORT" \
    MERIDIAN_LAUNCH_SMOKE=1 \
    "$APP/Contents/MacOS/meridian" >"$LOG" 2>&1 &
APP_PID=$!

tcp_ready=0
while ((SECONDS < MAX_TCP_SECONDS)); do
    if ! kill -0 "$APP_PID" 2>/dev/null; then
        echo "ERROR: Meridian.app exited during launch" >&2
        sed -n '1,160p' "$LOG" >&2
        exit 1
    fi
    if /usr/bin/nc -z 127.0.0.1 "$PORT" 2>/dev/null; then
        tcp_ready=1
        break
    fi
    sleep 0.25
done

if [ "$tcp_ready" != "1" ]; then
    echo "ERROR: Meridian.app backend did not bind within ${MAX_TCP_SECONDS}s" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
tcp_seconds=$SECONDS

if grep -q "Backend did not respond" "$LOG"; then
    echo "ERROR: Meridian.app reported a backend readiness timeout" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
if ! pgrep -P "$APP_PID" -f meridian-backend >/dev/null 2>&1; then
    echo "ERROR: Meridian.app has no backend child" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
if ! grep -q "Starting backend sidecar" "$LOG"; then
    echo "ERROR: missing backend start evidence" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
if ! grep -q "Launch smoke: no single-instance lock" "$LOG"; then
    echo "ERROR: Meridian.app did not start in launch-smoke mode" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi

health_ready=0
health_deadline=$((SECONDS + MAX_HEALTH_SECONDS))
while ((SECONDS < health_deadline)); do
    if ! kill -0 "$APP_PID" 2>/dev/null; then
        echo "ERROR: Meridian.app exited before /health" >&2
        sed -n '1,160p' "$LOG" >&2
        exit 1
    fi
    if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "http://127.0.0.1:${PORT}/health" || true)" = "200" ]; then
        health_ready=1
        break
    fi
    sleep 0.25
done

if [ "$health_ready" != "1" ]; then
    echo "ERROR: Meridian.app backend /health was not ready within ${MAX_HEALTH_SECONDS}s after bind" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
health_seconds=$SECONDS

deep_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time "$MAX_DEEP_SECONDS" "http://127.0.0.1:${PORT}/health/deep" || true)
if ! kill -0 "$APP_PID" 2>/dev/null; then
    echo "ERROR: Meridian.app died during /health/deep" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
if [ "$deep_code" != "200" ]; then
    echo "ERROR: Meridian.app /health/deep returned ${deep_code}" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi

CONFIG_RESPONSE="$SMOKE_ROOT/user-configs.json"
MUTATION_BODY="$SMOKE_ROOT/config-mutation.json"
config_code=$(curl -sS -o "$CONFIG_RESPONSE" -w '%{http_code}' --max-time 30 "http://127.0.0.1:${PORT}/api/config/user-configs" || true)
if [ "$config_code" != "200" ]; then
    echo "ERROR: Meridian.app config identity probe returned ${config_code}" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi
if ! "$PYTHON_BIN" - "$CONFIG_RESPONSE" "$MUTATION_BODY" <<'PY'
import json
import re
import sys

response_path, mutation_path = sys.argv[1:]
with open(response_path, encoding="utf-8") as handle:
    response = json.load(handle)
namespace_id = response.get("namespaceId")
if not isinstance(namespace_id, str) or re.fullmatch(r"dir:v1:[a-f0-9]{64}", namespace_id) is None:
    raise SystemExit("config GET did not return a valid namespace identity")
with open(mutation_path, "w", encoding="utf-8") as handle:
    json.dump({"configs": {}, "namespaceId": namespace_id}, handle, separators=(",", ":"))
PY
then
    echo "ERROR: Meridian.app config identity response was invalid" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi

mutation_code=$(
    curl -s -o /dev/null -w '%{http_code}' --max-time 30 \
        -X POST \
        -H 'Content-Type: application/json' \
        -H 'Origin: tauri://localhost' \
        -H 'Sec-Fetch-Site: cross-site' \
        --data-binary "@$MUTATION_BODY" \
        "http://127.0.0.1:${PORT}/api/config/user-configs" || true
)
if [ "$mutation_code" != "200" ]; then
    echo "ERROR: Meridian.app Tauri-origin mutation probe returned ${mutation_code}" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi

cross_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 -H 'Sec-Fetch-Site: cross-site' \
    "http://127.0.0.1:${PORT}/api/plugins/meridian-fixture-market/health" || true)
if [ "$cross_code" != "403" ] || [ -n "$(fixture_pids)" ]; then
    echo "ERROR: a cross-site plug-in GET returned ${cross_code} or started a plug-in" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi

PLUGINS_RESPONSE="$SMOKE_ROOT/plugins.json"
plugins_code=$(curl -sS -o "$PLUGINS_RESPONSE" -w '%{http_code}' --max-time 30 "http://127.0.0.1:${PORT}/api/plugins" || true)
if [ "$plugins_code" != "200" ] || ! "$PYTHON_PATH" - "$PLUGINS_RESPONSE" $FIXTURE_IDS <<'PY'
import json
import sys

response, *ids = sys.argv[1:]
plugins = json.load(open(response, encoding="utf-8"))["plugins"]
assert sorted(item["id"] for item in plugins) == sorted(ids), plugins
assert all(item["state"] == "confirmed" for item in plugins), plugins
PY
then
    echo "ERROR: Meridian.app /api/plugins returned ${plugins_code} or an unexpected list" >&2
    sed -n '1,160p' "$LOG" >&2
    exit 1
fi

for fixture_id in $FIXTURE_IDS; do
    state=$(curl -s --max-time 90 "http://127.0.0.1:${PORT}/api/plugins/${fixture_id}/health" || true)
    if [ "$state" != "{\"id\":\"${fixture_id}\",\"state\":\"ready\"}" ]; then
        echo "ERROR: the frozen host did not start ${fixture_id}: ${state}" >&2
        sed -n '1,200p' "$LOG" >&2
        exit 1
    fi
done

TAX_FORM="$SMOKE_ROOT/tax-form.json"
tax_code=$(curl -sS -o "$TAX_FORM" -w '%{http_code}' --max-time 30 \
    -H 'Origin: tauri://localhost' -H 'Content-Type: application/json' \
    --data '{"analysis":{"territory":"ZZ"},"locale":"en"}' \
    "http://127.0.0.1:${PORT}/api/territories/ZZ/tax/analysisForm" || true)
if [ "$tax_code" != "200" ] || ! grep -q '"Synthetic rate"' "$TAX_FORM"; then
    echo "ERROR: the frozen host tax proxy returned ${tax_code}" >&2
    sed -n '1,200p' "$LOG" >&2
    exit 1
fi
started_pids=$(fixture_pids)
[ "$(printf '%s\n' $started_pids | grep -c .)" = "2" ] || {
    echo "ERROR: expected two fixture processes, found: ${started_pids}" >&2
    exit 1
}

backend_pid=""
for fixture_pid in $started_pids; do
    if ! fixture_running "$fixture_pid"; then
        echo "ERROR: fixture process ${fixture_pid} is not visible before the sidecar is killed" >&2
        exit 1
    fi
    parent_pid=$(ps -o ppid= -p "$fixture_pid" | tr -d ' ')
    if ! pgrep -P "$APP_PID" | grep -qx "$parent_pid"; then
        echo "ERROR: fixture process ${fixture_pid} is not a child of the app's backend sidecar" >&2
        exit 1
    fi
    backend_pid=$parent_pid
done
kill -9 "$backend_pid"
exit_deadline=$((SECONDS + 10))
for fixture_pid in $started_pids; do
    while fixture_running "$fixture_pid"; do
        if ((SECONDS >= exit_deadline)); then
            echo "ERROR: fixture process ${fixture_pid} did not exit after the sidecar was killed" >&2
            exit 1
        fi
        sleep 0.25
    done
done

echo "==> Meridian.app backend bound in ${tcp_seconds}s, healthy in ${health_seconds}s; deep health, Tauri-origin mutation, frozen plug-in install, the tax proxy, start and stdin-EOF exit probes passed."
