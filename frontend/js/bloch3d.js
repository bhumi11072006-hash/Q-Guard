/**
 * Q-Guard Interactive 3D Bloch Sphere Visualizer
 * Self-contained 3D perspective projection on HTML5 Canvas (works 100% offline).
 */

import { apiRequest } from "./api.js";
import { $, escapeHTML, getThemeColors, renderChart, defaultChartOptions, showNotification } from "./utils.js";

// Complex arithmetic helpers for local single-qubit Bloch sandbox
function cMul(a, b) {
    return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
}
function cAdd(a, b) {
    return [a[0] + b[0], a[1] + b[1]];
}
function cConj(a) {
    return [a[0], -a[1]];
}

const SQRT2_INV = 1 / Math.SQRT2;
const GATE_MATRICES_1Q = {
    I: [[[1, 0], [0, 0]], [[0, 0], [1, 0]]],
    X: [[[0, 0], [1, 0]], [[1, 0], [0, 0]]],
    Y: [[[0, 0], [0, -1]], [[0, 1], [0, 0]]],
    Z: [[[1, 0], [0, 0]], [[0, 0], [-1, 0]]],
    H: [[[SQRT2_INV, 0], [SQRT2_INV, 0]], [[SQRT2_INV, 0], [-SQRT2_INV, 0]]],
    S: [[[1, 0], [0, 0]], [[0, 0], [0, 1]]],
    T: [[[1, 0], [0, 0]], [[0, 0], [SQRT2_INV, SQRT2_INV]]],
    RX: (theta) => {
        const c = Math.cos(theta / 2);
        const s = Math.sin(theta / 2);
        return [[[c, 0], [0, -s]], [[0, -s], [c, 0]]];
    },
    RY: (theta) => {
        const c = Math.cos(theta / 2);
        const s = Math.sin(theta / 2);
        return [[[c, 0], [-s, 0]], [[s, 0], [c, 0]]];
    },
    RZ: (theta) => {
        const c = Math.cos(theta / 2);
        const s = Math.sin(theta / 2);
        return [[[c, -s], [0, 0]], [[0, 0], [c, s]]];
    }
};

const REFERENCE_KETS = {
    "0": [[1, 0], [0, 0]],
    "1": [[0, 0], [1, 0]],
    "+": [[SQRT2_INV, 0], [SQRT2_INV, 0]],
    "-": [[SQRT2_INV, 0], [-SQRT2_INV, 0]],
    "i+": [[SQRT2_INV, 0], [0, SQRT2_INV]],
    "i-": [[SQRT2_INV, 0], [0, -SQRT2_INV]]
};

function ketToBloch(ket) {
    const a = ket[0];
    const b = ket[1];
    // x = 2 Re(a* b), y = 2 Im(a* b), z = |a|^2 - |b|^2
    const ab = cMul(cConj(a), b);
    const x = 2 * ab[0];
    const y = 2 * ab[1];
    const z = (a[0] * a[0] + a[1] * a[1]) - (b[0] * b[0] + b[1] * b[1]);
    const r = Math.hypot(x, y, z);
    const theta = r > 1e-9 ? Math.acos(Math.max(-1, Math.min(1, z / r))) : 0;
    let phi = Math.hypot(x, y) > 1e-9 ? Math.atan2(y, x) : 0;
    if (phi < 0) phi += 2 * Math.PI;
    return { x, y, z, radius: r, purity: 1.0, theta_rad: theta, phi_rad: phi, is_entangled: false };
}

export class BlochSphereController {
    constructor(canvasId) {
        this.canvas = $(canvasId);
        this.ctx = this.canvas ? this.canvas.getContext("2d") : null;

        // Camera state
        this.yaw = 0.65;
        this.pitch = 0.35;
        this.zoom = 1.0;
        this.panX = 0;
        this.panY = 0;

        // Current & animated Bloch vector
        this.ket = REFERENCE_KETS["0"];
        this.targetVec = { x: 0, y: 0, z: 1, radius: 1, purity: 1, theta_rad: 0, phi_rad: 0, is_entangled: false };
        this.currentVec = { x: 0, y: 0, z: 1 };

        // Circuit simulation state
        this.circuitResult = null;
        this.selectedQubit = 0;
        this.mode = "sandbox"; // "sandbox" | "simulation"

        this.dragging = false;
        this.panning = false;
        this.lastMouse = { x: 0, y: 0 };

        this._bindEvents();
        this.draw();
        this._updateReadout();
    }

