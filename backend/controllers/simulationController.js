/**
 * Q-Guard - Simulation Controller
 * Handles QEC batch simulation requests, Python engine communication,
 * SQLite / PostgreSQL persistence, dashboard metrics, and analytics.
 */

const {
    initializeDatabase,
    queryAll,
    queryOne,
    execute,
    withTransaction
} = require("../database");

const ALLOWED_CODES = ["bit_flip", "phase_flip", "shor"];

const ALLOWED_NOISE = [
    "bit_flip",
    "phase_flip",
    "bit_phase_flip",
    "depolarizing",
    "amplitude_damping",
    "phase_damping"
];

const ALLOWED_SHOTS = [256, 1024, 4096, 8192];
const ALLOWED_INITIAL_STATES = ["0", "1", "+", "-"];
const ALLOWED_NOISE_SCOPES = ["single", "all"];

function parseJSON(value) {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

function isValidNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
}

function toNullableNumber(val) {
    if (val === null || val === undefined || val === "") return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

function formatSimulationRow(item) {
    if (!item) return null;
    const parsedResults = parseJSON(item.results_json);
    return {
        ...item,
        id: Number(item.id),
        error_probability: Number(item.error_probability),
        shots: Number(item.shots),
        target_qubit: Number(item.target_qubit),
        fidelity: toNullableNumber(item.fidelity),
        unencoded_fidelity: toNullableNumber(item.unencoded_fidelity ?? parsedResults?.unencoded_fidelity),
        recovery_success_rate: toNullableNumber(item.recovery_success_rate),
        logical_error_rate: toNullableNumber(item.logical_error_rate),
        initial_state: item.initial_state || parsedResults?.initial_state || "0",
        noise_scope: item.noise_scope || parsedResults?.noise_scope || "single",
        syndrome_summary: parseJSON(item.syndrome_summary),
        results: parsedResults
    };
}

// POST /api/simulate
async function runSimulation(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const body = req.body || {};
        const codeType = body.codeType;
        const noiseType = body.noiseType;
        const errorProbability = Number(body.errorProbability);
        const shots = Number(body.shots);
        const targetQubit = body.targetQubit !== undefined ? Number(body.targetQubit) : 0;
        const initialState = body.initialState || "0";
        const noiseScope = body.noiseScope || "single";

        if (!ALLOWED_CODES.includes(codeType)) {
            return res.status(400).json({
                success: false,
                message: `Invalid error correction code. Allowed: ${ALLOWED_CODES.join(", ")}.`
            });
        }

        if (!ALLOWED_NOISE.includes(noiseType)) {
            return res.status(400).json({
                success: false,
                message: `Invalid noise model. Allowed: ${ALLOWED_NOISE.join(", ")}.`
            });
        }

        if (!isValidNumber(errorProbability) || errorProbability < 0 || errorProbability > 0.5) {
            return res.status(400).json({
                success: false,
                message: "Error probability must be between 0 and 0.5."
            });
        }

        if (!ALLOWED_SHOTS.includes(shots)) {
            return res.status(400).json({
                success: false,
                message: `Invalid shot count. Allowed: ${ALLOWED_SHOTS.join(", ")}.`
            });
        }

        const maxQubit = codeType === "shor" ? 8 : 2;
        if (!Number.isInteger(targetQubit) || targetQubit < 0 || targetQubit > maxQubit) {
            return res.status(400).json({
                success: false,
                message: `Target qubit must be an integer between 0 and ${maxQubit}.`
            });
        }

        if (!ALLOWED_INITIAL_STATES.includes(initialState)) {
            return res.status(400).json({
                success: false,
                message: `Invalid initial state. Allowed: ${ALLOWED_INITIAL_STATES.join(", ")}.`
            });
        }

        if (!ALLOWED_NOISE_SCOPES.includes(noiseScope)) {
            return res.status(400).json({
                success: false,
                message: `Invalid noise scope. Allowed: ${ALLOWED_NOISE_SCOPES.join(", ")}.`
            });
        }

        const engineURL = process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";

        let engineResponse;
        try {
            engineResponse = await fetch(`${engineURL}/simulate`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    codeType,
                    noiseType,
                    errorProbability,
                    shots,
                    targetQubit,
                    initialState,
                    noiseScope
                }),
                signal: AbortSignal.timeout(60000)
            });
        } catch (error) {
            console.error("Quantum engine connection error:", error.message);
            return res.status(503).json({
                success: false,
                message: "Quantum engine is unavailable. Start the Python engine first."
            });
        }

        if (!engineResponse.ok) {
            const errorText = await engineResponse.text();
            console.error("Quantum engine error:", errorText);
            return res.status(502).json({
                success: false,
                message: "Quantum engine failed to process the simulation."
            });
        }

        const result = await engineResponse.json();

        if (
            !isValidNumber(result.fidelity) ||
            (result.recovery_success_rate !== null &&
                result.recovery_success_rate !== undefined &&
                !isValidNumber(result.recovery_success_rate)) ||
            !isValidNumber(result.logical_error_rate)
        ) {
            return res.status(502).json({
                success: false,
                message: "Quantum engine returned an invalid result."
            });
        }

        const { simulationId, experimentId } = await withTransaction(async (tx) => {
            const simId = await tx.insertAndGetId(
                `INSERT INTO simulations (
                    owner_key, code_type, noise_type, error_probability, shots, target_qubit,
                    initial_state, noise_scope, fidelity, unencoded_fidelity,
                    recovery_success_rate, logical_error_rate, syndrome_summary,
                    interpretation, results_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    ownerKey,
                    codeType,
                    noiseType,
                    errorProbability,
                    shots,
                    targetQubit,
                    initialState,
                    noiseScope,
                    result.fidelity,
                    isValidNumber(result.unencoded_fidelity) ? result.unencoded_fidelity : null,
                    isValidNumber(result.recovery_success_rate) ? result.recovery_success_rate : null,
                    result.logical_error_rate,
                    JSON.stringify(result.syndrome_summary ?? {}),
                    result.interpretation ?? "",
                    JSON.stringify(result)
                ]
            );

            const circuitInfo = result.circuit_info || {};
            const gateCounts = circuitInfo.gate_counts || {};
            const totalGates = Object.entries(gateCounts)
                .filter(([k]) => !["barrier", "measure", "reset"].includes(k))
                .reduce((acc, [, v]) => acc + Number(v || 0), 0);
            const twoQ = Number(gateCounts.cx || 0) + Number(gateCounts.cz || 0) + Number(gateCounts.swap || 0);
            const expName =
                typeof body.name === "string" && body.name.trim()
                    ? body.name.trim().slice(0, 120)
                    : `QEC ${codeType.replaceAll("_", " ")} (${noiseType.replaceAll("_", " ")})`;

            const expId = await tx.insertAndGetId(
                `INSERT INTO experiments (
                    owner_key, name, experiment_type, legacy_simulation_id, code_type,
                    qubit_count, gate_count, circuit_depth, single_qubit_gates, two_qubit_gates,
                    gate_sequence_json, noise_model, noise_probability, noise_scope, initial_state, target_qubit, shots,
                    fidelity, unencoded_fidelity, recovery_success_rate, logical_error_rate,
                    execution_time_ms, memory_mb, simulation_method,
                    measurement_distribution_json, error_correction_json, results_json, notes
                )
                VALUES (?, ?, 'qec', ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    ownerKey,
                    expName,
                    simId,
                    codeType,
                    Number(circuitInfo.num_qubits || (codeType === "shor" ? 11 : 5)),
                    totalGates,
                    Number(circuitInfo.depth || 0),
                    Math.max(0, totalGates - twoQ),
                    twoQ,
                    noiseType,
                    errorProbability,
                    noiseScope,
                    initialState,
                    targetQubit,
                    shots,
                    result.fidelity,
                    isValidNumber(result.unencoded_fidelity) ? result.unencoded_fidelity : null,
                    isValidNumber(result.recovery_success_rate) ? result.recovery_success_rate : null,
                    result.logical_error_rate,
                    Number(result.execution_time_ms || 0),
                    Number(result.memory_mb || 0),
                    result.simulation_method || "aer_noisy_shot_sampling",
                    JSON.stringify(result.measurement_counts || {}),
                    JSON.stringify(result.syndrome_summary || {}),
                    JSON.stringify(result),
                    result.interpretation || ""
                ]
            );

            return { simulationId: simId, experimentId: expId };
        });

        return res.status(200).json({
            success: true,
            message: "Simulation completed successfully.",
            simulationId,
            experimentId,
            result
        });
    } catch (error) {
        console.error("Simulation controller error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to complete simulation."
        });
    }
}

