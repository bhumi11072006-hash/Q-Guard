"""
Q-Guard - Custom Quantum Circuit & State Engine

Provides mathematically rigorous simulation for 1-5 qubit quantum circuits:
- Unitary gate application (I, X, Y, Z, H, S, T, RX, RY, RZ, CX, CZ, SWAP)
- Exact Statevector and DensityMatrix evaluation
- Per-qubit partial trace Bloch vectors, spherical angles (theta, phi), and purity
- Shot-based computational basis measurement sampling
- Exact mixed-state fidelity & noise channel analysis via Qiskit Aer DensityMatrix
- OpenQASM 2.0 export and validated import
- Classical simulator runtime & memory benchmarking

Qubit Indexing Convention:
  Qiskit uses little-endian bitstring ordering: |q_{n-1} ... q_1 q_0>.
  Qubit 0 is the rightmost (least significant) bit in computational basis labels.
"""

import math
import resource
import sys
import time
from typing import Any, Dict, List, Optional

import numpy as np
from qiskit import QuantumCircuit, transpile
import qiskit.qasm2 as qasm2
from qiskit.quantum_info import (
    DensityMatrix,
    Operator,
    Statevector,
    partial_trace,
    state_fidelity,
)
from qiskit_aer import AerSimulator

from noise_models import NOISE_METADATA, SUPPORTED_NOISES, create_noise_model

MIN_QUBITS = 1
MAX_QUBITS = 5
MAX_GATES = 200
SUPPORTED_SHOTS = [100, 256, 512, 1024, 2048, 4096, 8192]

SINGLE_QUBIT_GATES = ["i", "x", "y", "z", "h", "s", "t", "rx", "ry", "rz"]
ROTATION_GATES = ["rx", "ry", "rz"]
TWO_QUBIT_GATES = ["cx", "cz", "swap"]
SUPPORTED_GATES = SINGLE_QUBIT_GATES + TWO_QUBIT_GATES

PAULI_X = np.array([[0, 1], [1, 0]], dtype=complex)
PAULI_Y = np.array([[0, -1j], [1j, 0]], dtype=complex)
PAULI_Z = np.array([[1, 0], [0, -1]], dtype=complex)


def _get_memory_mb() -> float:
    """Return current process peak/resident memory in megabytes (OS-aware)."""
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports ru_maxrss in bytes; Linux reports in kilobytes
    if sys.platform == "darwin":
        return round(usage / (1024 * 1024), 2)
    return round(usage / 1024, 2)


def _normalize_gate_spec(raw: Dict[str, Any], num_qubits: int) -> Dict[str, Any]:
    """Normalize and validate a single gate instruction dictionary."""
    if not isinstance(raw, dict):
        raise ValueError("Each gate instruction must be an object.")

    gate_name = str(raw.get("gate", "")).strip().lower()
    if gate_name == "id":
        gate_name = "i"
    if gate_name == "cnot":
        gate_name = "cx"

    if gate_name not in SUPPORTED_GATES:
        raise ValueError(
            f"Unsupported gate '{gate_name}'. Supported gates: {SUPPORTED_GATES}."
        )

    targets = raw.get("targets")
    if targets is None and raw.get("target") is not None:
        targets = [raw.get("target")]
    if targets is None:
        targets = []
    if not isinstance(targets, list):
        raise ValueError("Gate 'targets' must be a list of qubit indices.")

    controls = raw.get("controls")
    if controls is None and raw.get("control") is not None:
        controls = [raw.get("control")]
    if controls is None:
        controls = []
    if not isinstance(controls, list):
        raise ValueError("Gate 'controls' must be a list of qubit indices.")

    targets = [int(q) for q in targets]
    controls = [int(q) for q in controls]

    for q in targets + controls:
        if q < 0 or q >= num_qubits:
            raise ValueError(
                f"Qubit index {q} out of range for {num_qubits}-qubit circuit."
            )

    angle = raw.get("angle")
    if gate_name in ROTATION_GATES:
        if angle is None:
            angle = math.pi / 2
        angle = float(angle)
        if not math.isfinite(angle):
            raise ValueError(f"Rotation angle for {gate_name} must be finite.")
    else:
        angle = None

    if gate_name in SINGLE_QUBIT_GATES:
        if len(targets) != 1 or len(controls) != 0:
            raise ValueError(
                f"Single-qubit gate '{gate_name}' requires exactly 1 target and 0 controls."
            )
    elif gate_name in ("cx", "cz"):
        if len(controls) != 1 or len(targets) != 1:
            raise ValueError(
                f"Two-qubit gate '{gate_name}' requires 1 control and 1 target."
            )
        if controls[0] == targets[0]:
            raise ValueError(
                f"Control and target qubits for '{gate_name}' must be distinct."
            )
    elif gate_name == "swap":
        if len(targets) != 2 or len(controls) != 0:
            raise ValueError("SWAP gate requires exactly 2 target qubits.")
        if targets[0] == targets[1]:
            raise ValueError("SWAP target qubits must be distinct.")

    column = int(raw.get("column", 0))
    return {
        "gate": gate_name,
        "targets": targets,
        "controls": controls,
        "angle": angle,
        "column": max(0, column),
    }


