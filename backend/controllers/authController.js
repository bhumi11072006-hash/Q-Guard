/**
 * Q-Guard - Optional User Account Controller
 * Supports isolated guest workspaces out-of-the-box plus optional persistent accounts.
 */

const crypto = require("node:crypto");
const {
    initializeDatabase,
    queryOne,
    insertAndGetId,
    withTransaction
} = require("../database");
const {
    hashPassword,
    verifyPassword,
    setSessionCookie
} = require("../middleware/sessionAuth");

function isValidEmail(email) {
    return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

// GET /api/auth/me
async function getCurrentWorkspace(req, res) {
    try {
        await initializeDatabase();
        return res.json({
            success: true,
            authenticated: req.sessionType === "user",
            sessionType: req.sessionType,
            user: req.sessionType === "user"
                ? {
                    id: req.userId,
                    email: req.userEmail,
                    name: req.userName
                }
                : null
        });
    } catch (error) {
        console.error("Auth me error:", error);
        return res.status(500).json({ success: false, message: "Unable to read workspace status." });
    }
}

// POST /api/auth/register
async function registerUser(req, res) {
    try {
        await initializeDatabase();
        const email = String(req.body?.email || "").trim().toLowerCase();
        const name = String(req.body?.name || "").trim().slice(0, 80);
        const password = String(req.body?.password || "");

        if (!isValidEmail(email)) {
            return res.status(400).json({ success: false, message: "A valid email address is required." });
        }
        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({ success: false, message: "Password must be between 8 and 128 characters." });
        }

        const existing = await queryOne("SELECT id FROM users WHERE email = ?", [email]);
        if (existing) {
            return res.status(409).json({ success: false, message: "An account with this email already exists." });
        }

        const passwordHash = hashPassword(password);
        const guestKey = req.guestOwnerKey && req.guestOwnerKey.startsWith("session:") ? req.guestOwnerKey : null;

        const userId = await withTransaction(async (tx) => {
            const id = await tx.insertAndGetId(
                "INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)",
                [email, name || email.split("@")[0], passwordHash]
            );
            const userOwnerKey = `user:${id}`;
            if (guestKey) {
                await tx.execute("UPDATE circuits SET owner_key = ? WHERE owner_key = ?", [userOwnerKey, guestKey]);
                await tx.execute("UPDATE experiments SET owner_key = ? WHERE owner_key = ?", [userOwnerKey, guestKey]);
                await tx.execute("UPDATE simulations SET owner_key = ? WHERE owner_key = ?", [userOwnerKey, guestKey]);
            }
            return id;
        });

        const userOwnerKey = `user:${userId}`;
        const displayName = name || email.split("@")[0];
        const token = setSessionCookie(req, res, {
            k: userOwnerKey,
            uid: userId,
            email,
            name: displayName,
            iat: Date.now()
        });

        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            token,
            user: { id: userId, email, name: displayName }
        });
    } catch (error) {
        console.error("Register error:", error);
        return res.status(500).json({ success: false, message: "Unable to create account." });
    }
}

// POST /api/auth/login
async function loginUser(req, res) {
    try {
        await initializeDatabase();
        const email = String(req.body?.email || "").trim().toLowerCase();
        const password = String(req.body?.password || "");

        if (!isValidEmail(email) || !password) {
            return res.status(400).json({ success: false, message: "Email and password are required." });
        }

        const user = await queryOne(
            "SELECT id, email, name, password_hash FROM users WHERE email = ?",
            [email]
        );
        if (!user || !verifyPassword(password, user.password_hash)) {
            return res.status(401).json({ success: false, message: "Invalid email or password." });
        }

        const userOwnerKey = `user:${user.id}`;
        const token = setSessionCookie(req, res, {
            k: userOwnerKey,
            uid: Number(user.id),
            email: user.email,
            name: user.name,
            iat: Date.now()
        });

        return res.json({
            success: true,
            message: "Signed in successfully.",
            token,
            user: { id: Number(user.id), email: user.email, name: user.name }
        });
    } catch (error) {
        console.error("Login error:", error);
        return res.status(500).json({ success: false, message: "Unable to sign in." });
    }
}

// POST /api/auth/logout
async function logoutUser(req, res) {
    try {
        const freshGuestKey = `session:${crypto.randomUUID()}`;
        setSessionCookie(req, res, { k: freshGuestKey, gk: freshGuestKey, iat: Date.now() });
        return res.json({
            success: true,
            message: "Signed out to a fresh isolated guest workspace."
        });
    } catch (error) {
        console.error("Logout error:", error);
        return res.status(500).json({ success: false, message: "Unable to sign out." });
    }
}

module.exports = {
    getCurrentWorkspace,
    registerUser,
    loginUser,
    logoutUser
};
