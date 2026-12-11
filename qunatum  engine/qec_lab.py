"""
Q-Guard - Interactive Quantum Error Correction Lab

Provides deterministic 9-stage walkthroughs for:
1. 3-Qubit Bit-Flip Repetition Code (corrects single-qubit X errors)
2. 3-Qubit Phase-Flip Repetition Code (corrects single-qubit Z errors)
3. 9-Qubit Shor Code (corrects any arbitrary single-qubit X, Y, or Z error)

Stages returned:
1. Original logical state (1-qubit Statevector & Bloch vector)
2. Encoding description & unitary summary
3. Encoded physical state (amplitudes & probabilities)
4. Error-injected physical state (after deterministic none / X / Z / Y on target qubit)
5. Syndrome extraction (ancilla parity-check circuit & outcome distribution)
6. Error detection diagnosis (syndrome bits -> detected qubit / blind-spot warning)
7. Recovery operation (conditional X and/or Z gate applied, or none)
8. Final decoded 1-qubit state (after unencoding)
9. Recovery evaluation (exact state fidelity vs original state, pass/fail, limitations)
"""

from typing import Any, Dict, List
import numpy as np
from qiskit import ClassicalRegister, QuantumCircuit, QuantumRegister, transpile
from qiskit.quantum_info import DensityMatrix, Statevector, partial_trace, state_fidelity
from qiskit_aer import AerSimulator

from circuit_engine import compute_bloch_vectors
from quantum_simulator import describe_shor_syndrome

LAB_CODES = ["bit_flip", "phase_flip", "shor"]
LAB_INITIAL_STATES = ["0", "1", "+", "-"]
LAB_ERROR_TYPES = ["none", "X", "Z", "Y"]

SYNDROME_DIAGNOSIS = {
    "00": {"qubit": None, "label": "No parity violation detected (00)"},
    "01": {"qubit": 0, "label": "Parity mismatch on data qubit 0 (syndrome 01)"},
    "11": {"qubit": 1, "label": "Parity mismatch on data qubit 1 (syndrome 11)"},
    "10": {"qubit": 2, "label": "Parity mismatch on data qubit 2 (syndrome 10)"},
}

SHOR_BLOCK_OFFSET = {"01": 0, "11": 1, "10": 2}


def _apply_prep(qc: QuantumCircuit, qubit, initial_state: str):
    if initial_state in ("1", "-"):
        qc.x(qubit)
    if initial_state in ("+", "-"):
        qc.h(qubit)


def _format_ket_probs(sv: Statevector, num_qubits: int) -> List[Dict[str, Any]]:
    probs = sv.probabilities()
    out = []
    for idx, amp in enumerate(sv.data):
        prob = float(probs[idx])
        out.append(
            {
                "basis": format(idx, f"0{num_qubits}b"),
                "real": round(float(np.real(amp)), 6),
                "imag": round(float(np.imag(amp)), 6),
                "probability": round(prob, 6),
            }
        )
    return out


def _apply_error_gate(qc: QuantumCircuit, qubit, error_type: str):
    if error_type == "X":
        qc.x(qubit)
    elif error_type == "Z":
        qc.z(qubit)
    elif error_type == "Y":
        qc.y(qubit)