// GET /api/simulations
async function getSimulations(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const { codeType, noiseType } = req.query || {};
        const parsedLimit = Number(req.query?.limit);
        const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 && parsedLimit <= 500 ? parsedLimit : 100;

        const conditions = ["owner_key = ?"];
        const params = [ownerKey];

        if (codeType && ALLOWED_CODES.includes(codeType)) {
            conditions.push("code_type = ?");
            params.push(codeType);
        }

        if (noiseType && ALLOWED_NOISE.includes(noiseType)) {
            conditions.push("noise_type = ?");
            params.push(noiseType);
        }

        const whereClause = `WHERE ${conditions.join(" AND ")}`;
        params.push(limit);

        const simulations = await queryAll(
            `SELECT * FROM simulations ${whereClause} ORDER BY id DESC LIMIT ?`,
            params
        );

        const formatted = simulations.map(formatSimulationRow);

        return res.json({
            success: true,
            total: formatted.length,
            simulations: formatted
        });
    } catch (error) {
        console.error("History error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to load simulation history."
        });
    }
}

// GET /api/simulations/:id
async function getSimulationById(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) {
            return res.status(400).json({
                success: false,
                message: "A valid simulation ID is required."
            });
        }

        const row = await queryOne("SELECT * FROM simulations WHERE id = ? AND owner_key = ?", [id, ownerKey]);
        if (!row) {
            return res.status(404).json({
                success: false,
                message: "Simulation record not found."
            });
        }

        return res.json({
            success: true,
            simulation: formatSimulationRow(row)
        });
    } catch (error) {
        console.error("Get simulation error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to retrieve simulation."
        });
    }
}

