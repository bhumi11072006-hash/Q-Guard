#!/usr/bin/env bash
set -euo pipefail

PYTHON_PORT="${PYTHON_PORT:-8000}"
PORT="${PORT:-3000}"
export PYTHON_ENGINE_URL="http://127.0.0.1:${PYTHON_PORT}"

echo "[Q-Guard] Starting Python Quantum Engine on 127.0.0.1:${PYTHON_PORT}..."
cd "/app/qunatum  engine"
/opt/qguard-venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port "${PYTHON_PORT}" --workers 1 &
PYTHON_PID=$!

cleanup() {
    echo "[Q-Guard] Shutting down..."
    if kill -0 "$PYTHON_PID" 2>/dev/null; then
        kill "$PYTHON_PID" 2>/dev/null || true
        wait "$PYTHON_PID" 2>/dev/null || true
    fi
}
trap cleanup INT TERM EXIT

for i in $(seq 1 60); do
    if ! kill -0 "$PYTHON_PID" 2>/dev/null; then
        echo "[ERROR] Python Quantum Engine exited unexpectedly." >&2
        exit 1
    fi
    if curl -fsS "http://127.0.0.1:${PYTHON_PORT}/health" >/dev/null 2>&1; then
        echo "[Q-Guard] Python Quantum Engine ready."
        break
    fi
    sleep 0.5
done

echo "[Q-Guard] Starting Node.js Web Server on 0.0.0.0:${PORT}..."
cd /app/backend
exec node server.js