def _build_3q_lab_circuits(
    code_type: str,
    initial_state: str,
    error_type: str,
    target_qubit: int,
    apply_recovery: bool,
):
    """Construct encoding, error-injected, and full recovery circuits for 3-qubit codes."""
    enc_qc = QuantumCircuit(3)
    _apply_prep(enc_qc, 0, initial_state)
    enc_qc.cx(0, 1)
    enc_qc.cx(0, 2)
    if code_type == "phase_flip":
        enc_qc.h(0)
        enc_qc.h(1)
        enc_qc.h(2)

    err_qc = enc_qc.copy()
    _apply_error_gate(err_qc, target_qubit, error_type)

    data = QuantumRegister(3, "data")
    ancilla = QuantumRegister(2, "ancilla")
    syndrome = ClassicalRegister(2, "syndrome")
    full_qc = QuantumCircuit(data, ancilla, syndrome)

    _apply_prep(full_qc, data[0], initial_state)
    full_qc.cx(data[0], data[1])
    full_qc.cx(data[0], data[2])
    if code_type == "phase_flip":
        full_qc.h(data[0])
        full_qc.h(data[1])
        full_qc.h(data[2])

    full_qc.barrier()
    _apply_error_gate(full_qc, data[target_qubit], error_type)
    full_qc.barrier()

    if code_type == "phase_flip":
        full_qc.h(data[0])
        full_qc.h(data[1])
        full_qc.h(data[2])

    full_qc.cx(data[0], ancilla[0])
    full_qc.cx(data[1], ancilla[0])
    full_qc.cx(data[1], ancilla[1])
    full_qc.cx(data[2], ancilla[1])

    if code_type == "phase_flip":
        full_qc.h(data[0])
        full_qc.h(data[1])
        full_qc.h(data[2])

    full_qc.measure(ancilla[0], syndrome[0])
    full_qc.measure(ancilla[1], syndrome[1])
    full_qc.barrier()

    if apply_recovery:
        if code_type == "bit_flip":
            with full_qc.if_test((syndrome, 1)):
                full_qc.x(data[0])
            with full_qc.if_test((syndrome, 3)):
                full_qc.x(data[1])
            with full_qc.if_test((syndrome, 2)):
                full_qc.x(data[2])
        else:
            with full_qc.if_test((syndrome, 1)):
                full_qc.z(data[0])
            with full_qc.if_test((syndrome, 3)):
                full_qc.z(data[1])
            with full_qc.if_test((syndrome, 2)):
                full_qc.z(data[2])

    full_qc.barrier()

    if code_type == "phase_flip":
        full_qc.h(data[0])
        full_qc.h(data[1])
        full_qc.h(data[2])
    full_qc.cx(data[0], data[2])
    full_qc.cx(data[0], data[1])

    return enc_qc, err_qc, full_qc, data


def _build_shor_lab_circuits(
    initial_state: str,
    error_type: str,
    target_qubit: int,
    apply_recovery: bool,
):
    """Construct encoding, error-injected, and full recovery circuits for 9-qubit Shor code."""
    enc_qc = QuantumCircuit(9)
    _apply_prep(enc_qc, 0, initial_state)
    enc_qc.cx(0, 3)
    enc_qc.cx(0, 6)
    enc_qc.h(0)
    enc_qc.h(3)
    enc_qc.h(6)
    for block_start in (0, 3, 6):
        enc_qc.cx(block_start, block_start + 1)
        enc_qc.cx(block_start, block_start + 2)

    err_qc = enc_qc.copy()
    _apply_error_gate(err_qc, target_qubit, error_type)

    data = QuantumRegister(9, "data")
    ancilla = QuantumRegister(2, "ancilla")
    bf0 = ClassicalRegister(2, "bf0")
    bf1 = ClassicalRegister(2, "bf1")
    bf2 = ClassicalRegister(2, "bf2")
    pf = ClassicalRegister(2, "pf")
    full_qc = QuantumCircuit(data, ancilla, bf0, bf1, bf2, pf)

    _apply_prep(full_qc, data[0], initial_state)
    full_qc.cx(data[0], data[3])
    full_qc.cx(data[0], data[6])
    full_qc.h(data[0])
    full_qc.h(data[3])
    full_qc.h(data[6])
    for block_start in (0, 3, 6):
        full_qc.cx(data[block_start], data[block_start + 1])
        full_qc.cx(data[block_start], data[block_start + 2])

    full_qc.barrier()
    _apply_error_gate(full_qc, data[target_qubit], error_type)
    full_qc.barrier()

    # Inner bit-flip syndrome detection & recovery per block
    for block_idx, reg in enumerate((bf0, bf1, bf2)):
        base = 3 * block_idx
        full_qc.cx(data[base], ancilla[0])
        full_qc.cx(data[base + 1], ancilla[0])
        full_qc.cx(data[base + 1], ancilla[1])
        full_qc.cx(data[base + 2], ancilla[1])

        full_qc.measure(ancilla[0], reg[0])
        full_qc.measure(ancilla[1], reg[1])

        if apply_recovery:
            with full_qc.if_test((reg, 1)):
                full_qc.x(data[base])
            with full_qc.if_test((reg, 3)):
                full_qc.x(data[base + 1])
            with full_qc.if_test((reg, 2)):
                full_qc.x(data[base + 2])

        full_qc.reset(ancilla[0])
        full_qc.reset(ancilla[1])

    full_qc.barrier()

    # Outer phase-flip syndrome detection (X0..X5 and X3..X8) & recovery
    full_qc.h(ancilla[0])
    full_qc.h(ancilla[1])
    for q_idx in range(0, 6):
        full_qc.cx(ancilla[0], data[q_idx])
    for q_idx in range(3, 9):
        full_qc.cx(ancilla[1], data[q_idx])
    full_qc.h(ancilla[0])
    full_qc.h(ancilla[1])

    full_qc.measure(ancilla[0], pf[0])
    full_qc.measure(ancilla[1], pf[1])

    if apply_recovery:
        with full_qc.if_test((pf, 1)):
            full_qc.z(data[0])
        with full_qc.if_test((pf, 3)):
            full_qc.z(data[3])
        with full_qc.if_test((pf, 2)):
            full_qc.z(data[6])

    full_qc.barrier()

    # Unencode back to data[0]
    for block_start in (0, 3, 6):
        full_qc.cx(data[block_start], data[block_start + 2])
        full_qc.cx(data[block_start], data[block_start + 1])
    full_qc.h(data[0])
    full_qc.h(data[3])
    full_qc.h(data[6])
    full_qc.cx(data[0], data[6])
    full_qc.cx(data[0], data[3])

    return enc_qc, err_qc, full_qc, data


