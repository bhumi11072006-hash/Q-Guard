# Q-Guard Public Web Deployment Guide

This guide deploys Q-Guard as a single public HTTPS web service (Frontend + Node.js Express + Python FastAPI Qiskit Engine) backed by a Managed PostgreSQL database using the included `Dockerfile`, `docker-entrypoint.sh`, and `render.yaml`.

## 1. Architecture Summary

- **Web Service (`q-guard`)**: Docker container (`Dockerfile`) running:
  - Python 3 FastAPI + Qiskit Aer on `127.0.0.1:8000` (internal only)
  - Node.js 22 Express on `0.0.0.0:$PORT` (serves `frontend/` static files + `/api/*`)
- **Database (`q-guard-db`)**: Managed PostgreSQL (`DATABASE_URL`) for persistent multi-user storage across restarts and redeployments.

## 2. Deploy via Render Blueprint (Recommended)

1. Push your branch to GitHub (`origin`).
2. Sign in to [Render](https://dashboard.render.com/).
3. Click **New + → Blueprint** and select the `Q-Guard` GitHub repository.
4. Render detects `render.yaml` and provisions:
   - `q-guard` (Docker Web Service with health check `/api/health`)
   - `q-guard-db` (Managed PostgreSQL database)
   - Auto-generated `SESSION_SECRET` and injected `DATABASE_URL`
5. Once Render assigns your public URL (e.g. `https://<your-service>.onrender.com`), set `FRONTEND_URL` in the Render service's **Environment** settings to that exact `https://...` origin (no trailing slash).

## 3. Optional: Migrate Existing Local SQLite Experiments to PostgreSQL

Using your PostgreSQL External Connection String from the Render dashboard (never commit it):

```bash
DATABASE_URL="postgresql://..." node backend/scripts/migrate-sqlite-to-pg.js
```

## 4. Post-Deployment Verification Checklist

1. Open `https://<your-service>.onrender.com` in desktop and mobile browsers.
2. Check `https://<your-service>.onrender.com/api/health` → verify `database: "connected"`, `databaseType: "postgres"`, and `quantumEngine.status: "online"`.
3. Run a Circuit Studio simulation, a Noise Analyzer run (`depolarizing`, `p=0.30`), and a Statistical QEC run (`bit_flip`, `all`, `p=0.30`).
4. Confirm Dashboard metrics reflect real calculated values (not hardcoded 100% / 0%).
5. Open a Private/Incognito window to confirm multi-user isolation (guest workspace starts empty and cannot see another visitor's experiments).
6. Refresh the page / restart the service and confirm Experiment History persists in PostgreSQL.
