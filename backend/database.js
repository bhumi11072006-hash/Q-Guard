/**
 * Q-Guard - Unified Database Layer (SQLite for local/test, PostgreSQL for production)
 *
 * - Local / Test (default): Uses Node.js built-in SQLite (node:sqlite).
 * - Production (when DATABASE_URL is set): Uses PostgreSQL (pg) with SSL, pooling, and transactions.
 */

const path = require("node:path");
const fs = require("node:fs");

const DATABASE_URL = process.env.DATABASE_URL ? process.env.DATABASE_URL.trim() : "";
const dbType = DATABASE_URL ? "postgres" : "sqlite";

const defaultDatabaseFolder = path.join(__dirname, "database");
const configuredDbPath = process.env.DB_PATH;
const databasePath = dbType === "sqlite"
    ? (configuredDbPath || path.join(defaultDatabaseFolder, "quantum.db"))
    : "postgresql";

let sqliteDb = null;
let pgPool = null;

if (dbType === "sqlite") {
    const { DatabaseSync } = require("node:sqlite");
    if (databasePath !== ":memory:") {
        const folder = path.dirname(databasePath);
        if (!fs.existsSync(folder)) {
            fs.mkdirSync(folder, { recursive: true });
        }
    }
    sqliteDb = new DatabaseSync(databasePath);
    sqliteDb.exec("PRAGMA foreign_keys = ON");
    if (databasePath !== ":memory:") {
        sqliteDb.exec("PRAGMA journal_mode = WAL");
    }
} else {
    const { Pool } = require("pg");
    const useSsl =
        process.env.PGSSLMODE !== "disable" &&
        !DATABASE_URL.includes("localhost") &&
        !DATABASE_URL.includes("127.0.0.1");

    pgPool = new Pool({
        connectionString: DATABASE_URL,
        ssl: useSsl ? { rejectUnauthorized: false } : false,
        max: Number(process.env.PG_POOL_MAX || 10),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    });
}

function toPgSql(sql) {
    let idx = 0;
    return sql.replace(/\?/g, () => `$${++idx}`);
}

function makeRunner(client = null) {
    if (dbType === "sqlite") {
        return {
            async queryAll(sql, params = []) {
                return sqliteDb.prepare(sql).all(...params);
            },
            async queryOne(sql, params = []) {
                return sqliteDb.prepare(sql).get(...params) || null;
            },
            async execute(sql, params = []) {
                const res = sqliteDb.prepare(sql).run(...params);
                return {
                    changes: Number(res.changes || 0),
                    lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : null
                };
            },
            async insertAndGetId(sql, params = []) {
                const res = sqliteDb.prepare(sql).run(...params);
                return Number(res.lastInsertRowid);
            }
        };
    }

    const executor = client || pgPool;
    return {
        async queryAll(sql, params = []) {
            const res = await executor.query(toPgSql(sql), params);
            return res.rows;
        },
        async queryOne(sql, params = []) {
            const res = await executor.query(toPgSql(sql), params);
            return res.rows[0] || null;
        },
        async execute(sql, params = []) {
            const res = await executor.query(toPgSql(sql), params);
            return {
                changes: Number(res.rowCount || 0),
                lastInsertRowid: res.rows?.[0]?.id != null ? Number(res.rows[0].id) : null
            };
        },
        async insertAndGetId(sql, params = []) {
            const pgSql = /\bRETURNING\b/i.test(sql) ? toPgSql(sql) : `${toPgSql(sql)} RETURNING id`;
            const res = await executor.query(pgSql, params);
            return Number(res.rows[0].id);
        }
    };
}

const defaultRunner = makeRunner();

async function withTransaction(fn) {
    if (dbType === "sqlite") {
        sqliteDb.exec("BEGIN IMMEDIATE");
        try {
            const result = await fn(defaultRunner);
            sqliteDb.exec("COMMIT");
            return result;
        } catch (error) {
            try {
                sqliteDb.exec("ROLLBACK");
            } catch {
                // ignore rollback failure
            }
            throw error;
        }
    }

    const client = await pgPool.connect();
    try {
        await client.query("BEGIN");
        const txRunner = makeRunner(client);
        const result = await fn(txRunner);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {
            // ignore rollback failure
        }
        throw error;
    } finally {
        client.release();
    }
}