def build_quantum_circuit(
    num_qubits: int,
    gates: List[Dict[str, Any]],
) -> QuantumCircuit:
    """Validate and construct a Qiskit QuantumCircuit from gate instructions."""
    if not isinstance(num_qubits, int) or isinstance(num_qubits, bool):
        raise ValueError("num_qubits must be an integer.")
    if not MIN_QUBITS <= num_qubits <= MAX_QUBITS:
        raise ValueError(f"num_qubits must be between {MIN_QUBITS} and {MAX_QUBITS}.")
    if not isinstance(gates, list):
        raise ValueError("gates must be a list.")
    if len(gates) > MAX_GATES:
        raise ValueError(f"Circuit cannot exceed {MAX_GATES} gates.")

    normalized = [
        (idx, _normalize_gate_spec(g, num_qubits)) for idx, g in enumerate(gates)
    ]
    normalized.sort(key=lambda item: (item[1]["column"], item[0]))

    qc = QuantumCircuit(num_qubits)
    for _, g in normalized:
        name = g["gate"]
        t = g["targets"]
        c = g["controls"]
        angle = g["angle"]

        if name == "i":
            qc.id(t[0])
        elif name == "x":
            qc.x(t[0])
        elif name == "y":
            qc.y(t[0])
        elif name == "z":
            qc.z(t[0])
        elif name == "h":
            qc.h(t[0])
        elif name == "s":
            qc.s(t[0])
        elif name == "t":
            qc.t(t[0])
        elif name == "rx":
            qc.rx(angle, t[0])
        elif name == "ry":
            qc.ry(angle, t[0])
        elif name == "rz":
            qc.rz(angle, t[0])
        elif name == "cx":
            qc.cx(c[0], t[0])
        elif name == "cz":
            qc.cz(c[0], t[0])
        elif name == "swap":
            qc.swap(t[0], t[1])

    return qc


def compute_bloch_vectors(dm: DensityMatrix) -> List[Dict[str, Any]]:
    """
    Compute per-qubit Bloch vectors (x, y, z), purity, spherical angles (theta, phi),
    and entanglement indicator from an N-qubit DensityMatrix via partial trace.
    """
    num_qubits = dm.num_qubits
    overall_purity = float(np.real(dm.purity()))
    vectors = []

    for q in range(num_qubits):
        trace_out = [i for i in range(num_qubits) if i != q]
        if trace_out:
            rho_q = partial_trace(dm, trace_out).data
        else:
            rho_q = dm.data

        x = float(np.real(np.trace(rho_q @ PAULI_X)))
        y = float(np.real(np.trace(rho_q @ PAULI_Y)))
        z = float(np.real(np.trace(rho_q @ PAULI_Z)))
        purity = float(np.real(np.trace(rho_q @ rho_q)))
        radius = math.sqrt(max(0.0, x * x + y * y + z * z))

        # Clamp numerical noise around [-1, 1]
        z_clamped = max(-1.0, min(1.0, z / radius)) if radius > 1e-9 else 0.0
        theta = math.acos(z_clamped) if radius > 1e-9 else 0.0
        phi = math.atan2(y, x) if math.hypot(x, y) > 1e-9 else 0.0
        if phi < 0:
            phi += 2.0 * math.pi

        is_entangled = overall_purity > 0.999 and purity < 0.999 and num_qubits > 1

        vectors.append(
            {
                "qubit": q,
                "x": round(x, 6),
                "y": round(y, 6),
                "z": round(z, 6),
                "radius": round(radius, 6),
                "purity": round(purity, 6),
                "theta_rad": round(theta, 6),
                "phi_rad": round(phi, 6),
                "theta_deg": round(math.degrees(theta), 2),
                "phi_deg": round(math.degrees(phi), 2),
                "is_entangled": bool(is_entangled),
            }
        )

    return vectors


