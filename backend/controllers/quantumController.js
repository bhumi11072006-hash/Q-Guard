/**
 * Q-Guard - Quantum Platform Controller
 * Handles Circuit Studio, Noise Analyzer, Error Correction Lab,
 * Unified Experiment History, Reliability, Resource Benchmarking, and Settings.
 * Enforces strict per-workspace / per-user owner_key isolation.
 */

const {
    dbType,
    initializeDatabase,
    queryAll,
    queryOne,
    execute,
    insertAndGetId,
    withTransaction
} = require("../database");

const ALLOWED_GATES = ["i", "id", "x", "y", "z", "h", "s", "t", "rx", "ry", "rz", "cx", "cnot", "cz", "swap"];
const ALLOWED_NOISE = [
    "bit_flip",
    "phase_flip",
    "bit_phase_flip",
    "depolarizing",
    "amplitude_damping",
    "phase_damping"
];

const DEFAULT_SETTINGS = {
    theme: "dark",
    defaultShots: 1024,
    defaultQubits: 2,
    autoSaveExperiments: true,
    showEducationalTips: true
};

function getEngineURL() {
    return process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";
}

function parseJSON(value, fallback = null) {
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
}

function toNullableNumber(val) {
    if (val === null || val === undefined || val === "") return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

function validateCircuitPayload(body) {
    const numQubits = Number(body.numQubits ?? 1);
    const gates = Array.isArray(body.gates) ? body.gates : [];
    const shots = Number(body.shots ?? 1024);

    if (!Number.isInteger(numQubits) || numQubits < 1 || numQubits > 5) {
        return { error: "numQubits must be an integer between 1 and 5." };
    }
    if (!Number.isInteger(shots) || shots < 1 || shots > 20000) {
        return { error: "shots must be an integer between 1 and 20000." };
    }
    if (gates.length > 200) {
        return { error: "Circuit cannot exceed 200 gates." };
    }

    for (const g of gates) {
        if (!g || typeof g !== "object") {
            return { error: "Each gate must be a valid instruction object." };
        }
        const gateName = String(g.gate || "").toLowerCase();
        if (!ALLOWED_GATES.includes(gateName)) {
            return { error: `Unsupported gate '${gateName}'.` };
        }
    }

    return { numQubits, gates, shots };
}

async function callPythonEngine(path, payload) {
    const engineURL = getEngineURL();
    let response;
    try {
        response = await fetch(`${engineURL}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(60000)
        });
    } catch {
        const error = new Error("Quantum engine is unavailable. Start the Python engine first.");
        error.statusCode = 503;
        throw error;
    }

    const text = await response.text();
    const json = parseJSON(text, null);

    if (!response.ok) {
        const detail = json?.detail || json?.message || "Quantum engine failed to process the request.";
        const error = new Error(detail);
        error.statusCode = response.status >= 400 && response.status < 500 ? 400 : 502;
        throw error;
    }

    return json;
}

function formatExperimentRow(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        qubit_count: Number(row.qubit_count),
        gate_count: Number(row.gate_count || 0),
        circuit_depth: Number(row.circuit_depth || 0),
        single_qubit_gates: Number(row.single_qubit_gates || 0),
        two_qubit_gates: Number(row.two_qubit_gates || 0),
        noise_probability: Number(row.noise_probability || 0),
        target_qubit: Number(row.target_qubit || 0),
        shots: Number(row.shots || 1024),
        fidelity: toNullableNumber(row.fidelity),
        unencoded_fidelity: toNullableNumber(row.unencoded_fidelity),
        recovery_success_rate: toNullableNumber(row.recovery_success_rate),
        logical_error_rate: toNullableNumber(row.logical_error_rate),
        execution_time_ms: Number(row.execution_time_ms || 0),
        memory_mb: Number(row.memory_mb || 0),
        gate_sequence: parseJSON(row.gate_sequence_json, []),
        measurement_distribution: parseJSON(row.measurement_distribution_json, {}),
        error_correction: parseJSON(row.error_correction_json, {}),
        results: parseJSON(row.results_json, {})
    };
}

async function saveExperimentRecord(ownerKey, record) {
    return insertAndGetId(
        `INSERT INTO experiments (
            owner_key, name, experiment_type, circuit_id, code_type,
            qubit_count, gate_count, circuit_depth, single_qubit_gates, two_qubit_gates,
            gate_sequence_json, noise_model, noise_probability, noise_scope, initial_state, target_qubit, shots,
            fidelity, unencoded_fidelity, recovery_success_rate, logical_error_rate,
            execution_time_ms, memory_mb, simulation_method,
            measurement_distribution_json, error_correction_json, results_json, notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            ownerKey,
            record.name,
            record.experiment_type,
            record.circuit_id ?? null,
            record.code_type ?? "",
            record.qubit_count,
            record.gate_count ?? 0,
            record.circuit_depth ?? 0,
            record.single_qubit_gates ?? 0,
            record.two_qubit_gates ?? 0,
            JSON.stringify(record.gate_sequence ?? []),
            record.noise_model ?? "none",
            record.noise_probability ?? 0,
            record.noise_scope ?? "none",
            record.initial_state ?? "0",
            record.target_qubit ?? 0,
            record.shots ?? 1024,
            record.fidelity ?? null,
            record.unencoded_fidelity ?? null,
            record.recovery_success_rate ?? null,
            record.logical_error_rate ?? null,
            record.execution_time_ms ?? 0,
            record.memory_mb ?? 0,
            record.simulation_method ?? "",
            JSON.stringify(record.measurement_distribution ?? {}),
            JSON.stringify(record.error_correction ?? {}),
            JSON.stringify(record.results ?? {}),
            record.notes ?? ""
        ]
    );
}

// POST /api/circuits/simulate
async function simulateCircuit(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const body = req.body || {};
        const validated = validateCircuitPayload(body);
        if (validated.error) {
            return res.status(400).json({ success: false, message: validated.error });
        }

        const result = await callPythonEngine("/circuit/simulate", validated);
        const autoSave = body.autoSave !== false;
        let experimentId = null;

        if (autoSave) {
            const info = result.circuit_info || {};
            const name =
                typeof body.name === "string" && body.name.trim()
                    ? body.name.trim().slice(0, 120)
                    : `Circuit Studio (${validated.numQubits}Q, ${info.total_gates || 0} gates)`;

            experimentId = await saveExperimentRecord(ownerKey, {
                name,
                experiment_type: body.experimentType === "playground" ? "playground" : "circuit",
                code_type: body.preset || "custom_circuit",
                qubit_count: validated.numQubits,
                gate_count: info.total_gates || 0,
                circuit_depth: info.depth || 0,
                single_qubit_gates: info.single_qubit_gates || 0,
                two_qubit_gates: info.two_qubit_gates || 0,
                gate_sequence: validated.gates,
                noise_model: "none",
                noise_probability: 0,
                noise_scope: "ideal",
                shots: validated.shots,
                fidelity: null,
                unencoded_fidelity: null,
                recovery_success_rate: null,
                logical_error_rate: null,
                execution_time_ms: result.execution_time_ms || 0,
                memory_mb: result.memory_mb || 0,
                simulation_method: result.simulation_method || "exact_statevector",
                measurement_distribution: result.measurement_probabilities || {},
                results: result,
                notes: body.notes || ""
            });
        }

        return res.json({
            success: true,
            message: "Circuit simulated successfully.",
            experimentId,
            result
        });
    } catch (error) {
        const status = error.statusCode || 500;
        if (status >= 500) console.error("Circuit simulate error:", error.message);
        return res.status(status).json({
            success: false,
            message: error.message || "Unable to simulate circuit."
        });
    }
}

// POST /api/circuits/import-qasm
async function importQasmCircuit(req, res) {
    try {
        const qasm = req.body?.qasm;
        if (typeof qasm !== "string" || !qasm.trim()) {
            return res.status(400).json({ success: false, message: "OpenQASM 2.0 code is required." });
        }
        if (qasm.length > 25000) {
            return res.status(400).json({ success: false, message: "OpenQASM input exceeds 25 KB limit." });
        }

        const result = await callPythonEngine("/circuit/import-qasm", { qasm });
        return res.json({
            success: true,
            message: "OpenQASM 2.0 imported successfully.",
            ...result
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || "Unable to import OpenQASM circuit."
        });
    }
}

// GET /api/circuits
async function getCircuits(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const rows = await queryAll(
            "SELECT * FROM circuits WHERE owner_key = ? ORDER BY id DESC LIMIT 100",
            [ownerKey]
        );
        const circuits = rows.map((row) => ({
            ...row,
            id: Number(row.id),
            num_qubits: Number(row.num_qubits),
            depth: Number(row.depth || 0),
            gate_count: Number(row.gate_count || 0),
            single_qubit_gates: Number(row.single_qubit_gates || 0),
            two_qubit_gates: Number(row.two_qubit_gates || 0),
            gates: parseJSON(row.gates_json, [])
        }));
        return res.json({ success: true, circuits });
    } catch (error) {
        console.error("Get circuits error:", error);
        return res.status(500).json({ success: false, message: "Unable to load saved circuits." });
    }
}

