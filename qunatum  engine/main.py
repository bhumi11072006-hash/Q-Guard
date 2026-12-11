"""
Q-Guard - Quantum Engine API

FastAPI service connecting the Node.js backend
to the Qiskit quantum simulation engine.
"""

from typing import Any, Dict, List, Optional
import qiskit
import qiskit_aer
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from circuit_engine import (
    MAX_QUBITS,
    MIN_QUBITS,
    SUPPORTED_GATES,
    _get_memory_mb,
    analyze_circuit_noise,
    import_qasm2_circuit,
    simulate_custom_circuit,
)
from error_correction import (
    SUPPORTED_CODES,
    SUPPORTED_INITIAL_STATES,
    SUPPORTED_NOISE_SCOPES,
)
from noise_models import NOISE_METADATA, SUPPORTED_NOISES
from qec_lab import LAB_CODES, LAB_ERROR_TYPES, run_qec_step_lab
from quantum_simulator import run_quantum_simulation


app = FastAPI(
    title="Q-Guard Quantum Engine",
    description="Quantum Simulation, Visualization, Noise & Error Correction Engine",
    version="2.0.0",
)


class SimulationRequest(BaseModel):
    codeType: str = "bit_flip"
    noiseType: str
    errorProbability: float = Field(ge=0, le=0.5)
    shots: int
    targetQubit: int = Field(default=0, ge=0, le=8)
    initialState: str = "0"
    noiseScope: str = "single"


class GateInstruction(BaseModel):
    gate: str
    targets: List[int] = Field(default_factory=list)
    controls: List[int] = Field(default_factory=list)
    angle: Optional[float] = None
    column: int = 0


class CustomCircuitRequest(BaseModel):
    numQubits: int = Field(default=1, ge=MIN_QUBITS, le=MAX_QUBITS)
    gates: List[GateInstruction] = Field(default_factory=list)
    shots: int = Field(default=1024, ge=1, le=20000)


class QasmImportRequest(BaseModel):
    qasm: str


class NoiseAnalyzeRequest(BaseModel):
    numQubits: int = Field(default=1, ge=MIN_QUBITS, le=MAX_QUBITS)
    gates: List[GateInstruction] = Field(default_factory=list)
    noiseType: str = "bit_flip"
    errorProbability: float = Field(default=0.1, ge=0.0, le=1.0)
    affectedQubits: Optional[List[int]] = None
    shots: int = Field(default=1024, ge=1, le=20000)
    noiseEnabled: bool = True
    noiseApplication: str = "channel_layer"


class QecLabRequest(BaseModel):
    codeType: str = "bit_flip"
    initialState: str = "0"
    errorType: str = "X"
    targetQubit: int = Field(default=0, ge=0, le=8)
    applyRecovery: bool = True


@app.get("/")
def home():
    return {
        "success": True,
        "project": "Q-Guard",
        "service": "Quantum Engine",
        "version": "2.0.0",
        "message": "Quantum Engine is running.",
    }


@app.get("/health")
def health():
    return {
        "success": True,
        "status": "online",
        "version": "2.0.0",
        "engine": "Qiskit Aer",
        "qiskit_version": qiskit.__version__,
        "qiskit_aer_version": qiskit_aer.__version__,
        "supported_codes": SUPPORTED_CODES,
        "supported_noise_models": SUPPORTED_NOISES,
        "supported_initial_states": SUPPORTED_INITIAL_STATES,
        "supported_noise_scopes": SUPPORTED_NOISE_SCOPES,
        "supported_gates": SUPPORTED_GATES,
        "max_circuit_qubits": MAX_QUBITS,
        "memory_mb": _get_memory_mb(),
    }


@app.get("/system/info")
def system_info():
    return {
        "success": True,
        "version": "2.0.0",
        "engine": "Qiskit Aer",
        "qiskit_version": qiskit.__version__,
        "qiskit_aer_version": qiskit_aer.__version__,
        "memory_mb": _get_memory_mb(),
        "supported_gates": SUPPORTED_GATES,
        "supported_codes": SUPPORTED_CODES,
        "supported_noise_models": SUPPORTED_NOISES,
        "noise_metadata": NOISE_METADATA,
        "lab_codes": LAB_CODES,
        "lab_error_types": LAB_ERROR_TYPES,
        "simulation_methods": [
            "exact_statevector",
            "exact_density_matrix",
            "aer_noisy_shot_sampling",
        ],
    }


@app.post("/simulate")
def simulate(request: SimulationRequest):
    try:
        result = run_quantum_simulation(
            code_type=request.codeType,
            noise_type=request.noiseType,
            error_probability=request.errorProbability,
            shots=request.shots,
            target_qubit=request.targetQubit,
            initial_state=request.initialState,
            noise_scope=request.noiseScope,
        )
        return {
            "success": True,
            "message": "Quantum simulation completed successfully.",
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Quantum simulation failed: {str(error)}")


@app.post("/circuit/simulate")
def simulate_circuit(request: CustomCircuitRequest):
    try:
        gates_dicts: List[Dict[str, Any]] = [g.model_dump() for g in request.gates]
        result = simulate_custom_circuit(
            num_qubits=request.numQubits,
            gates=gates_dicts,
            shots=request.shots,
        )
        return {
            "success": True,
            "message": "Custom circuit simulation completed.",
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Circuit simulation failed: {str(error)}")


@app.post("/circuit/import-qasm")
def import_qasm(request: QasmImportRequest):
    try:
        result = import_qasm2_circuit(request.qasm)
        return {
            "success": True,
            "message": "OpenQASM 2.0 circuit imported successfully.",
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"QASM import failed: {str(error)}")


@app.post("/noise/analyze")
def analyze_noise(request: NoiseAnalyzeRequest):
    try:
        gates_dicts: List[Dict[str, Any]] = [g.model_dump() for g in request.gates]
        result = analyze_circuit_noise(
            num_qubits=request.numQubits,
            gates=gates_dicts,
            noise_type=request.noiseType,
            error_probability=request.errorProbability,
            affected_qubits=request.affectedQubits,
            shots=request.shots,
            noise_enabled=request.noiseEnabled,
            noise_application=request.noiseApplication,
        )
        return {
            "success": True,
            "message": "Noise analysis completed.",
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Noise analysis failed: {str(error)}")


@app.post("/qec/step-lab")
def qec_step_lab(request: QecLabRequest):
    try:
        result = run_qec_step_lab(
            code_type=request.codeType,
            initial_state=request.initialState,
            error_type=request.errorType,
            target_qubit=request.targetQubit,
            apply_recovery=request.applyRecovery,
        )
        return {
            "success": True,
            "message": "QEC lab step evaluation completed.",
            **result,
        }
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"QEC lab failed: {str(error)}")