def run_qec_step_lab(
    code_type: str = "bit_flip",
    initial_state: str = "0",
    error_type: str = "X",
    target_qubit: int = 0,
    apply_recovery: bool = True,
) -> Dict[str, Any]:
    """Run the 9-stage interactive QEC laboratory simulation."""
    if code_type not in LAB_CODES:
        raise ValueError(f"Unsupported lab code '{code_type}'. Choose from {LAB_CODES}.")
    if initial_state not in LAB_INITIAL_STATES:
        raise ValueError(f"Unsupported initial state '{initial_state}'. Choose from {LAB_INITIAL_STATES}.")
    if error_type not in LAB_ERROR_TYPES:
        raise ValueError(f"Unsupported error type '{error_type}'. Choose from {LAB_ERROR_TYPES}.")

    num_data_qubits = 9 if code_type == "shor" else 3
    if (
        not isinstance(target_qubit, int)
        or isinstance(target_qubit, bool)
        or target_qubit not in range(num_data_qubits)
    ):
        raise ValueError(f"target_qubit must be between 0 and {num_data_qubits - 1} for {code_type}.")

    # Stage 1: Original 1-qubit logical state
    orig_qc = QuantumCircuit(1)
    _apply_prep(orig_qc, 0, initial_state)
    orig_sv = Statevector.from_instruction(orig_qc)
    orig_dm = DensityMatrix(orig_sv)
    orig_bloch = compute_bloch_vectors(orig_dm)[0]

    # Stages 2-8: Build encoding, error-injected, and full recovery circuits
    if code_type == "shor":
        enc_qc, err_qc, full_qc, data_reg = _build_shor_lab_circuits(
            initial_state, error_type, target_qubit, apply_recovery
        )
    else:
        enc_qc, err_qc, full_qc, data_reg = _build_3q_lab_circuits(
            code_type, initial_state, error_type, target_qubit, apply_recovery
        )

    enc_sv = Statevector.from_instruction(enc_qc)
    err_sv = Statevector.from_instruction(err_qc)

    # Exact post-recovery 1-qubit reduced density matrix on data[0]
    dm_qc = full_qc.copy()
    if code_type == "shor":
        dm_qc.save_density_matrix(qubits=[data_reg[0]])
        dm_sim = AerSimulator(method="statevector")
        dm_res = dm_sim.run(transpile(dm_qc, dm_sim, optimization_level=0), shots=1).result()
        final_dm = DensityMatrix(np.asarray(dm_res.data(0)["density_matrix"]))
    else:
        dm_qc.save_density_matrix()
        dm_sim = AerSimulator(method="density_matrix")
        dm_res = dm_sim.run(transpile(dm_qc, dm_sim, optimization_level=0)).result()
        full_dm = DensityMatrix(np.asarray(dm_res.data(0)["density_matrix"]))
        final_dm = partial_trace(full_dm, [1, 2, 3, 4])

    final_bloch = compute_bloch_vectors(final_dm)[0]
    fidelity = float(state_fidelity(orig_dm, final_dm))
    fidelity = max(0.0, min(1.0, round(fidelity, 6)))

    # Measure syndrome distribution with Aer shots
    shot_sim = AerSimulator()
    raw_counts = shot_sim.run(
        transpile(full_qc, shot_sim, optimization_level=0), shots=256
    ).result().get_counts()

    if code_type == "shor":
        syndrome_counts: Dict[str, int] = {}
        for bitstring, count in raw_counts.items():
            # Registers order in Qiskit string (reverse addition): [pf, bf2, bf1, bf0]
            parts = bitstring.split()
            pf_bits = parts[0] if len(parts) > 0 else "00"
            bf_blocks = list(reversed(parts[1:4])) if len(parts) >= 4 else ["00", "00", "00"]
            key = f"PF:{pf_bits} | BF:{','.join(bf_blocks)}"
            syndrome_counts[key] = syndrome_counts.get(key, 0) + count
        dominant_syndrome = max(syndrome_counts.items(), key=lambda kv: kv[1])[0]
        shor_diag = describe_shor_syndrome(dominant_syndrome)
        is_zero_syndrome = dominant_syndrome == "PF:00 | BF:00,00,00"

        # Parse recovery gates applied for Shor
        pf_part, bf_part = dominant_syndrome.split(" | BF:", 1)
        pf_bits = pf_part.replace("PF:", "").strip()
        bf_blocks = [b.strip() for b in bf_part.split(",")]
        ops_list = []
        detected_q = None
        for b_idx, bits in enumerate(bf_blocks):
            if bits in SHOR_BLOCK_OFFSET:
                detected_q = 3 * b_idx + SHOR_BLOCK_OFFSET[bits]
                ops_list.append(f"X(data[{detected_q}])")
        if pf_bits in SHOR_BLOCK_OFFSET:
            block_num = SHOR_BLOCK_OFFSET[pf_bits]
            if detected_q is None:
                detected_q = 3 * block_num
            ops_list.append(f"Z(data[{3 * block_num}])")

        diagnosis = {"qubit": detected_q, "label": f"{shor_diag} ({dominant_syndrome})"}
        recovery_op = "None (Identity)" if (not apply_recovery or not ops_list) else " + ".join(ops_list)
    else:
        syndrome_counts = raw_counts
        dominant_syndrome = max(syndrome_counts.items(), key=lambda kv: kv[1])[0]
        is_zero_syndrome = dominant_syndrome == "00"
        diagnosis = SYNDROME_DIAGNOSIS.get(
            dominant_syndrome,
            {"qubit": None, "label": f"Syndrome {dominant_syndrome}"},
        )
        if not apply_recovery or is_zero_syndrome:
            recovery_op = "None (Identity)"
        else:
            gate_char = "X" if code_type == "bit_flip" else "Z"
            recovery_op = f"{gate_char} gate on data qubit {diagnosis['qubit']}"

    success = fidelity >= 0.999
    if error_type == "none":
        status_note = "No error was injected; the logical state remained intact (fidelity 100%)."
    elif success and apply_recovery and not is_zero_syndrome:
        status_note = (
            f"Syndrome '{dominant_syndrome}' accurately identified the {error_type} error "
            f"(data[{diagnosis['qubit']}]). Applying {recovery_op} restored the logical state "
            f"|{initial_state}⟩ with 100.00% fidelity."
        )
    elif success and error_type in ("Z", "X") and (
        (code_type == "bit_flip" and error_type == "Z" and initial_state in ("0", "1"))
        or (code_type == "phase_flip" and error_type == "X" and initial_state in ("0", "1"))
    ):
        status_note = (
            f"The {code_type.replace('_', ' ')} code did NOT detect the {error_type} error "
            f"(syndrome remained '00'), but computational basis |{initial_state}⟩ happened to be "
            f"an eigenstate of that encoded error up to global phase. Try |+⟩ or |-⟩ to see the hidden failure!"
        )
    elif not apply_recovery and not success:
        status_note = (
            f"Recovery was disabled. The {error_type} error remained uncorrected, "
            f"reducing final state fidelity to {fidelity * 100:.2f}%."
        )
    elif not apply_recovery and success:
        status_note = (
            f"Recovery was disabled (syndrome '{dominant_syndrome}' detected the {error_type} error on "
            f"data[{diagnosis['qubit']}]), though data[0] remained invariant in this unencoding projection. "
            f"Test {error_type} on data[0] with |0⟩/|1⟩ (for Z) or |+⟩/|-⟩ (for X), or Y on data[0], to observe 0% uncorrected fidelity."
        )
    else:
        status_note = (
            f"Recovery failed (final fidelity {fidelity * 100:.2f}%): the 3-qubit "
            f"{code_type.replace('_', ' ')} code cannot fully correct a {error_type} error on |{initial_state}⟩."
        )

    if code_type == "bit_flip":
        basis_codewords = "|0⟩_L = |000⟩, |1⟩_L = |111⟩"
        enc_gates = ["CX(q0→q1)", "CX(q0→q2)"]
        stabilizers = ["Z0Z1", "Z1Z2"]
        limitations = (
            "A 3-qubit bit-flip code is NOT a full quantum error-correcting code: "
            "it only corrects single-qubit X errors and is blind to Z phase flips and Y errors "
            "(and assumes noiseless syndrome/recovery gates in this walkthrough)."
        )
    elif code_type == "phase_flip":
        basis_codewords = "|0⟩_L = |+++⟩, |1⟩_L = |---⟩"
        enc_gates = ["CX(q0→q1)", "CX(q0→q2)", "H(q0)", "H(q1)", "H(q2)"]
        stabilizers = ["X0X1", "X1X2"]
        limitations = (
            "A 3-qubit phase-flip code is NOT a full quantum error-correcting code: "
            "it only corrects single-qubit Z errors and is blind to X bit flips and Y errors "
            "(and assumes noiseless syndrome/recovery gates in this walkthrough)."
        )
    else:
        basis_codewords = "|0⟩_L = (|000⟩+|111⟩)^⊗3/2√2, |1⟩_L = (|000⟩-|111⟩)^⊗3/2√2"
        enc_gates = [
            "CX(q0→q3)", "CX(q0→q6)", "H(q0,q3,q6)",
            "CX(q0→q1,q2)", "CX(q3→q4,q5)", "CX(q6→q7,q8)",
        ]
        stabilizers = ["Z0Z1", "Z1Z2", "Z3Z4", "Z4Z5", "Z6Z7", "Z7Z8", "X0..X5", "X3..X8"]
        limitations = (
            "The 9-qubit Shor code IS a full single-qubit quantum error-correcting code capable of "
            "correcting any arbitrary single-qubit X, Y, or Z error. However, it fails if 2+ errors "
            "occur simultaneously in the same block or across phase blocks, and this step-lab assumes noiseless syndrome/recovery gates."
        )

    enc_nonzero = [a for a in _format_ket_probs(enc_sv, num_data_qubits) if a["probability"] > 1e-6]
    err_nonzero = [a for a in _format_ket_probs(err_sv, num_data_qubits) if a["probability"] > 1e-6]

    return {
        "code_type": code_type,
        "initial_state": initial_state,
        "error_type": error_type,
        "target_qubit": target_qubit,
        "recovery_applied": bool(apply_recovery),
        "stages": {
            "1_original_state": {
                "label": f"|{initial_state}⟩",
                "amplitudes": _format_ket_probs(orig_sv, 1),
                "bloch": orig_bloch,
            },
            "2_encoding": {
                "basis_codewords": basis_codewords,
                "gates": enc_gates,
            },
            "3_encoded_state": {
                "amplitudes": [] if code_type == "shor" else _format_ket_probs(enc_sv, 3),
                "nonzero_terms": enc_nonzero[:16],
                "total_nonzero_terms": len(enc_nonzero),
            },
            "4_error_injected": {
                "operation": (
                    "None" if error_type == "none" else f"{error_type} on data[{target_qubit}]"
                ),
                "nonzero_terms": err_nonzero[:16],
                "total_nonzero_terms": len(err_nonzero),
            },
            "5_syndrome_extraction": {
                "stabilizers": stabilizers,
                "syndrome_counts": syndrome_counts,
            },
            "6_error_detection": {
                "syndrome": dominant_syndrome,
                "detected_qubit": diagnosis["qubit"],
                "diagnosis": diagnosis["label"],
            },
            "7_recovery_operation": {
                "applied": bool(apply_recovery and not is_zero_syndrome),
                "operation": recovery_op,
            },
            "8_final_state": {
                "bloch": final_bloch,
                "purity": round(float(np.real(final_dm.purity())), 6),
                "probabilities": {
                    "0": round(float(np.real(final_dm.data[0, 0])), 6),
                    "1": round(float(np.real(final_dm.data[1, 1])), 6),
                },
            },
            "9_evaluation": {
                "fidelity": fidelity,
                "recovery_success": bool(success),
                "summary": status_note,
            },
        },
        "circuit_diagram": str(full_qc.draw(output="text", fold=110)),
        "limitations": limitations,
    }
