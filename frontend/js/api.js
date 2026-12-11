/**
 * Q-Guard Frontend API Client
 */

function resolveApiBaseUrl() {
    const metaBase = document.querySelector('meta[name="qguard-api-base"]')?.getAttribute("content")?.trim();
    const configured = window.QGUARD_CONFIG?.API_BASE_URL || metaBase;
    if (configured) {
        return configured.replace(/\/+$/, "");
    }
    if (window.location.protocol === "file:") {
        return "http://localhost:3000/api";
    }
    const { port, origin, protocol, hostname } = window.location;
    if (port === "3000" || port === "" || port === "80" || port === "443") {
        return `${origin}/api`;
    }
    // Separate static dev server (e.g. 5500) -> talk to local backend on 3000
    return `${protocol}//${hostname || "localhost"}:3000/api`;
}

export const API_BASE_URL = resolveApiBaseUrl();

export async function apiRequest(endpoint, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 45000);

    try {
        const response = await fetch(`${API_BASE_URL}${endpoint}`, {
            credentials: "include",
            ...options,
            signal: controller.signal,
            headers: {
                "Content-Type": "application/json",
                ...(options.headers || {})
            }
        });

        const contentType = response.headers.get("content-type") || "";
        const result = contentType.includes("application/json")
            ? await response.json()
            : await response.text();

        if (!response.ok) {
            const msg =
                typeof result === "object" && result
                    ? result.message || result.detail || result.error || "Request failed"
                    : result || "Request failed";
            throw new Error(msg);
        }

        return result;
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error("Request timed out. Please try again.");
        }
        if (error instanceof TypeError) {
            throw new Error("Cannot connect to backend server. Ensure Q-Guard is running.");
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}
