# Q-Guard
### Quantum Computing Simulation, Visualization, Noise & Error Correction Platform

Q-Guard is a full-stack quantum computing simulation, visualization, noise analysis, and quantum error correction (QEC) platform powered by **Qiskit**, **Qiskit Aer**, **FastAPI**, **Node.js + Express**, and **SQLite / PostgreSQL**.

---

## Architecture

```text
Browser (HTTPS / Desktop & Mobile)
   │
   ▼  (HTML / CSS / Modular ES6 JS + Chart.js + HTML5 3D Bloch Canvas)
Node.js + Express Server (backend/server.js, port 3000 / $PORT)
   ├── Serves Frontend static assets & SPA fallback
   ├── Security headers, CORS policy, sliding-window rate limits
   ├── Signed HttpOnly workspace sessions & optional scrypt user accounts
   ├── SQLite (local/test via node:sqlite) OR PostgreSQL (production via DATABASE_URL)
   │
   ▼  (Internal HTTP proxy: PYTHON_ENGINE_URL)
Python FastAPI Quantum Engine (qunatum  engine/main.py, port 8000)
   └── Qiskit 2.x + Qiskit Aer 0.17.x (Statevector, DensityMatrix, AerSimulator)
```

> **Note on folder naming:** The Python engine directory is named `qunatum  engine/` (historical spelling with two spaces) and is preserved to avoid breaking existing environment paths and tooling.

### Why Unified Container + Managed PostgreSQL for Public Deployment
- Running FastAPI (`127.0.0.1:8000`) and Express (`0.0.0.0:$PORT`) inside one container (`Dockerfile` + `docker-entrypoint.sh`) eliminates cold-start mismatches, avoids exposing the Python engine directly to the public internet, and keeps Frontend + `/api` on a single HTTPS origin (`render.yaml`).
- Production persistence uses Managed PostgreSQL (`DATABASE_URL`), while local development continues to use built-in SQLite (`node:sqlite`) with zero external setup.

---

## Implemented Features

1. **Dashboard**: Real-time summary of total experiments, mean fidelity (over valid fidelity runs only), QEC recovery rate (successful recoveries / syndrome correction attempts), logical error rate (QEC runs only), recent activity, and fidelity trend chart. Shows `N/A` when no valid records exist.
2. **Quantum Circuit Studio**: 1–5 qubit interactive circuit grid supporting `I, X, Y, Z, H, S, T, RX, RY, RZ, CX/CNOT, CZ, SWAP`, inline rotation angle editing (`Shift+click`), Undo/Redo, drag-and-drop & click-to-move gate reordering, presets (Superposition, Bell, GHZ, Deferred Teleportation), OpenQASM 2.0 import/export, JSON export, and saved circuit CRUD (`POST / GET / DELETE`).
3. **3D State Visualizer**: Custom 3D perspective Bloch sphere (rotate, zoom, pan), reference states (`|0⟩, |1⟩, |+⟩, |−⟩, |i+⟩, |i−⟩`), gate sandbox, multi-qubit entanglement demos (`|Φ+⟩, |Ψ−⟩, GHZ, |+0⟩`), partial-trace reduced Bloch vectors, purity readout, entanglement warning, and full $2^N$ basis amplitude table.
4. **Advanced Noise Analyzer**: All 6 Qiskit Aer channels (`bit_flip`, `phase_flip`, `bit_phase_flip`, `depolarizing`, `amplitude_damping`, `phase_damping`), single-qubit/subset/all-qubit scope, `channel_layer` vs `gate_level` noise modes, exact Uhlmann-Jozsa DensityMatrix fidelity $F(\rho_{\text{ideal}}, \rho_{\text{noisy}})$, purity comparison, finite-shot sampling TVD, and 6-model sweep comparison.
5. **Quantum Error Correction Lab & Statistical Simulator**:
   - **9-Stage Deterministic Step Lab**: 3-qubit `bit_flip`, 3-qubit `phase_flip`, and 9-qubit `shor` codes across initial states `|0⟩, |1⟩, |+⟩, |−⟩` and errors `none, X, Z, Y`.
   - **Statistical QEC Simulator**: Aer noisy shot sampling comparing encoded survival vs 1-qubit unencoded baseline, syndrome distribution breakdown, valid correction attempt recovery rate, and logical error rate.