    _bindEvents() {
        if (!this.canvas) return;

        this.canvas.addEventListener("pointerdown", (e) => {
            this.dragging = true;
            this.panning = e.shiftKey || e.button === 2;
            this.lastMouse = { x: e.clientX, y: e.clientY };
            this.canvas.setPointerCapture(e.pointerId);
        });

        this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

        this.canvas.addEventListener("pointermove", (e) => {
            if (!this.dragging) return;
            const dx = e.clientX - this.lastMouse.x;
            const dy = e.clientY - this.lastMouse.y;
            this.lastMouse = { x: e.clientX, y: e.clientY };

            if (this.panning) {
                this.panX += dx;
                this.panY += dy;
            } else {
                this.yaw += dx * 0.01;
                this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy * 0.01));
            }
            this.draw();
        });

        const stopDrag = () => {
            this.dragging = false;
            this.panning = false;
        };
        this.canvas.addEventListener("pointerup", stopDrag);
        this.canvas.addEventListener("pointercancel", stopDrag);

        this.canvas.addEventListener("wheel", (e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.08 : 0.92;
            this.zoom = Math.max(0.55, Math.min(2.2, this.zoom * factor));
            this.draw();
        }, { passive: false });

        window.addEventListener("resize", () => this.draw());
    }

    resetView() {
        this.yaw = 0.65;
        this.pitch = 0.35;
        this.zoom = 1.0;
        this.panX = 0;
        this.panY = 0;
        this.draw();
    }

    zoomBy(factor) {
        this.zoom = Math.max(0.55, Math.min(2.2, this.zoom * factor));
        this.draw();
    }

    setReferenceState(label) {
        if (!REFERENCE_KETS[label]) return;
        this.mode = "sandbox";
        this.ket = REFERENCE_KETS[label].map((c) => [...c]);
        const bloch = ketToBloch(this.ket);
        this.animateToVector(bloch);
        this._renderSandboxAmplitudes();
        this._updateSourceBadge("Single-Qubit Interactive Sandbox");
    }

    applySandboxGate(gateName) {
        this.mode = "sandbox";
        let mat;
        if (gateName === "RX") mat = GATE_MATRICES_1Q.RX(Math.PI / 4);
        else if (gateName === "RY") mat = GATE_MATRICES_1Q.RY(Math.PI / 4);
        else if (gateName === "RZ") mat = GATE_MATRICES_1Q.RZ(Math.PI / 4);
        else mat = GATE_MATRICES_1Q[gateName];

        if (!mat) return;
        const [a, b] = this.ket;
        const nextA = cAdd(cMul(mat[0][0], a), cMul(mat[0][1], b));
        const nextB = cAdd(cMul(mat[1][0], a), cMul(mat[1][1], b));
        this.ket = [nextA, nextB];
        this.animateToVector(ketToBloch(this.ket));
        this._renderSandboxAmplitudes();
        this._updateSourceBadge(`Sandbox (${gateName} applied)`);
    }

    loadSimulationResult(simResult, label = "Circuit Studio Simulation") {
        if (!simResult || !Array.isArray(simResult.bloch_vectors)) return;
        this.mode = "simulation";
        this.circuitResult = simResult;
        this.selectedQubit = Math.min(this.selectedQubit, simResult.bloch_vectors.length - 1);
        this._populateQubitTabs();
        this.selectCircuitQubit(this.selectedQubit);
        this._renderSimulationCharts();
        this._updateSourceBadge(label);
    }

    selectCircuitQubit(qIndex) {
        if (!this.circuitResult?.bloch_vectors?.[qIndex]) return;
        this.selectedQubit = qIndex;
        const vec = this.circuitResult.bloch_vectors[qIndex];
        this.animateToVector(vec);
        this._populateQubitTabs();
    }

    _populateQubitTabs() {
        const container = $("visualizerQubitTabs");
        if (!container) return;
        if (this.mode !== "simulation" || !this.circuitResult?.bloch_vectors) {
            container.innerHTML = `<span class="badge-muted">Sandbox Qubit 0 (Pure 1Q State)</span>`;
            return;
        }
        const nQ = this.circuitResult.bloch_vectors.length;
        const prefix = nQ > 1 ? `<span class="badge-muted" style="margin-right:6px;">Reduced Partial Trace:</span>` : "";
        container.innerHTML = prefix + this.circuitResult.bloch_vectors
            .map(
                (v) =>
                    `<button type="button" class="pill-button ${v.qubit === this.selectedQubit ? "active" : ""}" data-vis-qubit="${v.qubit}">q[${v.qubit}]</button>`
            )
            .join("");
        container.querySelectorAll("[data-vis-qubit]").forEach((btn) => {
            btn.addEventListener("click", () => this.selectCircuitQubit(Number(btn.dataset.visQubit)));
        });
    }

    async loadEntanglementDemo(demoKey) {
        const demos = {
            bell_phi_plus: {
                label: "Bell State |Φ+⟩ = (|00⟩+|11⟩)/√2",
                numQubits: 2,
                gates: [
                    { gate: "h", targets: [0], controls: [], column: 0 },
                    { gate: "cx", controls: [0], targets: [1], column: 1 }
                ]
            },
            bell_psi_minus: {
                label: "Bell State |Ψ−⟩ = (|01⟩−|10⟩)/√2",
                numQubits: 2,
                gates: [
                    { gate: "x", targets: [0], controls: [], column: 0 },
                    { gate: "x", targets: [1], controls: [], column: 0 },
                    { gate: "h", targets: [0], controls: [], column: 1 },
                    { gate: "cx", controls: [0], targets: [1], column: 2 }
                ]
            },
            ghz: {
                label: "3-Qubit GHZ = (|000⟩+|111⟩)/√2",
                numQubits: 3,
                gates: [
                    { gate: "h", targets: [0], controls: [], column: 0 },
                    { gate: "cx", controls: [0], targets: [1], column: 1 },
                    { gate: "cx", controls: [0], targets: [2], column: 2 }
                ]
            },
            separable: {
                label: "Separable Product State |+0⟩",
                numQubits: 2,
                gates: [{ gate: "h", targets: [0], controls: [], column: 0 }]
            }
        };
        const demo = demos[demoKey];
        if (!demo) return;
        try {
            const res = await apiRequest("/circuits/simulate", {
                method: "POST",
                body: JSON.stringify({
                    numQubits: demo.numQubits,
                    gates: demo.gates,
                    shots: 1024,
                    autoSave: false
                })
            });
            this.loadSimulationResult(res.result, demo.label);
        } catch (err) {
            showNotification(err.message, "error");
        }
    }

    refreshCharts() {
        this.draw();
        if (this.mode === "simulation" && this.circuitResult) {
            this._renderSimulationCharts();
        } else {
            this._renderSandboxAmplitudes();
        }
    }

    animateToVector(vec) {
        this.targetVec = vec;
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (reducedMotion) {
            this.currentVec = { x: vec.x, y: vec.y, z: vec.z };
            this.draw();
            this._updateReadout();
            return;
        }

        const start = { ...this.currentVec };
        const t0 = performance.now();
        const duration = 260;

        const step = (now) => {
            const p = Math.min(1, (now - t0) / duration);
            const ease = 1 - Math.pow(1 - p, 3);
            this.currentVec = {
                x: start.x + (vec.x - start.x) * ease,
                y: start.y + (vec.y - start.y) * ease,
                z: start.z + (vec.z - start.z) * ease
            };
            this.draw();
            if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
        this._updateReadout();
    }

    _updateSourceBadge(text) {
        const el = $("visualizerSourceBadge");
        if (el) el.textContent = text;
    }

    _updateReadout() {
        const v = this.targetVec;
        if ($("blochCoordX")) $("blochCoordX").textContent = Number(v.x).toFixed(4);
        if ($("blochCoordY")) $("blochCoordY").textContent = Number(v.y).toFixed(4);
        if ($("blochCoordZ")) $("blochCoordZ").textContent = Number(v.z).toFixed(4);
        if ($("blochTheta")) $("blochTheta").textContent = `${((v.theta_rad || 0) * 180 / Math.PI).toFixed(1)}° (${Number(v.theta_rad || 0).toFixed(3)} rad)`;
        if ($("blochPhi")) $("blochPhi").textContent = `${((v.phi_rad || 0) * 180 / Math.PI).toFixed(1)}° (${Number(v.phi_rad || 0).toFixed(3)} rad)`;
        if ($("blochPurity")) $("blochPurity").textContent = Number(v.purity ?? 1).toFixed(4);
        if ($("blochRadius")) $("blochRadius").textContent = Number(v.radius ?? Math.hypot(v.x, v.y, v.z)).toFixed(4);

        const notice = $("entanglementNotice");
        if (notice) {
            if (v.is_entangled) {
                notice.hidden = false;
                notice.innerHTML = `<strong>Entangled Multi-Qubit State Detected:</strong> Qubit ${v.qubit ?? 0} is entangled with other qubits (reduced purity = ${Number(v.purity).toFixed(3)}, |r| = ${Number(v.radius).toFixed(3)} &lt; 1). A single-qubit Bloch vector alone cannot represent multi-qubit correlations — inspect the full basis-state probabilities and amplitudes below.`;
            } else {
                notice.hidden = true;
            }
        }
    }

    _renderSandboxAmplitudes() {
        const [a, b] = this.ket;
        const p0 = a[0] * a[0] + a[1] * a[1];
        const p1 = b[0] * b[0] + b[1] * b[1];
        const colors = getThemeColors();

        renderChart("visualizerProbChart", {
            type: "bar",
            data: {
                labels: ["|0⟩", "|1⟩"],
                datasets: [{
                    label: "Probability",
                    data: [Number((p0 * 100).toFixed(2)), Number((p1 * 100).toFixed(2))],
                    backgroundColor: [colors.primary, colors.cyan],
                    borderRadius: 6
                }]
            },
            options: {
                ...defaultChartOptions("%"),
                scales: {
                    ...defaultChartOptions("%").scales,
                    y: { ...defaultChartOptions("%").scales.y, max: 100 }
                }
            }
        });

        const ampList = $("visualizerAmplitudes");
        if (ampList) {
            ampList.innerHTML = `
                <tr><td>|0⟩</td><td>${a[0].toFixed(4)} ${a[1] >= 0 ? "+" : "-"} ${Math.abs(a[1]).toFixed(4)}i</td><td>${(p0 * 100).toFixed(2)}%</td></tr>
                <tr><td>|1⟩</td><td>${b[0].toFixed(4)} ${b[1] >= 0 ? "+" : "-"} ${Math.abs(b[1]).toFixed(4)}i</td><td>${(p1 * 100).toFixed(2)}%</td></tr>
            `;
        }
    }

    _renderSimulationCharts() {
        const res = this.circuitResult;
        if (!res) return;
        const colors = getThemeColors();
        const entries = res.final_state || [];

        renderChart("visualizerProbChart", {
            type: "bar",
            data: {
                labels: entries.map((e) => `|${e.basis}⟩`),
                datasets: [{
                    label: "Exact Probability (%)",
                    data: entries.map((e) => Number((e.probability * 100).toFixed(2))),
                    backgroundColor: colors.blue,
                    borderRadius: 6
                }]
            },
            options: {
                ...defaultChartOptions("%"),
                scales: {
                    ...defaultChartOptions("%").scales,
                    y: { ...defaultChartOptions("%").scales.y, max: 100 }
                }
            }
        });

        const ampList = $("visualizerAmplitudes");
        if (ampList) {
            ampList.innerHTML = entries
                .map(
                    (e) => `
                    <tr>
                        <td><code>|${escapeHTML(e.basis)}⟩</code></td>
                        <td><code>${e.real.toFixed(4)} ${e.imag >= 0 ? "+" : "-"} ${Math.abs(e.imag).toFixed(4)}i</code></td>
                        <td>${(e.probability * 100).toFixed(2)}%</td>
                    </tr>`
                )
                .join("");
        }
    }

    _project(x, y, z, cx, cy, R) {
        // Map quantum axes (X forward-right, Y right, Z up) into screen coordinates
        // Standard Bloch view: Z vertical, X toward viewer-left, Y toward right
        const sx = y;
        const sy = z;
        const sz = x;

        // Rotate around Y (yaw)
        const cosY = Math.cos(this.yaw);
        const sinY = Math.sin(this.yaw);
        const rx = sx * cosY - sz * sinY;
        const rz1 = sx * sinY + sz * cosY;

        // Rotate around X (pitch)
        const cosP = Math.cos(this.pitch);
        const sinP = Math.sin(this.pitch);
        const ry = sy * cosP - rz1 * sinP;
        const rz = sy * sinP + rz1 * cosP;

        const perspective = 3.6 / (3.6 - rz * 0.75);
        return {
            x: cx + this.panX + rx * R * perspective,
            y: cy + this.panY - ry * R * perspective,
            depth: rz
        };
    }

    draw() {
        if (!this.canvas || !this.ctx) return;
        const ctx = this.ctx;
        const dpr = window.devicePixelRatio || 1;
        const rect = this.canvas.getBoundingClientRect();
        const width = Math.max(320, Math.floor(rect.width || 480));
        const height = Math.max(300, Math.floor(rect.height || 380));

        if (this.canvas.width !== width * dpr || this.canvas.height !== height * dpr) {
            this.canvas.width = width * dpr;
            this.canvas.height = height * dpr;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const colors = getThemeColors();
        const cx = width / 2;
        const cy = height / 2;
        const R = Math.min(width, height) * 0.34 * this.zoom;

        // Outer subtle sphere silhouette
        const grad = ctx.createRadialGradient(cx + this.panX - R * 0.25, cy + this.panY - R * 0.25, R * 0.1, cx + this.panX, cy + this.panY, R * 1.05);
        grad.addColorStop(0, "rgba(85, 166, 255, 0.14)");
        grad.addColorStop(1, "rgba(149, 117, 255, 0.03)");
        ctx.beginPath();
        ctx.arc(cx + this.panX, cy + this.panY, R * 1.02, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle = "rgba(149, 117, 255, 0.28)";
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Latitude rings (including equator)
        const latitudes = [-0.5, 0, 0.5];
        latitudes.forEach((lat) => {
            const z0 = lat;
            const rLat = Math.sqrt(1 - z0 * z0);
            ctx.beginPath();
            for (let i = 0; i <= 72; i++) {
                const a = (i / 72) * Math.PI * 2;
                const pt = this._project(rLat * Math.cos(a), rLat * Math.sin(a), z0, cx, cy, R);
                if (i === 0) ctx.moveTo(pt.x, pt.y);
                else ctx.lineTo(pt.x, pt.y);
            }
            ctx.strokeStyle = lat === 0 ? "rgba(80, 216, 233, 0.45)" : "rgba(159, 177, 220, 0.14)";
            ctx.lineWidth = lat === 0 ? 1.4 : 0.8;
            ctx.stroke();
        });

        // Longitude meridians
        for (let m = 0; m < 4; m++) {
            const phi = (m * Math.PI) / 4;
            ctx.beginPath();
            for (let i = 0; i <= 72; i++) {
                const theta = (i / 72) * Math.PI * 2;
                const pt = this._project(
                    Math.sin(theta) * Math.cos(phi),
                    Math.sin(theta) * Math.sin(phi),
                    Math.cos(theta),
                    cx,
                    cy,
                    R
                );
                if (i === 0) ctx.moveTo(pt.x, pt.y);
                else ctx.lineTo(pt.x, pt.y);
            }
            ctx.strokeStyle = "rgba(159, 177, 220, 0.14)";
            ctx.lineWidth = 0.8;
            ctx.stroke();
        }

        // Coordinate Axes X, Y, Z
        const origin = this._project(0, 0, 0, cx, cy, R);
        const axes = [
            { vec: [1.22, 0, 0], neg: [-1.15, 0, 0], label: "+X |+⟩", negLabel: "-X |-⟩", color: colors.blue },
            { vec: [0, 1.22, 0], neg: [0, -1.15, 0], label: "+Y |i+⟩", negLabel: "-Y |i-⟩", color: colors.cyan },
            { vec: [0, 0, 1.22], neg: [0, 0, -1.18], label: "+Z |0⟩", negLabel: "-Z |1⟩", color: colors.primary }
        ];

        axes.forEach((ax) => {
            const p1 = this._project(...ax.neg, cx, cy, R);
            const p2 = this._project(...ax.vec, cx, cy, R);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.strokeStyle = ax.color;
            ctx.globalAlpha = 0.55;
            ctx.lineWidth = 1.2;
            ctx.setLineDash([4, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;

            ctx.fillStyle = colors.textSecondary;
            ctx.font = "600 11px 'Space Grotesk', sans-serif";
            ctx.fillText(ax.label, p2.x + 5, p2.y + 4);
            ctx.fillText(ax.negLabel, p1.x - 24, p1.y + 12);
        });

        // Equatorial projection line for state vector
        const tip = this._project(this.currentVec.x, this.currentVec.y, this.currentVec.z, cx, cy, R);
        const xyProj = this._project(this.currentVec.x, this.currentVec.y, 0, cx, cy, R);

        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(xyProj.x, xyProj.y);
        ctx.lineTo(tip.x, tip.y);
        ctx.strokeStyle = "rgba(80, 216, 233, 0.35)";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);

        // State vector arrow
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(tip.x, tip.y);
        ctx.strokeStyle = colors.cyan;
        ctx.lineWidth = 3.2;
        ctx.stroke();

        // Arrowhead / state point
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = colors.cyan;
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // Origin dot
        ctx.beginPath();
        ctx.arc(origin.x, origin.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = colors.text;
        ctx.fill();
    }
}
