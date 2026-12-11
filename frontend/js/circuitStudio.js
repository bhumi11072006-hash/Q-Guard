/**
 * Q-Guard Feature 1: Quantum Circuit Studio
 */

import { apiRequest } from "./api.js";
import {
    $,
    downloadFile,
    escapeHTML,
    formatMs,
    getThemeColors,
    renderChart,
    defaultChartOptions,
    showNotification
} from "./utils.js";

const PRESETS = {
    superposition: {
        name: "Single-Qubit Superposition |+⟩",
        numQubits: 1,
        gates: [{ gate: "h", targets: [0], controls: [], column: 0 }]
    },
    bell: {
        name: "Bell State |Φ+⟩",
        numQubits: 2,
        gates: [
            { gate: "h", targets: [0], controls: [], column: 0 },
            { gate: "cx", controls: [0], targets: [1], column: 1 }
        ]
    },
    ghz: {
        name: "3-Qubit GHZ State",
        numQubits: 3,
        gates: [
            { gate: "h", targets: [0], controls: [], column: 0 },
            { gate: "cx", controls: [0], targets: [1], column: 1 },
            { gate: "cx", controls: [0], targets: [2], column: 2 }
        ]
    },
    teleportation: {
        name: "Quantum Teleportation (Deferred)",
        numQubits: 3,
        gates: [
            { gate: "ry", targets: [0], controls: [], angle: 1.1, column: 0 },
            { gate: "h", targets: [1], controls: [], column: 0 },
            { gate: "cx", controls: [1], targets: [2], column: 1 },
            { gate: "cx", controls: [0], targets: [1], column: 2 },
            { gate: "h", targets: [0], controls: [], column: 3 },
            { gate: "cx", controls: [1], targets: [2], column: 4 },
            { gate: "cz", controls: [0], targets: [2], column: 5 }
        ]
    }
};

export class CircuitStudioController {
    constructor(appContext) {
        this.app = appContext;
        this.numQubits = 2;
        this.numColumns = 8;
        this.selectedGate = "h";
        this.rotationAngle = Math.PI / 2;
        this.shots = 1024;
        this.gates = [
            { gate: "h", targets: [0], controls: [], column: 0 },
            { gate: "cx", controls: [0], targets: [1], column: 1 }
        ];
        this.undoStack = [];
        this.redoStack = [];
        this.moveMode = false;
        this.movingGateIndex = null;
        this.pendingTwoQubit = null; // { gate, column, firstQubit }
        this.lastResult = null;
        this.savedCircuits = [];
        this.loadedSavedCircuitId = null;
    }

    init() {
        this._bindEvents();
        this.renderGrid();
        this.loadSavedCircuits();
    }

    applyDefaults(settings) {
        if (!settings) return;
        if (settings.defaultQubits && $("studioQubitCount")) {
            this.numQubits = Math.max(1, Math.min(5, Number(settings.defaultQubits)));
            $("studioQubitCount").value = String(this.numQubits);
            this.gates = this.gates.filter((g) => {
                const allQ = [...(g.targets || []), ...(g.controls || [])];
                return allQ.every((q) => q < this.numQubits);
            });
            this.renderGrid();
        }
        if (settings.defaultShots && $("studioShots")) {
            this.shots = Number(settings.defaultShots);
            $("studioShots").value = String(this.shots);
        }
    }