function ensureSqliteColumn(tableName, columnName, columnDef) {
    const columns = sqliteDb.prepare(`PRAGMA table_info(${tableName})`).all();
    const exists = columns.some((col) => col.name === columnName);
    if (!exists) {
        sqliteDb.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
    }
}

function initializeSqlite() {
    sqliteDb.exec(`
        CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER PRIMARY KEY,
            applied_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL DEFAULT '',
            password_hash TEXT NOT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS simulations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_key TEXT NOT NULL DEFAULT 'local:default',
            code_type TEXT NOT NULL,
            noise_type TEXT NOT NULL,
            error_probability REAL NOT NULL,
            shots INTEGER NOT NULL,
            target_qubit INTEGER NOT NULL,
            initial_state TEXT DEFAULT '0',
            noise_scope TEXT DEFAULT 'single',
            fidelity REAL,
            unencoded_fidelity REAL,
            recovery_success_rate REAL,
            logical_error_rate REAL,
            syndrome_summary TEXT,
            interpretation TEXT,
            results_json TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS circuits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_key TEXT NOT NULL DEFAULT 'local:default',
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            num_qubits INTEGER NOT NULL,
            gates_json TEXT NOT NULL,
            qasm2 TEXT DEFAULT '',
            depth INTEGER DEFAULT 0,
            gate_count INTEGER DEFAULT 0,
            single_qubit_gates INTEGER DEFAULT 0,
            two_qubit_gates INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS experiments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_key TEXT NOT NULL DEFAULT 'local:default',
            name TEXT NOT NULL,
            experiment_type TEXT NOT NULL,
            circuit_id INTEGER REFERENCES circuits(id) ON DELETE SET NULL,
            legacy_simulation_id INTEGER REFERENCES simulations(id) ON DELETE CASCADE,
            code_type TEXT DEFAULT '',
            qubit_count INTEGER NOT NULL,
            gate_count INTEGER DEFAULT 0,
            circuit_depth INTEGER DEFAULT 0,
            single_qubit_gates INTEGER DEFAULT 0,
            two_qubit_gates INTEGER DEFAULT 0,
            gate_sequence_json TEXT DEFAULT '[]',
            noise_model TEXT DEFAULT 'none',
            noise_probability REAL DEFAULT 0,
            noise_scope TEXT DEFAULT 'none',
            initial_state TEXT DEFAULT '0',
            target_qubit INTEGER DEFAULT 0,
            shots INTEGER DEFAULT 1024,
            fidelity REAL,
            unencoded_fidelity REAL,
            recovery_success_rate REAL,
            logical_error_rate REAL,
            execution_time_ms REAL DEFAULT 0,
            memory_mb REAL DEFAULT 0,
            simulation_method TEXT DEFAULT '',
            measurement_distribution_json TEXT DEFAULT '{}',
            error_correction_json TEXT DEFAULT '{}',
            results_json TEXT NOT NULL,
            notes TEXT DEFAULT '',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            owner_key TEXT NOT NULL DEFAULT 'local:default',
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (owner_key, key)
        );
    `);

    ensureSqliteColumn("simulations", "initial_state", "TEXT DEFAULT '0'");
    ensureSqliteColumn("simulations", "noise_scope", "TEXT DEFAULT 'single'");
    ensureSqliteColumn("simulations", "unencoded_fidelity", "REAL");
    ensureSqliteColumn("simulations", "owner_key", "TEXT NOT NULL DEFAULT 'local:default'");
    ensureSqliteColumn("circuits", "owner_key", "TEXT NOT NULL DEFAULT 'local:default'");
    ensureSqliteColumn("experiments", "initial_state", "TEXT DEFAULT '0'");
    ensureSqliteColumn("experiments", "target_qubit", "INTEGER DEFAULT 0");
    ensureSqliteColumn("experiments", "owner_key", "TEXT NOT NULL DEFAULT 'local:default'");

    sqliteDb.exec(`
        CREATE INDEX IF NOT EXISTS idx_simulations_created_at ON simulations(created_at);
        CREATE INDEX IF NOT EXISTS idx_simulations_code_type ON simulations(code_type);
        CREATE INDEX IF NOT EXISTS idx_simulations_noise_type ON simulations(noise_type);
        CREATE INDEX IF NOT EXISTS idx_simulations_owner_key ON simulations(owner_key);

        CREATE INDEX IF NOT EXISTS idx_circuits_owner_key ON circuits(owner_key);

        CREATE INDEX IF NOT EXISTS idx_experiments_created_at ON experiments(created_at);
        CREATE INDEX IF NOT EXISTS idx_experiments_type ON experiments(experiment_type);
        CREATE INDEX IF NOT EXISTS idx_experiments_noise_model ON experiments(noise_model);
        CREATE INDEX IF NOT EXISTS idx_experiments_code_type ON experiments(code_type);
        CREATE INDEX IF NOT EXISTS idx_experiments_owner_key ON experiments(owner_key);
    `);

    sqliteDb.prepare("INSERT OR IGNORE INTO schema_version (version) VALUES (?)").run(3);

    const hasV4 = sqliteDb.prepare("SELECT 1 FROM schema_version WHERE version = 4").get();
    if (!hasV4) {
        sqliteDb.exec("BEGIN IMMEDIATE");
        try {
            sqliteDb.prepare(`
                UPDATE experiments
                SET fidelity = NULL, unencoded_fidelity = NULL, logical_error_rate = NULL
                WHERE experiment_type IN ('circuit', 'playground') AND noise_model = 'none'
            `).run();
            sqliteDb.prepare(`
                UPDATE experiments
                SET unencoded_fidelity = NULL, logical_error_rate = NULL
                WHERE experiment_type = 'noise'
            `).run();
            sqliteDb.prepare("INSERT OR IGNORE INTO schema_version (version) VALUES (?)").run(4);
            sqliteDb.exec("COMMIT");
        } catch (err) {
            sqliteDb.exec("ROLLBACK");
            throw err;
        }
    }

    const hasV5 = sqliteDb.prepare("SELECT 1 FROM schema_version WHERE version = 5").get();
    if (!hasV5) {
        const cols = sqliteDb.prepare("PRAGMA table_info(app_settings)").all();
        const hasOwnerCol = cols.some((c) => c.name === "owner_key");
        sqliteDb.exec("BEGIN IMMEDIATE");
        try {
            if (!hasOwnerCol) {
                sqliteDb.exec(`
                    ALTER TABLE app_settings RENAME TO app_settings_legacy;
                    CREATE TABLE app_settings (
                        owner_key TEXT NOT NULL DEFAULT 'local:default',
                        key TEXT NOT NULL,
                        value TEXT NOT NULL,
                        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                        PRIMARY KEY (owner_key, key)
                    );
                    INSERT INTO app_settings (owner_key, key, value, updated_at)
                    SELECT 'local:default', key, value, updated_at FROM app_settings_legacy;
                    DROP TABLE app_settings_legacy;
                `);
            }
            sqliteDb.prepare("INSERT OR IGNORE INTO schema_version (version) VALUES (?)").run(5);
            sqliteDb.exec("COMMIT");
        } catch (err) {
            sqliteDb.exec("ROLLBACK");
            throw err;
        }
    }
}

