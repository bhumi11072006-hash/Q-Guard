#!/usr/bin/env node
/**
 * Q-Guard - Safe SQLite -> PostgreSQL Migration Script
 *
 * Usage:
 *   DATABASE_URL=postgres://... node backend/scripts/migrate-sqlite-to-pg.js [path/to/quantum.db]
 *
 * Preserves local circuits, simulations, experiments, and settings inside a PostgreSQL transaction.
 */

const path = require("node:path");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { Pool } = require("pg");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

async function main() {
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (!databaseUrl) {
        console.error("[ERROR] DATABASE_URL environment variable is required.");
        process.exit(1);
    }

    const sqlitePath = process.argv[2] || process.env.DB_PATH || path.join(__dirname, "../database/quantum.db");
    if (!fs.existsSync(sqlitePath)) {
        console.error(`[ERROR] SQLite database not found at: ${sqlitePath}`);
        process.exit(1);
    }

    const { initializeDatabase } = require("../database");
    await initializeDatabase();

    const sqlite = new DatabaseSync(sqlitePath);
    const useSsl =
        process.env.PGSSLMODE !== "disable" &&
        !databaseUrl.includes("localhost") &&
        !databaseUrl.includes("127.0.0.1");

    const pool = new Pool({
        connectionString: databaseUrl,
        ssl: useSsl ? { rejectUnauthorized: false } : false
    });

    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const circuits = sqlite.prepare("SELECT * FROM circuits ORDER BY id ASC").all();
        const circuitIdMap = new Map();
        for (const c of circuits) {
            const res = await client.query(
                `INSERT INTO circuits (owner_key, name, description, num_qubits, gates_json, qasm2, depth, gate_count, single_qubit_gates, two_qubit_gates, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamp, CURRENT_TIMESTAMP), COALESCE($12::timestamp, CURRENT_TIMESTAMP))
                 RETURNING id`,
                [
                    c.owner_key || "local:default",
                    c.name,
                    c.description || "",
                    c.num_qubits,
                    c.gates_json,
                    c.qasm2 || "",
                    c.depth || 0,
                    c.gate_count || 0,
                    c.single_qubit_gates || 0,
                    c.two_qubit_gates || 0,
                    c.created_at || null,
                    c.updated_at || null
                ]
            );
            circuitIdMap.set(c.id, res.rows[0].id);
        }

        const sims = sqlite.prepare("SELECT * FROM simulations ORDER BY id ASC").all();
        const simIdMap = new Map();
        for (const s of sims) {
            const res = await client.query(
                `INSERT INTO simulations (owner_key, code_type, noise_type, error_probability, shots, target_qubit, initial_state, noise_scope, fidelity, unencoded_fidelity, recovery_success_rate, logical_error_rate, syndrome_summary, interpretation, results_json, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, COALESCE($16::timestamp, CURRENT_TIMESTAMP))
                 RETURNING id`,
                [
                    s.owner_key || "local:default",
                    s.code_type,
                    s.noise_type,
                    s.error_probability,
                    s.shots,
                    s.target_qubit,
                    s.initial_state || "0",
                    s.noise_scope || "single",
                    s.fidelity,
                    s.unencoded_fidelity,
                    s.recovery_success_rate,
                    s.logical_error_rate,
                    s.syndrome_summary,
                    s.interpretation,
                    s.results_json,
                    s.created_at || null
                ]
            );
            simIdMap.set(s.id, res.rows[0].id);
        }

        const exps = sqlite.prepare("SELECT * FROM experiments ORDER BY id ASC").all();
        for (const e of exps) {
            await client.query(
                `INSERT INTO experiments (owner_key, name, experiment_type, circuit_id, legacy_simulation_id, code_type, qubit_count, gate_count, circuit_depth, single_qubit_gates, two_qubit_gates, gate_sequence_json, noise_model, noise_probability, noise_scope, initial_state, target_qubit, shots, fidelity, unencoded_fidelity, recovery_success_rate, logical_error_rate, execution_time_ms, memory_mb, simulation_method, measurement_distribution_json, error_correction_json, results_json, notes, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, COALESCE($30::timestamp, CURRENT_TIMESTAMP), COALESCE($31::timestamp, CURRENT_TIMESTAMP))`,
                [
                    e.owner_key || "local:default",
                    e.name,
                    e.experiment_type,
                    e.circuit_id ? circuitIdMap.get(e.circuit_id) || null : null,
                    e.legacy_simulation_id ? simIdMap.get(e.legacy_simulation_id) || null : null,
                    e.code_type || "",
                    e.qubit_count,
                    e.gate_count || 0,
                    e.circuit_depth || 0,
                    e.single_qubit_gates || 0,
                    e.two_qubit_gates || 0,
                    e.gate_sequence_json || "[]",
                    e.noise_model || "none",
                    e.noise_probability || 0,
                    e.noise_scope || "none",
                    e.initial_state || "0",
                    e.target_qubit || 0,
                    e.shots || 1024,
                    e.fidelity,
                    e.unencoded_fidelity,
                    e.recovery_success_rate,
                    e.logical_error_rate,
                    e.execution_time_ms || 0,
                    e.memory_mb || 0,
                    e.simulation_method || "",
                    e.measurement_distribution_json || "{}",
                    e.error_correction_json || "{}",
                    e.results_json || "{}",
                    e.notes || "",
                    e.created_at || null,
                    e.updated_at || null
                ]
            );
        }

        await client.query("COMMIT");
        console.log(`Migrated ${circuits.length} circuits, ${sims.length} simulations, and ${exps.length} experiments to PostgreSQL.`);
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("[ERROR] Migration rolled back:", err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
        sqlite.close();
    }
}

main();
