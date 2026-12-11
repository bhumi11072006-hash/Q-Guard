/**
 * Q-Guard Application Entry Point
 */

import { apiRequest } from "./api.js";
import { BlochSphereController } from "./bloch3d.js";
import { CircuitStudioController } from "./circuitStudio.js";
import { NoiseAndQecController } from "./noiseAndQec.js";
import { PlatformController } from "./analyticsAndHistory.js";
import { $, showNotification } from "./utils.js";

const PAGE_TITLES = {
    dashboard: "Dashboard",
    "circuit-studio": "Circuit Studio",
    visualizer: "3D State Visualizer",
    "noise-analyzer": "Noise Analyzer",
    "qec-lab": "Error Correction Lab",
    reliability: "Reliability Analyzer",
    history: "Experiment History",
    resources: "Resource Analyzer",
    playground: "Experiment Playground",
    comparison: "Experiment Comparison",
    learning: "Learning Hub",
    settings: "Settings & System Status"
};

class QGuardApp {
    constructor() {
        this.bloch = null;
        this.studio = null;
        this.noise = null;
        this.platform = null;
        this.settings = {
            theme: "dark",
            defaultShots: 1024,
            defaultQubits: 2,
            autoSaveExperiments: true
        };
    }

    async init() {
        this._initTheme();
        this._initSidebar();
        this._initNavigation();
        this._initModals();

        this.bloch = new BlochSphereController("blochCanvas");
        this._bindBlochSandbox();

        this.studio = new CircuitStudioController(this);
        this.noise = new NoiseAndQecController(this);
        this.platform = new PlatformController(this);

        this.studio.init();
        this.noise.init();
        this.platform.init();

        const initialHash = window.location.hash.replace("#", "");
        this.navigateTo(PAGE_TITLES[initialHash] ? initialHash : "dashboard");

        await this.checkHealth();
        await this._loadAuthStatus();
        await this._loadAndApplyInitialSettings();
        await this.refreshAllData();
    }

    async _loadAuthStatus() {
        try {
            const res = await apiRequest("/auth/me", { timeoutMs: 12000 });
            this._applyAuthState(res);
        } catch {
            // ignore offline auth probe
        }
    }

    _applyAuthState(res) {
        const btn = $("accountBtn");
        const loggedInView = $("authLoggedInView");
        const formsView = $("authFormsView");
        const isUser = Boolean(res?.authenticated && res?.user);

        if (btn) {
            btn.textContent = isUser ? `👤 ${res.user.name || res.user.email}` : "Guest Workspace";
        }
        if (loggedInView) loggedInView.hidden = !isUser;
        if (formsView) formsView.hidden = isUser;
        if (isUser) {
            if ($("authUserDisplay")) $("authUserDisplay").textContent = `Signed in as ${res.user.name || "Researcher"}`;
            if ($("authUserEmail")) $("authUserEmail").textContent = res.user.email;
        }
    }

    async _loadAndApplyInitialSettings() {
        try {
            const res = await apiRequest("/settings", { timeoutMs: 12000 });
            if (res?.settings) {
                this.settings = { ...this.settings, ...res.settings };
                if (res.settings.theme && !localStorage.getItem("qguard-theme")) {
                    this.applyTheme(res.settings.theme, false);
                }
                this.studio?.applyDefaults(this.settings);
                this.noise?.applyDefaults(this.settings);
            }
        } catch {
            // Ignore offline settings error on startup
        }
    }

