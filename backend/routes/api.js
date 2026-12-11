const express = require("express");
const { dbType, healthCheck } = require("../database");
const { attachWorkspace } = require("../middleware/sessionAuth");
const { createRateLimiter } = require("../middleware/security");

const router = express.Router();

const {
    getCurrentWorkspace,
    registerUser,
    loginUser,
    logoutUser
} = require("../controllers/authController");

const {
    runSimulation,
    getSimulations,
    getSimulationById,
    deleteSimulation,
    clearSimulationHistory,
    getDashboard,
    getAnalytics
} = require("../controllers/simulationController");

const {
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
} = require("../controllers/quantumController");

const apiLimiter = createRateLimiter({
    windowMs: 60_000,
    max: Number(process.env.RATE_LIMIT_API_MAX || 240),
    keyPrefix: "api"
});

const simLimiter = createRateLimiter({
    windowMs: 60_000,
    max: Number(process.env.RATE_LIMIT_SIM_MAX || 45),
    keyPrefix: "sim",
    message: "Simulation rate limit reached. Please wait a few seconds before running more simulations."
});

const authLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: Number(process.env.RATE_LIMIT_AUTH_MAX || 25),
    keyPrefix: "auth",
    message: "Too many authentication attempts. Please try again later."
});

// Combined Backend + Database + Quantum Engine health check (no workspace cookie needed)
router.get("/health", async (req, res) => {
    const engineURL = process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";
    const dbConnected = await healthCheck();

    let engineOnline = false;
    let engineDetails = null;
    try {
        const engineRes = await fetch(`${engineURL}/health`, {
            signal: AbortSignal.timeout(2500)
        });
        if (engineRes.ok) {
            engineDetails = await engineRes.json();
            engineOnline = true;
        }
    } catch {
        engineOnline = false;
    }

    const quantumEngine = {
        status: engineOnline ? "online" : "offline",
        version: engineDetails?.version || null,
        supportedCodes: engineDetails?.supported_codes || [],
        supportedNoiseModels: engineDetails?.supported_noise_models || [],
        supportedGates: engineDetails?.supported_gates || [],
        qiskitVersion: engineDetails?.qiskit_version || null,
        qiskitAerVersion: engineDetails?.qiskit_aer_version || null,
        memoryMb: engineDetails?.memory_mb || null
    };
    if (process.env.NODE_ENV !== "production") {
        quantumEngine.url = engineURL;
    }

    res.status(200).json({
        success: true,
        status: "online",
        version: "2.0.0",
        project: "Q-Guard",
        service: "Backend API",
        database: dbConnected ? "connected" : "error",
        databaseType: dbType,
        quantumEngine,
        timestamp: new Date().toISOString()
    });
});

// Apply rate limiting and isolated workspace / user authentication to all routes below
router.use(apiLimiter);
router.use(attachWorkspace);

// Optional account & workspace routes
router.get("/auth/me", getCurrentWorkspace);
router.post("/auth/register", authLimiter, registerUser);
router.post("/auth/login", authLimiter, loginUser);
router.post("/auth/logout", logoutUser);

// Legacy & QEC batch simulation routes
router.post("/simulate", simLimiter, runSimulation);
router.get("/simulations", getSimulations);
router.get("/simulations/:id", getSimulationById);
router.delete("/simulations", clearSimulationHistory);
router.delete("/simulations/:id", deleteSimulation);
router.get("/dashboard", getDashboard);
router.get("/analytics", getAnalytics);

// Circuit Studio & Saved Circuits
router.post("/circuits/simulate", simLimiter, simulateCircuit);
router.post("/circuits/import-qasm", importQasmCircuit);
router.get("/circuits", getCircuits);
router.post("/circuits", saveCircuit);
router.delete("/circuits/:id", deleteCircuit);

// Advanced Noise Analyzer
router.post("/noise/analyze", simLimiter, analyzeNoise);

// Interactive Error Correction Lab
router.post("/qec/step-lab", simLimiter, runQecLab);

// Unified Experiment History & Management
router.get("/experiments", getExperiments);
router.get("/experiments/:id", getExperimentById);
router.patch("/experiments/:id", updateExperiment);
router.delete("/experiments/:id", deleteExperiment);
router.delete("/experiments", clearAllExperiments);

// Reliability & Resource Benchmarking
router.get("/reliability", getReliabilityAnalysis);
router.get("/resources", getResourceAnalysis);

// Settings & System Info
router.get("/settings", getSettings);
router.put("/settings", updateSettings);
router.post("/settings/reset", resetSettings);

module.exports = router;