6. **Reliability Analyzer**: Aggregates ideal vs noisy fidelity, noise impact, configured physical error probability $p$, success rate ($\ge 85\%$), failure rate ($< 50\%$), gate statistics, and breakdowns by noise model and QEC code.
7. **Resource Analyzer**: Separates **measured** classical CPU execution time (`perf_counter_ns`) and RSS memory (`ru_maxrss`) from **estimated** theoretical state-space bounds ($16\cdot 2^N$ statevector bytes, $16\cdot 4^N$ density-matrix bytes).
8. **Experiment History & Smart Comparison**: Persistent search, filter, sort, rename, delete, clear with confirmation, CSV/JSON export, structured detail modal, and side-by-side comparison with automatic simulation-method/shot/qubit comparability warnings.
9. **Experiment Playground**: 9 guided experiments with configurable parameters, live execution, and per-card reset.
10. **Learning Hub**: 20 quantum computing topics, 10 feature guides, and 18 searchable glossary terms.
11. **Settings, System Health & Multi-User Workspaces**: Live probes for Frontend, Backend, Python Qiskit Engine, and Database (`SQLite`/`PostgreSQL`), persistent per-workspace preferences, automatic isolated guest workspace cookies, and optional account registration/login/logout.

---

## Local Installation & Startup

### Prerequisites
- **Node.js** `>= 22.x` (built-in `node:sqlite`)
- **Python** `>= 3.9` (verified on Python 3.9.6, Qiskit 2.2.3, Qiskit Aer 0.17.2)
- `curl`

### One-Command Local Startup

```bash
./start.sh
```

`start.sh` checks dependencies, verifies ports `8000` and `3000` are free, bootstraps `backend/.env` and Python `.venv` if missing, starts FastAPI and waits for `/health`, starts Express and waits for `/api/health`, prints URLs, and shuts down child processes cleanly on `Ctrl+C`.

- Web App: `http://localhost:3000`
- Python API Docs: `http://127.0.0.1:8000/docs`

---

## Public Web Deployment

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for full instructions using the included `Dockerfile`, `docker-entrypoint.sh`, and `render.yaml` Blueprint (Docker Web Service + Managed PostgreSQL).

To migrate local SQLite records into a production PostgreSQL database:

```bash
DATABASE_URL=postgresql://user:pass@host:5432/qguard node backend/scripts/migrate-sqlite-to-pg.js
```

---

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Combined Backend, Database (`sqlite`/`postgres`), and Python Engine health |
| `GET` | `/api/auth/me` | Current workspace session / authenticated user info |
| `POST` | `/api/auth/register` | Create optional account & claim current guest history |
| `POST` | `/api/auth/login` | Sign in with email & password |
| `POST` | `/api/auth/logout` | Sign out to a fresh isolated guest workspace |
| `POST` | `/api/circuits/simulate` | Simulate 1–5 qubit circuit (Statevector + Aer shots) |
| `POST` | `/api/circuits/import-qasm` | Parse and validate OpenQASM 2.0 into Q-Guard gate JSON |
| `GET/POST/DELETE` | `/api/circuits` | List, save, or delete circuits (`DELETE /api/circuits/:id`) |
| `POST` | `/api/noise/analyze` | Exact DensityMatrix noise analysis + finite-shot comparison |
| `POST` | `/api/qec/step-lab` | Deterministic 9-stage QEC walkthrough (`bit_flip`, `phase_flip`, `shor`) |
| `POST` | `/api/simulate` | Statistical multi-shot QEC vs unencoded baseline |
| `GET/PATCH/DELETE` | `/api/experiments` | List, search, filter, inspect, rename, delete, or clear workspace history |
| `GET` | `/api/dashboard` | Dashboard summary metrics & recent activity |
| `GET` | `/api/reliability` | Reliability aggregations & trends |
| `GET` | `/api/resources` | Classical simulator resource benchmarks |
| `GET/PUT` | `/api/settings` | Workspace preferences & system capabilities |
| `POST` | `/api/settings/reset` | Reset workspace preferences to defaults |

