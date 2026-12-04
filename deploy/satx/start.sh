#!/usr/bin/env bash
# Satx preview: use the existing PostgreSQL database without running migrations
# or duplicate notification jobs. Keep secrets in $CHRONUM_HOME/chronum-private/.env.
set -euo pipefail

CHRONUM_HOME="${CHRONUM_HOME:-/home/container}"
APP="$CHRONUM_HOME/chronum-app"
PRIVATE="$CHRONUM_HOME/chronum-private"
PYTHON="$CHRONUM_HOME/chronum-venv/bin/python"
NODE="$CHRONUM_HOME/node-v24.21.0-linux-x64/bin/node"
STANDALONE="$APP/frontend/.next/standalone"
PORT="${SERVER_PORT:?SERVER_PORT must be set by the host}"

test -r "$PRIVATE/.env" || { echo 'Missing private backend configuration.' >&2; exit 1; }
test -x "$PYTHON" && test -x "$NODE" && test -f "$STANDALONE/server.js"
chmod 600 "$PRIVATE/.env"

if [[ ! -e "$STANDALONE/public" ]]; then
  ln -s "$APP/frontend/public" "$STANDALONE/public"
fi
if [[ ! -e "$STANDALONE/.next/static" ]]; then
  ln -s "$APP/frontend/.next/static" "$STANDALONE/.next/static"
fi

export ENV=prod BACKGROUND_JOBS_ENABLED=false PYTHONUNBUFFERED=1
api_pid=''
web_pid=''
cleanup() {
  set +e
  [[ -z "$api_pid" ]] || kill -TERM "$api_pid" 2>/dev/null || true
  [[ -z "$web_pid" ]] || kill -TERM "$web_pid" 2>/dev/null || true
  [[ -z "$api_pid" ]] || wait "$api_pid" 2>/dev/null || true
  [[ -z "$web_pid" ]] || wait "$web_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

(cd "$PRIVATE"; PYTHONPATH="$APP/backend" exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1) &
api_pid=$!

"$PYTHON" - <<'PY'
import time
import urllib.request
import json

for _ in range(120):
    try:
        with urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health/ping', timeout=3) as response:
            if response.status == 200 and json.load(response).get('db') is True:
                break
    except Exception:
        pass
    time.sleep(0.5)
else:
    raise SystemExit('API/database health check timed out')
PY

(cd "$STANDALONE"; HOSTNAME=0.0.0.0 PORT="$PORT" NODE_ENV=production exec "$NODE" server.js) &
web_pid=$!
set +e
wait -n "$api_pid" "$web_pid"
status=$?
set -e
exit "$status"
