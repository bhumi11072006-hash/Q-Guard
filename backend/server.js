// Q-Guard - Main Backend Server

const path = require("node:path");
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const { initializeDatabase } = require("./database");
const { securityHeaders } = require("./middleware/security");
const apiRoutes = require("./routes/api");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const frontendDir = path.join(__dirname, "../frontend");
const isProduction = process.env.NODE_ENV === "production";

// Trust reverse proxy headers (Render, Railway, Fly, Cloudflare, etc.) for HTTPS & client IP
app.set("trust proxy", 1);

function normalizeOrigin(value) {
    if (!value || typeof value !== "string") return "";
    return value.trim().replace(/\/+$/, "").toLowerCase();
}

const allowedOrigins = new Set();
if (!isProduction) {
    [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "http://localhost:5501",
        "http://127.0.0.1:5501"
    ].forEach((o) => allowedOrigins.add(o));
}

[process.env.FRONTEND_URL, process.env.CORS_ORIGINS, process.env.RENDER_EXTERNAL_URL]
    .filter(Boolean)
    .forEach((raw) => {
        raw.split(",")
            .map(normalizeOrigin)
            .filter(Boolean)
            .forEach((o) => allowedOrigins.add(o));
    });

function isOriginAllowed(req, origin) {
    if (!origin) return true;
    const normalized = normalizeOrigin(origin);
    if (!normalized) return false;

    if (allowedOrigins.has(normalized)) {
        return true;
    }

    // Always allow same-origin browser requests (including module scripts & credentials behind reverse proxies)
    const forwardedProto = String(req.headers["x-forwarded-proto"] || req.protocol || "http")
        .split(",")[0]
        .trim()
        .toLowerCase();
    const forwardedHost = String(req.headers["x-forwarded-host"] || req.get("host") || "")
        .split(",")[0]
        .trim()
        .toLowerCase();

    if (forwardedHost) {
        if (normalized === `${forwardedProto}://${forwardedHost}` || normalized === `https://${forwardedHost}`) {
            return true;
        }
        if (!isProduction && normalized === `http://${forwardedHost}`) {
            return true;
        }
    }

    if (!isProduction && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(normalized)) {
        return true;
    }

    return false;
}

const apiCors = cors((req, callback) => {
    const origin = req.headers.origin;
    if (isOriginAllowed(req, origin)) {
        return callback(null, { origin: true, credentials: true });
    }
    return callback(new Error("CORS origin not allowed"));
});

app.use(securityHeaders);
app.use(express.json({ limit: "2mb" }));

// Handle malformed JSON payloads cleanly without leaking stack traces
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return res.status(400).json({
            success: false,
            message: "Invalid JSON payload."
        });
    }
    return next(err);
});

// Serve static frontend files cleanly without API CORS restrictions blocking ES modules
app.use(express.static(frontendDir, {
    maxAge: isProduction ? "1h" : 0
}));

// Mount all API routes with origin-aware CORS protection
app.use("/api", apiCors, apiRoutes);

// Handle CORS errors cleanly on /api
app.use("/api", (err, req, res, next) => {
    if (err && err.message === "CORS origin not allowed") {
        return res.status(403).json({
            success: false,
            message: "Origin not allowed by CORS policy."
        });
    }
    return next(err);
});

// Unknown API routes return JSON 404
app.use("/api", (req, res) => {
    res.status(404).json({
        success: false,
        message: "API route not found"
    });
});

// SPA fallback to frontend index.html
app.get("/{*path}", (req, res) => {
    res.sendFile(path.join(frontendDir, "index.html"));
});

// Final safe error handler
app.use((err, req, res, next) => {
    console.error("Server Error:", err?.message || err);
    res.status(500).json({
        success: false,
        message: "Internal server error"
    });
});

if (require.main === module) {
    initializeDatabase()
        .then(() => {
            const server = app.listen(PORT, HOST, () => {
                console.log("----------------------------------");
                console.log("       Q-GUARD BACKEND");
                console.log("----------------------------------");
                console.log(`Mode: ${process.env.NODE_ENV || "development"}`);
                console.log(`Listening on http://${HOST}:${PORT}`);
                console.log(`Health check: http://localhost:${PORT}/api/health`);
                console.log("----------------------------------");
            });

            const shutdown = () => {
                server.close(() => process.exit(0));
            };
            process.on("SIGTERM", shutdown);
            process.on("SIGINT", shutdown);
        })
        .catch((err) => {
            console.error("Startup failed:", err.message);
            process.exit(1);
        });
}

module.exports = app;
