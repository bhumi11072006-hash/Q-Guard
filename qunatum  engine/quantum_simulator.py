"""
Q-Guard - Quantum Simulator

Executes Qiskit Aer simulations for:
- 3-qubit bit-flip code
- 3-qubit phase-flip code
- 9-qubit Shor code
and compares protected logical survival against an unencoded 1-qubit baseline.
"""

from typing import Optional
import time

from qiskit import transpile
from qiskit_aer import AerSimulator

from circuit_engine import _get_memory_mb
from error_correction import (
    SUPPORTED_CODES,
    SUPPORTED_INITIAL_STATES,
    SUPPORTED_NOISE_SCOPES,
    create_error_correction_circuit,
    create_unencoded_circuit
)
from noise_models import SUPPORTED_NOISES, create_noise_model


SUPPORTED_SHOTS = [256, 1024, 4096, 8192]

THREE_QUBIT_SYNDROME_LABELS = {
    "00": "No error detected",
    "01": "Error on data qubit 0",
    "11": "Error on data qubit 1",
    "10": "Error on data qubit 2"
}

SHOR_BLOCK_OFFSET = {"01": 0, "11": 1, "10": 2}
SHOR_PHASE_BLOCK = {"01": 0, "11": 1, "10": 2}


def describe_shor_syndrome(syndrome_key: str) -> str:
    """Return a human-readable interpretation for a Shor syndrome string 'PF:xx | BF:b0,b1,b2'."""
    if not syndrome_key.startswith("PF:") or " | BF:" not in syndrome_key:
        return "Shor syndrome pattern"
    pf_part, bf_part = syndrome_key.split(" | BF:", 1)
    pf_bits = pf_part.replace("PF:", "").strip()
    bf_blocks = [b.strip() for b in bf_part.split(",")]

    issues = []
    for block_idx, bits in enumerate(bf_blocks):
        if bits in SHOR_BLOCK_OFFSET:
            issues.append(f"Bit-flip on q{3 * block_idx + SHOR_BLOCK_OFFSET[bits]}")
    if pf_bits in SHOR_PHASE_BLOCK:
        issues.append(f"Phase-flip in block {SHOR_PHASE_BLOCK[pf_bits]}")

    return " + ".join(issues) if issues else "No error detected"


def _build_interpretation(
    code_type: str,
    noise_type: str,
    initial_state: str,
    noise_scope: str,
    error_probability: float,
    fidelity: float,
    unencoded_fidelity: float,
    detected_error_rate: float
) -> str:
    """Generate a physically accurate summary for the simulation outcome."""
    code_names = {
        "bit_flip": "3-qubit Bit-Flip code",
        "phase_flip": "3-qubit Phase-Flip code",
        "shor": "9-qubit Shor code"
    }
    scope_desc = (
        "all data qubits independently"
        if noise_scope == "all"
        else "the selected target qubit"
    )
    gain = fidelity - unencoded_fidelity
    gain_pct = gain * 100

    notes = []
    if error_probability == 0:
        notes.append("With error probability 0%, the circuit operates noiselessly.")
    elif code_type == "bit_flip" and noise_type == "phase_flip":
        if initial_state in ("0", "1"):
            notes.append(
                f"Logical |{initial_state}> is encoded in the Z basis (|000>/|111>), "
                "which is invariant under Z (phase-flip) errors."
            )
        else:
            notes.append(
                f"The 3-qubit Bit-Flip code cannot detect phase-flip (Z) errors, "
                f"so superposition |{initial_state}> degrades without syndrome detection."
            )
    elif code_type == "phase_flip" and noise_type == "bit_flip":
        if initial_state in ("0", "1"):
            notes.append(
                f"In the Hadamard encoding (|+++>/|--->), bit-flip (X) errors leave |+++> and |---> "
                "unchanged up to global/per-qubit phase when unencoded in Z."
            )
        else:
            notes.append(
                f"The 3-qubit Phase-Flip code only corrects Z errors; bit-flip (X) errors "
                f"on superposition |{initial_state}> are not corrected."
            )
    elif gain_pct > 0.5:
        notes.append(
            f"Error correction improved logical survival by +{gain_pct:.2f}% "
            f"over the unencoded baseline ({unencoded_fidelity * 100:.2f}% -> {fidelity * 100:.2f}%)."
        )
    elif gain_pct < -0.5:
        notes.append(
            f"At high noise ({error_probability * 100:.0f}% on {scope_desc}), multi-qubit errors "
            f"exceeded the code's correction capacity ({fidelity * 100:.2f}% vs {unencoded_fidelity * 100:.2f}% unencoded)."
        )
    else:
        notes.append(
            f"The {code_names[code_type]} achieved {fidelity * 100:.2f}% logical survival "
            f"with syndromes triggered in {detected_error_rate * 100:.2f}% of shots."
        )

    notes.append(
        f"Simulated |{initial_state}> under {noise_type.replace('_', ' ')} noise "
        f"(p={error_probability * 100:.0f}%, {scope_desc}). Metrics reflect measurement-based "
        "logical state survival."
    )
    return " ".join(notes)


