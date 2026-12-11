/**
 * Q-Guard Features 3 & 4:
 * - Advanced Quantum Noise Analyzer
 * - Quantum Error Correction Lab (9-Stage Step Lab + Multi-Shot QEC Simulator)
 */

import { apiRequest } from "./api.js";
import {
    $,
    escapeHTML,
    formatMs,
    formatPercentage,
    getThemeColors,
    renderChart,
    defaultChartOptions,
    showNotification
} from "./utils.js";

const NOISE_PRESETS = {
    plus: { numQubits: 1, gates: [{ gate: "h", targets: [0], controls: [], column: 0 }], label: "|+⟩ Superposition (1Q)" },
    one: { numQubits: 1, gates: [{ gate: "x", targets: [0], controls: [], column: 0 }], label: "|1⟩ Excited State (1Q)" },
    zero: { numQubits: 1, gates: [], label: "|0⟩ Ground State (1Q)" },
    bell: {
        numQubits: 2,
        gates: [
            { gate: "h", targets: [0], controls: [], column: 0 },
            { gate: "cx", controls: [0], targets: [1], column: 1 }
        ],
        label: "Bell State |Φ+⟩ (2Q)"
    }
};

const ALL_NOISE_MODELS = [
    "bit_flip",
    "phase_flip",
    "bit_phase_flip",
    "depolarizing",
    "amplitude_damping",
    "phase_damping"
];

export class NoiseAndQecController {
    constructor(appContext) {
        this.app = appContext;
        this.noiseCircuit = { ...NOISE_PRESETS.plus };
        this.labResult = null;
        this.activeStageStep = 9;
        this.lastNoiseResult = null;
        this.lastNoiseCompareResults = null;
        this.lastQecSimResult = null;
    }

    init() {
        this._bindNoiseEvents();
        this._bindQecLabEvents();
        this._bindQecSimulatorEvents();
        this._renderAffectedQubitCheckboxes();
    }

    applyDefaults(settings) {
        if (!settings?.defaultShots) return;
        const shotsVal = String(settings.defaultShots);
        if ($("noiseShotsSelect")) $("noiseShotsSelect").value = shotsVal;
        if ($("shots")) $("shots").value = shotsVal;
    }

    loadFromCircuitStudio(config) {
        this.noiseCircuit = {
            numQubits: config.numQubits,
            gates: config.gates || [],
            label: `Circuit Studio (${config.numQubits}Q, ${(config.gates || []).length} gates)`
        };
        if ($("noiseSourceLabel")) $("noiseSourceLabel").textContent = this.noiseCircuit.label;
        this._renderAffectedQubitCheckboxes();
    }

    _renderAffectedQubitCheckboxes() {
        const container = $("noiseAffectedQubits");
        if (!container) return;
        let html = "";
        for (let q = 0; q < this.noiseCircuit.numQubits; q++) {
            html += `<label class="checkbox-pill"><input type="checkbox" value="${q}" checked> q[${q}]</label>`;
        }
        container.innerHTML = html;
    }

    _setAffectedScope(mode) {
        const boxes = document.querySelectorAll("#noiseAffectedQubits input[type='checkbox']");
        boxes.forEach((box, idx) => {
            box.checked = mode === "all" ? true : idx === 0;
        });
    }

    _getSelectedAffectedQubits() {
        const boxes = document.querySelectorAll("#noiseAffectedQubits input[type='checkbox']:checked");
        const selected = Array.from(boxes).map((b) => Number(b.value));
        return selected.length ? selected : [0];
    }

