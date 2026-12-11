/**
 * Q-Guard Shared Utilities, Notifications & Chart Helpers
 */

export const $ = (id) => document.getElementById(id);

export function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    }[ch]));
}

export function formatPercentage(value, decimals = 2) {
    if (value === null || value === undefined || value === "") return "--";
    const num = Number(value);
    if (!Number.isFinite(num)) return "--";
    const pct = Math.abs(num) <= 1 ? num * 100 : num;
    return `${pct.toFixed(decimals)}%`;
}

export function formatMs(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "--";
    return `${Number(value).toFixed(2)} ms`;
}

export function formatDate(value) {
    if (!value) return "--";
    const normalized = String(value).includes("T") ? value : String(value).replace(" ", "T") + "Z";
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString(undefined, {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

let toastTimer = null;
export function showNotification(message, type = "success") {
    const notification = $("notification");
    const text = $("notificationText");
    const icon = $("notificationIcon");
    if (!notification || !text) return;

    text.textContent = message;
    notification.dataset.type = type;
    if (icon) {
        icon.textContent = type === "error" ? "!" : type === "warning" ? "⚠" : "✓";
    }
    notification.classList.remove("show");
    void notification.offsetWidth;
    notification.classList.add("show");

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => notification.classList.remove("show"), 3600);
}

export function downloadFile(filename, content, mimeType = "application/json") {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

export function getThemeColors() {
    const styles = getComputedStyle(document.body);
    return {
        text: styles.getPropertyValue("--text").trim() || "#f0f3ff",
        textSecondary: styles.getPropertyValue("--text-secondary").trim() || "#a4afc8",
        border: styles.getPropertyValue("--border").trim() || "rgba(159, 177, 220, 0.12)",
        primary: styles.getPropertyValue("--primary").trim() || "#9575ff",
        blue: styles.getPropertyValue("--blue").trim() || "#55a6ff",
        cyan: styles.getPropertyValue("--cyan").trim() || "#50d8e9",
        green: styles.getPropertyValue("--green").trim() || "#36d6a0",
        orange: styles.getPropertyValue("--orange").trim() || "#ffb86b",
        red: styles.getPropertyValue("--red").trim() || "#ff7185"
    };
}

const chartRegistry = new Map();

export function renderChart(canvasId, config) {
    const canvas = $(canvasId);
    if (!canvas) return null;

    if (chartRegistry.has(canvasId)) {
        chartRegistry.get(canvasId).destroy();
        chartRegistry.delete(canvasId);
    }

    if (typeof window.Chart === "undefined") {
        // Graceful fallback message if CDN Chart.js is unavailable offline
        const ctx = canvas.getContext("2d");
        if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = getThemeColors().textSecondary;
            ctx.font = "12px DM Sans, sans-serif";
            ctx.fillText("Chart renderer unavailable offline — numeric values shown in panels.", 16, 28);
        }
        return null;
    }

    const chart = new window.Chart(canvas, config);
    chartRegistry.set(canvasId, chart);
    return chart;
}

export function destroyChart(canvasId) {
    if (chartRegistry.has(canvasId)) {
        chartRegistry.get(canvasId).destroy();
        chartRegistry.delete(canvasId);
    }
}

export function defaultChartOptions(yLabel = "%") {
    const colors = getThemeColors();
    return {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: {
                labels: {
                    color: colors.textSecondary,
                    font: { family: "DM Sans, sans-serif", size: 11 }
                }
            }
        },
        scales: {
            x: {
                ticks: { color: colors.textSecondary, font: { size: 10 } },
                grid: { color: colors.border }
            },
            y: {
                beginAtZero: true,
                ticks: {
                    color: colors.textSecondary,
                    font: { size: 10 },
                    callback: (v) => (yLabel === "%" ? `${v}%` : v)
                },
                grid: { color: colors.border }
            }
        }
    };
}
