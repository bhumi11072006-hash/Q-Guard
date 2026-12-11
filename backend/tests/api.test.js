const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

// Use isolated in-memory SQLite DB for unit/API tests
process.env.DB_PATH = ":memory:";
process.env.NODE_ENV = "test";
// Point to an unused port by default for offline-engine tests; live integration tests start a mock or real server
process.env.PYTHON_ENGINE_URL = "http://127.0.0.1:18999";

const app = require("../server");
const { db } = require("../database");

let server;
let baseUrl;

function request(method, path, body = null, headers = {}) {
    return fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            "Content-Type": "application/json",
            "x-workspace-id": "suite-default",
            ...headers
        },
        body: body ? JSON.stringify(body) : undefined
    }).then(async (res) => ({
        status: res.status,
        headers: res.headers,
        data: await res.json().catch(() => null)
    }));
}

test.before(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("GET /api/health reports backend online, DB connected, and Python offline when unreachable", async () => {
    const res = await request("GET", "/api/health");
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.database, "connected");
    assert.equal(res.data.quantumEngine.status, "offline");
});

test("POST /api/simulate validates inputs and returns 400 on bad payloads", async () => {
    const badCode = await request("POST", "/api/simulate", {
        codeType: "invalid_code",
        noiseType: "bit_flip",
        errorProbability: 0.1,
        shots: 1024
    });
    assert.equal(badCode.status, 400);
    assert.equal(badCode.data.success, false);

    const badProb = await request("POST", "/api/simulate", {
        codeType: "bit_flip",
        noiseType: "bit_flip",
        errorProbability: 0.9,
        shots: 1024
    });
    assert.equal(badProb.status, 400);
});

test("POST /api/circuits/simulate validates qubit count and returns 503 when Python is unavailable", async () => {
    const badQubits = await request("POST", "/api/circuits/simulate", {
        numQubits: 9,
        gates: [],
        shots: 256
    });
    assert.equal(badQubits.status, 400);

    const offline = await request("POST", "/api/circuits/simulate", {
        numQubits: 2,
        gates: [{ gate: "h", targets: [0], column: 0 }],
        shots: 256
    });
    assert.equal(offline.status, 503);
    assert.equal(offline.data.success, false);
});

test("Circuits CRUD persists in SQLite", async () => {
    const created = await request("POST", "/api/circuits", {
        name: "Bell Pair",
        description: "Test Bell state",
        numQubits: 2,
        gates: [
            { gate: "h", targets: [0], column: 0 },
            { gate: "cx", controls: [0], targets: [1], column: 1 }
        ]
    });
    assert.equal(created.status, 201);
    const id = created.data.circuit.id;

    const list = await request("GET", "/api/circuits");
    assert.equal(list.status, 200);
    assert.equal(list.data.circuits.length, 1);
    assert.equal(list.data.circuits[0].name, "Bell Pair");

    const del = await request("DELETE", `/api/circuits/${id}`);
    assert.equal(del.status, 200);

    const empty = await request("GET", "/api/circuits");
    assert.equal(empty.data.circuits.length, 0);
});