// DELETE /api/simulations/:id
async function deleteSimulation(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id <= 0) {
            return res.status(400).json({
                success: false,
                message: "A valid simulation ID is required."
            });
        }

        const result = await execute("DELETE FROM simulations WHERE id = ? AND owner_key = ?", [id, ownerKey]);

        if (result.changes === 0) {
            return res.status(404).json({
                success: false,
                message: "Simulation record not found."
            });
        }

        return res.json({
            success: true,
            message: "Simulation deleted successfully.",
            deletedId: id
        });
    } catch (error) {
        console.error("Delete simulation error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to delete simulation."
        });
    }
}

// DELETE /api/simulations
async function clearSimulationHistory(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const deletedCount = await withTransaction(async (tx) => {
            await tx.execute("DELETE FROM experiments WHERE experiment_type = 'qec' AND owner_key = ?", [ownerKey]);
            const result = await tx.execute("DELETE FROM simulations WHERE owner_key = ?", [ownerKey]);
            return result.changes;
        });

        return res.json({
            success: true,
            message: "Simulation history cleared successfully.",
            deletedCount
        });
    } catch (error) {
        console.error("Clear simulation history error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to clear simulation history."
        });
    }
}

// GET /api/dashboard
async function getDashboard(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const rawStats = await queryOne(
            `SELECT
                COUNT(*) AS total_simulations,
                COUNT(fidelity) AS valid_fidelity_count,
                COUNT(recovery_success_rate) AS qec_recovery_attempts_count,
                SUM(CASE WHEN experiment_type IN ('qec', 'qec_lab') THEN 1 ELSE 0 END) AS qec_run_count,
                AVG(fidelity) AS average_fidelity,
                AVG(unencoded_fidelity) AS average_unencoded_fidelity,
                AVG(recovery_success_rate) AS recovery_rate,
                AVG(CASE WHEN experiment_type IN ('qec', 'qec_lab') THEN logical_error_rate END) AS logical_error_rate,
                AVG(CASE WHEN (noise_model = 'none' OR noise_probability = 0) AND fidelity IS NOT NULL THEN fidelity END) AS ideal_average_fidelity,
                AVG(CASE WHEN noise_model != 'none' AND noise_probability > 0 AND fidelity IS NOT NULL THEN fidelity END) AS noisy_average_fidelity,
                AVG(CASE WHEN noise_model != 'none' AND noise_probability > 0 AND fidelity IS NOT NULL THEN 1.0 - fidelity END) AS average_noise_impact
            FROM experiments
            WHERE owner_key = ?`,
            [ownerKey]
        );

        const stats = {
            total_simulations: Number(rawStats?.total_simulations || 0),
            valid_fidelity_count: Number(rawStats?.valid_fidelity_count || 0),
            qec_recovery_attempts_count: Number(rawStats?.qec_recovery_attempts_count || 0),
            qec_run_count: Number(rawStats?.qec_run_count || 0),
            average_fidelity: toNullableNumber(rawStats?.average_fidelity),
            average_unencoded_fidelity: toNullableNumber(rawStats?.average_unencoded_fidelity),
            recovery_rate: toNullableNumber(rawStats?.recovery_rate),
            logical_error_rate: toNullableNumber(rawStats?.logical_error_rate),
            ideal_average_fidelity: toNullableNumber(rawStats?.ideal_average_fidelity),
            noisy_average_fidelity: toNullableNumber(rawStats?.noisy_average_fidelity),
            average_noise_impact: toNullableNumber(rawStats?.average_noise_impact)
        };

        const recentRows = await queryAll(
            `SELECT
                id,
                name,
                experiment_type,
                code_type,
                noise_model AS noise_type,
                noise_scope,
                qubit_count,
                fidelity,
                unencoded_fidelity,
                recovery_success_rate,
                created_at
            FROM experiments
            WHERE owner_key = ?
            ORDER BY id DESC
            LIMIT 8`,
            [ownerKey]
        );

        const recent = recentRows.map((r) => ({
            ...r,
            id: Number(r.id),
            qubit_count: Number(r.qubit_count),
            fidelity: toNullableNumber(r.fidelity),
            unencoded_fidelity: toNullableNumber(r.unencoded_fidelity),
            recovery_success_rate: toNullableNumber(r.recovery_success_rate)
        }));

        return res.json({
            success: true,
            stats,
            recentActivity: recent
        });
    } catch (error) {
        console.error("Dashboard error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to load dashboard data."
        });
    }
}