---

## Quantum Engine, Noise & QEC Notes

- **Bitstring Convention**: Qiskit little-endian ordering $|q_{n-1}\dots q_1 q_0\rangle$ ($q_0$ is rightmost).
- **Noise Channels**:
  - Pauli-X (`bit_flip`), Pauli-Z (`phase_flip`), Pauli-Y (`bit_phase_flip`): $\mathcal{E}(\rho) = (1-p)\rho + p P\rho P$.
  - Depolarizing (Qiskit 1Q convention): $\mathcal{E}(\rho) = (1 - \frac{3p}{4})\rho + \frac{p}{4}(X\rho X + Y\rho Y + Z\rho Z) = (1-p)\rho + \frac{p}{2}I$.
  - Amplitude Damping ($T_1$ relaxation) & Phase Damping ($T_2$ pure dephasing) via Kraus operators.
- **Metric Definitions**:
  - **Noise Analyzer State Fidelity**: Exact Uhlmann-Jozsa mixed-state fidelity $F(\rho_{\text{ideal}}, \rho_{\text{noisy}})$.
  - **QEC Fidelity**: Measurement-based logical survival probability (`output == 0` after encoding, noise, recovery, and unencoding).
  - **QEC Recovery Rate**: Successful logical recoveries divided by shots where a non-trivial syndrome triggered a correction attempt (`null` / `N/A` if 0 attempts).
  - **Logical Error Rate**: Probability of an incorrect logical outcome (`output == 1`) in QEC runs (never mixed with Circuit Studio or Noise Analyzer runs).

---

## Testing & Verification

- **Python Engine Tests (`18/18` passing)**:
  ```bash
  "qunatum  engine/.venv/bin/python" -m unittest discover -s "qunatum  engine/tests" -v
  ```
- **Node Backend Tests (`14/14` passing)**:
  ```bash
  cd backend && npm test
  ```
- **Frontend & Shell Syntax Checks**:
  ```bash
  for f in frontend/js/*.js; do node --check "$f"; done
  bash -n start.sh docker-entrypoint.sh
  ```

---

## Security & Configuration

- Signed `HttpOnly` workspace cookies (`qguard_sid`) using HMAC-SHA256 (`SESSION_SECRET`) and `crypto.scryptSync` password hashing.
- Strict `owner_key` filtering on every database query and mutation so users/guests cannot view or delete each other's records.
- Security response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `CSP`, `HSTS` on HTTPS), JSON size cap (`2mb`), input bounds (max 5 qubits, 200 gates, 20,000 shots), and sliding-window rate limits (`RATE_LIMIT_API_MAX`, `RATE_LIMIT_SIM_MAX`, `RATE_LIMIT_AUTH_MAX`).
- Never commit `.env` files, `SESSION_SECRET`, or `DATABASE_URL`.

---

## Known Limitations

- Classical statevector/density-matrix simulation is capped at 1–5 custom qubits (and 11 qubits for Shor QEC) to prevent memory exhaustion on public hosts.
- The 9-stage QEC Step Lab models deterministic single-qubit Pauli error injection with ideal encoding/syndrome/recovery gates; physical fault-tolerant circuits with noisy syndrome extraction are outside the current scope.
- Q-Guard simulates quantum mechanics on classical CPUs via Qiskit Aer; execution times reflect classical simulator latency, not physical QPU clock speeds.
- Public HTTPS deployment requires connecting the GitHub repository to a hosting account (e.g., Render) and provisioning the Blueprint/environment variables.
