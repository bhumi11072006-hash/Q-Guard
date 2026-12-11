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

if (process.env.FRONTEND_URL) {
    process.env.FRONTEND_URL.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((o) => allowedOrigins.add(o));
}

if (process.env.CORS_ORIGINS) {
    process.env.CORS_ORIGINS.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((o) => allowedOrigins.add(o));
}

app.use(securityHeaders);

app.use(cors({
    credentials: true,
    origin: (origin, callback) => {
        if (!origin) {
            return callback(null, true);
        }
        if (allowedOrigins.has(origin)) {
            return callback(null, true);
        }
        if (!isProduction && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
            return callback(null, true);
        }
        return callback(new Error("CORS origin not allowed"));
    }
}));

app.use(express.json({ limit: "2mb" }));

// Handle malformed JSON & CORS errors cleanly without leaking stack traces
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return res.status(400).json({
            success: false,
            message: "Invalid JSON payload."
        });
    }
    if (err && err.message === "CORS origin not allowed") {
        return res.status(403).json({
            success: false,
            message: "Origin not allowed by CORS policy."
        });
    }
    return next(err);
});

// Mount all API routes
app.use("/api", apiRoutes);

// Serve static frontend files
app.use(express.static(frontendDir, {
    maxAge: isProduction ? "1h" : 0
}));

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
