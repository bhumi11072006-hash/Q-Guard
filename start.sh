#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
ENGINE_DIR="$SCRIPT_DIR/qunatum  engine"
LOG_DIR="$SCRIPT_DIR/.logs"
ENGINE_LOG="$LOG_DIR/quantum-engine.log"
BACKEND_LOG="$LOG_DIR/backend.log"

PYTHON_PORT="${PYTHON_PORT:-8000}"
BACKEND_PORT="${PORT:-3000}"
PYTHON_URL="http://127.0.0.1:${PYTHON_PORT}"
BACKEND_URL="http://127.0.0.1:${BACKEND_PORT}"

PYTHON_PID=""
NODE_PID=""

mkdir -p "$LOG_DIR"

cleanup() {
    local exit_code=$?
    trap - INT TERM EXIT
    echo ""
    echo "[Q-Guard] Shutting down services..."
    if [[ -n "$NODE_PID" ]] && kill -0 "$NODE_PID" 2>/dev/null; then
        kill "$NODE_PID" 2>/dev/null || true
        wait "$NODE_PID" 2>/dev/null || true
        echo "[Q-Guard] Stopped Node backend (PID $NODE_PID)"
    fi
    if [[ -n "$PYTHON_PID" ]] && kill -0 "$PYTHON_PID" 2>/dev/null; then
        kill "$PYTHON_PID" 2>/dev/null || true
        wait "$PYTHON_PID" 2>/dev/null || true
        echo "[Q-Guard] Stopped Python Quantum Engine (PID $PYTHON_PID)"
    fi
    exit "$exit_code"
}

trap cleanup INT TERM EXIT

check_port_free() {
    local port="$1"
    local service="$2"
    if command -v lsof >/dev/null 2>&1; then
        local existing_pid
        existing_pid="$(lsof -ti "tcp:${port}" -sTCP:LISTEN 2>/dev/null | head -n 1 || true)"
        if [[ -n "$existing_pid" ]]; then
            echo "[ERROR] Port ${port} is already in use by PID ${existing_pid} (${service})." >&2
            echo "        Stop the existing process first (e.g., kill ${existing_pid}) to avoid duplicate servers." >&2
            exit 1
        fi
    elif curl -fsS "http://127.0.0.1:${port}/" >/dev/null 2>&1; then
        echo "[ERROR] Port ${port} already appears to be serving (${service}). Stop it before running ./start.sh." >&2
        exit 1
    fi
}

wait_for_url() {
    local url="$1"
    local name="$2"
    local log_file="$3"
    local pid="$4"
    local max_attempts="${5:-40}"

    for ((i = 1; i <= max_attempts; i++)); do
        if ! kill -0 "$pid" 2>/dev/null; then
            echo "[ERROR] ${name} exited unexpectedly during startup. Log tail:" >&2
            tail -n 30 "$log_file" >&2 || true
            return 1
        fi
        if curl -fsS "$url" >/dev/null 2>&1; then
            return 0
        fi
        sleep 0.5
    done

    echo "[ERROR] Timed out waiting for ${name} at ${url}. Log tail:" >&2
    tail -n 30 "$log_file" >&2 || true
    return 1
}

echo "=================================================="
echo "  Q-GUARD — Quantum Simulation & QEC Platform"
echo "=================================================="

# 1. Dependency checks
if ! command -v node >/dev/null 2>&1; then
    echo "[ERROR] Node.js is required (>= 22.x for built-in node:sqlite)." >&2
    exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
    echo "[ERROR] npm is required." >&2
    exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
    echo "[ERROR] python3 is required." >&2
    exit 1
fi
if ! command -v curl >/dev/null 2>&1; then
    echo "[ERROR] curl is required for health checks." >&2
    exit 1
fi

echo "[Check] Node $(node -v) | Python $(python3 --version 2>&1)"

# 2. Avoid duplicate processes
check_port_free "$PYTHON_PORT" "Python Quantum Engine"
check_port_free "$BACKEND_PORT" "Node Backend"

# 3. Bootstrap Backend dependencies & .env if missing
if [[ ! -f "$BACKEND_DIR/.env" && -f "$BACKEND_DIR/.env.example" ]]; then
    cp "$BACKEND_DIR/.env.example" "$BACKEND_DIR/.env"
    echo "[Setup] Created backend/.env from .env.example"
fi

if [[ ! -d "$BACKEND_DIR/node_modules" ]]; then
    echo "[Setup] Installing backend npm dependencies..."
    (cd "$BACKEND_DIR" && npm install)
fi

# 4. Bootstrap Python Quantum Engine venv if missing or incomplete
VENV_PYTHON="$ENGINE_DIR/.venv/bin/python"
if [[ ! -x "$VENV_PYTHON" ]]; then
    echo "[Setup] Creating Python virtual environment in qunatum  engine/.venv..."
    python3 -m venv "$ENGINE_DIR/.venv"
fi

if ! "$VENV_PYTHON" -c "import fastapi, uvicorn, qiskit, qiskit_aer" >/dev/null 2>&1; then
    echo "[Setup] Installing Python Quantum Engine dependencies..."
    "$VENV_PYTHON" -m pip install --upgrade pip
    "$VENV_PYTHON" -m pip install -r "$ENGINE_DIR/requirements.txt"
fi

# 5. Start Python Quantum Engine
echo "[Start] Launching Python Quantum Engine on ${PYTHON_URL}..."
(
    cd "$ENGINE_DIR"
    exec "$VENV_PYTHON" -m uvicorn main:app --host 127.0.0.1 --port "$PYTHON_PORT"
) >"$ENGINE_LOG" 2>&1 &
PYTHON_PID=$!

wait_for_url "${PYTHON_URL}/health" "Python Quantum Engine" "$ENGINE_LOG" "$PYTHON_PID" 50
echo "[Ready] Python Quantum Engine is online (PID ${PYTHON_PID})."

# 6. Start Node Backend (serves API + Frontend)
echo "[Start] Launching Node.js Backend on ${BACKEND_URL}..."
(
    cd "$BACKEND_DIR"
    export PORT="$BACKEND_PORT"
    export PYTHON_ENGINE_URL="$PYTHON_URL"
    exec node server.js
) >"$BACKEND_LOG" 2>&1 &
NODE_PID=$!

wait_for_url "${BACKEND_URL}/api/health" "Node.js Backend" "$BACKEND_LOG" "$NODE_PID" 30

# Verify combined health
HEALTH_JSON="$(curl -fsS "${BACKEND_URL}/api/health")"
echo "[Ready] Backend & Database online (PID ${NODE_PID})."
echo "[Health] ${HEALTH_JSON}"
echo ""
echo "--------------------------------------------------"
echo "  Q-Guard is live at: http://localhost:${BACKEND_PORT}"
echo "  Python Engine API:  ${PYTHON_URL}/docs"
echo "  Logs:"
echo "    - ${ENGINE_LOG}"
echo "    - ${BACKEND_LOG}"
echo "  Press Ctrl+C to stop both services cleanly."
echo "--------------------------------------------------"

# Keep script attached until either service exits
while kill -0 "$PYTHON_PID" 2>/dev/null && kill -0 "$NODE_PID" 2>/dev/null; do
    sleep 1
done

echo "[WARN] One of the Q-Guard services exited unexpectedly." >&2
exit 1
