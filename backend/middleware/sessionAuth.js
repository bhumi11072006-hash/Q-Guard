/**
 * Q-Guard - Multi-User Workspace Session & Authentication Middleware
 *
 * Provides:
 * - Zero-friction isolated guest workspaces via HMAC-signed HttpOnly cookies
 * - Optional user accounts (register / login / logout) with scrypt password hashing
 * - Strict owner_key isolation so users/sessions cannot read or mutate others' data
 */

const crypto = require("node:crypto");

const COOKIE_NAME = "qguard_sid";
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString("hex");

function getSessionSecret() {
    if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
        return process.env.SESSION_SECRET;
    }
    if (process.env.NODE_ENV === "production" && !getSessionSecret._warned) {
        getSessionSecret._warned = true;
        console.warn("[Security] SESSION_SECRET is not set; using ephemeral secret for this process.");
    }
    return EPHEMERAL_SECRET;
}

function base64UrlEncode(input) {
    return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input) {
    return Buffer.from(input, "base64url").toString("utf8");
}

function signToken(payload) {
    const body = base64UrlEncode(JSON.stringify(payload));
    const sig = crypto
        .createHmac("sha256", getSessionSecret())
        .update(body)
        .digest("base64url");
    return `${body}.${sig}`;
}

function verifyToken(token) {
    if (!token || typeof token !== "string") return null;
    const dot = token.indexOf(".");
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = crypto
        .createHmac("sha256", getSessionSecret())
        .update(body)
        .digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return null;
    }
    try {
        const parsed = JSON.parse(base64UrlDecode(body));
        if (!parsed || typeof parsed.k !== "string" || !parsed.k) return null;
        return parsed;
    } catch {
        return null;
    }
}

function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader || typeof cookieHeader !== "string") return out;
    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx <= 0) continue;
        const name = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        try {
            out[name] = decodeURIComponent(val);
        } catch {
            out[name] = val;
        }
    }
    return out;
}

function setSessionCookie(req, res, payload) {
    const token = signToken(payload);
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim()
        .toLowerCase();
    const isHttps = req.secure || forwardedProto === "https";
    const sameSite = isHttps && process.env.CROSS_SITE_COOKIES === "true" ? "None" : "Lax";
    const parts = [
        `${COOKIE_NAME}=${encodeURIComponent(token)}`,
        "Path=/",
        "HttpOnly",
        `SameSite=${sameSite}`,
        "Max-Age=2592000"
    ];
    if (isHttps) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
    return token;
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
    return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(":")) return false;
    const [salt, expectedHex] = storedHash.split(":");
    if (!salt || !expectedHex) return false;
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
}

function attachWorkspace(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const bearer = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice(7).trim()
        : null;
    const verified = verifyToken(bearer || cookies[COOKIE_NAME]);

    if (verified) {
        req.ownerKey = verified.k;
        req.sessionType = verified.k.startsWith("user:") ? "user" : "guest";
        req.userId = verified.uid ?? null;
        req.userEmail = verified.email ?? null;
        req.userName = verified.name ?? null;
        req.guestOwnerKey = verified.gk ?? (req.sessionType === "guest" ? verified.k : null);
        return next();
    }

    // In test mode only, allow explicit x-workspace-id header to simulate isolated clients cleanly
    if (process.env.NODE_ENV === "test" && typeof req.headers["x-workspace-id"] === "string") {
        const raw = req.headers["x-workspace-id"].trim().replace(/[^a-zA-Z0-9_-]/g, "");
        if (raw) {
            req.ownerKey = `session:${raw}`;
            req.sessionType = "guest";
            req.guestOwnerKey = req.ownerKey;
            return next();
        }
    }

    // Local development single-user convenience if explicitly configured (preserves pre-auth local SQLite data)
    if (
        process.env.NODE_ENV !== "production" &&
        process.env.NODE_ENV !== "test" &&
        process.env.LOCAL_SHARED_WORKSPACE === "true"
    ) {
        req.ownerKey = "local:default";
        req.sessionType = "local";
        req.guestOwnerKey = "local:default";
        return next();
    }

    // Issue a fresh, isolated guest workspace cookie
    const guestId = crypto.randomUUID();
    const ownerKey = `session:${guestId}`;
    const payload = { k: ownerKey, gk: ownerKey, iat: Date.now() };
    setSessionCookie(req, res, payload);

    req.ownerKey = ownerKey;
    req.sessionType = "guest";
    req.userId = null;
    req.guestOwnerKey = ownerKey;
    return next();
}

module.exports = {
    COOKIE_NAME,
    attachWorkspace,
    hashPassword,
    verifyPassword,
    setSessionCookie,
    signToken,
    verifyToken
};