// POST /api/circuits
async function saveCircuit(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const body = req.body || {};
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) {
            return res.status(400).json({ success: false, message: "Circuit name is required." });
        }

        const validated = validateCircuitPayload(body);
        if (validated.error) {
            return res.status(400).json({ success: false, message: validated.error });
        }

        const twoQ = validated.gates.filter((g) => ["cx", "cnot", "cz", "swap"].includes(String(g.gate).toLowerCase())).length;
        const oneQ = validated.gates.length - twoQ;
        const maxCol = validated.gates.reduce((m, g) => Math.max(m, Number(g.column || 0) + 1), 0);

        const id = await insertAndGetId(
            `INSERT INTO circuits (owner_key, name, description, num_qubits, gates_json, qasm2, depth, gate_count, single_qubit_gates, two_qubit_gates)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                ownerKey,
                name.slice(0, 120),
                String(body.description || "").slice(0, 500),
                validated.numQubits,
                JSON.stringify(validated.gates),
                String(body.qasm2 || ""),
                Number(body.depth ?? maxCol),
                validated.gates.length,
                oneQ,
                twoQ
            ]
        );

        const row = await queryOne("SELECT * FROM circuits WHERE id = ? AND owner_key = ?", [id, ownerKey]);
        return res.status(201).json({
            success: true,
            message: "Circuit saved successfully.",
            circuit: {
                ...row,
                id: Number(row.id),
                num_qubits: Number(row.num_qubits),
                gates: parseJSON(row.gates_json, [])
            }
        });
    } catch (error) {
        console.error("Save circuit error:", error);
        return res.status(500).json({ success: false, message: "Unable to save circuit." });
    }
}

// DELETE /api/circuits/:id
async function deleteCircuit(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: "Valid circuit ID is required." });
        }
        const result = await execute("DELETE FROM circuits WHERE id = ? AND owner_key = ?", [id, ownerKey]);
        if (result.changes === 0) {
            return res.status(404).json({ success: false, message: "Circuit not found." });
        }
        return res.json({ success: true, message: "Circuit deleted.", deletedId: id });
    } catch (error) {
        console.error("Delete circuit error:", error);
        return res.status(500).json({ success: false, message: "Unable to delete circuit." });
    }
}

// POST /api/noise/analyze
async function analyzeNoise(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const body = req.body || {};
        const validated = validateCircuitPayload(body);
        if (validated.error) {
            return res.status(400).json({ success: false, message: validated.error });
        }

        const noiseType = body.noiseType || "bit_flip";
        const errorProbability = Number(body.errorProbability ?? 0.1);
        const noiseEnabled = body.noiseEnabled !== false;
        const noiseApplication = body.noiseApplication === "gate_level" ? "gate_level" : "channel_layer";
        const affectedQubits = Array.isArray(body.affectedQubits)
            ? body.affectedQubits.map(Number)
            : null;

        if (!ALLOWED_NOISE.includes(noiseType)) {
            return res.status(400).json({
                success: false,
                message: `Invalid noise model. Allowed: ${ALLOWED_NOISE.join(", ")}.`
            });
        }

        if (!Number.isFinite(errorProbability) || errorProbability < 0 || errorProbability > 1) {
            return res.status(400).json({
                success: false,
                message: "Error probability must be between 0 and 1."
            });
        }

        const result = await callPythonEngine("/noise/analyze", {
            numQubits: validated.numQubits,
            gates: validated.gates,
            noiseType,
            errorProbability,
            affectedQubits,
            shots: validated.shots,
            noiseEnabled,
            noiseApplication
        });

        const affectedQubitsStr = affectedQubits ? affectedQubits.join(",") : "";
        let experimentId = null;
        if (body.autoSave !== false) {
            const info = result.circuit_info || {};
            const name =
                typeof body.name === "string" && body.name.trim()
                    ? body.name.trim().slice(0, 120)
                    : `Noise Analysis: ${noiseType.replaceAll("_", " ")} (${Math.round((noiseEnabled ? errorProbability : 0) * 100)}%)`;

            experimentId = await saveExperimentRecord(ownerKey, {
                name,
                experiment_type: "noise",
                code_type: body.preset || "noise_analysis",
                qubit_count: validated.numQubits,
                gate_count: info.total_gates || 0,
                circuit_depth: info.depth || 0,
                single_qubit_gates: info.single_qubit_gates || 0,
                two_qubit_gates: info.two_qubit_gates || 0,
                gate_sequence: validated.gates,
                noise_model: noiseEnabled ? noiseType : "none",
                noise_probability: noiseEnabled ? errorProbability : 0,
                noise_scope: affectedQubits && affectedQubits.length < validated.numQubits ? `single/subset (${affectedQubitsStr})` : "all",
                initial_state: "0",
                target_qubit: affectedQubits?.[0] ?? 0,
                shots: validated.shots,
                fidelity: result.state_fidelity,
                unencoded_fidelity: null,
                recovery_success_rate: null,
                logical_error_rate: null,
                execution_time_ms: result.execution_time_ms || 0,
                memory_mb: result.memory_mb || 0,
                simulation_method: result.simulation_method || "exact_density_matrix",
                measurement_distribution: result.noisy_shot_probabilities || {},
                results: result,
                notes: result.assumptions || ""
            });
        }

        return res.json({
            success: true,
            message: "Noise analysis completed.",
            experimentId,
            result
        });
    } catch (error) {
        const status = error.statusCode || 500;
        if (status >= 500) console.error("Noise analyze error:", error.message);
        return res.status(status).json({
            success: false,
            message: error.message || "Unable to complete noise analysis."
        });
    }
}

// POST /api/qec/step-lab
async function runQecLab(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const body = req.body || {};
        const codeType = body.codeType || "bit_flip";
        const initialState = body.initialState || "0";
        const errorType = body.errorType || "X";
        const targetQubit = Number(body.targetQubit ?? 0);
        const applyRecovery = body.applyRecovery !== false;

        if (!["bit_flip", "phase_flip", "shor"].includes(codeType)) {
            return res.status(400).json({ success: false, message: "codeType must be 'bit_flip', 'phase_flip', or 'shor'." });
        }
        if (!["0", "1", "+", "-"].includes(initialState)) {
            return res.status(400).json({ success: false, message: "initialState must be 0, 1, +, or -." });
        }
        if (!["none", "X", "Z", "Y"].includes(errorType)) {
            return res.status(400).json({ success: false, message: "errorType must be none, X, Z, or Y." });
        }
        const maxQubit = codeType === "shor" ? 8 : 2;
        if (!Number.isInteger(targetQubit) || targetQubit < 0 || targetQubit > maxQubit) {
            return res.status(400).json({ success: false, message: `targetQubit must be between 0 and ${maxQubit} for ${codeType}.` });
        }

        const result = await callPythonEngine("/qec/step-lab", {
            codeType,
            initialState,
            errorType,
            targetQubit,
            applyRecovery
        });

        let experimentId = null;
        if (body.saveExperiment === true) {
            const evalStage = result.stages?.["9_evaluation"] || {};
            const recoveryStage = result.stages?.["7_recovery_operation"] || {};
            const fidelity = Number(evalStage.fidelity ?? 0);
            const recoveryAttempted = recoveryStage.applied === true;
            experimentId = await saveExperimentRecord(ownerKey, {
                name: `QEC Lab: ${codeType.replaceAll("_", " ")} (${errorType} on q${targetQubit})`,
                experiment_type: "qec_lab",
                code_type: codeType,
                qubit_count: codeType === "shor" ? 11 : 5,
                gate_count: codeType === "shor" ? 42 : codeType === "bit_flip" ? 12 : 20,
                circuit_depth: codeType === "shor" ? 18 : 9,
                single_qubit_gates: codeType === "shor" ? 10 : 6,
                two_qubit_gates: codeType === "shor" ? 32 : 8,
                noise_model: errorType === "X" ? "bit_flip" : errorType === "Z" ? "phase_flip" : errorType === "Y" ? "bit_phase_flip" : "none",
                noise_probability: errorType === "none" ? 0 : 1,
                noise_scope: "single",
                initial_state: initialState,
                target_qubit: targetQubit,
                shots: 256,
                fidelity,
                unencoded_fidelity: null,
                recovery_success_rate: recoveryAttempted ? (evalStage.recovery_success ? 1.0 : 0.0) : null,
                logical_error_rate: 1.0 - fidelity,
                simulation_method: "exact_density_matrix_step_lab",
                error_correction: result.stages,
                results: result,
                notes: evalStage.summary || ""
            });
        }

        return res.json({
            success: true,
            message: "QEC Lab evaluation completed.",
            experimentId,
            result
        });
    } catch (error) {
        const status = error.statusCode || 500;
        if (status >= 500) console.error("QEC Lab error:", error.message);
        return res.status(status).json({
            success: false,
            message: error.message || "Unable to run QEC Lab."
        });
    }
}

// GET /api/experiments
async function getExperiments(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const { q, type, codeType, noiseModel, sort } = req.query || {};
        const parsedLimit = Number(req.query?.limit);
        const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 && parsedLimit <= 500 ? parsedLimit : 200;

        const conditions = ["owner_key = ?"];
        const params = [ownerKey];

        if (type && ["circuit", "noise", "qec", "qec_lab", "playground"].includes(type)) {
            conditions.push("experiment_type = ?");
            params.push(type);
        }
        if (codeType) {
            conditions.push("code_type = ?");
            params.push(String(codeType));
        }
        if (noiseModel) {
            conditions.push("noise_model = ?");
            params.push(String(noiseModel));
        }
        if (q && String(q).trim()) {
            const pattern = `%${String(q).trim()}%`;
            conditions.push("(LOWER(name) LIKE LOWER(?) OR LOWER(code_type) LIKE LOWER(?) OR LOWER(noise_model) LIKE LOWER(?) OR LOWER(notes) LIKE LOWER(?))");
            params.push(pattern, pattern, pattern, pattern);
        }

        const whereClause = `WHERE ${conditions.join(" AND ")}`;
        let orderBy = "ORDER BY id DESC";
        if (sort === "oldest") orderBy = "ORDER BY id ASC";
        else if (sort === "fidelity_desc") orderBy = "ORDER BY COALESCE(fidelity, -1) DESC, id DESC";
        else if (sort === "fidelity_asc") orderBy = "ORDER BY COALESCE(fidelity, 2) ASC, id DESC";

        params.push(limit);

        const rows = await queryAll(`SELECT * FROM experiments ${whereClause} ${orderBy} LIMIT ?`, params);
        return res.json({
            success: true,
            total: rows.length,
            experiments: rows.map(formatExperimentRow)
        });
    } catch (error) {
        console.error("Get experiments error:", error);
        return res.status(500).json({ success: false, message: "Unable to load experiments." });
    }
}

// GET /api/experiments/:id
async function getExperimentById(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: "Valid experiment ID is required." });
        }
        const row = await queryOne("SELECT * FROM experiments WHERE id = ? AND owner_key = ?", [id, ownerKey]);
        if (!row) {
            return res.status(404).json({ success: false, message: "Experiment not found." });
        }
        return res.json({ success: true, experiment: formatExperimentRow(row) });
    } catch (error) {
        console.error("Get experiment error:", error);
        return res.status(500).json({ success: false, message: "Unable to load experiment." });
    }
}

// PATCH /api/experiments/:id
async function updateExperiment(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: "Valid experiment ID is required." });
        }

        const existing = await queryOne("SELECT * FROM experiments WHERE id = ? AND owner_key = ?", [id, ownerKey]);
        if (!existing) {
            return res.status(404).json({ success: false, message: "Experiment not found." });
        }

        const name = typeof req.body?.name === "string" && req.body.name.trim()
            ? req.body.name.trim().slice(0, 120)
            : existing.name;
        const notes = typeof req.body?.notes === "string"
            ? req.body.notes.slice(0, 1000)
            : existing.notes;

        await execute(
            `UPDATE experiments
             SET name = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND owner_key = ?`,
            [name, notes, id, ownerKey]
        );

        const updated = await queryOne("SELECT * FROM experiments WHERE id = ? AND owner_key = ?", [id, ownerKey]);
        return res.json({
            success: true,
            message: "Experiment updated.",
            experiment: formatExperimentRow(updated)
        });
    } catch (error) {
        console.error("Update experiment error:", error);
        return res.status(500).json({ success: false, message: "Unable to update experiment." });
    }
}

// DELETE /api/experiments/:id
async function deleteExperiment(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: "Valid experiment ID is required." });
        }

        const deleted = await withTransaction(async (tx) => {
            const row = await tx.queryOne(
                "SELECT legacy_simulation_id FROM experiments WHERE id = ? AND owner_key = ?",
                [id, ownerKey]
            );
            if (!row) return 0;
            const resDel = await tx.execute("DELETE FROM experiments WHERE id = ? AND owner_key = ?", [id, ownerKey]);
            if (row.legacy_simulation_id) {
                await tx.execute("DELETE FROM simulations WHERE id = ? AND owner_key = ?", [row.legacy_simulation_id, ownerKey]);
            }
            return resDel.changes;
        });

        if (deleted === 0) {
            return res.status(404).json({ success: false, message: "Experiment not found." });
        }
        return res.json({ success: true, message: "Experiment deleted.", deletedId: id });
    } catch (error) {
        console.error("Delete experiment error:", error);
        return res.status(500).json({ success: false, message: "Unable to delete experiment." });
    }
}

// DELETE /api/experiments
async function clearAllExperiments(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const deletedCount = await withTransaction(async (tx) => {
            const expRes = await tx.execute("DELETE FROM experiments WHERE owner_key = ?", [ownerKey]);
            const simRes = await tx.execute("DELETE FROM simulations WHERE owner_key = ?", [ownerKey]);
            return Math.max(expRes.changes, simRes.changes);
        });
        return res.json({
            success: true,
            message: "All experiment history cleared.",
            deletedCount
        });
    } catch (error) {
        console.error("Clear experiments error:", error);
        return res.status(500).json({ success: false, message: "Unable to clear experiment history." });
    }
}

// GET /api/reliability
async function getReliabilityAnalysis(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const rawSummary = await queryOne(
            `SELECT
                COUNT(*) AS total_experiments,
                COUNT(fidelity) AS valid_fidelity_count,
                COUNT(recovery_success_rate) AS qec_recovery_attempts_count,
                AVG(fidelity) AS average_fidelity,
                AVG(CASE WHEN (noise_model = 'none' OR noise_probability = 0) AND fidelity IS NOT NULL THEN fidelity END) AS ideal_average_fidelity,
                AVG(CASE WHEN noise_model != 'none' AND noise_probability > 0 AND fidelity IS NOT NULL THEN fidelity END) AS noisy_average_fidelity,
                AVG(CASE WHEN noise_model != 'none' AND noise_probability > 0 AND fidelity IS NOT NULL THEN 1.0 - fidelity END) AS average_noisy_fidelity_drop,
                AVG(CASE WHEN noise_model != 'none' AND noise_probability > 0 AND experiment_type IN ('noise', 'qec') THEN noise_probability END) AS average_error_probability,
                AVG(recovery_success_rate) AS average_recovery_success_rate,
                AVG(CASE WHEN experiment_type IN ('qec', 'qec_lab') THEN logical_error_rate END) AS average_logical_error_rate,
                SUM(CASE WHEN fidelity IS NOT NULL AND fidelity >= 0.85 THEN 1 ELSE 0 END) AS high_fidelity_count,
                SUM(CASE WHEN fidelity IS NOT NULL AND fidelity < 0.5 THEN 1 ELSE 0 END) AS failed_count,
                SUM(gate_count) AS total_gates_executed,
                SUM(single_qubit_gates) AS total_1q_gates,
                SUM(two_qubit_gates) AS total_2q_gates
            FROM experiments
            WHERE owner_key = ?`,
            [ownerKey]
        );

        const summary = {
            total_experiments: Number(rawSummary?.total_experiments || 0),
            valid_fidelity_count: Number(rawSummary?.valid_fidelity_count || 0),
            qec_recovery_attempts_count: Number(rawSummary?.qec_recovery_attempts_count || 0),
            average_fidelity: toNullableNumber(rawSummary?.average_fidelity),
            ideal_average_fidelity: toNullableNumber(rawSummary?.ideal_average_fidelity),
            noisy_average_fidelity: toNullableNumber(rawSummary?.noisy_average_fidelity),
            average_noisy_fidelity_drop: toNullableNumber(rawSummary?.average_noisy_fidelity_drop),
            average_error_probability: toNullableNumber(rawSummary?.average_error_probability),
            average_recovery_success_rate: toNullableNumber(rawSummary?.average_recovery_success_rate),
            average_logical_error_rate: toNullableNumber(rawSummary?.average_logical_error_rate),
            high_fidelity_count: Number(rawSummary?.high_fidelity_count || 0),
            failed_count: Number(rawSummary?.failed_count || 0),
            total_gates_executed: Number(rawSummary?.total_gates_executed || 0),
            total_1q_gates: Number(rawSummary?.total_1q_gates || 0),
            total_2q_gates: Number(rawSummary?.total_2q_gates || 0)
        };

        const byNoise = (await queryAll(
            `SELECT
                noise_model,
                COUNT(*) AS count,
                AVG(fidelity) AS average_fidelity,
                AVG(noise_probability) AS average_probability,
                AVG(CASE WHEN experiment_type IN ('qec', 'qec_lab') THEN logical_error_rate END) AS average_error_rate
            FROM experiments
            WHERE owner_key = ?
            GROUP BY noise_model
            ORDER BY count DESC`,
            [ownerKey]
        )).map((n) => ({
            ...n,
            count: Number(n.count),
            average_fidelity: toNullableNumber(n.average_fidelity),
            average_probability: toNullableNumber(n.average_probability),
            average_error_rate: toNullableNumber(n.average_error_rate)
        }));

        const byCode = (await queryAll(
            `SELECT
                code_type,
                experiment_type,
                COUNT(*) AS count,
                AVG(fidelity) AS average_fidelity,
                AVG(unencoded_fidelity) AS average_unencoded_fidelity,
                AVG(recovery_success_rate) AS average_recovery_rate
            FROM experiments
            WHERE owner_key = ?
            GROUP BY code_type, experiment_type
            ORDER BY count DESC`,
            [ownerKey]
        )).map((c) => ({
            ...c,
            count: Number(c.count),
            average_fidelity: toNullableNumber(c.average_fidelity),
            average_unencoded_fidelity: toNullableNumber(c.average_unencoded_fidelity),
            average_recovery_rate: toNullableNumber(c.average_recovery_rate)
        }));

        const trendRows = await queryAll(
            `SELECT
                id,
                name,
                experiment_type,
                code_type,
                noise_model,
                noise_probability,
                fidelity,
                unencoded_fidelity,
                recovery_success_rate,
                created_at
            FROM experiments
            WHERE owner_key = ?
            ORDER BY id DESC
            LIMIT 30`,
            [ownerKey]
        );
        const trend = trendRows.reverse().map((t) => ({
            ...t,
            id: Number(t.id),
            noise_probability: Number(t.noise_probability || 0),
            fidelity: toNullableNumber(t.fidelity),
            unencoded_fidelity: toNullableNumber(t.unencoded_fidelity),
            recovery_success_rate: toNullableNumber(t.recovery_success_rate)
        }));

        const validFidelityCount = summary.valid_fidelity_count;
        const successRate = validFidelityCount > 0 ? summary.high_fidelity_count / validFidelityCount : null;
        const failureRate = validFidelityCount > 0 ? summary.failed_count / validFidelityCount : null;

        let noiseImpact = null;
        if (summary.ideal_average_fidelity != null && summary.noisy_average_fidelity != null) {
            noiseImpact = Math.max(0, summary.ideal_average_fidelity - summary.noisy_average_fidelity);
        } else if (summary.average_noisy_fidelity_drop != null) {
            noiseImpact = Math.max(0, summary.average_noisy_fidelity_drop);
        }

        return res.json({
            success: true,
            summary: {
                ...summary,
                successful_experiment_rate: successRate,
                simulation_failure_rate: failureRate,
                noise_impact: noiseImpact,
                ideal_reference_fidelity:
                    summary.ideal_average_fidelity != null
                        ? summary.ideal_average_fidelity
                        : summary.noisy_average_fidelity != null
                            ? 1.0
                            : null
            },
            byNoise,
            byCode,
            trend,
            definitions: {
                qec_fidelity: "Measurement-based logical state survival probability (shots decoded to expected logical state).",
                qec_recovery_rate: "Successful logical recoveries divided by shots where a non-trivial syndrome triggered correction.",
                noise_analyzer_fidelity: "Exact Uhlmann-Jozsa mixed-state fidelity F(ρ_ideal, ρ_noisy) from Qiskit DensityMatrix.",
                successful_experiment_threshold: "Valid fidelity runs achieving fidelity ≥ 85%; failure rate counts valid fidelity runs < 50%."
            }
        });
    } catch (error) {
        console.error("Reliability error:", error);
        return res.status(500).json({ success: false, message: "Unable to compute reliability metrics." });
    }
}

// GET /api/resources
async function getResourceAnalysis(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const rawRows = await queryAll(
            `SELECT
                id,
                name,
                experiment_type,
                code_type,
                qubit_count,
                gate_count,
                circuit_depth,
                single_qubit_gates,
                two_qubit_gates,
                gate_sequence_json,
                noise_model,
                shots,
                execution_time_ms,
                memory_mb,
                simulation_method,
                results_json,
                created_at
            FROM experiments
            WHERE owner_key = ?
            ORDER BY id DESC
            LIMIT 50`,
            [ownerKey]
        );

        const gateTypeTotals = {};
        const benchmarks = rawRows.map((row) => {
            const parsedResults = parseJSON(row.results_json, {});
            const gateCounts = parsedResults?.circuit_info?.gate_counts || {};
            const gateTypes = {};
            let hasCounts = false;
            for (const [k, v] of Object.entries(gateCounts)) {
                if (["barrier", "measure", "reset"].includes(k)) continue;
                const count = Number(v || 0);
                if (count > 0) {
                    gateTypes[k.toUpperCase()] = count;
                    gateTypeTotals[k.toUpperCase()] = (gateTypeTotals[k.toUpperCase()] || 0) + count;
                    hasCounts = true;
                }
            }
            if (!hasCounts) {
                const seq = parseJSON(row.gate_sequence_json, []);
                for (const g of seq) {
                    const name = String(g.gate || "").toUpperCase();
                    if (!name) continue;
                    gateTypes[name] = (gateTypes[name] || 0) + 1;
                    gateTypeTotals[name] = (gateTypeTotals[name] || 0) + 1;
                }
            }

            const n = Math.max(1, Number(row.qubit_count || 1));
            const svBytes = 16 * (2 ** Math.min(n, 20));
            const dmBytes = 16 * (4 ** Math.min(n, 14));
            const { gate_sequence_json, results_json, ...rest } = row;
            return {
                ...rest,
                id: Number(row.id),
                qubit_count: Number(row.qubit_count),
                gate_count: Number(row.gate_count || 0),
                circuit_depth: Number(row.circuit_depth || 0),
                single_qubit_gates: Number(row.single_qubit_gates || 0),
                two_qubit_gates: Number(row.two_qubit_gates || 0),
                shots: Number(row.shots || 1024),
                execution_time_ms: Number(row.execution_time_ms || 0),
                memory_mb: Number(row.memory_mb || 0),
                gate_types: gateTypes,
                estimated_statevector_bytes: svBytes,
                estimated_density_matrix_bytes: dmBytes,
                estimated_complexity_score: Number(row.circuit_depth || 0) * n + Number(row.two_qubit_gates || 0) * 2
            };
        });

        const rawAgg = await queryOne(
            `SELECT
                COUNT(*) AS total_runs,
                AVG(qubit_count) AS avg_qubits,
                MAX(qubit_count) AS max_qubits,
                AVG(gate_count) AS avg_gates,
                AVG(circuit_depth) AS avg_depth,
                AVG(execution_time_ms) AS avg_execution_ms,
                AVG(CASE WHEN noise_model = 'none' OR noise_probability = 0 THEN execution_time_ms END) AS avg_ideal_ms,
                AVG(CASE WHEN noise_model != 'none' AND noise_probability > 0 THEN execution_time_ms END) AS avg_noisy_ms,
                MAX(memory_mb) AS peak_memory_mb
            FROM experiments
            WHERE owner_key = ?`,
            [ownerKey]
        );

        const aggregates = {
            total_runs: Number(rawAgg?.total_runs || 0),
            avg_qubits: toNullableNumber(rawAgg?.avg_qubits),
            max_qubits: toNullableNumber(rawAgg?.max_qubits),
            avg_gates: toNullableNumber(rawAgg?.avg_gates),
            avg_depth: toNullableNumber(rawAgg?.avg_depth),
            avg_execution_ms: toNullableNumber(rawAgg?.avg_execution_ms),
            avg_ideal_ms: toNullableNumber(rawAgg?.avg_ideal_ms),
            avg_noisy_ms: toNullableNumber(rawAgg?.avg_noisy_ms),
            peak_memory_mb: toNullableNumber(rawAgg?.peak_memory_mb)
        };

        let engineInfo = null;
        try {
            const resp = await fetch(`${getEngineURL()}/system/info`, {
                signal: AbortSignal.timeout(2500)
            });
            if (resp.ok) engineInfo = await resp.json();
        } catch {
            engineInfo = null;
        }

        return res.json({
            success: true,
            aggregates,
            gateTypeTotals,
            benchmarks,
            engineInfo,
            disclaimer:
                "Execution time (perf_counter) and RSS memory (ru_maxrss) are MEASURED classical Qiskit Aer simulator metrics on this host. Statevector/DensityMatrix sizes (16·2^N / 16·4^N bytes) and complexity scores are ESTIMATED theoretical bounds—NOT physical quantum hardware execution metrics."
        });
    } catch (error) {
        console.error("Resources error:", error);
        return res.status(500).json({ success: false, message: "Unable to load resource benchmarks." });
    }
}

// GET /api/settings
async function getSettings(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const rows = await queryAll(
            "SELECT key, value FROM app_settings WHERE owner_key = ?",
            [ownerKey]
        );
        const settings = { ...DEFAULT_SETTINGS };
        for (const row of rows) {
            settings[row.key] = parseJSON(row.value, row.value);
        }

        let engineInfo = null;
        try {
            const resp = await fetch(`${getEngineURL()}/system/info`, {
                signal: AbortSignal.timeout(2500)
            });
            if (resp.ok) engineInfo = await resp.json();
        } catch {
            engineInfo = null;
        }

        return res.json({
            success: true,
            settings,
            system: {
                appVersion: "2.0.0",
                backendStatus: "online",
                databaseStatus: "connected",
                databaseType: dbType,
                pythonEngineStatus: engineInfo ? "online" : "offline",
                engineInfo
            }
        });
    } catch (error) {
        console.error("Get settings error:", error);
        return res.status(500).json({ success: false, message: "Unable to load settings." });
    }
}

// PUT /api/settings
async function updateSettings(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const incoming = req.body || {};
        const allowedKeys = Object.keys(DEFAULT_SETTINGS);
        const updated = { ...DEFAULT_SETTINGS };

        await withTransaction(async (tx) => {
            for (const key of allowedKeys) {
                if (incoming[key] !== undefined) {
                    await tx.execute(
                        `INSERT INTO app_settings (owner_key, key, value, updated_at)
                         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                         ON CONFLICT(owner_key, key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
                        [ownerKey, key, JSON.stringify(incoming[key])]
                    );
                }
            }
        });

        const rows = await queryAll("SELECT key, value FROM app_settings WHERE owner_key = ?", [ownerKey]);
        for (const row of rows) {
            updated[row.key] = parseJSON(row.value, row.value);
        }

        return res.json({ success: true, message: "Settings saved.", settings: updated });
    } catch (error) {
        console.error("Update settings error:", error);
        return res.status(500).json({ success: false, message: "Unable to update settings." });
    }
}

// POST /api/settings/reset
async function resetSettings(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        await execute("DELETE FROM app_settings WHERE owner_key = ?", [ownerKey]);
        return res.json({
            success: true,
            message: "Preferences reset to defaults.",
            settings: { ...DEFAULT_SETTINGS }
        });
    } catch (error) {
        console.error("Reset settings error:", error);
        return res.status(500).json({ success: false, message: "Unable to reset preferences." });
    }
}

module.exports = {
    simulateCircuit,
    importQasmCircuit,
    getCircuits,
    saveCircuit,
    deleteCircuit,
    analyzeNoise,
    runQecLab,
    getExperiments,
    getExperimentById,
    updateExperiment,
    deleteExperiment,
    clearAllExperiments,
    getReliabilityAnalysis,
    getResourceAnalysis,
    getSettings,
    updateSettings,
    resetSettings
};