def run_quantum_simulation(
    code_type: str,
    noise_type: str,
    error_probability: float,
    shots: int = 1024,
    target_qubit: int = 0,
    initial_state: str = "0",
    noise_scope: str = "single",
    seed: Optional[int] = None
):
    """
    Execute a quantum error correction simulation and an unencoded baseline.
    """
    if code_type not in SUPPORTED_CODES:
        raise ValueError(
            f"Unsupported code type: {code_type}. Choose from {SUPPORTED_CODES}."
        )

    if noise_type not in SUPPORTED_NOISES:
        raise ValueError(
            f"Unsupported noise type: {noise_type}. Choose from {SUPPORTED_NOISES}."
        )

    if shots not in SUPPORTED_SHOTS:
        raise ValueError(
            f"Shots must be one of {SUPPORTED_SHOTS}."
        )

    if not 0 <= error_probability <= 0.5:
        raise ValueError(
            "Error probability must be between 0 and 0.5."
        )

    max_qubit = 8 if code_type == "shor" else 2
    if not isinstance(target_qubit, int) or isinstance(target_qubit, bool) or not 0 <= target_qubit <= max_qubit:
        raise ValueError(
            f"Target qubit must be between 0 and {max_qubit} for {code_type}."
        )

    if initial_state not in SUPPORTED_INITIAL_STATES:
        raise ValueError(
            f"Initial state must be one of {SUPPORTED_INITIAL_STATES}."
        )

    if noise_scope not in SUPPORTED_NOISE_SCOPES:
        raise ValueError(
            f"Noise scope must be one of {SUPPORTED_NOISE_SCOPES}."
        )

    # Build protected QEC circuit and baseline unencoded circuit
    start_ns = time.perf_counter_ns()
    circuit = create_error_correction_circuit(
        code_type=code_type,
        target_qubit=target_qubit,
        initial_state=initial_state,
        noise_scope=noise_scope
    )
    baseline_circuit = create_unencoded_circuit(initial_state=initial_state)

    # Build selected noise channel
    noise_model = create_noise_model(
        noise_type=noise_type,
        probability=error_probability
    )

    simulator = AerSimulator(noise_model=noise_model)

    compiled_circuit = transpile(circuit, simulator, optimization_level=0)
    compiled_baseline = transpile(baseline_circuit, simulator, optimization_level=0)

    run_kwargs = {"shots": shots}
    if seed is not None:
        run_kwargs["seed_simulator"] = seed

    counts = simulator.run(compiled_circuit, **run_kwargs).result().get_counts()
    baseline_counts = simulator.run(compiled_baseline, **run_kwargs).result().get_counts()
    elapsed_ms = round((time.perf_counter_ns() - start_ns) / 1_000_000, 3)

    total_shots = sum(counts.values())
    if total_shots == 0:
        raise RuntimeError("No measurement results received.")

    baseline_total = sum(baseline_counts.values())
    baseline_zero = baseline_counts.get("0", 0)
    unencoded_fidelity = baseline_zero / baseline_total if baseline_total > 0 else 0.0

    logical_zero_count = 0
    logical_one_count = 0
    recovered_on_attempt_shots = 0
    syndrome_counts = {}
    no_error_syndrome_shots = 0

    for bitstring, count in counts.items():
        registers = bitstring.split()
        # Qiskit lists classical registers in reverse addition order; 'output' was added last
        output_bit = registers[0][-1]

        if code_type == "shor":
            # Registers order: [output, pf, bf2, bf1, bf0]
            pf_bits = registers[1] if len(registers) > 1 else "00"
            bf_blocks = list(reversed(registers[2:5])) if len(registers) >= 5 else ["00", "00", "00"]
            syndrome_key = f"PF:{pf_bits} | BF:{','.join(bf_blocks)}"
            is_zero_syndrome = (pf_bits == "00" and all(b == "00" for b in bf_blocks))
        else:
            syndrome_key = registers[1] if len(registers) > 1 else "unknown"
            is_zero_syndrome = (syndrome_key == "00")

        if output_bit == "0":
            logical_zero_count += count
            if not is_zero_syndrome:
                recovered_on_attempt_shots += count
        else:
            logical_one_count += count

        if is_zero_syndrome:
            no_error_syndrome_shots += count

        syndrome_counts[syndrome_key] = syndrome_counts.get(syndrome_key, 0) + count

    # Sort syndrome_counts descending by shot count for clean presentation
    sorted_syndrome_counts = dict(
        sorted(syndrome_counts.items(), key=lambda kv: kv[1], reverse=True)
    )

    fidelity = logical_zero_count / total_shots
    logical_error_rate = logical_one_count / total_shots
    fidelity_gain = fidelity - unencoded_fidelity
    detected_error_shots = total_shots - no_error_syndrome_shots
    detected_error_rate = detected_error_shots / total_shots
    # QEC recovery rate is defined strictly over shots where a syndrome triggered a correction attempt
    recovery_success_rate = (
        recovered_on_attempt_shots / detected_error_shots
        if detected_error_shots > 0
        else None
    )

    syndrome_descriptions = {}
    if code_type in ("bit_flip", "phase_flip"):
        for code_key in sorted_syndrome_counts:
            syndrome_descriptions[code_key] = THREE_QUBIT_SYNDROME_LABELS.get(
                code_key,
                "Syndrome pattern"
            )
    elif code_type == "shor":
        for code_key in sorted_syndrome_counts:
            syndrome_descriptions[code_key] = describe_shor_syndrome(code_key)

    circuit_diagram = str(circuit.draw(output="text", fold=110))
    gate_counts = {str(k): int(v) for k, v in circuit.count_ops().items()}

    interpretation = _build_interpretation(
        code_type=code_type,
        noise_type=noise_type,
        initial_state=initial_state,
        noise_scope=noise_scope,
        error_probability=error_probability,
        fidelity=fidelity,
        unencoded_fidelity=unencoded_fidelity,
        detected_error_rate=detected_error_rate
    )

    return {
        "code_type": code_type,
        "noise_type": noise_type,
        "error_probability": error_probability,
        "target_qubit": target_qubit,
        "initial_state": initial_state,
        "noise_scope": noise_scope,
        "shots": total_shots,

        "fidelity": fidelity,
        "recovery_success_rate": recovery_success_rate,
        "logical_error_rate": logical_error_rate,
        "unencoded_fidelity": unencoded_fidelity,
        "fidelity_gain": fidelity_gain,
        "valid_correction_attempts": detected_error_shots,
        "successful_recoveries": recovered_on_attempt_shots,

        "syndrome_summary": {
            "syndrome_counts": sorted_syndrome_counts,
            "syndrome_descriptions": syndrome_descriptions,
            "no_error_shots": no_error_syndrome_shots,
            "detected_error_shots": detected_error_shots,
            "successful_recoveries": recovered_on_attempt_shots,
            "detected_error_rate": detected_error_rate,
            "measurement_counts": counts
        },

        "measurement_counts": counts,
        "circuit_diagram": circuit_diagram,
        "circuit_info": {
            "num_qubits": int(circuit.num_qubits),
            "data_qubits": 9 if code_type == "shor" else 3,
            "ancilla_qubits": 2,
            "depth": int(circuit.depth()),
            "gate_counts": gate_counts
        },
        "execution_time_ms": elapsed_ms,
        "memory_mb": _get_memory_mb(),
        "simulation_method": "aer_noisy_shot_sampling",

        "interpretation": interpretation
    }