    _bindNoiseEvents() {
        $("noisePresetSelect")?.addEventListener("change", (e) => {
            const val = e.target.value;
            if (val === "studio") {
                this.loadFromCircuitStudio(this.app.studio.getConfig());
            } else if (NOISE_PRESETS[val]) {
                this.noiseCircuit = { ...NOISE_PRESETS[val] };
                if ($("noiseSourceLabel")) $("noiseSourceLabel").textContent = this.noiseCircuit.label;
                this._renderAffectedQubitCheckboxes();
            }
        });

        $("noiseScopeSingleBtn")?.addEventListener("click", () => this._setAffectedScope("single"));
        $("noiseScopeAllBtn")?.addEventListener("click", () => this._setAffectedScope("all"));

        $("noiseProbSlider")?.addEventListener("input", (e) => {
            if ($("noiseProbValue")) {
                $("noiseProbValue").textContent = `${Math.round(Number(e.target.value) * 100)}%`;
            }
        });

        $("noiseAnalyzeForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            this.runNoiseAnalysis();
        });

        $("noiseCompareAllBtn")?.addEventListener("click", () => this.compareAllNoiseModels());
    }

    async runNoiseAnalysis() {
        const btn = $("noiseRunBtn");
        if (btn) {
            btn.disabled = true;
            btn.textContent = "Analyzing Noise...";
        }

        const autoSave = this.app.settings?.autoSaveExperiments !== false;
        const payload = {
            numQubits: this.noiseCircuit.numQubits,
            gates: this.noiseCircuit.gates,
            noiseType: $("noiseModelSelect")?.value || "bit_flip",
            errorProbability: Number($("noiseProbSlider")?.value ?? 0.2),
            affectedQubits: this._getSelectedAffectedQubits(),
            shots: Number($("noiseShotsSelect")?.value || 1024),
            noiseEnabled: $("noiseEnabledToggle")?.checked ?? true,
            noiseApplication: $("noiseAppMode")?.value || "channel_layer",
            preset: this.noiseCircuit.label,
            autoSave
        };

        try {
            const res = await apiRequest("/noise/analyze", {
                method: "POST",
                body: JSON.stringify(payload)
            });
            this.lastNoiseResult = res.result;
            this._renderNoiseResult(res.result);
            showNotification("Noise analysis completed");
            if (autoSave) this.app.refreshAllData();
        } catch (err) {
            showNotification(err.message, "error");
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = "⚡ Run Noise Analysis";
            }
        }
    }

    _renderNoiseResult(res) {
        if ($("noiseResultPlaceholder")) $("noiseResultPlaceholder").hidden = true;
        if ($("noiseResultContent")) $("noiseResultContent").hidden = false;

        if ($("noiseStateFidelity")) $("noiseStateFidelity").textContent = formatPercentage(res.state_fidelity);
        if ($("noiseErrorProbMetric")) $("noiseErrorProbMetric").textContent = formatPercentage(res.error_probability, 0);
        if ($("noiseFidelityDrop")) $("noiseFidelityDrop").textContent = formatPercentage(res.fidelity_drop);
        if ($("noisePurityCompare")) {
            $("noisePurityCompare").textContent = `${Number(res.ideal_purity).toFixed(3)} → ${Number(res.noisy_purity).toFixed(3)}`;
        }
        if ($("noiseTvdMetric")) $("noiseTvdMetric").textContent = formatPercentage(res.measurement_error_impact);
        if ($("noiseMethodBadge")) {
            $("noiseMethodBadge").textContent =
                `Ideal: Statevector | Noisy: Exact Density Matrix + ${res.shots}-Shot Aer Sampling (${res.noise_application})`;
        }

        const meta = res.noise_metadata || {};
        if ($("noiseEduCard")) {
            $("noiseEduCard").innerHTML = `
                <h4>${escapeHTML(meta.name || res.noise_type)} <span class="badge-muted">${escapeHTML(meta.type || "")}</span></h4>
                <p>${escapeHTML(meta.description || "")}</p>
                <p class="mono-formula">${escapeHTML(meta.formula || "")}</p>
                <p class="muted-note">${escapeHTML(res.assumptions || "")} (Execution time: ${formatMs(res.execution_time_ms)})</p>
            `;
        }

        const labels = Object.keys(res.ideal_probabilities || {}).map((b) => `|${b}⟩`);
        const idealVals = Object.values(res.ideal_probabilities || {}).map((v) => Number((v * 100).toFixed(2)));
        const noisyVals = Object.values(res.noisy_probabilities || {}).map((v) => Number((v * 100).toFixed(2)));
        const noisyShotVals = Object.values(res.noisy_shot_probabilities || {}).map((v) => Number((v * 100).toFixed(2)));
        const colors = getThemeColors();

        renderChart("noiseCompareChart", {
            type: "bar",
            data: {
                labels,
                datasets: [
                    { label: "Ideal Exact (%)", data: idealVals, backgroundColor: colors.green, borderRadius: 6 },
                    { label: "Noisy Density Matrix (%)", data: noisyVals, backgroundColor: colors.red, borderRadius: 6 },
                    { label: `Noisy Sampled (${res.shots} shots) (%)`, data: noisyShotVals, backgroundColor: colors.orange, borderRadius: 6 }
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

    async compareAllNoiseModels() {
        const btn = $("noiseCompareAllBtn");
        if (btn) {
            btn.disabled = true;
            btn.textContent = "Comparing 6 Channels...";
        }

        const errorProbability = Number($("noiseProbSlider")?.value ?? 0.2);
        const shots = Number($("noiseShotsSelect")?.value || 1024);
        const affectedQubits = this._getSelectedAffectedQubits();
        const noiseApplication = $("noiseAppMode")?.value || "channel_layer";

        try {
            const results = await Promise.all(
                ALL_NOISE_MODELS.map((noiseType) =>
                    apiRequest("/noise/analyze", {
                        method: "POST",
                        body: JSON.stringify({
                            numQubits: this.noiseCircuit.numQubits,
                            gates: this.noiseCircuit.gates,
                            noiseType,
                            errorProbability,
                            affectedQubits,
                            shots,
                            noiseEnabled: true,
                            noiseApplication,
                            autoSave: false
                        })
                    }).then((r) => r.result)
                )
            );

            this.lastNoiseCompareResults = results;
            this._renderNoiseCompareResults(results);
            showNotification("Compared all 6 noise channels");
        } catch (err) {
            showNotification(err.message, "error");
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = "Compare All 6 Models";
            }
        }
    }

    _renderNoiseCompareResults(results) {
        if ($("noiseMultiComparePanel")) $("noiseMultiComparePanel").hidden = false;
        const colors = getThemeColors();
        renderChart("noiseSweepChart", {
            type: "bar",
            data: {
                labels: results.map((r) => r.noise_type.replaceAll("_", " ")),
                datasets: [
                    {
                        label: "State Fidelity (%)",
                        data: results.map((r) => Number((r.state_fidelity * 100).toFixed(2))),
                        backgroundColor: colors.primary,
                        borderRadius: 6
                    },
                    {
                        label: "Purity (%)",
                        data: results.map((r) => Number((r.noisy_purity * 100).toFixed(2))),
                        backgroundColor: colors.cyan,
                        borderRadius: 6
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

        const tbody = $("noiseMultiCompareBody");
        if (tbody) {
            tbody.innerHTML = results
                .map(
                    (r) => `
                    <tr>
                        <td>${escapeHTML(r.noise_metadata?.name || r.noise_type)}</td>
                        <td>${formatPercentage(r.state_fidelity)}</td>
                        <td>${Number(r.noisy_purity).toFixed(4)}</td>
                        <td>${formatPercentage(r.measurement_error_impact)}</td>
                        <td>${formatMs(r.execution_time_ms)}</td>
                    </tr>`
                )
                .join("");
        }
    }

    /* ================= FEATURE 4A: 9-STAGE QEC LAB ================= */

    _bindQecLabEvents() {
        $("labCodeType")?.addEventListener("change", () => this._updateLabTargetOptions());
        this._updateLabTargetOptions();

        $("qecLabForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            this.runQecLab(false);
        });

        $("qecLabSaveBtn")?.addEventListener("click", () => this.runQecLab(true));

        $("qecLabResetBtn")?.addEventListener("click", () => {
            if ($("labCodeType")) $("labCodeType").value = "bit_flip";
            this._updateLabTargetOptions();
            if ($("labInitialState")) $("labInitialState").value = "+";
            if ($("labErrorType")) $("labErrorType").value = "X";
            if ($("labTargetQubit")) $("labTargetQubit").value = "0";
            if ($("labApplyRecovery")) $("labApplyRecovery").checked = true;
            this.activeStageStep = 9;
            this.runQecLab(false);
        });

        $("qecLabPrevStep")?.addEventListener("click", () => {
            this.activeStageStep = Math.max(1, this.activeStageStep - 1);
            this._highlightLabStages();
        });
        $("qecLabNextStep")?.addEventListener("click", () => {
            this.activeStageStep = Math.min(9, this.activeStageStep + 1);
            this._highlightLabStages();
        });
    }

    _updateLabTargetOptions() {
        const code = $("labCodeType")?.value || "bit_flip";
        const target = $("labTargetQubit");
        if (!target) return;
        const count = code === "shor" ? 9 : 3;
        const prev = Number(target.value || 0);
        target.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i}">data[${i}]</option>`).join("");
        target.value = String(Math.min(prev, count - 1));
    }

    async runQecLab(saveExperiment = false) {
        const btn = $("qecLabRunBtn");
        if (btn) {
            btn.disabled = true;
            btn.textContent = "Running 9-Stage Lab...";
        }

        const payload = {
            codeType: $("labCodeType")?.value || "bit_flip",
            initialState: $("labInitialState")?.value || "+",
            errorType: $("labErrorType")?.value || "X",
            targetQubit: Number($("labTargetQubit")?.value ?? 0),
            applyRecovery: $("labApplyRecovery")?.checked ?? true,
            saveExperiment
        };

        try {
            const res = await apiRequest("/qec/step-lab", {
                method: "POST",
                body: JSON.stringify(payload)
            });
            this.labResult = res.result;
            this.activeStageStep = 9;
            this._renderQecLabStages(res.result);
            showNotification(saveExperiment ? "QEC Lab saved to History" : "QEC 9-stage walkthrough ready");
            if (saveExperiment) this.app.refreshAllData();
        } catch (err) {
            showNotification(err.message, "error");
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = "🔬 Run 9-Stage QEC Lab";
            }
        }
    }

    _highlightLabStages() {
        document.querySelectorAll("[data-lab-stage]").forEach((el) => {
            const n = Number(el.dataset.labStage);
            el.classList.toggle("stage-active", n <= this.activeStageStep);
            el.classList.toggle("stage-current", n === this.activeStageStep);
        });
        if ($("qecLabStepIndicator")) {
            $("qecLabStepIndicator").textContent = `Stage ${this.activeStageStep} / 9`;
        }
    }

    _renderQecLabStages(res) {
        if ($("qecLabPlaceholder")) $("qecLabPlaceholder").hidden = true;
        if ($("qecLabContent")) $("qecLabContent").hidden = false;

        const s = res.stages || {};
        const formatTerms = (terms = [], totalTerms = null) => {
            const preview = terms
                .slice(0, 8)
                .map((t) => `(${t.real >= 0 ? "" : "-"}${Math.abs(t.real).toFixed(3)})|${t.basis}⟩`)
                .join(" + ") || "0";
            if (totalTerms && totalTerms > 8) {
                return `${preview} ... (+${totalTerms - 8} more basis terms)`;
            }
            return preview;
        };

        const cards = [
            { num: 1, title: "1. Original Logical State", body: `Prepared ${escapeHTML(s["1_original_state"]?.label)} · Bloch: (${s["1_original_state"]?.bloch?.x}, ${s["1_original_state"]?.bloch?.y}, ${s["1_original_state"]?.bloch?.z})` },
            { num: 2, title: "2. Encoding Circuit", body: `${escapeHTML(s["2_encoding"]?.basis_codewords)} · Gates: ${escapeHTML((s["2_encoding"]?.gates || []).join(", "))}` },
            { num: 3, title: `3. Encoded ${res.code_type === "shor" ? "9-Qubit" : "3-Qubit"} State`, body: formatTerms(s["3_encoded_state"]?.nonzero_terms, s["3_encoded_state"]?.total_nonzero_terms) },
            { num: 4, title: "4. Error Injection", body: `Injected: ${escapeHTML(s["4_error_injected"]?.operation)} → ${formatTerms(s["4_error_injected"]?.nonzero_terms, s["4_error_injected"]?.total_nonzero_terms)}` },
            { num: 5, title: "5. Syndrome Extraction", body: `Stabilizers: ${escapeHTML((s["5_syndrome_extraction"]?.stabilizers || []).join(", "))} · Counts: ${escapeHTML(JSON.stringify(s["5_syndrome_extraction"]?.syndrome_counts || {}))}` },
            { num: 6, title: "6. Error Detection", body: `Syndrome: ${escapeHTML(s["6_error_detection"]?.syndrome)} — ${escapeHTML(s["6_error_detection"]?.diagnosis)}` },
            { num: 7, title: "7. Recovery Operation", body: `Applied: ${s["7_recovery_operation"]?.applied ? "Yes" : "No"} · ${escapeHTML(s["7_recovery_operation"]?.operation)}` },
            { num: 8, title: "8. Final Decoded State", body: `Bloch: (${s["8_final_state"]?.bloch?.x}, ${s["8_final_state"]?.bloch?.y}, ${s["8_final_state"]?.bloch?.z}) · P(0)=${formatPercentage(s["8_final_state"]?.probabilities?.["0"])}` },
            { num: 9, title: "9. Recovery Verdict", body: `Fidelity: ${formatPercentage(s["9_evaluation"]?.fidelity)} · ${s["9_evaluation"]?.recovery_success ? "RECOVERED ✓" : "FAILED ✕"} — ${escapeHTML(s["9_evaluation"]?.summary)}` }
        ];

        const grid = $("qecLabStagesGrid");
        if (grid) {
            grid.innerHTML = cards
                .map(
                    (c) => `
                    <div class="lab-stage-card ${c.num === 9 ? (s["9_evaluation"]?.recovery_success ? "stage-pass" : "stage-fail") : ""}" data-lab-stage="${c.num}">
                        <h4>${c.title}</h4>
                        <p>${c.body}</p>
                    </div>`
                )
                .join("");
        }

        if ($("qecLabLimitations")) {
            $("qecLabLimitations").textContent = res.limitations || "";
        }
        if ($("qecLabDiagram")) {
            $("qecLabDiagram").textContent = res.circuit_diagram || "";
        }
        this._highlightLabStages();
    }

    /* ================= FEATURE 4B: STATISTICAL QEC SIMULATOR ================= */

    _bindQecSimulatorEvents() {
        const prob = $("probability");
        prob?.addEventListener("input", () => {
            if ($("probabilityValue")) {
                $("probabilityValue").textContent = `${Math.round(Number(prob.value) * 100)}%`;
            }
        });

        const errorCode = $("errorCode");
        errorCode?.addEventListener("change", () => this._updateTargetQubitOptions());
        this._updateTargetQubitOptions();

        $("simulationForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            this.runQecSimulation();
        });

        $("resetSimulation")?.addEventListener("click", () => {
            setTimeout(() => {
                if ($("probabilityValue")) $("probabilityValue").textContent = "10%";
                this._updateTargetQubitOptions();
                if ($("resultPlaceholder")) $("resultPlaceholder").hidden = false;
                if ($("resultContent")) $("resultContent").hidden = true;
                if ($("resultStatus")) $("resultStatus").textContent = "WAITING";
                this.lastQecSimResult = null;
            }, 0);
        });
    }

    _updateTargetQubitOptions() {
        const code = $("errorCode")?.value || "bit_flip";
        const target = $("targetQubit");
        const help = $("qubitHelp");
        if (!target) return;
        const count = code === "shor" ? 9 : 3;
        const prev = Number(target.value || 0);
        target.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i}">Data Qubit ${i}</option>`).join("");
        target.value = String(Math.min(prev, count - 1));
        if (help) help.textContent = `Target data qubit 0–${count - 1} (used when Noise Scope = Single Target Qubit).`;
    }

    async runQecSimulation() {
        const btn = $("runSimulation");
        const status = $("resultStatus");
        if (btn) {
            btn.disabled = true;
            btn.textContent = "Running QEC Simulation...";
        }
        if (status) status.textContent = "RUNNING";

        const payload = {
            codeType: $("errorCode")?.value || "bit_flip",
            noiseType: $("noiseType")?.value || "bit_flip",
            errorProbability: Number($("probability")?.value ?? 0.1),
            shots: Number($("shots")?.value ?? 1024),
            targetQubit: Number($("targetQubit")?.value ?? 0),
            initialState: $("initialState")?.value || "0",
            noiseScope: $("noiseScope")?.value || "single"
        };

        try {
            const res = await apiRequest("/simulate", {
                method: "POST",
                body: JSON.stringify(payload)
            });
            this.lastQecSimResult = res.result;
            this._renderQecSimResult(res.result);
            showNotification("QEC statistical simulation completed");
            this.app.refreshAllData();
        } catch (err) {
            if (status) status.textContent = "FAILED";
            showNotification(err.message, "error");
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = "⚛ Run Statistical QEC Simulation";
            }
        }
    }

    _renderQecSimResult(r) {
        if ($("resultPlaceholder")) $("resultPlaceholder").hidden = true;
        if ($("resultContent")) $("resultContent").hidden = false;
        if ($("resultStatus")) {
            $("resultStatus").textContent = "COMPLETED";
            $("resultStatus").className = "result-status success";
        }

        if ($("resultFidelity")) $("resultFidelity").textContent = formatPercentage(r.fidelity);
        if ($("resultUnencoded")) $("resultUnencoded").textContent = formatPercentage(r.unencoded_fidelity);
        if ($("resultGain")) {
            const gain = Number(r.fidelity_gain ?? (r.fidelity - r.unencoded_fidelity));
            const sign = gain >= 0 ? "+" : "";
            $("resultGain").textContent = `${sign}${(gain * 100).toFixed(2)}%`;
        }
        if ($("resultRecovery")) {
            $("resultRecovery").textContent =
                r.recovery_success_rate != null
                    ? formatPercentage(r.recovery_success_rate)
                    : "N/A (0 attempts)";
        }
        if ($("resultError")) $("resultError").textContent = formatPercentage(r.logical_error_rate);
        if ($("interpretation")) $("interpretation").textContent = r.interpretation || "";
        if ($("syndromeSummary")) {
            $("syndromeSummary").textContent = JSON.stringify({
                syndrome_counts: r.syndrome_summary?.syndrome_counts || {},
                syndrome_descriptions: r.syndrome_summary?.syndrome_descriptions || {}
            }, null, 2);
        }
        if ($("qecCircuitDiagram")) {
            $("qecCircuitDiagram").textContent = r.circuit_diagram || "";
        }

        const synCounts = r.syndrome_summary?.syndrome_counts || {};
        const labels = Object.keys(synCounts).slice(0, 8);
        const vals = labels.map((k) => synCounts[k]);
        const colors = getThemeColors();

        renderChart("qecSyndromeChart", {
            type: "bar",
            data: {
                labels,
                datasets: [{
                    label: "Shots by Syndrome",
                    data: vals,
                    backgroundColor: colors.primary,
                    borderRadius: 6
                }]
            },
            options: defaultChartOptions("shots")
        });
    }

    refreshCharts() {
        if (this.lastNoiseResult) this._renderNoiseResult(this.lastNoiseResult);
        if (this.lastNoiseCompareResults) this._renderNoiseCompareResults(this.lastNoiseCompareResults);
        if (this.lastQecSimResult) this._renderQecSimResult(this.lastQecSimResult);
    }
}