def _format_statevector(sv: Statevector, num_qubits: int) -> List[Dict[str, Any]]:
    """Convert a Qiskit Statevector into structured basis amplitudes & probabilities."""
    entries = []
    probs = sv.probabilities()
    for idx, amp in enumerate(sv.data):
        basis = format(idx, f"0{num_qubits}b")
        real = float(np.real(amp))
        imag = float(np.imag(amp))
        mag = float(abs(amp))
        phase = float(math.atan2(imag, real)) if mag > 1e-12 else 0.0
        entries.append(
            {
                "basis": basis,
                "real": round(real, 6),
                "imag": round(imag, 6),
                "magnitude": round(mag, 6),
                "phase_rad": round(phase, 6),
                "probability": round(float(probs[idx]), 6),
            }
        )
    return entries


def _circuit_metrics(qc: QuantumCircuit, normalized_gates: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Extract gate counts, depth, width, and OpenQASM 2.0 representation."""
    ops = {str(k): int(v) for k, v in qc.count_ops().items()}
    total_gates = sum(v for k, v in ops.items() if k not in ("barrier", "measure"))
    two_q_count = sum(ops.get(g, 0) for g in TWO_QUBIT_GATES)
    one_q_count = total_gates - two_q_count

    return {
        "num_qubits": int(qc.num_qubits),
        "width": int(qc.num_qubits + qc.num_clbits),
        "depth": int(qc.depth()),
        "total_gates": int(total_gates),
        "single_qubit_gates": int(one_q_count),
        "two_qubit_gates": int(two_q_count),
        "gate_counts": ops,
        "complexity_score": int(qc.depth() * max(1, qc.num_qubits) + two_q_count * 2),
        "qasm2": qasm2.dumps(qc),
        "circuit_diagram": str(qc.draw(output="text", fold=110)),
    }


def simulate_custom_circuit(
    num_qubits: int,
    gates: List[Dict[str, Any]],
    shots: int = 1024,
    seed: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Simulate a custom 1-5 qubit circuit:
    - Exact initial & final Statevector
    - Exact complex amplitudes & probabilities
    - Per-qubit Bloch sphere vectors & entanglement status
    - Shot-based measurement counts via AerSimulator
    - Circuit resource & execution time metrics
    """
    if not isinstance(shots, int) or isinstance(shots, bool) or not 1 <= shots <= 20000:
        raise ValueError("shots must be an integer between 1 and 20000.")

    start_ns = time.perf_counter_ns()
    qc = build_quantum_circuit(num_qubits, gates)

    initial_sv = Statevector.from_int(0, 2**num_qubits)
    final_sv = Statevector.from_instruction(qc)
    final_dm = DensityMatrix(final_sv)

    # Run shot-based sampling using AerSimulator
    qc_meas = qc.copy()
    qc_meas.measure_all()
    simulator = AerSimulator()
    compiled = transpile(qc_meas, simulator, optimization_level=0)
    run_kwargs: Dict[str, Any] = {"shots": shots}
    if seed is not None:
        run_kwargs["seed_simulator"] = seed
    counts = simulator.run(compiled, **run_kwargs).result().get_counts()

    # Fill full basis measurement distribution in canonical order
    basis_labels = [format(i, f"0{num_qubits}b") for i in range(2**num_qubits)]
    measurement_counts = {label: int(counts.get(label, 0)) for label in basis_labels}
    measurement_probabilities = {
        label: round(measurement_counts[label] / shots, 6) for label in basis_labels
    }

    bloch_vectors = compute_bloch_vectors(final_dm)
    any_entangled = any(v["is_entangled"] for v in bloch_vectors)
    elapsed_ms = round((time.perf_counter_ns() - start_ns) / 1_000_000, 3)

    return {
        "num_qubits": num_qubits,
        "shots": shots,
        "bitstring_convention": f"little-endian (q_{num_qubits - 1}...q_0)",
        "simulation_method": "exact_statevector + aer_shot_sampling",
        "initial_state": _format_statevector(initial_sv, num_qubits),
        "final_state": _format_statevector(final_sv, num_qubits),
        "probabilities": {
            entry["basis"]: entry["probability"]
            for entry in _format_statevector(final_sv, num_qubits)
        },
        "measurement_counts": measurement_counts,
        "measurement_probabilities": measurement_probabilities,
        "bloch_vectors": bloch_vectors,
        "is_entangled": any_entangled,
        "circuit_info": _circuit_metrics(qc),
        "execution_time_ms": elapsed_ms,
        "memory_mb": _get_memory_mb(),
    }


def import_qasm2_circuit(qasm_code: str) -> Dict[str, Any]:
    """
    Safely parse OpenQASM 2.0 code into Q-Guard's validated gate representation.
    Rejects circuits exceeding 5 qubits, 200 gates, or unsupported custom definitions.
    """
    if not isinstance(qasm_code, str) or not qasm_code.strip():
        raise ValueError("OpenQASM 2.0 input cannot be empty.")
    if len(qasm_code) > 25_000:
        raise ValueError("OpenQASM 2.0 input exceeds maximum allowed size (25 KB).")

    try:
        qc = qasm2.loads(qasm_code)
    except Exception as exc:
        raise ValueError(f"Invalid OpenQASM 2.0 syntax: {exc}") from exc

    if qc.num_qubits < MIN_QUBITS or qc.num_qubits > MAX_QUBITS:
        raise ValueError(
            f"Imported circuit has {qc.num_qubits} qubits; Q-Guard supports {MIN_QUBITS} to {MAX_QUBITS} qubits."
        )

    qubit_index_map = {q: idx for idx, q in enumerate(qc.qubits)}
    gates: List[Dict[str, Any]] = []
    next_col_per_qubit = [0] * qc.num_qubits
    ignored_measurements = 0

    for inst in qc.data:
        name = inst.operation.name.lower()
        if name == "id":
            name = "i"
        if name == "barrier":
            continue
        if name == "measure":
            ignored_measurements += 1
            continue

        if name not in SUPPORTED_GATES:
            raise ValueError(
                f"Unsupported QASM gate '{name}'. Supported: {SUPPORTED_GATES}."
            )

        q_indices = [qubit_index_map[q] for q in inst.qubits]
        col = max(next_col_per_qubit[q] for q in q_indices)
        for q in q_indices:
            next_col_per_qubit[q] = col + 1

        angle = None
        if name in ROTATION_GATES:
            angle = float(inst.operation.params[0]) if inst.operation.params else 0.0

        if name in SINGLE_QUBIT_GATES:
            gates.append(
                {
                    "gate": name,
                    "targets": [q_indices[0]],
                    "controls": [],
                    "angle": angle,
                    "column": col,
                }
            )
        elif name in ("cx", "cz"):
            gates.append(
                {
                    "gate": name,
                    "controls": [q_indices[0]],
                    "targets": [q_indices[1]],
                    "angle": None,
                    "column": col,
                }
            )
        elif name == "swap":
            gates.append(
                {
                    "gate": "swap",
                    "controls": [],
                    "targets": [q_indices[0], q_indices[1]],
                    "angle": None,
                    "column": col,
                }
            )

        if len(gates) > MAX_GATES:
            raise ValueError(f"Imported circuit exceeds {MAX_GATES} gates.")

    return {
        "num_qubits": qc.num_qubits,
        "gates": gates,
        "ignored_measurements": ignored_measurements,
        "circuit_info": _circuit_metrics(build_quantum_circuit(qc.num_qubits, gates)),
    }


def analyze_circuit_noise(
    num_qubits: int,
    gates: List[Dict[str, Any]],
    noise_type: str,
    error_probability: float,
    affected_qubits: Optional[List[int]] = None,
    shots: int = 1024,
    noise_enabled: bool = True,
    noise_application: str = "channel_layer",
    seed: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Compare ideal vs noisy simulation for a 1-5 qubit circuit using:
    1. Exact DensityMatrix simulation (non-unitary Kraus channels modeled accurately).
    2. Shot-based measurement sampling via Qiskit Aer.

    noise_application:
    - "channel_layer": applies an explicit noise probe ('id') once per affected qubit
      after the circuit gates so exact channel physics matches textbook single-step noise.
    - "gate_level": attaches noise to every single-qubit gate on affected qubits (plus 'id').
    """
    if noise_type not in SUPPORTED_NOISES:
        raise ValueError(f"Unsupported noise model: {noise_type}. Choose from {SUPPORTED_NOISES}.")
    if not 0.0 <= error_probability <= 1.0:
        raise ValueError("error_probability must be between 0.0 and 1.0.")
    if not isinstance(shots, int) or isinstance(shots, bool) or not 1 <= shots <= 20000:
        raise ValueError("shots must be between 1 and 20000.")
    if noise_application not in ("channel_layer", "gate_level"):
        raise ValueError("noise_application must be 'channel_layer' or 'gate_level'.")

    qc = build_quantum_circuit(num_qubits, gates)

    if affected_qubits is None or len(affected_qubits) == 0:
        target_qubits = list(range(num_qubits))
    else:
        target_qubits = sorted({int(q) for q in affected_qubits})
        for q in target_qubits:
            if q < 0 or q >= num_qubits:
                raise ValueError(f"Affected qubit {q} out of range for {num_qubits}-qubit circuit.")

    # Ideal simulation
    t0 = time.perf_counter_ns()
    ideal_sv = Statevector.from_instruction(qc)
    ideal_dm = DensityMatrix(ideal_sv)
    ideal_probs_arr = ideal_dm.probabilities()

    ideal_meas_qc = qc.copy()
    ideal_meas_qc.measure_all()
    ideal_sim = AerSimulator()
    run_kwargs: Dict[str, Any] = {"shots": shots}
    if seed is not None:
        run_kwargs["seed_simulator"] = seed
    ideal_counts_raw = (
        ideal_sim.run(transpile(ideal_meas_qc, ideal_sim, optimization_level=0), **run_kwargs)
        .result()
        .get_counts()
    )
    ideal_time_ms = round((time.perf_counter_ns() - t0) / 1_000_000, 3)

    # Noisy simulation
    t1 = time.perf_counter_ns()
    effective_p = float(error_probability) if noise_enabled else 0.0

    qc_noisy = qc.copy()
    if noise_application == "channel_layer":
        for q in target_qubits:
            qc_noisy.id(q)
        target_gates = ["id"]
    else:
        # Also append id on affected qubits that had no gates so idle noise is still visible
        active_qubits = {inst_q for inst in qc.data for inst_q in [qc.qubits.index(qb) for qb in inst.qubits]}
        for q in target_qubits:
            if q not in active_qubits:
                qc_noisy.id(q)
        target_gates = SINGLE_QUBIT_GATES

    noise_model = create_noise_model(
        noise_type=noise_type,
        probability=effective_p,
        max_probability=1.0,
        target_gates=target_gates,
        affected_qubits=target_qubits,
    )

    dm_qc = qc_noisy.copy()
    dm_qc.save_density_matrix()
    dm_sim = AerSimulator(method="density_matrix", noise_model=noise_model)
    dm_res = dm_sim.run(transpile(dm_qc, dm_sim, optimization_level=0)).result()
    noisy_dm = DensityMatrix(dm_res.data(0)["density_matrix"])
    noisy_probs_arr = np.real(noisy_dm.probabilities())

    noisy_meas_qc = qc_noisy.copy()
    noisy_meas_qc.measure_all()
    noisy_shot_sim = AerSimulator(noise_model=noise_model)
    noisy_counts_raw = (
        noisy_shot_sim.run(
            transpile(noisy_meas_qc, noisy_shot_sim, optimization_level=0), **run_kwargs
        )
        .result()
        .get_counts()
    )
    noisy_time_ms = round((time.perf_counter_ns() - t1) / 1_000_000, 3)

    basis_labels = [format(i, f"0{num_qubits}b") for i in range(2**num_qubits)]
    ideal_exact_probs = {
        basis_labels[i]: round(float(ideal_probs_arr[i]), 6) for i in range(len(basis_labels))
    }
    noisy_exact_probs = {
        basis_labels[i]: round(float(noisy_probs_arr[i]), 6) for i in range(len(basis_labels))
    }

    ideal_counts = {label: int(ideal_counts_raw.get(label, 0)) for label in basis_labels}
    noisy_counts = {label: int(noisy_counts_raw.get(label, 0)) for label in basis_labels}
    ideal_shot_probs = {label: round(ideal_counts[label] / shots, 6) for label in basis_labels}
    noisy_shot_probs = {label: round(noisy_counts[label] / shots, 6) for label in basis_labels}

    exact_fidelity = float(state_fidelity(ideal_dm, noisy_dm))
    exact_fidelity = max(0.0, min(1.0, exact_fidelity))
    exact_tvd = float(0.5 * np.sum(np.abs(ideal_probs_arr - noisy_probs_arr)))
    shot_tvd = float(
        0.5 * sum(abs(ideal_shot_probs[b] - noisy_shot_probs[b]) for b in basis_labels)
    )

    ideal_purity = float(np.real(ideal_dm.purity()))
    noisy_purity = float(np.real(noisy_dm.purity()))

    return {
        "num_qubits": num_qubits,
        "shots": shots,
        "noise_enabled": bool(noise_enabled),
        "noise_type": noise_type,
        "noise_metadata": NOISE_METADATA[noise_type],
        "error_probability": effective_p,
        "affected_qubits": target_qubits,
        "noise_application": noise_application,
        "simulation_method": "exact_density_matrix + aer_shot_sampling",
        "ideal_fidelity": 1.0,
        "state_fidelity": round(exact_fidelity, 6),
        "fidelity_drop": round(1.0 - exact_fidelity, 6),
        "ideal_purity": round(ideal_purity, 6),
        "noisy_purity": round(noisy_purity, 6),
        "exact_tvd": round(exact_tvd, 6),
        "measurement_error_impact": round(shot_tvd, 6),
        "ideal_probabilities": ideal_exact_probs,
        "noisy_probabilities": noisy_exact_probs,
        "ideal_shot_counts": ideal_counts,
        "noisy_shot_counts": noisy_counts,
        "ideal_shot_probabilities": ideal_shot_probs,
        "noisy_shot_probabilities": noisy_shot_probs,
        "ideal_bloch_vectors": compute_bloch_vectors(ideal_dm),
        "noisy_bloch_vectors": compute_bloch_vectors(noisy_dm),
        "circuit_info": _circuit_metrics(qc),
        "execution_time_ms": round(ideal_time_ms + noisy_time_ms, 3),
        "ideal_time_ms": ideal_time_ms,
        "noisy_time_ms": noisy_time_ms,
        "memory_mb": _get_memory_mb(),
        "assumptions": (
            "State fidelity F(ρ_ideal, ρ_noisy) is computed exactly from full N-qubit "
            "density matrices via Uhlmann-Jozsa fidelity. Measurement counts reflect "
            "finite-shot stochastic sampling."
        ),
    }