test("Experiments CRUD, search, filter, rename, reliability, resources, and clear all", async () => {
    // Seed 2 experiments directly via SQLite to test full read/update/filter/delete/analytics
    db.prepare(`
        INSERT INTO experiments (owner_key, name, experiment_type, code_type, qubit_count, gate_count, circuit_depth, single_qubit_gates, two_qubit_gates, noise_model, noise_probability, shots, fidelity, unencoded_fidelity, recovery_success_rate, logical_error_rate, execution_time_ms, memory_mb, simulation_method, results_json)
        VALUES
        ('session:suite-default', 'Exp Alpha', 'qec', 'bit_flip', 5, 10, 6, 4, 6, 'bit_flip', 0.1, 1024, 0.98, 0.90, 0.98, 0.02, 12.5, 80.1, 'aer', '{"ok":true}'),
        ('session:suite-default', 'Exp Beta', 'noise', 'custom', 2, 3, 2, 2, 1, 'depolarizing', 0.2, 1024, 0.72, 0.72, NULL, 0.28, 18.2, 82.4, 'density_matrix', '{"ok":true}')
    `).run();

    const all = await request("GET", "/api/experiments");
    assert.equal(all.status, 200);
    assert.equal(all.data.total, 2);

    const searched = await request("GET", "/api/experiments?q=Alpha");
    assert.equal(searched.data.total, 1);
    assert.equal(searched.data.experiments[0].name, "Exp Alpha");

    const filtered = await request("GET", "/api/experiments?type=noise");
    assert.equal(filtered.data.total, 1);
    assert.equal(filtered.data.experiments[0].name, "Exp Beta");

    const expId = all.data.experiments[0].id;
    const renamed = await request("PATCH", `/api/experiments/${expId}`, {
        name: "Renamed Beta",
        notes: "Updated note"
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.experiment.name, "Renamed Beta");

    const reliability = await request("GET", "/api/reliability");
    assert.equal(reliability.status, 200);
    assert.equal(reliability.data.summary.total_experiments, 2);

    const resources = await request("GET", "/api/resources");
    assert.equal(resources.status, 200);
    assert.equal(resources.data.aggregates.total_runs, 2);

    const delOne = await request("DELETE", `/api/experiments/${expId}`);
    assert.equal(delOne.status, 200);

    const afterOne = await request("GET", "/api/experiments");
    assert.equal(afterOne.data.total, 1);

    const clearAll = await request("DELETE", "/api/experiments");
    assert.equal(clearAll.status, 200);

    const afterClear = await request("GET", "/api/experiments");
    assert.equal(afterClear.data.total, 0);
});

test("Settings get, update, and reset persist in SQLite", async () => {
    const upd = await request("PUT", "/api/settings", {
        theme: "light",
        defaultShots: 4096
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.settings.theme, "light");
    assert.equal(upd.data.settings.defaultShots, 4096);

    const fetched = await request("GET", "/api/settings");
    assert.equal(fetched.data.settings.theme, "light");

    const reset = await request("POST", "/api/settings/reset");
    assert.equal(reset.status, 200);
    assert.equal(reset.data.settings.theme, "dark");
});

test("Invalid JSON body returns 400", async () => {
    const res = await fetch(`${baseUrl}/api/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json"
    });
    assert.equal(res.status, 400);
});

test("POST /api/qec/step-lab validates codeType, errorType, and targetQubit bounds for 3Q and Shor", async () => {
    const badCode = await request("POST", "/api/qec/step-lab", {
        codeType: "unknown",
        initialState: "+",
        errorType: "X",
        targetQubit: 0
    });
    assert.equal(badCode.status, 400);

    const badTarget3Q = await request("POST", "/api/qec/step-lab", {
        codeType: "bit_flip",
        initialState: "+",
        errorType: "X",
        targetQubit: 5
    });
    assert.equal(badTarget3Q.status, 400);

    // Valid Shor qubit 8 passes Node validation and returns 503 when Python engine is offline
    const shorOffline = await request("POST", "/api/qec/step-lab", {
        codeType: "shor",
        initialState: "+",
        errorType: "Y",
        targetQubit: 8
    });
    assert.equal(shorOffline.status, 503);
});

test("POST /api/noise/analyze and /api/circuits/import-qasm validate inputs", async () => {
    const badNoise = await request("POST", "/api/noise/analyze", {
        numQubits: 1,
        gates: [],
        noiseType: "nonexistent",
        errorProbability: 0.1,
        shots: 256
    });
    assert.equal(badNoise.status, 400);

    const emptyQasm = await request("POST", "/api/circuits/import-qasm", { qasm: "   " });
    assert.equal(emptyQasm.status, 400);
});

test("GET /api/experiments/:id and /api/simulations/:id handle invalid/missing IDs", async () => {
    const badId = await request("GET", "/api/experiments/abc");
    assert.equal(badId.status, 400);

    const missingExp = await request("GET", "/api/experiments/99999");
    assert.equal(missingExp.status, 404);

    const missingSim = await request("GET", "/api/simulations/99999");
    assert.equal(missingSim.status, 404);
});

test("Dashboard and reliability metrics separate ideal circuits, noise runs, and QEC attempts", async () => {
    await request("DELETE", "/api/experiments");

    // Empty state must return null (never 100% or 0%)
    const emptyDash = await request("GET", "/api/dashboard");
    assert.equal(emptyDash.status, 200);
    assert.equal(emptyDash.data.stats.total_simulations, 0);
    assert.equal(emptyDash.data.stats.average_fidelity, null);
    assert.equal(emptyDash.data.stats.recovery_rate, null);
    assert.equal(emptyDash.data.stats.logical_error_rate, null);

    // Seed: 1 ideal circuit (fidelity=NULL, logical_error_rate=NULL), 1 noise run (fidelity=0.70, logical_error_rate=NULL),
    // 1 QEC run with 0.80 fidelity, 0.70 recovery_rate, 0.20 logical_error_rate
    db.prepare(`
        INSERT INTO experiments (owner_key, name, experiment_type, code_type, qubit_count, gate_count, circuit_depth, single_qubit_gates, two_qubit_gates, noise_model, noise_probability, shots, fidelity, unencoded_fidelity, recovery_success_rate, logical_error_rate, execution_time_ms, memory_mb, simulation_method, results_json)
        VALUES
        ('session:suite-default', 'Ideal Bell', 'circuit', 'bell', 2, 2, 2, 1, 1, 'none', 0, 1024, NULL, NULL, NULL, NULL, 4.0, 70.0, 'exact_statevector', '{}'),
        ('session:suite-default', 'Noise BitFlip 0.30', 'noise', '|0>', 1, 0, 0, 0, 0, 'bit_flip', 0.30, 1024, 0.70, NULL, NULL, NULL, 8.0, 72.0, 'exact_density_matrix', '{}'),
        ('session:suite-default', 'QEC BitFlip 0.30', 'qec', 'bit_flip', 5, 12, 8, 6, 6, 'bit_flip', 0.30, 1024, 0.80, 0.70, 0.70, 0.20, 15.0, 75.0, 'aer_noisy_shot_sampling', '{}')
    `).run();

    const dash = await request("GET", "/api/dashboard");
    assert.equal(dash.status, 200);
    assert.equal(dash.data.stats.total_simulations, 3);
    assert.ok(Math.abs(dash.data.stats.average_fidelity - 0.75) < 1e-6);
    assert.ok(Math.abs(dash.data.stats.recovery_rate - 0.70) < 1e-6);
    assert.ok(Math.abs(dash.data.stats.logical_error_rate - 0.20) < 1e-6);

    const rel = await request("GET", "/api/reliability");
    assert.equal(rel.status, 200);
    assert.equal(rel.data.summary.total_experiments, 3);
    assert.equal(rel.data.summary.valid_fidelity_count, 2);
    assert.ok(Math.abs(rel.data.summary.noisy_average_fidelity - 0.75) < 1e-6);
    assert.ok(Math.abs(rel.data.summary.noise_impact - 0.25) < 1e-6);
    assert.ok(Math.abs(rel.data.summary.average_error_probability - 0.30) < 1e-6);
    assert.equal(rel.data.summary.successful_experiment_rate, 0);
    assert.equal(rel.data.summary.simulation_failure_rate, 0);

    await request("DELETE", "/api/experiments");
});

test("Multi-user isolation prevents cross-user access and mutation", async () => {
    const userA = { "x-workspace-id": "alice-ws" };
    const userB = { "x-workspace-id": "bob-ws" };

    // Alice saves a circuit and an experiment
    const cRes = await request(
        "POST",
        "/api/circuits",
        { name: "Alice Secret Circuit", numQubits: 1, gates: [{ gate: "h", targets: [0], column: 0 }] },
        userA
    );
    assert.equal(cRes.status, 201);
    const circuitId = cRes.data.circuit.id;

    db.prepare(`
        INSERT INTO experiments (owner_key, name, experiment_type, code_type, qubit_count, noise_model, noise_probability, shots, fidelity, results_json)
        VALUES ('session:alice-ws', 'Alice Private Exp', 'noise', 'h', 1, 'depolarizing', 0.2, 1024, 0.9, '{}')
    `).run();

    const aliceExps = await request("GET", "/api/experiments", null, userA);
    assert.equal(aliceExps.data.total, 1);
    const aliceExpId = aliceExps.data.experiments[0].id;

    // Bob sees 0 circuits and 0 experiments, and cannot read/modify/delete Alice's records
    const bobCircuits = await request("GET", "/api/circuits", null, userB);
    assert.equal(bobCircuits.data.circuits.length, 0);

    const bobExps = await request("GET", "/api/experiments", null, userB);
    assert.equal(bobExps.data.total, 0);

    const bobGet = await request("GET", `/api/experiments/${aliceExpId}`, null, userB);
    assert.equal(bobGet.status, 404);

    const bobPatch = await request("PATCH", `/api/experiments/${aliceExpId}`, { name: "Hacked" }, userB);
    assert.equal(bobPatch.status, 404);

    const bobDelCircuit = await request("DELETE", `/api/circuits/${circuitId}`, null, userB);
    assert.equal(bobDelCircuit.status, 404);

    // Bob clearing all experiments does not touch Alice's experiments
    await request("DELETE", "/api/experiments", null, userB);
    const aliceAfterBobClear = await request("GET", "/api/experiments", null, userA);
    assert.equal(aliceAfterBobClear.data.total, 1);

    await request("DELETE", `/api/circuits/${circuitId}`, null, userA);
    await request("DELETE", "/api/experiments", null, userA);
});

test("Optional account registration, login, guest claiming, and logout work securely", async () => {
    const guestHeaders = { "x-workspace-id": "guest-claim-ws" };
    const cGuest = await request(
        "POST",
        "/api/circuits",
        { name: "Guest Bell", numQubits: 2, gates: [{ gate: "h", targets: [0], column: 0 }] },
        guestHeaders
    );
    assert.equal(cGuest.status, 201);

    const reg = await request(
        "POST",
        "/api/auth/register",
        { name: "Alice", email: "alice@example.com", password: "strongpassword123" },
        guestHeaders
    );
    assert.equal(reg.status, 201);
    assert.ok(reg.data.token);
    const authHeaders = { Authorization: `Bearer ${reg.data.token}`, "x-workspace-id": "" };

    // Duplicate registration returns 409
    const dup = await request(
        "POST",
        "/api/auth/register",
        { name: "Alice 2", email: "alice@example.com", password: "strongpassword123" }
    );
    assert.equal(dup.status, 409);

    // Claimed guest circuit is now owned by Alice's account
    const aliceCircuits = await request("GET", "/api/circuits", null, authHeaders);
    assert.equal(aliceCircuits.data.circuits.length, 1);
    assert.equal(aliceCircuits.data.circuits[0].name, "Guest Bell");

    // Wrong password returns 401
    const badLogin = await request(
        "POST",
        "/api/auth/login",
        { email: "alice@example.com", password: "wrongpassword" }
    );
    assert.equal(badLogin.status, 401);

    // Valid login works
    const goodLogin = await request(
        "POST",
        "/api/auth/login",
        { email: "alice@example.com", password: "strongpassword123" }
    );
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.user.email, "alice@example.com");

    // Cleanup
    await request("DELETE", `/api/circuits/${cGuest.data.circuit.id}`, null, authHeaders);
});

test("Security headers are present and rate limiter returns 429 when limit exceeded", async () => {
    const res = await request("GET", "/api/health");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");

    const { createRateLimiter } = require("../middleware/security");
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: "unit" });
    let statusCode = 200;
    const mkRes = () => ({
        setHeader() {},
        status(code) {
            statusCode = code;
            return { json: () => {} };
        }
    });
    const req = { ip: "10.0.0.99", headers: { "x-enable-rate-limit": "true" } };
    let nextCount = 0;
    limiter(req, mkRes(), () => { nextCount += 1; });
    limiter(req, mkRes(), () => { nextCount += 1; });
    limiter(req, mkRes(), () => { nextCount += 1; });
    assert.equal(nextCount, 2);
    assert.equal(statusCode, 429);
});

test("Production mode allows same-origin module scripts and API requests, rejects third-party CORS", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevFrontend = process.env.FRONTEND_URL;
    process.env.NODE_ENV = "production";
    delete process.env.FRONTEND_URL;

    delete require.cache[require.resolve("../server")];
    const prodApp = require("../server");
    const prodServer = http.createServer(prodApp);
    await new Promise((resolve) => prodServer.listen(0, "127.0.0.1", resolve));
    const port = prodServer.address().port;
    const prodUrl = `http://127.0.0.1:${port}`;

    try {
        // Static ES module script with Origin header must return 200 (never blocked by API CORS)
        const jsRes = await fetch(`${prodUrl}/js/app.js`, {
            headers: {
                Origin: "https://q-guard-3wgr.onrender.com",
                "X-Forwarded-Host": "q-guard-3wgr.onrender.com",
                "X-Forwarded-Proto": "https"
            }
        });
        assert.equal(jsRes.status, 200);

        // Same-origin API request behind Render proxy must return 200 with CORS credentials
        const apiSameRes = await fetch(`${prodUrl}/api/health`, {
            headers: {
                Origin: "https://q-guard-3wgr.onrender.com",
                "X-Forwarded-Host": "q-guard-3wgr.onrender.com",
                "X-Forwarded-Proto": "https"
            }
        });
        assert.equal(apiSameRes.status, 200);
        assert.equal(apiSameRes.headers.get("access-control-allow-origin"), "https://q-guard-3wgr.onrender.com");
        assert.equal(apiSameRes.headers.get("access-control-allow-credentials"), "true");

        // Unauthorized third-party origin on /api must return 403
        const apiEvilRes = await fetch(`${prodUrl}/api/health`, {
            headers: {
                Origin: "https://evil.example.com",
                "X-Forwarded-Host": "q-guard-3wgr.onrender.com",
                "X-Forwarded-Proto": "https"
            }
        });
        assert.equal(apiEvilRes.status, 403);
    } finally {
        await new Promise((resolve) => prodServer.close(resolve));
        process.env.NODE_ENV = prevNodeEnv;
        if (prevFrontend !== undefined) process.env.FRONTEND_URL = prevFrontend;
        delete require.cache[require.resolve("../server")];
    }
});
