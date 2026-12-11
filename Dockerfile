FROM node:22-bookworm-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NODE_ENV=production \
    PORT=3000 \
    PYTHON_ENGINE_URL=http://127.0.0.1:8000

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-venv \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python Quantum Engine dependencies in an isolated venv
COPY ["qunatum  engine/requirements.txt", "/app/qunatum  engine/requirements.txt"]
RUN python3 -m venv /opt/qguard-venv && \
    /opt/qguard-venv/bin/pip install --no-cache-dir --upgrade pip && \
    /opt/qguard-venv/bin/pip install --no-cache-dir -r "/app/qunatum  engine/requirements.txt"

# Install Node.js production dependencies
COPY backend/package*.json /app/backend/
RUN cd /app/backend && npm ci --omit=dev

# Copy application source
COPY ["qunatum  engine/", "/app/qunatum  engine/"]
COPY backend/ /app/backend/
COPY frontend/ /app/frontend/
COPY docker-entrypoint.sh /app/docker-entrypoint.sh

RUN chmod +x /app/docker-entrypoint.sh

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["/app/docker-entrypoint.sh"]