// GET /api/analytics
async function getAnalytics(req, res) {
    try {
        await initializeDatabase();
        const ownerKey = req.ownerKey || "local:default";
        const rawSummary = await queryOne(
            `SELECT
                COUNT(*) AS total_simulations,
                COUNT(fidelity) AS valid_fidelity_count,
                AVG(fidelity) AS average_fidelity,
                AVG(unencoded_fidelity) AS average_unencoded_fidelity,
                AVG(recovery_success_rate) AS recovery_rate,
                AVG(CASE WHEN experiment_type IN ('qec', 'qec_lab') THEN logical_error_rate END) AS logical_error_rate
            FROM experiments
            WHERE owner_key = ?`,
            [ownerKey]
        );

        const summary = {
            total_simulations: Number(rawSummary?.total_simulations || 0),
            valid_fidelity_count: Number(rawSummary?.valid_fidelity_count || 0),
            average_fidelity: toNullableNumber(rawSummary?.average_fidelity),
            average_unencoded_fidelity: toNullableNumber(rawSummary?.average_unencoded_fidelity),
            recovery_rate: toNullableNumber(rawSummary?.recovery_rate),
            logical_error_rate: toNullableNumber(rawSummary?.logical_error_rate)
        };

        const noiseStats = (await queryAll(
            `SELECT
                noise_model AS noise_type,
                COUNT(*) AS total,
                AVG(fidelity) AS average_fidelity,
                AVG(CASE WHEN experiment_type IN ('qec', 'qec_lab') THEN logical_error_rate END) AS average_error
            FROM experiments
            WHERE owner_key = ?
            GROUP BY noise_model`,
            [ownerKey]
        )).map((n) => ({
            ...n,
            total: Number(n.total),
            average_fidelity: toNullableNumber(n.average_fidelity),
            average_error: toNullableNumber(n.average_error)
        }));

        const codeStats = (await queryAll(
            `SELECT
                code_type,
                COUNT(*) AS total,
                AVG(fidelity) AS average_fidelity,
                AVG(recovery_success_rate) AS recovery_rate
            FROM experiments
            WHERE owner_key = ?
            GROUP BY code_type`,
            [ownerKey]
        )).map((c) => ({
            ...c,
            total: Number(c.total),
            average_fidelity: toNullableNumber(c.average_fidelity),
            recovery_rate: toNullableNumber(c.recovery_rate)
        }));

        return res.json({
            success: true,
            summary,
            noiseStats,
            codeStats
        });
    } catch (error) {
        console.error("Analytics error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to load analytics."
        });
    }
}

module.exports = {
    runSimulation,
    getSimulations,
    getSimulationById,
    deleteSimulation,
    clearSimulationHistory,
    getDashboard,
    getAnalytics
};
