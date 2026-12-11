/**
 * Q-Guard - Security Headers & Sliding-Window Rate Limiter
 */

function securityHeaders(req, res, next) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
    if (isHttps) {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }

    const connectSrc =
        process.env.NODE_ENV === "production"
            ? "connect-src 'self' https:"
            : "connect-src 'self' https: http://localhost:* http://127.0.0.1:*";

    res.setHeader(
        "Content-Security-Policy",
        [
            "default-src 'self'",
            "script-src 'self' https://cdn.jsdelivr.net",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' https://fonts.gstatic.com data:",
            "img-src 'self' data: blob:",
            connectSrc,
            "frame-ancestors 'none'"
        ].join("; ")
    );
    next();
}

function getClientIp(req) {
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
        return forwarded.split(",")[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || "unknown";
}

function createRateLimiter({ windowMs = 60_000, max = 120, keyPrefix = "api", message } = {}) {
    const hits = new Map();

    // Periodic cleanup to keep memory bounded
    const timer = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of hits.entries()) {
            if (entry.resetAt <= now) hits.delete(key);
        }
    }, Math.max(windowMs, 30_000));
    if (typeof timer.unref === "function") timer.unref();

    return function rateLimitMiddleware(req, res, next) {
        const enabledInTest = process.env.ENABLE_RATE_LIMIT_IN_TEST === "true" || req.headers["x-enable-rate-limit"] === "true";
        if (process.env.NODE_ENV === "test" && !enabledInTest) {
            return next();
        }

        const now = Date.now();
        const ip = getClientIp(req);
        const key = `${keyPrefix}:${ip}`;
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            hits.set(key, entry);
        }

        entry.count += 1;
        const remaining = Math.max(0, max - entry.count);
        res.setHeader("X-RateLimit-Limit", String(max));
        res.setHeader("X-RateLimit-Remaining", String(remaining));
        res.setHeader("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

        if (entry.count > max) {
            return res.status(429).json({
                success: false,
                message: message || "Too many requests. Please wait a moment and try again."
            });
        }
        return next();
    };
}

module.exports = {
    securityHeaders,
    createRateLimiter
};