    _bindEvents() {
        $("studioQubitCount")?.addEventListener("change", (e) => {
            this._pushUndo();
            this.numQubits = Number(e.target.value);
            this.gates = this.gates.filter((g) => {
                const allQ = [...(g.targets || []), ...(g.controls || [])];
                return allQ.every((q) => q < this.numQubits);
            });
            this.pendingTwoQubit = null;
            this.movingGateIndex = null;
            this.renderGrid();
        });

        $("studioShots")?.addEventListener("change", (e) => {
            this.shots = Number(e.target.value);
        });

        $("studioAngle")?.addEventListener("input", (e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val)) this.rotationAngle = val;
        });

        document.querySelectorAll("[data-angle-preset]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const val = Number(btn.dataset.anglePreset);
                this.rotationAngle = val;
                if ($("studioAngle")) $("studioAngle").value = String(val);
            });
        });

        document.querySelectorAll("[data-studio-gate]").forEach((btn) => {
            btn.addEventListener("click", () => {
                this.selectedGate = btn.dataset.studioGate;
                this.moveMode = false;
                this.movingGateIndex = null;
                this.pendingTwoQubit = null;
                $("studioMoveModeBtn")?.classList.remove("active");
                document.querySelectorAll("[data-studio-gate]").forEach((b) =>
                    b.classList.toggle("active", b === btn)
                );
                const angleWrap = $("studioAngleWrap");
                if (angleWrap) {
                    angleWrap.hidden = !["rx", "ry", "rz"].includes(this.selectedGate);
                }
                this._updateHint();
                this.renderGrid();
            });
        });

        $("studioMoveModeBtn")?.addEventListener("click", () => {
            this.moveMode = !this.moveMode;
            this.movingGateIndex = null;
            this.pendingTwoQubit = null;
            $("studioMoveModeBtn")?.classList.toggle("active", this.moveMode);
            this._updateHint();
            this.renderGrid();
        });

        $("studioUndoBtn")?.addEventListener("click", () => this.undo());
        $("studioRedoBtn")?.addEventListener("click", () => this.redo());
        $("studioClearBtn")?.addEventListener("click", () => this.clearCircuit());
        $("studioResetBtn")?.addEventListener("click", () => this.resetDefault());
        $("studioAddColBtn")?.addEventListener("click", () => {
            this.numColumns = Math.min(16, this.numColumns + 2);
            this.renderGrid();
        });

        $("studioPresetSelect")?.addEventListener("change", (e) => {
            const key = e.target.value;
            if (PRESETS[key]) {
                this.loadPreset(PRESETS[key]);
                e.target.value = "";
            }
        });

        $("studioSaveCircuitBtn")?.addEventListener("click", () => this.saveCurrentCircuit());
        $("studioDeleteCircuitBtn")?.addEventListener("click", () => this.deleteLoadedSavedCircuit());
        $("studioLoadCircuitSelect")?.addEventListener("change", (e) => {
            const id = Number(e.target.value);
            if (!id) {
                this.loadedSavedCircuitId = null;
                if ($("studioDeleteCircuitBtn")) $("studioDeleteCircuitBtn").hidden = true;
                return;
            }
            const found = this.savedCircuits.find((c) => c.id === id);
            if (found) {
                this.loadedSavedCircuitId = found.id;
                if ($("studioDeleteCircuitBtn")) $("studioDeleteCircuitBtn").hidden = false;
                this.loadPreset({
                    name: found.name,
                    numQubits: found.num_qubits,
                    gates: found.gates || []
                });
            }
        });

        $("studioRunBtn")?.addEventListener("click", () => this.runCircuit());
        $("studioExportQasmBtn")?.addEventListener("click", () => this.exportQasm());
        $("studioImportQasmBtn")?.addEventListener("click", () => this.openImportModal());
        $("studioImportConfirmBtn")?.addEventListener("click", () => this.confirmImportQasm());
        $("studioExportJsonBtn")?.addEventListener("click", () => this.exportExperimentJson());

        $("studioSendToVisualizerBtn")?.addEventListener("click", () => {
            if (!this.lastResult) return;
            this.app.bloch.loadSimulationResult(this.lastResult, "Circuit Studio Output");
            this.app.navigateTo("visualizer");
        });

        $("studioSendToNoiseBtn")?.addEventListener("click", () => {
            this.app.noise.loadFromCircuitStudio(this.getConfig());
            this.app.navigateTo("noise-analyzer");
        });
    }

    _updateHint() {
        const hint = $("studioGateHint");
        if (!hint) return;
        if (this.moveMode) {
            hint.textContent = this.movingGateIndex !== null
                ? "Reorder mode: click an empty cell/column to move the selected gate there."
                : "Reorder mode: click an existing gate to select it, then click a destination cell (or drag any gate directly).";
            return;
        }
        hint.textContent = ["cx", "cz", "swap"].includes(this.selectedGate)
            ? `Selected ${this.selectedGate.toUpperCase()}: click ${this.selectedGate === "swap" ? "first qubit" : "control qubit"}, then click target qubit in the same column.`
            : `Selected ${this.selectedGate.toUpperCase()}: click cell to place, click gate to remove (Shift+click rotation gate to edit θ), or drag to reorder.`;
    }

    getConfig() {
        return {
            numQubits: this.numQubits,
            gates: this.gates.map((g) => ({ ...g })),
            shots: this.shots
        };
    }

    loadPreset(preset) {
        this._pushUndo();
        this.numQubits = Math.max(1, Math.min(5, Number(preset.numQubits || 2)));
        this.gates = (preset.gates || []).map((g) => ({ ...g }));
        const maxCol = this.gates.reduce((m, g) => Math.max(m, Number(g.column || 0) + 1), 0);
        this.numColumns = Math.max(8, maxCol + 2);
        this.pendingTwoQubit = null;
        this.movingGateIndex = null;
        if ($("studioQubitCount")) $("studioQubitCount").value = String(this.numQubits);
        this.renderGrid();
        showNotification(`Loaded "${preset.name}"`);
    }

    _pushUndo() {
        this.undoStack.push({
            numQubits: this.numQubits,
            numColumns: this.numColumns,
            gates: JSON.parse(JSON.stringify(this.gates))
        });
        if (this.undoStack.length > 30) this.undoStack.shift();
        this.redoStack = [];
    }

    undo() {
        const prev = this.undoStack.pop();
        if (!prev) {
            showNotification("Nothing to undo.", "warning");
            return;
        }
        this.redoStack.push({
            numQubits: this.numQubits,
            numColumns: this.numColumns,
            gates: JSON.parse(JSON.stringify(this.gates))
        });
        this.numQubits = prev.numQubits;
        this.numColumns = prev.numColumns;
        this.gates = prev.gates;
        this.pendingTwoQubit = null;
        this.movingGateIndex = null;
        if ($("studioQubitCount")) $("studioQubitCount").value = String(this.numQubits);
        this.renderGrid();
    }

    redo() {
        const next = this.redoStack.pop();
        if (!next) {
            showNotification("Nothing to redo.", "warning");
            return;
        }
        this.undoStack.push({
            numQubits: this.numQubits,
            numColumns: this.numColumns,
            gates: JSON.parse(JSON.stringify(this.gates))
        });
        this.numQubits = next.numQubits;
        this.numColumns = next.numColumns;
        this.gates = next.gates;
        this.pendingTwoQubit = null;
        this.movingGateIndex = null;
        if ($("studioQubitCount")) $("studioQubitCount").value = String(this.numQubits);
        this.renderGrid();
    }

    clearCircuit() {
        this._pushUndo();
        this.gates = [];
        this.pendingTwoQubit = null;
        this.movingGateIndex = null;
        this.renderGrid();
        showNotification("Circuit cleared");
    }

    resetDefault() {
        this.loadPreset(PRESETS.bell);
    }

    _findGateAt(qubit, col) {
        return this.gates.findIndex((g) => {
            if (g.column !== col) return false;
            return (g.targets || []).includes(qubit) || (g.controls || []).includes(qubit);
        });
    }

    _moveGateTo(gateIdx, destQubit, destCol) {
        const gate = this.gates[gateIdx];
        if (!gate) return false;
        const isTwoQ = ["cx", "cz", "swap"].includes(gate.gate);

        if (isTwoQ) {
            // Move two-qubit gate to destCol preserving its qubit pair, ensuring both endpoints are free in destCol
            if (gate.column === destCol) return false;
            const endpoints = [...(gate.controls || []), ...(gate.targets || [])];
            const conflict = endpoints.some((q) => {
                const idx = this._findGateAt(q, destCol);
                return idx !== -1 && idx !== gateIdx;
            });
            if (conflict) {
                showNotification(`Cannot move ${gate.gate.toUpperCase()} to column C${destCol + 1}: qubit slot occupied.`, "warning");
                return false;
            }
            this._pushUndo();
            gate.column = destCol;
            return true;
        }

        // Single-qubit gate: move to (destQubit, destCol)
        if (this._findGateAt(destQubit, destCol) !== -1) {
            showNotification("Destination cell is already occupied.", "warning");
            return false;
        }
        this._pushUndo();
        gate.targets = [destQubit];
        gate.column = destCol;
        return true;
    }

    _handleCellClick(qubit, col, event = null) {
        const existingIdx = this._findGateAt(qubit, col);

        if (existingIdx !== -1 && event?.shiftKey) {
            const g = this.gates[existingIdx];
            if (g && ["rx", "ry", "rz"].includes(g.gate)) {
                const raw = window.prompt(`Enter new angle θ (radians) for ${g.gate.toUpperCase()}:`, String(g.angle ?? Math.PI / 2));
                if (raw !== null) {
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed)) {
                        this._pushUndo();
                        g.angle = parsed;
                        this.renderGrid();
                        showNotification(`Updated ${g.gate.toUpperCase()} angle to ${parsed.toFixed(4)} rad`);
                    } else {
                        showNotification("Invalid rotation angle.", "warning");
                    }
                }
                return;
            }
        }

        if (this.moveMode) {
            if (existingIdx !== -1) {
                this.movingGateIndex = this.movingGateIndex === existingIdx ? null : existingIdx;
                this._updateHint();
                this.renderGrid();
                return;
            }
            if (this.movingGateIndex !== null) {
                if (this._moveGateTo(this.movingGateIndex, qubit, col)) {
                    this.movingGateIndex = null;
                    this._updateHint();
                    this.renderGrid();
                }
            }
            return;
        }

        if (existingIdx !== -1) {
            this._pushUndo();
            this.gates.splice(existingIdx, 1);
            this.pendingTwoQubit = null;
            this.renderGrid();
            return;
        }

        if (["cx", "cz", "swap"].includes(this.selectedGate)) {
            if (!this.pendingTwoQubit || this.pendingTwoQubit.column !== col) {
                this.pendingTwoQubit = { gate: this.selectedGate, column: col, firstQubit: qubit };
                this.renderGrid();
                return;
            }
            if (this.pendingTwoQubit.firstQubit === qubit) {
                this.pendingTwoQubit = null;
                this.renderGrid();
                return;
            }

            this._pushUndo();
            if (this.selectedGate === "swap") {
                this.gates.push({
                    gate: "swap",
                    controls: [],
                    targets: [this.pendingTwoQubit.firstQubit, qubit],
                    column: col
                });
            } else {
                this.gates.push({
                    gate: this.selectedGate,
                    controls: [this.pendingTwoQubit.firstQubit],
                    targets: [qubit],
                    column: col
                });
            }
            this.pendingTwoQubit = null;
            this.renderGrid();
            return;
        }

        // Single-qubit gate
        this._pushUndo();
        const isRot = ["rx", "ry", "rz"].includes(this.selectedGate);
        this.gates.push({
            gate: this.selectedGate,
            targets: [qubit],
            controls: [],
            angle: isRot ? this.rotationAngle : null,
            column: col
        });
        this.renderGrid();
    }

    renderGrid() {
        const container = $("circuitGrid");
        if (!container) return;

        let html = `<div class="circuit-header-row"><div class="wire-label-head">Qubit</div>`;
        for (let c = 0; c < this.numColumns; c++) {
            html += `<div class="col-head">C${c + 1}</div>`;
        }
        html += `</div>`;

        for (let q = 0; q < this.numQubits; q++) {
            html += `<div class="circuit-wire-row"><div class="wire-label">q[${q}] <span>|0⟩</span></div>`;
            for (let c = 0; c < this.numColumns; c++) {
                const idx = this._findGateAt(q, c);
                const gate = idx !== -1 ? this.gates[idx] : null;
                const isPending =
                    this.pendingTwoQubit &&
                    this.pendingTwoQubit.column === c &&
                    this.pendingTwoQubit.firstQubit === q;
                const isMoving = this.moveMode && idx !== -1 && idx === this.movingGateIndex;

                let cellInner = `<span class="wire-slot-dot">+</span>`;
                let cellClass = "wire-cell";

                if (isPending) {
                    cellClass += " pending-control";
                    cellInner = `<span class="gate-chip control-chip">${this.pendingTwoQubit.gate === "swap" ? "SW?" : "●?"}</span>`;
                } else if (gate) {
                    const isControl = (gate.controls || []).includes(q);
                    if (isControl) {
                        cellInner = `<span class="gate-chip control-chip" title="Click to remove or drag to reorder ${gate.gate.toUpperCase()}">●</span>`;
                    } else if (gate.gate === "cx") {
                        cellInner = `<span class="gate-chip target-chip" title="CNOT target (q${gate.controls[0]}→q${q})">⊕</span>`;
                    } else if (gate.gate === "cz") {
                        cellInner = `<span class="gate-chip target-chip" title="CZ target">Z</span>`;
                    } else if (gate.gate === "swap") {
                        cellInner = `<span class="gate-chip swap-chip" title="SWAP">×</span>`;
                    } else {
                        const angleTag =
                            gate.angle !== null && gate.angle !== undefined
                                ? `<small>${Number(gate.angle).toFixed(2)}</small>`
                                : "";
                        cellInner = `<span class="gate-chip gate-${gate.gate}" title="Click to remove or drag to reorder">${gate.gate.toUpperCase()}${angleTag}</span>`;
                    }
                    cellClass += " occupied";
                    if (isMoving) cellClass += " pending-control";
                }

                const draggableAttr = gate ? `draggable="true" data-gate-idx="${idx}"` : "";
                html += `<button type="button" class="${cellClass}" data-wire="${q}" data-col="${c}" ${draggableAttr} aria-label="Qubit ${q} column ${c + 1}">${cellInner}</button>`;
            }
            html += `</div>`;
        }

        container.innerHTML = html;
        container.querySelectorAll(".wire-cell").forEach((cell) => {
            cell.addEventListener("click", (e) => {
                this._handleCellClick(Number(cell.dataset.wire), Number(cell.dataset.col), e);
            });
            cell.addEventListener("dragstart", (e) => {
                if (cell.dataset.gateIdx === undefined) return;
                e.dataTransfer?.setData("text/plain", cell.dataset.gateIdx);
            });
            cell.addEventListener("dragover", (e) => {
                e.preventDefault();
            });
            cell.addEventListener("drop", (e) => {
                e.preventDefault();
                const rawIdx = e.dataTransfer?.getData("text/plain");
                if (rawIdx === undefined || rawIdx === "") return;
                const gateIdx = Number(rawIdx);
                if (this._moveGateTo(gateIdx, Number(cell.dataset.wire), Number(cell.dataset.col))) {
                    this.renderGrid();
                }
            });
        });
    }

    async loadSavedCircuits() {
        try {
            const res = await apiRequest("/circuits");
            this.savedCircuits = res.circuits || [];
            const select = $("studioLoadCircuitSelect");
            if (!select) return;
            select.innerHTML = `<option value="">Load Saved Circuit (${this.savedCircuits.length})...</option>` +
                this.savedCircuits
                    .map((c) => `<option value="${c.id}">${escapeHTML(c.name)} (${c.num_qubits}Q, ${c.gate_count}G)</option>`)
                    .join("");
        } catch {
            // ignore offline load
        }
    }

    async saveCurrentCircuit() {
        const name = window.prompt("Enter a name to save this circuit:", `Circuit (${this.numQubits}Q)`);
        if (!name || !name.trim()) return;
        try {
            const res = await apiRequest("/circuits", {
                method: "POST",
                body: JSON.stringify({
                    name: name.trim(),
                    numQubits: this.numQubits,
                    gates: this.gates,
                    qasm2: this.lastResult?.circuit_info?.qasm2 || ""
                })
            });
            this.loadedSavedCircuitId = res.circuit?.id || null;
            showNotification("Circuit saved to database");
            await this.loadSavedCircuits();
            if (this.loadedSavedCircuitId && $("studioLoadCircuitSelect")) {
                $("studioLoadCircuitSelect").value = String(this.loadedSavedCircuitId);
                if ($("studioDeleteCircuitBtn")) $("studioDeleteCircuitBtn").hidden = false;
            }
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    async deleteLoadedSavedCircuit() {
        const id = this.loadedSavedCircuitId || Number($("studioLoadCircuitSelect")?.value || 0);
        if (!id) return;
        if (!window.confirm("Delete this saved circuit from your workspace?")) return;
        try {
            await apiRequest(`/circuits/${id}`, { method: "DELETE" });
            this.loadedSavedCircuitId = null;
            if ($("studioDeleteCircuitBtn")) $("studioDeleteCircuitBtn").hidden = true;
            showNotification("Saved circuit deleted");
            await this.loadSavedCircuits();
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    async runCircuit() {
        const btn = $("studioRunBtn");
        if (btn) {
            btn.disabled = true;
            btn.textContent = "Running Circuit...";
        }

        const autoSave = this.app.settings?.autoSaveExperiments !== false;
        try {
            const res = await apiRequest("/circuits/simulate", {
                method: "POST",
                body: JSON.stringify({
                    ...this.getConfig(),
                    autoSave
                })
            });
            this.lastResult = res.result;
            this.renderResult(res.result);
            this.app.bloch.loadSimulationResult(res.result, "Circuit Studio Simulation");
            showNotification("Circuit simulation completed");
            if (autoSave) this.app.refreshAllData();
        } catch (err) {
            showNotification(err.message, "error");
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = "⚛ Run Circuit";
            }
        }
    }

    refreshCharts() {
        if (this.lastResult) {
            this.renderResult(this.lastResult);
        }
    }

    renderResult(res) {
        if ($("studioResultPlaceholder")) $("studioResultPlaceholder").hidden = true;
        if ($("studioResultContent")) $("studioResultContent").hidden = false;

        const info = res.circuit_info || {};
        if ($("studioMetricDepth")) $("studioMetricDepth").textContent = info.depth ?? 0;
        if ($("studioMetricTotalGates")) $("studioMetricTotalGates").textContent = info.total_gates ?? 0;
        if ($("studioMetric1QGates")) $("studioMetric1QGates").textContent = info.single_qubit_gates ?? 0;
        if ($("studioMetric2QGates")) $("studioMetric2QGates").textContent = info.two_qubit_gates ?? 0;
        if ($("studioMetricExecTime")) $("studioMetricExecTime").textContent = formatMs(res.execution_time_ms);
        if ($("studioConventionNote")) {
            $("studioConventionNote").textContent =
                `Indexing: ${res.bitstring_convention} · Method: ${res.simulation_method}` +
                (res.is_entangled ? " · Entangled state detected" : "");
        }

        const tbody = $("studioStatevectorBody");
        if (tbody) {
            tbody.innerHTML = (res.final_state || [])
                .map((row, idx) => {
                    const initAmp = res.initial_state?.[idx];
                    const initStr = initAmp ? `${initAmp.real.toFixed(2)} + ${initAmp.imag.toFixed(2)}i` : "0";
                    return `
                        <tr>
                            <td><code>|${escapeHTML(row.basis)}⟩</code></td>
                            <td><code>${initStr}</code></td>
                            <td><code>${row.real.toFixed(4)} ${row.imag >= 0 ? "+" : "-"} ${Math.abs(row.imag).toFixed(4)}i</code></td>
                            <td>${row.magnitude.toFixed(4)}</td>
                            <td>${(row.probability * 100).toFixed(2)}%</td>
                            <td>${res.measurement_counts?.[row.basis] ?? 0}</td>
                        </tr>`;
                })
                .join("");
        }

        const labels = Object.keys(res.probabilities || {}).map((b) => `|${b}⟩`);
        const exactProbs = Object.values(res.probabilities || {}).map((p) => Number((p * 100).toFixed(2)));
        const shotProbs = Object.values(res.measurement_probabilities || {}).map((p) => Number((p * 100).toFixed(2)));
        const colors = getThemeColors();

        renderChart("studioProbChart", {
            type: "bar",
            data: {
                labels,
                datasets: [
                    {
                        label: "Exact Probability (%)",
                        data: exactProbs,
                        backgroundColor: colors.primary,
                        borderRadius: 6
                    },
                    {
                        label: `Measured (${res.shots} shots) (%)`,
                        data: shotProbs,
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

        if ($("studioDiagramOutput")) {
            $("studioDiagramOutput").textContent = info.circuit_diagram || "";
        }
        if ($("studioQasmOutput")) {
            $("studioQasmOutput").textContent = info.qasm2 || "";
        }
    }

    exportQasm() {
        if (!this.lastResult?.circuit_info?.qasm2) {
            showNotification("Run the circuit first to generate OpenQASM 2.0.", "warning");
            return;
        }
        downloadFile("q-guard-circuit.qasm", this.lastResult.circuit_info.qasm2, "text/plain");
        showNotification("OpenQASM 2.0 exported");
    }

    exportExperimentJson() {
        if (!this.lastResult) {
            showNotification("Run the circuit first to export results.", "warning");
            return;
        }
        downloadFile("q-guard-circuit-experiment.json", JSON.stringify({ config: this.getConfig(), result: this.lastResult }, null, 2));
        showNotification("Experiment configuration & output exported");
    }

    openImportModal() {
        const modal = $("qasmImportModal");
        if (modal) modal.hidden = false;
    }

    async confirmImportQasm() {
        const textarea = $("qasmImportTextarea");
        const qasm = textarea?.value || "";
        try {
            const res = await apiRequest("/circuits/import-qasm", {
                method: "POST",
                body: JSON.stringify({ qasm })
            });
            this.loadPreset({
                name: "Imported OpenQASM 2.0",
                numQubits: res.num_qubits,
                gates: res.gates
            });
            $("qasmImportModal").hidden = true;
            showNotification("OpenQASM 2.0 imported into Circuit Studio");
        } catch (err) {
            showNotification(err.message, "error");
        }
    }
}
