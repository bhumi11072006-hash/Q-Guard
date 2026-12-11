/**
 * Q-Guard Features 5-11:
 * Dashboard, Reliability Analyzer, Experiment History, Resource Analyzer,
 * Experiment Playground, Smart Comparison, Learning Hub, and Settings.
 */

import { apiRequest } from "./api.js";
import {
    FEATURE_DOCS,
    GLOSSARY_TERMS,
    LEARNING_TOPICS,
    PLAYGROUND_EXPERIMENTS
} from "./learningData.js";
import {
    $,
    destroyChart,
    downloadFile,
    escapeHTML,
    formatDate,
    formatMs,
    formatPercentage,
    getThemeColors,
    renderChart,
    defaultChartOptions,
    showNotification
} from "./utils.js";

function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "--";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class PlatformController {
    constructor(appContext) {
        this.app = appContext;
        this.experiments = [];
        this.selectedForCompare = new Set();
        this.activeTopicId = LEARNING_TOPICS[0].id;
        this.lastReliability = null;
        this.lastResources = null;
    }

    init() {
        this._bindHistoryEvents();
        this._bindPlayground();
        this._bindComparisonEvents();
        this._bindLearningHub();
        this._bindSettingsEvents();
    }

    refreshCharts() {
        this._renderDashboardChart(this.experiments);
        if (this.lastReliability) this._renderReliability(this.lastReliability);
        if (this.lastResources) this._renderResources(this.lastResources);
        this.renderComparisonView();
    }

    /* ================= DASHBOARD ================= */

    async loadDashboard() {
        try {
            const [dashRes, expRes] = await Promise.all([
                apiRequest("/dashboard"),
                apiRequest("/experiments?limit=50")
            ]);
            const stats = dashRes.stats || {};
            const total = Number(stats.total_simulations || 0);
            this.experiments = expRes.experiments || [];

            if ($("totalSimulations")) $("totalSimulations").textContent = total;
            if ($("averageFidelity")) {
                $("averageFidelity").textContent =
                    stats.average_fidelity != null ? formatPercentage(stats.average_fidelity) : "N/A";
            }
            if ($("recoveryRate")) {
                $("recoveryRate").textContent =
                    stats.recovery_rate != null ? formatPercentage(stats.recovery_rate) : "N/A";
            }
            if ($("logicalErrorRate")) {
                $("logicalErrorRate").textContent =
                    stats.logical_error_rate != null ? formatPercentage(stats.logical_error_rate) : "N/A";
            }

            this._renderRecentActivity(dashRes.recentActivity || this.experiments.slice(0, 6));
            this._renderDashboardChart(this.experiments);
        } catch (err) {
            console.warn("Dashboard load failed:", err.message);
        }
    }

    _renderRecentActivity(items) {
        const container = $("recentActivity");
        if (!container) return;
        if (!items.length) {
            container.innerHTML = `<div class="empty-state">No experiments recorded yet. Launch Circuit Studio, Noise Analyzer, or QEC Lab to get started.</div>`;
            return;
        }
        container.innerHTML = items
            .slice(0, 6)
            .map((item) => {
                const label = escapeHTML(item.name || item.code_type || item.experiment_type || "Experiment");
                const fidelity =
                    item.fidelity != null
                        ? formatPercentage(item.fidelity)
                        : item.noise_model === "none"
                            ? "Ideal (Unitary)"
                            : "N/A";
                const date = formatDate(item.created_at);
                return `
                    <div class="activity-item">
                        <div class="activity-icon">⚛</div>
                        <div class="activity-info">
                            <h4>${label}</h4>
                            <p>${escapeHTML(item.experiment_type || "sim")} · ${escapeHTML(date)} · Fidelity: ${escapeHTML(fidelity)}</p>
                        </div>
                    </div>`;
            })
            .join("");
    }

    _renderDashboardChart(items) {
        const empty = $("dashboardChartEmpty");
        const ordered = items
            .filter((it) => it.fidelity != null)
            .slice(0, 15)
            .reverse();
        if (empty) empty.hidden = ordered.length > 0;

        if (!ordered.length) {
            destroyChart("dashboardChart");
            return;
        }
        const colors = getThemeColors();
        renderChart("dashboardChart", {
            type: "line",
            data: {
                labels: ordered.map((it, i) => `#${it.id ?? i + 1}`),
                datasets: [
                    {
                        label: "Fidelity (%)",
                        data: ordered.map((it) =>
                            it.fidelity != null ? Number((it.fidelity * 100).toFixed(2)) : null
                        ),
                        borderColor: colors.primary,
                        backgroundColor: "rgba(149,117,255,0.14)",
                        fill: true,
                        tension: 0.35
                    },
                    {
                        label: "Unencoded / Baseline (%)",
                        data: ordered.map((it) =>
                            it.unencoded_fidelity != null ? Number((it.unencoded_fidelity * 100).toFixed(2)) : null
                        ),
                        borderColor: colors.cyan,
                        borderDash: [4, 4],
                        fill: false,
                        tension: 0.35
                    }
                ]
            },
            options: {
                ...defaultChartOptions("%"),
                scales: {
                    ...defaultChartOptions("%").scales,
                    y: { ...defaultChartOptions("%").scales.y, max: 100 }
                }
            }
        });
    }

    /* ================= FEATURE 5: RELIABILITY ANALYZER ================= */

    async loadReliability() {
        try {
            const res = await apiRequest("/reliability");
            this.lastReliability = res;
            this._renderReliability(res);
        } catch (err) {
            console.warn("Reliability load failed:", err.message);
        }
    }

    _renderReliability(res) {
        const s = res.summary || {};
        const total = Number(s.total_experiments || 0);

        if ($("relTotalExperiments")) $("relTotalExperiments").textContent = total;
        if ($("relAvgFidelity")) $("relAvgFidelity").textContent = s.average_fidelity != null ? formatPercentage(s.average_fidelity) : "N/A";
        if ($("relIdealFidelity")) {
            $("relIdealFidelity").textContent =
                s.ideal_average_fidelity != null
                    ? formatPercentage(s.ideal_average_fidelity)
                    : s.ideal_reference_fidelity != null
                        ? `${formatPercentage(s.ideal_reference_fidelity)} (ref)`
                        : "N/A";
        }
        if ($("relNoisyFidelity")) $("relNoisyFidelity").textContent = s.noisy_average_fidelity != null ? formatPercentage(s.noisy_average_fidelity) : "N/A";
        if ($("relNoiseImpact")) $("relNoiseImpact").textContent = s.noise_impact != null ? formatPercentage(s.noise_impact) : "N/A";
        if ($("relAvgErrorProb")) $("relAvgErrorProb").textContent = s.average_error_probability != null ? formatPercentage(s.average_error_probability) : "N/A";
        if ($("relSuccessRate")) $("relSuccessRate").textContent = s.successful_experiment_rate != null ? formatPercentage(s.successful_experiment_rate) : "N/A";
        if ($("relQecRecovery")) $("relQecRecovery").textContent = s.average_recovery_success_rate != null ? formatPercentage(s.average_recovery_success_rate) : "N/A";
        if ($("relFailureRate")) $("relFailureRate").textContent = s.simulation_failure_rate != null ? formatPercentage(s.simulation_failure_rate) : "N/A";
        if ($("relGateStats")) {
            $("relGateStats").textContent = total
                ? `${s.total_gates_executed || 0} (${s.total_1q_gates || 0} 1Q / ${s.total_2q_gates || 0} 2Q)`
                : "N/A";
        }

        const trend = (res.trend || []).filter((t) => t.fidelity != null);
        if ($("relTrendEmpty")) $("relTrendEmpty").hidden = trend.length > 0;
        const colors = getThemeColors();
        if (trend.length) {
            renderChart("relFidelityTrendChart", {
                type: "line",
                data: {
                    labels: trend.map((t) => `#${t.id}`),
                    datasets: [{
                        label: "Experiment Fidelity (%)",
                        data: trend.map((t) => Number((t.fidelity * 100).toFixed(2))),
                        borderColor: colors.primary,
                        backgroundColor: "rgba(149,117,255,0.12)",
                        fill: true,
                        tension: 0.3
                    }]
                },
                options: {
                    ...defaultChartOptions("%"),
                    scales: { ...defaultChartOptions("%").scales, y: { ...defaultChartOptions("%").scales.y, max: 100 } }
                }
            });
        } else {
            destroyChart("relFidelityTrendChart");
        }

        const byNoise = (res.byNoise || []).filter((n) => n.average_fidelity != null);
        if ($("relNoiseEmpty")) $("relNoiseEmpty").hidden = byNoise.length > 0;
        if (byNoise.length) {
            renderChart("relNoiseBarChart", {
                type: "bar",
                data: {
                    labels: byNoise.map((n) => (n.noise_model || "none").replaceAll("_", " ")),
                    datasets: [{
                        label: "Average Fidelity (%)",
                        data: byNoise.map((n) => Number((n.average_fidelity * 100).toFixed(2))),
                        backgroundColor: colors.blue,
                        borderRadius: 6
                    }]
                },
                options: {
                    ...defaultChartOptions("%"),
                    scales: { ...defaultChartOptions("%").scales, y: { ...defaultChartOptions("%").scales.y, max: 100 } }
                }
            });
        } else {
            destroyChart("relNoiseBarChart");
        }

        const tbody = $("relCodeStatsBody");
        if (tbody) {
            const byCode = res.byCode || [];
            tbody.innerHTML = byCode.length
                ? byCode
                    .map(
                        (row) => `
                        <tr>
                            <td>${escapeHTML((row.code_type || row.experiment_type).replaceAll("_", " "))}</td>
                            <td>${escapeHTML(row.experiment_type)}</td>
                            <td>${row.count}</td>
                            <td>${row.average_fidelity != null ? formatPercentage(row.average_fidelity) : "N/A"}</td>
                            <td>${row.average_unencoded_fidelity != null ? formatPercentage(row.average_unencoded_fidelity) : "N/A"}</td>
                            <td>${row.average_recovery_rate != null ? formatPercentage(row.average_recovery_rate) : "N/A"}</td>
                        </tr>`
                    )
                    .join("")
                : `<tr><td colspan="6" class="empty-row">Run simulations to populate reliability metrics.</td></tr>`;
        }
    }

    /* ================= FEATURE 6: EXPERIMENT HISTORY ================= */

    _bindHistoryEvents() {
        $("historySearch")?.addEventListener("input", () => this.loadHistory());
        $("historyFilterType")?.addEventListener("change", () => this.loadHistory());
        $("historyFilterNoise")?.addEventListener("change", () => this.loadHistory());
        $("historySort")?.addEventListener("change", () => this.loadHistory());
        $("refreshHistory")?.addEventListener("click", () => {
            this.loadHistory();
            showNotification("Experiment history refreshed");
        });
        $("exportHistory")?.addEventListener("click", () => this.exportHistoryCSV());
        $("exportHistoryJson")?.addEventListener("click", () => this.exportHistoryJSON());
        $("clearHistory")?.addEventListener("click", () => this.clearAllHistory());
        $("historyCompareSelectedBtn")?.addEventListener("click", () => {
            if (this.selectedForCompare.size < 2) {
                showNotification("Select at least 2 experiments to compare.", "warning");
                return;
            }
            this.app.navigateTo("comparison");
            this.renderComparisonView();
        });

        $("historyBody")?.addEventListener("click", (e) => {
            const viewBtn = e.target.closest("[data-view-exp]");
            if (viewBtn) return this.openExperimentDetail(Number(viewBtn.dataset.viewExp));

            const renameBtn = e.target.closest("[data-rename-exp]");
            if (renameBtn) return this.renameExperiment(Number(renameBtn.dataset.renameExp));

            const delBtn = e.target.closest("[data-delete-exp]");
            if (delBtn) return this.deleteExperiment(Number(delBtn.dataset.deleteExp));

            const cmpBox = e.target.closest("[data-compare-exp]");
            if (cmpBox) {
                const id = Number(cmpBox.dataset.compareExp);
                if (cmpBox.checked) this.selectedForCompare.add(id);
                else this.selectedForCompare.delete(id);
            }
        });

        $("closeExpModal")?.addEventListener("click", () => {
            if ($("experimentDetailModal")) $("experimentDetailModal").hidden = true;
        });
        $("closeQasmModal")?.addEventListener("click", () => {
            if ($("qasmImportModal")) $("qasmImportModal").hidden = true;
        });
    }

    async loadHistory() {
        const params = new URLSearchParams();
        const q = $("historySearch")?.value?.trim();
        const type = $("historyFilterType")?.value;
        const noiseModel = $("historyFilterNoise")?.value;
        const sort = $("historySort")?.value;

        if (q) params.set("q", q);
        if (type) params.set("type", type);
        if (noiseModel) params.set("noiseModel", noiseModel);
        if (sort) params.set("sort", sort);

        try {
            const res = await apiRequest(`/experiments?${params.toString()}`);
            this.experiments = res.experiments || [];
            this._renderHistoryTable(this.experiments);
            this._populateCompareSelectors();
        } catch (err) {
            console.warn("History load failed:", err.message);
        }
    }

    _renderHistoryTable(items) {
        const body = $("historyBody");
        if (!body) return;
        if (!items.length) {
            body.innerHTML = `<tr><td colspan="9" class="empty-row">No experiments found.</td></tr>`;
            return;
        }

        body.innerHTML = items
            .map((item) => {
                const checked = this.selectedForCompare.has(item.id) ? "checked" : "";
                return `
                    <tr>
                        <td><input type="checkbox" data-compare-exp="${item.id}" ${checked} aria-label="Select experiment ${item.id} for comparison"></td>
                        <td>#${item.id}</td>
                        <td><strong>${escapeHTML(item.name)}</strong><br><small class="muted-note">${escapeHTML(item.experiment_type)}</small></td>
                        <td>${item.qubit_count}Q / ${item.gate_count}G (D:${item.circuit_depth})</td>
                        <td>${escapeHTML((item.noise_model || "none").replaceAll("_", " "))} (${formatPercentage(item.noise_probability, 0)})</td>
                        <td>${item.shots}</td>
                        <td>${item.fidelity != null ? formatPercentage(item.fidelity) : (item.noise_model === "none" ? "Ideal" : "N/A")}</td>
                        <td>${escapeHTML(formatDate(item.created_at))}</td>
                        <td class="action-cell">
                            <button type="button" class="mini-btn" data-view-exp="${item.id}">View</button>
                            <button type="button" class="mini-btn" data-rename-exp="${item.id}">Rename</button>
                            <button type="button" class="mini-btn danger" data-delete-exp="${item.id}">Delete</button>
                        </td>
                    </tr>`;
            })
            .join("");
    }

    async openExperimentDetail(id) {
        try {
            const res = await apiRequest(`/experiments/${id}`);
            const exp = res.experiment;
            if (!exp || !$("experimentDetailModal")) return;

            const r = exp.results || {};
            const diagram = r.circuit_diagram || r.circuit_info?.circuit_diagram || "";
            const dist = exp.measurement_distribution && Object.keys(exp.measurement_distribution).length
                ? exp.measurement_distribution
                : r.measurement_probabilities || r.measurement_counts || {};
            const syn = r.syndrome_summary?.syndrome_counts || r.stages?.["5_syndrome_extraction"]?.syndrome_counts || null;

            $("expModalTitle").textContent = `#${exp.id} — ${exp.name}`;
            $("expModalBody").innerHTML = `
                <div class="detail-grid">
                    <div><span>Type</span><strong>${escapeHTML(exp.experiment_type)}</strong></div>
                    <div><span>Code / Preset</span><strong>${escapeHTML(exp.code_type || "--")}</strong></div>
                    <div><span>Initial State</span><strong>|${escapeHTML(exp.initial_state || r.initial_state || "0")}⟩</strong></div>
                    <div><span>Qubits / Gates / Depth</span><strong>${exp.qubit_count}Q / ${exp.gate_count}G / ${exp.circuit_depth}</strong></div>
                    <div><span>Noise &amp; Scope</span><strong>${escapeHTML(exp.noise_model)} (${formatPercentage(exp.noise_probability)}, ${escapeHTML(exp.noise_scope || "none")})</strong></div>
                    <div><span>Shots</span><strong>${exp.shots}</strong></div>
                    <div><span>Fidelity</span><strong>${exp.fidelity != null ? formatPercentage(exp.fidelity) : "--"}</strong></div>
                    <div><span>Unencoded Baseline</span><strong>${exp.unencoded_fidelity != null ? formatPercentage(exp.unencoded_fidelity) : "--"}</strong></div>
                    <div><span>QEC Recovery Rate</span><strong>${exp.recovery_success_rate != null ? formatPercentage(exp.recovery_success_rate) : "--"}</strong></div>
                    <div><span>Execution Time</span><strong>${formatMs(exp.execution_time_ms)}</strong></div>
                    <div><span>Method</span><strong>${escapeHTML(exp.simulation_method || "--")}</strong></div>
                    <div><span>Recorded</span><strong>${escapeHTML(formatDate(exp.created_at))}</strong></div>
                </div>
                ${exp.notes ? `<p class="edu-callout" style="margin:12px 0;">${escapeHTML(exp.notes)}</p>` : ""}
                ${Object.keys(dist).length ? `<h4>Measurement Distribution</h4><pre class="code-block">${escapeHTML(JSON.stringify(dist, null, 2))}</pre>` : ""}
                ${syn ? `<h4>Syndrome Counts</h4><pre class="code-block">${escapeHTML(JSON.stringify(syn, null, 2))}</pre>` : ""}
                ${diagram ? `<h4>Circuit Diagram</h4><pre class="code-block">${escapeHTML(diagram)}</pre>` : ""}
                <details style="margin-top:12px;">
                    <summary>Raw JSON Payload</summary>
                    <pre class="code-block">${escapeHTML(JSON.stringify(r, null, 2))}</pre>
                </details>
            `;
            $("experimentDetailModal").hidden = false;
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    async renameExperiment(id) {
        const exp = this.experiments.find((e) => e.id === id);
        const nextName = window.prompt("Enter a new experiment name:", exp?.name || `Experiment #${id}`);
        if (!nextName || !nextName.trim()) return;
        try {
            await apiRequest(`/experiments/${id}`, {
                method: "PATCH",
                body: JSON.stringify({ name: nextName.trim() })
            });
            showNotification("Experiment renamed");
            await this.app.refreshAllData();
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    async deleteExperiment(id) {
        if (!window.confirm(`Delete experiment #${id}? This cannot be undone.`)) return;
        try {
            await apiRequest(`/experiments/${id}`, { method: "DELETE" });
            this.selectedForCompare.delete(id);
            showNotification(`Experiment #${id} deleted`);
            await this.app.refreshAllData();
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    async clearAllHistory() {
        if (!window.confirm("Delete ALL saved experiments and simulations from SQLite? This cannot be undone.")) return;
        try {
            const res = await apiRequest("/experiments", { method: "DELETE" });
            this.selectedForCompare.clear();
            showNotification(`Cleared history (${res.deletedCount ?? 0} records)`);
            await this.app.refreshAllData();
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    exportHistoryCSV() {
        if (!this.experiments.length) {
            showNotification("No experiment history to export.", "warning");
            return;
        }
        const cols = ["ID", "Name", "Type", "Code", "InitialState", "Qubits", "Gates", "Depth", "Noise", "Probability", "Shots", "Fidelity", "UnencodedFidelity", "ExecTimeMs", "Date"];
        const rows = this.experiments.map((e) => [
            e.id, e.name, e.experiment_type, e.code_type, e.initial_state || "0", e.qubit_count, e.gate_count,
            e.circuit_depth, e.noise_model, e.noise_probability, e.shots, e.fidelity,
            e.unencoded_fidelity ?? "", e.execution_time_ms, e.created_at
        ]);
        const csv = [cols, ...rows]
            .map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
            .join("\n");
        downloadFile("Q-Guard-Experiments.csv", "\uFEFF" + csv, "text/csv;charset=utf-8;");
        showNotification("CSV exported");
    }

    exportHistoryJSON() {
        if (!this.experiments.length) {
            showNotification("No experiment history to export.", "warning");
            return;
        }
        downloadFile("Q-Guard-Experiments.json", JSON.stringify(this.experiments, null, 2));
        showNotification("JSON exported");
    }

    /* ================= FEATURE 7: RESOURCE ANALYZER ================= */

    async loadResources() {
        try {
            const res = await apiRequest("/resources");
            this.lastResources = res;
            this._renderResources(res);
        } catch (err) {
            console.warn("Resources load failed:", err.message);
        }
    }

    _renderResources(res) {
        const agg = res.aggregates || {};
        const total = Number(agg.total_runs || 0);

        if ($("resAvgQubits")) $("resAvgQubits").textContent = total ? Number(agg.avg_qubits).toFixed(1) : "--";
        if ($("resMaxQubits")) $("resMaxQubits").textContent = total ? `${agg.max_qubits} Q` : "--";
        if ($("resAvgDepth")) $("resAvgDepth").textContent = total ? Number(agg.avg_depth).toFixed(1) : "--";
        if ($("resAvgExec")) $("resAvgExec").textContent = total ? formatMs(agg.avg_execution_ms) : "--";
        if ($("resIdealVsNoisyTime")) {
            $("resIdealVsNoisyTime").textContent =
                agg.avg_ideal_ms != null && agg.avg_noisy_ms != null
                    ? `${Number(agg.avg_ideal_ms).toFixed(1)} / ${Number(agg.avg_noisy_ms).toFixed(1)} ms`
                    : "--";
        }
        if ($("resPeakMem")) $("resPeakMem").textContent = agg.peak_memory_mb ? `${Number(agg.peak_memory_mb).toFixed(1)} MB` : "--";
        if ($("resDisclaimer")) $("resDisclaimer").textContent = res.disclaimer || "";

        const gateTotals = res.gateTypeTotals || {};
        const gateContainer = $("resourceGateTypes");
        if (gateContainer) {
            const entries = Object.entries(gateTotals).sort((a, b) => b[1] - a[1]);
            gateContainer.innerHTML = entries.length
                ? entries.map(([g, c]) => `<span class="badge-muted">${escapeHTML(g)}: <strong>${c}</strong></span>`).join("")
                : `<span class="muted-note">No gate counts recorded yet.</span>`;
        }

        const benchmarks = res.benchmarks || [];
        if ($("resourceChartEmpty")) $("resourceChartEmpty").hidden = benchmarks.length > 0;

        const tbody = $("resourcesBody");
        if (tbody) {
            tbody.innerHTML = benchmarks.length
                ? benchmarks
                    .map((b) => {
                        const gateTypesStr = Object.entries(b.gate_types || {})
                            .map(([g, c]) => `${g}:${c}`)
                            .join(", ") || "--";
                        const estSpace = `SV ${formatBytes(b.estimated_statevector_bytes)} / DM ${formatBytes(b.estimated_density_matrix_bytes)}`;
                        return `
                            <tr>
                                <td>#${b.id} ${escapeHTML(b.name)}</td>
                                <td>${b.qubit_count}</td>
                                <td>${b.gate_count} (${b.single_qubit_gates}/${b.two_qubit_gates})</td>
                                <td><small>${escapeHTML(gateTypesStr)}</small></td>
                                <td>${b.circuit_depth}</td>
                                <td><small>${escapeHTML(estSpace)}</small></td>
                                <td>${b.shots}</td>
                                <td>${escapeHTML(b.simulation_method || "--")}</td>
                                <td>${formatMs(b.execution_time_ms)}</td>
                                <td>${b.memory_mb ? `${Number(b.memory_mb).toFixed(1)} MB` : "--"}</td>
                            </tr>`;
                    })
                    .join("")
                : `<tr><td colspan="10" class="empty-row">Run simulations to measure resource benchmarks.</td></tr>`;
        }

        if (benchmarks.length) {
            const ordered = benchmarks.slice(0, 15).reverse();
            const colors = getThemeColors();
            renderChart("resourceTimeChart", {
                type: "bar",
                data: {
                    labels: ordered.map((b) => `#${b.id}`),
                    datasets: [
                        {
                            label: "Measured Execution Time (ms)",
                            data: ordered.map((b) => Number(b.execution_time_ms || 0)),
                            backgroundColor: colors.cyan,
                            borderRadius: 6
                        }
                    ]
                },
                options: defaultChartOptions("ms")
            });
        } else {
            destroyChart("resourceTimeChart");
        }
    }

    /* ================= FEATURE 9: EXPERIMENT PLAYGROUND ================= */

    _bindPlayground() {
        const grid = $("playgroundGrid");
        if (!grid) return;

        grid.innerHTML = PLAYGROUND_EXPERIMENTS.map((exp) => {
            let extraControls = "";
            if (exp.paramType === "init_gate") {
                extraControls = `
                    <label>Prep Gate:
                        <select id="pg-init-${exp.id}">
                            <option value="i">I (|0⟩)</option>
                            <option value="x" selected>X (|1⟩)</option>
                        </select>
                    </label>`;
            } else if (exp.paramType === "pauli_middle") {
                extraControls = `
                    <label>Middle Pauli:
                        <select id="pg-pauli-${exp.id}">
                            <option value="z" selected>Z (Phase Flip)</option>
                            <option value="x">X (Bit Flip)</option>
                            <option value="y">Y (Bit+Phase)</option>
                        </select>
                    </label>`;
            } else if (exp.paramType === "teleport_theta") {
                extraControls = `
                    <label>Payload θ (rad):
                        <input type="number" id="pg-theta-${exp.id}" min="0" max="3.14" step="0.1" value="1.1">
                    </label>`;
            }

            return `
            <article class="panel playground-card" id="card-${exp.id}">
                <div class="pg-top">
                    <span class="badge-muted">${escapeHTML(exp.badge)}</span>
                    <h3>${escapeHTML(exp.title)}</h3>
                </div>
                <p class="pg-objective"><strong>Objective:</strong> ${escapeHTML(exp.objective)}</p>
                <p class="pg-config"><strong>Config:</strong> ${escapeHTML(exp.configDesc)}</p>
                <ol class="pg-steps">
                    ${exp.steps.map((s) => `<li>${escapeHTML(s)}</li>`).join("")}
                </ol>
                <p class="pg-expected"><strong>Expected:</strong> ${escapeHTML(exp.expected)}</p>
                <p class="pg-outcome"><strong>Outcome:</strong> ${escapeHTML(exp.outcome)}</p>
                <div class="pg-controls">
                    ${extraControls}
                    ${exp.mode === "circuit" ? `
                        <label>Shots:
                            <select id="pg-shots-${exp.id}">
                                <option value="256">256</option>
                                <option value="1024" selected>1024</option>
                                <option value="4096">4096</option>
                            </select>
                        </label>` : ""}
                    ${exp.mode === "noise" ? `
                        <label>Channel:
                            <select id="pg-noise-${exp.id}">
                                <option value="phase_damping" selected>Phase Damping</option>
                                <option value="amplitude_damping">Amplitude Damping</option>
                                <option value="depolarizing">Depolarizing</option>
                                <option value="phase_flip">Phase Flip</option>
                                <option value="bit_flip">Bit Flip</option>
                            </select>
                        </label>
                        <label>Noise p:
                            <input type="number" id="pg-prob-${exp.id}" min="0" max="1" step="0.05" value="${exp.errorProbability}">
                        </label>` : ""}
                    ${exp.mode === "qec_lab" ? `
                        <label>Target Qubit:
                            <select id="pg-qubit-${exp.id}">
                                <option value="0" ${exp.targetQubit === 0 ? "selected" : ""}>q0</option>
                                <option value="1" ${exp.targetQubit === 1 ? "selected" : ""}>q1</option>
                                <option value="2" ${exp.targetQubit === 2 ? "selected" : ""}>q2</option>
                            </select>
                        </label>` : ""}
                </div>
                <div class="pg-actions">
                    <button type="button" class="primary-button" data-pg-run="${exp.id}">▶ Run Experiment</button>
                    ${exp.mode === "circuit" ? `<button type="button" class="secondary-button" data-pg-studio="${exp.id}">Open in Studio</button>` : ""}
                    <button type="button" class="mini-btn" data-pg-reset="${exp.id}">Reset</button>
                </div>
                <div class="pg-output" id="pg-out-${exp.id}" hidden></div>
            </article>`;
        }).join("");

        grid.addEventListener("click", (e) => {
            const runBtn = e.target.closest("[data-pg-run]");
            if (runBtn) this._runPlaygroundExperiment(runBtn.dataset.pgRun, runBtn);
            const studioBtn = e.target.closest("[data-pg-studio]");
            if (studioBtn) {
                const exp = PLAYGROUND_EXPERIMENTS.find((p) => p.id === studioBtn.dataset.pgStudio);
                if (exp) {
                    this.app.studio.loadPreset({
                        name: exp.title,
                        numQubits: exp.numQubits,
                        gates: this._resolvePlaygroundGates(exp)
                    });
                    this.app.navigateTo("circuit-studio");
                }
            }
            const resetBtn = e.target.closest("[data-pg-reset]");
            if (resetBtn) {
                this._resetPlaygroundExperiment(resetBtn.dataset.pgReset);
            }
        });
    }

    _resetPlaygroundExperiment(id) {
        const exp = PLAYGROUND_EXPERIMENTS.find((p) => p.id === id);
        if (!exp) return;
        if ($(`pg-init-${id}`)) $(`pg-init-${id}`).value = "x";
        if ($(`pg-pauli-${id}`)) $(`pg-pauli-${id}`).value = "z";
        if ($(`pg-theta-${id}`)) $(`pg-theta-${id}`).value = "1.1";
        if ($(`pg-shots-${id}`)) $(`pg-shots-${id}`).value = String(exp.shots || 1024);
        if ($(`pg-noise-${id}`)) $(`pg-noise-${id}`).value = exp.noiseType || "phase_damping";
        if ($(`pg-prob-${id}`)) $(`pg-prob-${id}`).value = String(exp.errorProbability ?? 0.4);
        if ($(`pg-qubit-${id}`)) $(`pg-qubit-${id}`).value = String(exp.targetQubit ?? 0);
        const outEl = $(`pg-out-${id}`);
        if (outEl) {
            outEl.hidden = true;
            outEl.innerHTML = "";
        }
        showNotification(`Reset "${exp.title}"`);
    }

    _resolvePlaygroundGates(exp) {
        const gates = exp.gates.map((g) => ({ ...g }));
        if (exp.paramType === "init_gate") {
            const gVal = $(`pg-init-${exp.id}`)?.value || "x";
            gates[0].gate = gVal;
        } else if (exp.paramType === "pauli_middle") {
            const pVal = $(`pg-pauli-${exp.id}`)?.value || "z";
            gates[1].gate = pVal;
        } else if (exp.paramType === "teleport_theta") {
            const theta = Number($(`pg-theta-${exp.id}`)?.value ?? 1.1);
            if (Number.isFinite(theta)) gates[0].angle = theta;
        }
        return gates;
    }

    async _runPlaygroundExperiment(id, btn) {
        const exp = PLAYGROUND_EXPERIMENTS.find((p) => p.id === id);
        const outEl = $(`pg-out-${id}`);
        if (!exp || !outEl) return;

        btn.disabled = true;
        btn.textContent = "Running...";

        try {
            let summaryHtml = "";
            if (exp.mode === "circuit") {
                const shots = Number($(`pg-shots-${id}`)?.value || exp.shots || 1024);
                const gates = this._resolvePlaygroundGates(exp);
                const res = await apiRequest("/circuits/simulate", {
                    method: "POST",
                    body: JSON.stringify({
                        name: `Playground: ${exp.title}`,
                        experimentType: "playground",
                        preset: exp.id,
                        numQubits: exp.numQubits,
                        gates,
                        shots
                    })
                });
                const r = res.result;
                this.app.bloch.loadSimulationResult(r, exp.title);
                const topProbs = Object.entries(r.probabilities || {})
                    .filter(([, p]) => p > 0.001)
                    .map(([k, p]) => `|${k}⟩: ${(p * 100).toFixed(1)}%`)
                    .join(", ");
                const q2Note = exp.paramType === "teleport_theta" && r.bloch_vectors?.[2]
                    ? ` · q[2] Bloch: (${r.bloch_vectors[2].x}, ${r.bloch_vectors[2].y}, ${r.bloch_vectors[2].z})`
                    : "";
                summaryHtml = `<strong>Actual Output:</strong> ${escapeHTML(topProbs)}${escapeHTML(q2Note)} · Entangled: ${r.is_entangled ? "Yes" : "No"} · Time: ${formatMs(r.execution_time_ms)}`;
            } else if (exp.mode === "noise") {
                const p = Number($(`pg-prob-${id}`)?.value ?? exp.errorProbability);
                const noiseType = $(`pg-noise-${id}`)?.value || exp.noiseType;
                const res = await apiRequest("/noise/analyze", {
                    method: "POST",
                    body: JSON.stringify({
                        name: `Playground: ${exp.title}`,
                        numQubits: exp.numQubits,
                        gates: exp.gates,
                        noiseType,
                        errorProbability: p,
                        shots: exp.shots
                    })
                });
                const r = res.result;
                summaryHtml = `<strong>Actual Output:</strong> State Fidelity = ${formatPercentage(r.state_fidelity)}, Purity = ${Number(r.noisy_purity).toFixed(3)}, TVD = ${formatPercentage(r.measurement_error_impact)}`;
            } else if (exp.mode === "qec_lab") {
                const targetQubit = Number($(`pg-qubit-${id}`)?.value ?? exp.targetQubit);
                const res = await apiRequest("/qec/step-lab", {
                    method: "POST",
                    body: JSON.stringify({
                        codeType: exp.codeType,
                        initialState: exp.initialState,
                        errorType: exp.errorType,
                        targetQubit,
                        applyRecovery: true,
                        saveExperiment: true
                    })
                });
                const ev = res.result.stages?.["9_evaluation"] || {};
                const det = res.result.stages?.["6_error_detection"] || {};
                summaryHtml = `<strong>Actual Output:</strong> Syndrome=${escapeHTML(det.syndrome)}, Fidelity=${formatPercentage(ev.fidelity)} (${ev.recovery_success ? "Recovered ✓" : "Failed"})`;
            }

            outEl.hidden = false;
            outEl.innerHTML = summaryHtml;
            showNotification(`Completed "${exp.title}"`);
            this.app.refreshAllData();
        } catch (err) {
            outEl.hidden = false;
            outEl.innerHTML = `<span class="text-error">${escapeHTML(err.message)}</span>`;
            showNotification(err.message, "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "▶ Run Experiment";
        }
    }

    /* ================= FEATURE 10: SMART COMPARISON ================= */

    _bindComparisonEvents() {
        $("compareRunBtn")?.addEventListener("click", () => this.renderComparisonView());
        $("compareSelectA")?.addEventListener("change", () => this.renderComparisonView());
        $("compareSelectB")?.addEventListener("change", () => this.renderComparisonView());
    }

    _populateCompareSelectors() {
        const selA = $("compareSelectA");
        const selB = $("compareSelectB");
        if (!selA || !selB) return;

        const opts = this.experiments
            .map((e) => `<option value="${e.id}">#${e.id} ${escapeHTML(e.name)} (${e.experiment_type})</option>`)
            .join("");
        const prevA = selA.value;
        const prevB = selB.value;

        selA.innerHTML = `<option value="">Select Experiment A...</option>${opts}`;
        selB.innerHTML = `<option value="">Select Experiment B...</option>${opts}`;

        const selectedIds = Array.from(this.selectedForCompare);
        if (selectedIds.length >= 2) {
            selA.value = String(selectedIds[0]);
            selB.value = String(selectedIds[1]);
        } else {
            if (prevA && this.experiments.some((e) => String(e.id) === prevA)) selA.value = prevA;
            else if (this.experiments[0]) selA.value = String(this.experiments[0].id);
            if (prevB && this.experiments.some((e) => String(e.id) === prevB)) selB.value = prevB;
            else if (this.experiments[1]) selB.value = String(this.experiments[1].id);
        }
    }

    _summarizeCircuit(exp) {
        if (Array.isArray(exp.gate_sequence) && exp.gate_sequence.length > 0) {
            return exp.gate_sequence
                .slice(0, 8)
                .map((g) => `${String(g.gate).toUpperCase()}(${[...(g.controls || []), ...(g.targets || [])].join(",")})`)
                .join(" → ") + (exp.gate_sequence.length > 8 ? " …" : "");
        }
        return exp.code_type ? `${exp.code_type} (${exp.qubit_count}Q)` : `${exp.qubit_count}Q circuit`;
    }

    _summarizeDist(exp) {
        const d = exp.measurement_distribution && Object.keys(exp.measurement_distribution).length
            ? exp.measurement_distribution
            : exp.results?.probabilities || {};
        const entries = Object.entries(d).filter(([, v]) => Number(v) > 0.001).slice(0, 6);
        if (!entries.length) return "--";
        return entries.map(([k, v]) => `|${k}⟩:${Number(v) <= 1 ? (Number(v) * 100).toFixed(1) + "%" : v}`).join("  ");
    }

    renderComparisonView() {
        const idA = Number($("compareSelectA")?.value);
        const idB = Number($("compareSelectB")?.value);
        const container = $("comparisonTableWrap");
        const warning = $("comparisonWarning");
        if (!container) return;

        const expA = this.experiments.find((e) => e.id === idA);
        const expB = this.experiments.find((e) => e.id === idB);

        if (!expA || !expB) {
            container.innerHTML = `<div class="empty-state">Select two saved experiments above (or check boxes in Experiment History) to compare them side by side.</div>`;
            if (warning) warning.hidden = true;
            destroyChart("comparisonChart");
            return;
        }

        const warnings = [];
        if (expA.simulation_method !== expB.simulation_method) {
            warnings.push(`Simulation methods differ (${expA.simulation_method || "unknown"} vs ${expB.simulation_method || "unknown"}): fidelity definitions may not be directly equivalent.`);
        }
        if (expA.shots !== expB.shots) {
            warnings.push(`Shot counts differ (${expA.shots} vs ${expB.shots}), affecting statistical variance.`);
        }
        if (expA.qubit_count !== expB.qubit_count) {
            warnings.push(`Circuit qubit counts differ (${expA.qubit_count}Q vs ${expB.qubit_count}Q).`);
        }

        if (warning) {
            if (warnings.length) {
                warning.hidden = false;
                warning.innerHTML = `<strong>Comparability Notice:</strong> ${escapeHTML(warnings.join(" "))}`;
            } else {
                warning.hidden = true;
            }
        }

        const gainA = expA.unencoded_fidelity != null && expA.fidelity != null ? `${((expA.fidelity - expA.unencoded_fidelity) * 100).toFixed(2)}%` : "--";
        const gainB = expB.unencoded_fidelity != null && expB.fidelity != null ? `${((expB.fidelity - expB.unencoded_fidelity) * 100).toFixed(2)}%` : "--";

        const rows = [
            ["Name", expA.name, expB.name],
            ["Type", expA.experiment_type, expB.experiment_type],
            ["Code / Preset", expA.code_type || "--", expB.code_type || "--"],
            ["Circuit / Gate Sequence", this._summarizeCircuit(expA), this._summarizeCircuit(expB)],
            ["Initial State", `|${expA.initial_state || "0"}⟩`, `|${expB.initial_state || "0"}⟩`],
            ["Qubits", expA.qubit_count, expB.qubit_count],
            ["Total Gates", expA.gate_count, expB.gate_count],
            ["Circuit Depth", expA.circuit_depth, expB.circuit_depth],
            ["Noise Model & Scope", `${expA.noise_model} (${expA.noise_scope || "none"})`, `${expB.noise_model} (${expB.noise_scope || "none"})`],
            ["Noise Strength", formatPercentage(expA.noise_probability), formatPercentage(expB.noise_probability)],
            ["Shots", expA.shots, expB.shots],
            ["Fidelity", expA.fidelity != null ? formatPercentage(expA.fidelity) : "--", expB.fidelity != null ? formatPercentage(expB.fidelity) : "--"],
            ["Unencoded Baseline", expA.unencoded_fidelity != null ? formatPercentage(expA.unencoded_fidelity) : "--", expB.unencoded_fidelity != null ? formatPercentage(expB.unencoded_fidelity) : "--"],
            ["QEC Recovery Rate", expA.recovery_success_rate != null ? formatPercentage(expA.recovery_success_rate) : "--", expB.recovery_success_rate != null ? formatPercentage(expB.recovery_success_rate) : "--"],
            ["QEC Fidelity Gain", gainA, gainB],
            ["Probability Distribution", this._summarizeDist(expA), this._summarizeDist(expB)],
            ["Execution Time", formatMs(expA.execution_time_ms), formatMs(expB.execution_time_ms)],
            ["Simulation Method", expA.simulation_method || "--", expB.simulation_method || "--"]
        ];

        container.innerHTML = `
            <table>
                <thead>
                    <tr>
                        <th>Metric</th>
                        <th>#${expA.id} ${escapeHTML(expA.name)}</th>
                        <th>#${expB.id} ${escapeHTML(expB.name)}</th>
                        <th>Difference</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows
                        .map(([label, a, b]) => {
                            const diff = String(a) !== String(b);
                            return `<tr class="${diff ? "diff-row" : ""}">
                                <td><strong>${escapeHTML(label)}</strong></td>
                                <td>${escapeHTML(a)}</td>
                                <td>${escapeHTML(b)}</td>
                                <td>${diff ? '<span class="badge-diff">Differs</span>' : '<span class="badge-same">Same</span>'}</td>
                            </tr>`;
                        })
                        .join("")}
                </tbody>
            </table>`;

        const colors = getThemeColors();
        renderChart("comparisonChart", {
            type: "bar",
            data: {
                labels: ["Fidelity (%)", "Noise Prob (%)", "Depth", "Gates"],
                datasets: [
                    {
                        label: `#${expA.id} ${expA.name}`,
                        data: [
                            Number(((expA.fidelity ?? 0) * 100).toFixed(2)),
                            Number(((expA.noise_probability ?? 0) * 100).toFixed(2)),
                            Number(expA.circuit_depth || 0),
                            Number(expA.gate_count || 0)
                        ],
                        backgroundColor: colors.primary,
                        borderRadius: 6
                    },
                    {
                        label: `#${expB.id} ${expB.name}`,
                        data: [
                            Number(((expB.fidelity ?? 0) * 100).toFixed(2)),
                            Number(((expB.noise_probability ?? 0) * 100).toFixed(2)),
                            Number(expB.circuit_depth || 0),
                            Number(expB.gate_count || 0)
                        ],
                        backgroundColor: colors.cyan,
                        borderRadius: 6
                    }
                ]
            },
            options: defaultChartOptions("")
        });
    }

    /* ================= FEATURE 8: LEARNING HUB ================= */

    _bindLearningHub() {
        this._renderTopicList();
        this._renderActiveTopic(this.activeTopicId);
        this._renderFeatureDocs();
        this._renderGlossary();

        $("learningSearch")?.addEventListener("input", (e) => {
            this._renderTopicList(e.target.value);
            this._renderGlossary(e.target.value);
        });

        document.querySelectorAll("[data-learning-tab]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const tab = btn.dataset.learningTab;
                document.querySelectorAll("[data-learning-tab]").forEach((b) => b.classList.toggle("active", b === btn));
                document.querySelectorAll("[data-learning-panel]").forEach((p) => {
                    p.hidden = p.dataset.learningPanel !== tab;
                });
            });
        });
    }

    _renderTopicList(filter = "") {
        const list = $("learningTopicList");
        if (!list) return;
        const q = filter.trim().toLowerCase();
        const filtered = LEARNING_TOPICS.filter(
            (t) => !q || t.title.toLowerCase().includes(q) || t.category.toLowerCase().includes(q)
        );
        list.innerHTML = filtered
            .map(
                (t) => `<button type="button" class="topic-nav-btn ${t.id === this.activeTopicId ? "active" : ""}" data-topic-id="${t.id}">
                    <span>${escapeHTML(t.title)}</span>
                    <small>${escapeHTML(t.category)}</small>
                </button>`
            )
            .join("");

        list.querySelectorAll("[data-topic-id]").forEach((btn) => {
            btn.addEventListener("click", () => {
                this.activeTopicId = btn.dataset.topicId;
                this._renderTopicList($("learningSearch")?.value || "");
                this._renderActiveTopic(this.activeTopicId);
            });
        });
    }

    _renderActiveTopic(topicId) {
        const t = LEARNING_TOPICS.find((x) => x.id === topicId) || LEARNING_TOPICS[0];
        const detail = $("learningTopicDetail");
        if (!detail || !t) return;

        detail.innerHTML = `
            <span class="badge-muted">${escapeHTML(t.category)}</span>
            <h2>${escapeHTML(t.title)}</h2>
            <div class="topic-block"><h4>Simple Definition</h4><p>${escapeHTML(t.definition)}</p></div>
            <div class="topic-block"><h4>Beginner Explanation</h4><p>${escapeHTML(t.explanation)}</p></div>
            <div class="topic-block"><h4>Why It Matters</h4><p>${escapeHTML(t.whyItMatters)}</p></div>
            <div class="topic-block"><h4>How It Works</h4><p>${escapeHTML(t.howItWorks)}</p></div>
            <div class="topic-block"><h4>Mathematical Representation</h4><pre class="code-block">${escapeHTML(t.math)}</pre></div>
            <div class="topic-block"><h4>Practical Example</h4><p>${escapeHTML(t.example)}</p></div>
            <div class="topic-block"><h4>Real-World Analogy</h4><p>${escapeHTML(t.analogy)}</p></div>
            <div class="topic-block warning-block"><h4>Common Misconceptions</h4><p>${escapeHTML(t.misconceptions)}</p></div>
            <div class="topic-block"><h4>Connection to Q-Guard</h4><p>${escapeHTML(t.connectionToQGuard || "")}</p></div>
            <button type="button" class="primary-button" id="topicGoFeatureBtn">${escapeHTML(t.relatedLabel)} →</button>
        `;

        $("topicGoFeatureBtn")?.addEventListener("click", () => this.app.navigateTo(t.relatedPage));
    }

    _renderFeatureDocs() {
        const container = $("featureDocsGrid");
        if (!container) return;
        container.innerHTML = FEATURE_DOCS.map(
            (doc) => `
            <article class="panel doc-card">
                <h3>${escapeHTML(doc.title)}</h3>
                <p><strong>What it does:</strong> ${escapeHTML(doc.what)}</p>
                <p><strong>How to use it:</strong> ${escapeHTML(doc.how)}</p>
                <p><strong>Why it exists:</strong> ${escapeHTML(doc.why)}</p>
                <p><strong>Internal architecture:</strong> ${escapeHTML(doc.internal)}</p>
                <p><strong>How to interpret results:</strong> ${escapeHTML(doc.interpret)}</p>
            </article>`
        ).join("");
    }

    _renderGlossary(filter = "") {
        const container = $("glossaryGrid");
        if (!container) return;
        const q = filter.trim().toLowerCase();
        const items = GLOSSARY_TERMS.filter(
            (g) => !q || g.term.toLowerCase().includes(q) || g.def.toLowerCase().includes(q)
        );
        container.innerHTML = items
            .map(
                (g) => `<div class="glossary-item"><h4>${escapeHTML(g.term)}</h4><p>${escapeHTML(g.def)}</p></div>`
            )
            .join("");
    }

    /* ================= FEATURE 11: SETTINGS & SYSTEM STATUS ================= */

    _bindSettingsEvents() {
        $("settingsRefreshStatusBtn")?.addEventListener("click", () => {
            this.app.checkHealth();
            this.loadSettings();
            showNotification("System health refreshed");
        });
        $("settingsForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            this.saveSettings();
        });
        $("settingsResetBtn")?.addEventListener("click", () => this.resetSettings());
        $("settingsClearHistoryBtn")?.addEventListener("click", () => this.clearAllHistory());
    }

    async loadSettings() {
        try {
            const res = await apiRequest("/settings");
            const s = res.settings || {};
            const sys = res.system || {};
            const info = sys.engineInfo || {};

            this.app.settings = { ...this.app.settings, ...s };

            if ($("settingTheme")) $("settingTheme").value = s.theme || "dark";
            if ($("settingDefaultShots")) $("settingDefaultShots").value = String(s.defaultShots || 1024);
            if ($("settingDefaultQubits")) $("settingDefaultQubits").value = String(s.defaultQubits || 2);
            if ($("settingAutoSave")) $("settingAutoSave").checked = s.autoSaveExperiments !== false;

            if ($("sysFrontendStatus")) {
                $("sysFrontendStatus").textContent = "Online";
                $("sysFrontendStatus").className = "status-pill ok";
            }
            if ($("sysFrontendOrigin")) {
                $("sysFrontendOrigin").textContent = `${window.location.origin} (${window.location.protocol.replace(":", "").toUpperCase()})`;
            }
            if ($("sysBackendStatus")) {
                $("sysBackendStatus").textContent = sys.backendStatus === "online" ? "Online" : "Offline";
                $("sysBackendStatus").className = sys.backendStatus === "online" ? "status-pill ok" : "status-pill err";
            }
            if ($("sysPythonStatus")) {
                const online = sys.pythonEngineStatus === "online";
                $("sysPythonStatus").textContent = online ? `Online (Qiskit ${info.qiskit_version || ""})` : "Offline";
                $("sysPythonStatus").className = online ? "status-pill ok" : "status-pill err";
            }
            if ($("sysDbStatus")) {
                const dbType = sys.databaseType === "postgres" ? "PostgreSQL" : "SQLite";
                $("sysDbStatus").textContent = sys.databaseStatus === "connected" ? `Connected (${dbType})` : "Error";
                $("sysDbStatus").className = sys.databaseStatus === "connected" ? "status-pill ok" : "status-pill err";
            }
            if ($("sysAppVersion")) $("sysAppVersion").textContent = sys.appVersion || "2.0.0";

            if ($("sysCapabilitiesList")) {
                $("sysCapabilitiesList").innerHTML = `
                    <p><strong>Supported Gates:</strong> ${escapeHTML((info.supported_gates || []).join(", ") || "Python engine offline")}</p>
                    <p><strong>Noise Models:</strong> ${escapeHTML((info.supported_noise_models || []).join(", ") || "Python engine offline")}</p>
                    <p><strong>QEC Codes:</strong> ${escapeHTML((info.supported_codes || []).join(", ") || "Python engine offline")}</p>
                    <p><strong>Simulation Methods:</strong> ${escapeHTML((info.simulation_methods || []).join(", ") || "Python engine offline")}</p>
                    <p><strong>Engine RSS Memory:</strong> ${info.memory_mb ? `${info.memory_mb} MB` : "--"}</p>
                `;
            }
        } catch (err) {
            if ($("sysBackendStatus")) {
                $("sysBackendStatus").textContent = "Offline";
                $("sysBackendStatus").className = "status-pill err";
            }
        }
    }

    async saveSettings() {
        const theme = $("settingTheme")?.value || "dark";
        const defaultShots = Number($("settingDefaultShots")?.value || 1024);
        const defaultQubits = Number($("settingDefaultQubits")?.value || 2);
        const autoSaveExperiments = $("settingAutoSave")?.checked ?? true;

        try {
            const res = await apiRequest("/settings", {
                method: "PUT",
                body: JSON.stringify({ theme, defaultShots, defaultQubits, autoSaveExperiments })
            });
            this.app.settings = res.settings || { theme, defaultShots, defaultQubits, autoSaveExperiments };
            this.app.applyTheme(theme);
            this.app.studio?.applyDefaults(this.app.settings);
            this.app.noise?.applyDefaults(this.app.settings);
            showNotification("Settings saved");
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    async resetSettings() {
        try {
            const res = await apiRequest("/settings/reset", { method: "POST" });
            const s = res.settings || {};
            this.app.settings = s;
            this.app.applyTheme(s.theme || "dark");
            this.app.studio?.applyDefaults(s);
            this.app.noise?.applyDefaults(s);
            await this.loadSettings();
            showNotification("Preferences reset to defaults");
        } catch (err) {
            showNotification(err.message, "error");
        }
    }
}