async function initializePostgres() {
    const client = await pgPool.connect();
    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS simulations (
                id SERIAL PRIMARY KEY,
                owner_key TEXT NOT NULL DEFAULT 'local:default',
                code_type TEXT NOT NULL,
                noise_type TEXT NOT NULL,
                error_probability DOUBLE PRECISION NOT NULL,
                shots INTEGER NOT NULL,
                target_qubit INTEGER NOT NULL,
                initial_state TEXT DEFAULT '0',
                noise_scope TEXT DEFAULT 'single',
                fidelity DOUBLE PRECISION,
                unencoded_fidelity DOUBLE PRECISION,
                recovery_success_rate DOUBLE PRECISION,
                logical_error_rate DOUBLE PRECISION,
                syndrome_summary TEXT,
                interpretation TEXT,
                results_json TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS circuits (
                id SERIAL PRIMARY KEY,
                owner_key TEXT NOT NULL DEFAULT 'local:default',
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                num_qubits INTEGER NOT NULL,
                gates_json TEXT NOT NULL,
                qasm2 TEXT DEFAULT '',
                depth INTEGER DEFAULT 0,
                gate_count INTEGER DEFAULT 0,
                single_qubit_gates INTEGER DEFAULT 0,
                two_qubit_gates INTEGER DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS experiments (
                id SERIAL PRIMARY KEY,
                owner_key TEXT NOT NULL DEFAULT 'local:default',
                name TEXT NOT NULL,
                experiment_type TEXT NOT NULL,
                circuit_id INTEGER REFERENCES circuits(id) ON DELETE SET NULL,
                legacy_simulation_id INTEGER REFERENCES simulations(id) ON DELETE CASCADE,
                code_type TEXT DEFAULT '',
                qubit_count INTEGER NOT NULL,
                gate_count INTEGER DEFAULT 0,
                circuit_depth INTEGER DEFAULT 0,
                single_qubit_gates INTEGER DEFAULT 0,
                two_qubit_gates INTEGER DEFAULT 0,
                gate_sequence_json TEXT DEFAULT '[]',
                noise_model TEXT DEFAULT 'none',
                noise_probability DOUBLE PRECISION DEFAULT 0,
                noise_scope TEXT DEFAULT 'none',
                initial_state TEXT DEFAULT '0',
                target_qubit INTEGER DEFAULT 0,
                shots INTEGER DEFAULT 1024,
                fidelity DOUBLE PRECISION,
                unencoded_fidelity DOUBLE PRECISION,
                recovery_success_rate DOUBLE PRECISION,
                logical_error_rate DOUBLE PRECISION,
                execution_time_ms DOUBLE PRECISION DEFAULT 0,
                memory_mb DOUBLE PRECISION DEFAULT 0,
                simulation_method TEXT DEFAULT '',
                measurement_distribution_json TEXT DEFAULT '{}',
                error_correction_json TEXT DEFAULT '{}',
                results_json TEXT NOT NULL,
                notes TEXT DEFAULT '',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                owner_key TEXT NOT NULL DEFAULT 'local:default',
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (owner_key, key)
            );

            CREATE INDEX IF NOT EXISTS idx_simulations_created_at ON simulations(created_at);
            CREATE INDEX IF NOT EXISTS idx_simulations_owner_key ON simulations(owner_key);
            CREATE INDEX IF NOT EXISTS idx_circuits_owner_key ON circuits(owner_key);
            CREATE INDEX IF NOT EXISTS idx_experiments_created_at ON experiments(created_at);
            CREATE INDEX IF NOT EXISTS idx_experiments_type ON experiments(experiment_type);
            CREATE INDEX IF NOT EXISTS idx_experiments_noise_model ON experiments(noise_model);
            CREATE INDEX IF NOT EXISTS idx_experiments_code_type ON experiments(code_type);
            CREATE INDEX IF NOT EXISTS idx_experiments_owner_key ON experiments(owner_key);

            INSERT INTO schema_version (version) VALUES (5) ON CONFLICT (version) DO NOTHING;
        `);
    } finally {
        client.release();
    }
}

let initPromise = null;
function initializeDatabase() {
    if (initPromise) return initPromise;
    if (dbType === "sqlite") {
        initializeSqlite();
        if (process.env.NODE_ENV !== "test") {
            console.log(`Q-Guard SQLite database initialized (${databasePath}).`);
        }
        initPromise = Promise.resolve();
        return initPromise;
    }

    initPromise = initializePostgres().then(() => {
        if (process.env.NODE_ENV !== "test") {
            console.log("Q-Guard PostgreSQL database initialized.");
        }
    });
    return initPromise;
}

if (dbType === "sqlite") {
    initializeDatabase();
}

async function healthCheck() {
    try {
        await initializeDatabase();
        await defaultRunner.queryOne("SELECT 1 AS ok");
        return true;
    } catch {
        return false;
    }
}

module.exports = {
    db: sqliteDb,
    dbType,
    databasePath,
    initializeDatabase,
    healthCheck,
    queryAll: defaultRunner.queryAll,
    queryOne: defaultRunner.queryOne,
    execute: defaultRunner.execute,
    insertAndGetId: defaultRunner.insertAndGetId,
    withTransaction
};