    _initModals() {
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                if ($("experimentDetailModal")) $("experimentDetailModal").hidden = true;
                if ($("qasmImportModal")) $("qasmImportModal").hidden = true;
                if ($("authModal")) $("authModal").hidden = true;
            }
        });
        ["experimentDetailModal", "qasmImportModal", "authModal"].forEach((id) => {
            const el = $(id);
            el?.addEventListener("click", (e) => {
                if (e.target === el) el.hidden = true;
            });
        });

        $("accountBtn")?.addEventListener("click", () => {
            if ($("authModal")) $("authModal").hidden = false;
        });
        $("closeAuthModal")?.addEventListener("click", () => {
            if ($("authModal")) $("authModal").hidden = true;
        });

        document.querySelectorAll("[data-auth-tab]").forEach((tabBtn) => {
            tabBtn.addEventListener("click", () => {
                const tab = tabBtn.dataset.authTab;
                document.querySelectorAll("[data-auth-tab]").forEach((b) => b.classList.toggle("active", b === tabBtn));
                if ($("authLoginForm")) $("authLoginForm").hidden = tab !== "login";
                if ($("authRegisterForm")) $("authRegisterForm").hidden = tab !== "register";
            });
        });

        $("authLoginForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            try {
                const res = await apiRequest("/auth/login", {
                    method: "POST",
                    body: JSON.stringify({
                        email: $("authLoginEmail")?.value || "",
                        password: $("authLoginPassword")?.value || ""
                    })
                });
                this._applyAuthState({ authenticated: true, user: res.user });
                if ($("authModal")) $("authModal").hidden = true;
                showNotification(`Signed in as ${res.user?.name || res.user?.email}`);
                await this.studio?.loadSavedCircuits();
                await this._loadAndApplyInitialSettings();
                await this.refreshAllData();
            } catch (err) {
                showNotification(err.message, "error");
            }
        });

        $("authRegisterForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            try {
                const res = await apiRequest("/auth/register", {
                    method: "POST",
                    body: JSON.stringify({
                        name: $("authRegName")?.value || "",
                        email: $("authRegEmail")?.value || "",
                        password: $("authRegPassword")?.value || ""
                    })
                });
                this._applyAuthState({ authenticated: true, user: res.user });
                if ($("authModal")) $("authModal").hidden = true;
                showNotification("Account created! Your workspace history is saved.");
                await this.studio?.loadSavedCircuits();
                await this._loadAndApplyInitialSettings();
                await this.refreshAllData();
            } catch (err) {
                showNotification(err.message, "error");
            }
        });

        $("authLogoutBtn")?.addEventListener("click", async () => {
            try {
                await apiRequest("/auth/logout", { method: "POST" });
                this._applyAuthState({ authenticated: false, user: null });
                if ($("authModal")) $("authModal").hidden = true;
                showNotification("Signed out to a fresh isolated guest workspace");
                await this.studio?.loadSavedCircuits();
                await this._loadAndApplyInitialSettings();
                await this.refreshAllData();
            } catch (err) {
                showNotification(err.message, "error");
            }
        });
    }

    _bindBlochSandbox() {
        document.querySelectorAll("[data-bloch-ref]").forEach((btn) => {
            btn.addEventListener("click", () => this.bloch.setReferenceState(btn.dataset.blochRef));
        });
        document.querySelectorAll("[data-bloch-gate]").forEach((btn) => {
            btn.addEventListener("click", () => this.bloch.applySandboxGate(btn.dataset.blochGate));
        });
        document.querySelectorAll("[data-bloch-demo]").forEach((btn) => {
            btn.addEventListener("click", () => this.bloch.loadEntanglementDemo(btn.dataset.blochDemo));
        });
        $("blochZoomInBtn")?.addEventListener("click", () => this.bloch.zoomBy(1.15));
        $("blochZoomOutBtn")?.addEventListener("click", () => this.bloch.zoomBy(0.87));
        $("blochResetViewBtn")?.addEventListener("click", () => this.bloch.resetView());
        this.bloch.setReferenceState("0");
    }

    _initTheme() {
        const saved = localStorage.getItem("qguard-theme") || "dark";
        this.applyTheme(saved, false);

        $("themeToggle")?.addEventListener("click", () => {
            const next = document.body.classList.contains("light-theme") ? "dark" : "light";
            this.applyTheme(next, true);
        });
    }

    applyTheme(theme, notify = false) {
        const isLight = theme === "light";
        document.body.classList.toggle("light-theme", isLight);
        localStorage.setItem("qguard-theme", isLight ? "light" : "dark");
        if ($("themeToggle")) $("themeToggle").textContent = isLight ? "☀" : "☾";

        this.bloch?.refreshCharts();
        this.studio?.refreshCharts();
        this.noise?.refreshCharts();
        this.platform?.refreshCharts();

        if (notify) {
            showNotification(isLight ? "Light theme enabled" : "Dark theme enabled");
        }
    }

    _initSidebar() {
        $("menuToggle")?.addEventListener("click", () => $("sidebar")?.classList.add("open"));
        $("sidebarClose")?.addEventListener("click", () => $("sidebar")?.classList.remove("open"));
        document.addEventListener("click", (e) => {
            const sidebar = $("sidebar");
            const toggle = $("menuToggle");
            if (sidebar?.classList.contains("open") && !sidebar.contains(e.target) && !toggle?.contains(e.target)) {
                sidebar.classList.remove("open");
            }
        });
    }

    _initNavigation() {
        document.querySelectorAll("[data-page]").forEach((link) => {
            link.addEventListener("click", (e) => {
                e.preventDefault();
                this.navigateTo(link.dataset.page);
            });
        });

        document.querySelectorAll("[data-navigate]").forEach((btn) => {
            btn.addEventListener("click", () => this.navigateTo(btn.dataset.navigate));
        });
    }

    navigateTo(pageName) {
        if (!PAGE_TITLES[pageName]) pageName = "dashboard";

        document.querySelectorAll(".page-section").forEach((s) => {
            s.classList.toggle("active", s.id === pageName);
        });
        document.querySelectorAll(".nav-link").forEach((l) => {
            l.classList.toggle("active", l.dataset.page === pageName);
        });

        if ($("currentPageName")) $("currentPageName").textContent = PAGE_TITLES[pageName];
        history.replaceState(null, "", `#${pageName}`);
        $("sidebar")?.classList.remove("open");

        if (pageName === "dashboard") this.platform?.loadDashboard();
        if (pageName === "visualizer") this.bloch?.refreshCharts();
        if (pageName === "reliability") this.platform?.loadReliability();
        if (pageName === "history") this.platform?.loadHistory();
        if (pageName === "resources") this.platform?.loadResources();
        if (pageName === "comparison") this.platform?.renderComparisonView();
        if (pageName === "settings") this.platform?.loadSettings();
    }

    async checkHealth() {
        const connText = $("connectionText");
        const sysStatus = $("systemStatus");
        const sysDesc = $("systemDescription");
        const indicators = document.querySelectorAll(".status-indicator");

        try {
            const health = await apiRequest("/health", { timeoutMs: 12000 });
            const engineOk = health.quantumEngine?.status === "online";
            const dbOk = health.database === "connected";

            let colorVar = "var(--red)";
            if (engineOk && dbOk) colorVar = "var(--green)";
            else if (dbOk) colorVar = "var(--orange)";

            indicators.forEach((ind) => {
                ind.style.background = colorVar;
                ind.style.boxShadow = `0 0 10px ${colorVar}`;
            });

            if (connText) {
                if (!dbOk) connText.textContent = "API Online · DB Error";
                else connText.textContent = engineOk ? "Engine & API Online" : "API Online · Engine Offline";
            }
            if (sysStatus) {
                if (!dbOk) sysStatus.textContent = "Database Error";
                else sysStatus.textContent = engineOk ? "All Systems Online" : "Python Engine Offline";
            }
            if (sysDesc) {
                const dbLabel = health.databaseType === "postgres" ? "PostgreSQL" : "SQLite";
                if (!dbOk) {
                    sysDesc.textContent = `${dbLabel} connection unavailable`;
                } else {
                    sysDesc.textContent = engineOk
                        ? `Qiskit ${health.quantumEngine?.qiskitVersion || ""} · ${dbLabel} OK`
                        : "Quantum Engine offline";
                }
            }
        } catch (err) {
            indicators.forEach((ind) => {
                ind.style.background = "var(--red)";
                ind.style.boxShadow = "0 0 10px var(--red)";
            });
            if (connText) connText.textContent = "Backend Offline";
            if (sysStatus) sysStatus.textContent = "Connection Failed";
            if (sysDesc) sysDesc.textContent = err.message;
        }
    }

    async refreshAllData() {
        await Promise.all([
            this.platform?.loadDashboard(),
            this.platform?.loadHistory(),
            this.platform?.loadReliability(),
            this.platform?.loadResources()
        ]);
    }
}

document.addEventListener("DOMContentLoaded", () => {
    const app = new QGuardApp();
    window.qguardApp = app;
    app.init();
});
