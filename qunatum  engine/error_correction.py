"""
Q-Guard - Quantum Error Correction Circuits

Implements:
1. 3-Qubit Bit-Flip Repetition Code (bit_flip)
2. 3-Qubit Phase-Flip Repetition Code (phase_flip)
3. 9-Qubit Shor Code (shor)
4. 1-Qubit Unencoded Baseline Circuit (for QEC comparison)

Each QEC circuit includes:
- Initial logical state preparation (|0>, |1>, |+>, |->)
- Logical encoding
- Configurable noise injection (single target qubit or all data qubits)
- Ancilla-based syndrome measurement
- Conditional recovery operations
- Unencoding + inverse state preparation + logical output measurement
"""

from qiskit import (
    QuantumCircuit,
    QuantumRegister,
    ClassicalRegister
)


SUPPORTED_CODES = ["bit_flip", "phase_flip", "shor"]
SUPPORTED_INITIAL_STATES = ["0", "1", "+", "-"]
SUPPORTED_NOISE_SCOPES = ["single", "all"]


def _validate_circuit_inputs(
    num_data_qubits: int,
    target_qubit: int,
    initial_state: str,
    noise_scope: str
):
    if target_qubit not in range(num_data_qubits):
        raise ValueError(
            f"Target qubit must be between 0 and {num_data_qubits - 1}."
        )
    if initial_state not in SUPPORTED_INITIAL_STATES:
        raise ValueError(
            f"Initial state must be one of {SUPPORTED_INITIAL_STATES}."
        )
    if noise_scope not in SUPPORTED_NOISE_SCOPES:
        raise ValueError(
            f"Noise scope must be one of {SUPPORTED_NOISE_SCOPES}."
        )


def _apply_state_prep(qc: QuantumCircuit, qubit, initial_state: str):
    """Prepare |0>, |1>, |+>, or |-> from |0>."""
    if initial_state in ("1", "-"):
        qc.x(qubit)
    if initial_state in ("+", "-"):
        qc.h(qubit)


def _apply_inverse_state_prep(qc: QuantumCircuit, qubit, initial_state: str):
    """Map the ideal initial_state back to |0> for logical survival measurement."""
    if initial_state in ("+", "-"):
        qc.h(qubit)
    if initial_state in ("1", "-"):
        qc.x(qubit)


def _inject_noise_gates(
    qc: QuantumCircuit,
    data: QuantumRegister,
    target_qubit: int,
    noise_scope: str
):
    """Place explicit identity gates where Aer attaches the noise model."""
    if noise_scope == "all":
        for idx in range(len(data)):
            qc.id(data[idx])
    else:
        qc.id(data[target_qubit])


def create_bit_flip_circuit(
    target_qubit: int = 0,
    initial_state: str = "0",
    noise_scope: str = "single"
) -> QuantumCircuit:
    """Build the 3-qubit bit-flip error correction circuit."""
    _validate_circuit_inputs(3, target_qubit, initial_state, noise_scope)

    data = QuantumRegister(3, "data")
    ancilla = QuantumRegister(2, "ancilla")
    syndrome = ClassicalRegister(2, "syndrome")
    output = ClassicalRegister(1, "output")

    qc = QuantumCircuit(data, ancilla, syndrome, output)

    # Step 0: Prepare logical input state
    _apply_state_prep(qc, data[0], initial_state)

    # Step 1: Encode logical qubit into 3-qubit bit-flip code
    qc.cx(data[0], data[1])
    qc.cx(data[0], data[2])

    qc.barrier()

    # Step 2: Inject selected noise channel
    _inject_noise_gates(qc, data, target_qubit, noise_scope)

    qc.barrier()

    # Step 3: Measure Z0Z1 and Z1Z2 parity checks
    qc.cx(data[0], ancilla[0])
    qc.cx(data[1], ancilla[0])
    qc.cx(data[1], ancilla[1])
    qc.cx(data[2], ancilla[1])

    qc.measure(ancilla[0], syndrome[0])
    qc.measure(ancilla[1], syndrome[1])

    qc.barrier()

    # Step 4: Correct detected bit-flip error
    with qc.if_test((syndrome, 1)):
        qc.x(data[0])
    with qc.if_test((syndrome, 3)):
        qc.x(data[1])
    with qc.if_test((syndrome, 2)):
        qc.x(data[2])

    qc.barrier()

    # Step 5: Unencode, invert state prep, and measure logical survival
    qc.cx(data[0], data[2])
    qc.cx(data[0], data[1])
    _apply_inverse_state_prep(qc, data[0], initial_state)
    qc.measure(data[0], output[0])

    return qc


def create_phase_flip_circuit(
    target_qubit: int = 0,
    initial_state: str = "0",
    noise_scope: str = "single"
) -> QuantumCircuit:
    """Build the 3-qubit phase-flip error correction circuit."""
    _validate_circuit_inputs(3, target_qubit, initial_state, noise_scope)

    data = QuantumRegister(3, "data")
    ancilla = QuantumRegister(2, "ancilla")
    syndrome = ClassicalRegister(2, "syndrome")
    output = ClassicalRegister(1, "output")

    qc = QuantumCircuit(data, ancilla, syndrome, output)

    # Step 0: Prepare logical input state
    _apply_state_prep(qc, data[0], initial_state)

    # Step 1: Encode into Hadamard basis (|0>_L = |+++>, |1>_L = |--->)
    qc.cx(data[0], data[1])
    qc.cx(data[0], data[2])
    qc.h(data[0])
    qc.h(data[1])
    qc.h(data[2])

    qc.barrier()

    # Step 2: Inject selected noise channel
    _inject_noise_gates(qc, data, target_qubit, noise_scope)

    qc.barrier()

    # Step 3: Measure X0X1 and X1X2 parity checks via Hadamard basis rotation
    qc.h(data[0])
    qc.h(data[1])
    qc.h(data[2])

    qc.cx(data[0], ancilla[0])
    qc.cx(data[1], ancilla[0])
    qc.cx(data[1], ancilla[1])
    qc.cx(data[2], ancilla[1])

    qc.h(data[0])
    qc.h(data[1])
    qc.h(data[2])

    qc.measure(ancilla[0], syndrome[0])
    qc.measure(ancilla[1], syndrome[1])

    qc.barrier()

    # Step 4: Correct detected phase-flip error with conditional Z gate
    with qc.if_test((syndrome, 1)):
        qc.z(data[0])
    with qc.if_test((syndrome, 3)):
        qc.z(data[1])
    with qc.if_test((syndrome, 2)):
        qc.z(data[2])

    qc.barrier()

    # Step 5: Unencode, invert state prep, and measure logical survival
    qc.h(data[0])
    qc.h(data[1])
    qc.h(data[2])
    qc.cx(data[0], data[2])
    qc.cx(data[0], data[1])
    _apply_inverse_state_prep(qc, data[0], initial_state)
    qc.measure(data[0], output[0])

    return qc


def create_shor_circuit(
    target_qubit: int = 0,
    initial_state: str = "0",
    noise_scope: str = "single"
) -> QuantumCircuit:
    """Build the 9-qubit Shor error correction circuit."""
    _validate_circuit_inputs(9, target_qubit, initial_state, noise_scope)

    data = QuantumRegister(9, "data")
    ancilla = QuantumRegister(2, "ancilla")
    bf0 = ClassicalRegister(2, "bf0")
    bf1 = ClassicalRegister(2, "bf1")
    bf2 = ClassicalRegister(2, "bf2")
    pf = ClassicalRegister(2, "pf")
    output = ClassicalRegister(1, "output")

    qc = QuantumCircuit(data, ancilla, bf0, bf1, bf2, pf, output)

    # Step 0: Prepare logical input state
    _apply_state_prep(qc, data[0], initial_state)

    # Step 1: Outer phase-flip encoding across 3 blocks
    qc.cx(data[0], data[3])
    qc.cx(data[0], data[6])
    qc.h(data[0])
    qc.h(data[3])
    qc.h(data[6])

    # Step 2: Inner bit-flip encoding within each 3-qubit block
    for block_start in (0, 3, 6):
        qc.cx(data[block_start], data[block_start + 1])
        qc.cx(data[block_start], data[block_start + 2])

    qc.barrier()

    # Step 3: Inject selected noise channel
    _inject_noise_gates(qc, data, target_qubit, noise_scope)

    qc.barrier()

    # Step 4: Inner bit-flip syndrome detection & recovery per block
    for block_idx, reg in enumerate((bf0, bf1, bf2)):
        base = 3 * block_idx
        qc.cx(data[base], ancilla[0])
        qc.cx(data[base + 1], ancilla[0])
        qc.cx(data[base + 1], ancilla[1])
        qc.cx(data[base + 2], ancilla[1])

        qc.measure(ancilla[0], reg[0])
        qc.measure(ancilla[1], reg[1])

        with qc.if_test((reg, 1)):
            qc.x(data[base])
        with qc.if_test((reg, 3)):
            qc.x(data[base + 1])
        with qc.if_test((reg, 2)):
            qc.x(data[base + 2])

        qc.reset(ancilla[0])
        qc.reset(ancilla[1])

    qc.barrier()

    # Step 5: Outer phase-flip syndrome detection (X0..X5 and X3..X8) & recovery
    qc.h(ancilla[0])
    qc.h(ancilla[1])
    for q_idx in range(0, 6):
        qc.cx(ancilla[0], data[q_idx])
    for q_idx in range(3, 9):
        qc.cx(ancilla[1], data[q_idx])
    qc.h(ancilla[0])
    qc.h(ancilla[1])

    qc.measure(ancilla[0], pf[0])
    qc.measure(ancilla[1], pf[1])

    with qc.if_test((pf, 1)):
        qc.z(data[0])
    with qc.if_test((pf, 3)):
        qc.z(data[3])
    with qc.if_test((pf, 2)):
        qc.z(data[6])

    qc.barrier()

    # Step 6: Unencode, invert state prep, and measure logical survival
    for block_start in (0, 3, 6):
        qc.cx(data[block_start], data[block_start + 2])
        qc.cx(data[block_start], data[block_start + 1])

    qc.h(data[0])
    qc.h(data[3])
    qc.h(data[6])
    qc.cx(data[0], data[6])
    qc.cx(data[0], data[3])

    _apply_inverse_state_prep(qc, data[0], initial_state)
    qc.measure(data[0], output[0])

    return qc


def create_unencoded_circuit(initial_state: str = "0") -> QuantumCircuit:
    """Build a 1-qubit unencoded baseline circuit for QEC comparison."""
    if initial_state not in SUPPORTED_INITIAL_STATES:
        raise ValueError(
            f"Initial state must be one of {SUPPORTED_INITIAL_STATES}."
        )

    data = QuantumRegister(1, "data")
    output = ClassicalRegister(1, "output")
    qc = QuantumCircuit(data, output)

    _apply_state_prep(qc, data[0], initial_state)
    qc.id(data[0])
    _apply_inverse_state_prep(qc, data[0], initial_state)
    qc.measure(data[0], output[0])

    return qc


def create_error_correction_circuit(
    code_type: str = "bit_flip",
    target_qubit: int = 0,
    initial_state: str = "0",
    noise_scope: str = "single"
) -> QuantumCircuit:
    """Create the requested QEC circuit."""
    if code_type == "bit_flip":
        return create_bit_flip_circuit(target_qubit, initial_state, noise_scope)
    if code_type == "phase_flip":
        return create_phase_flip_circuit(target_qubit, initial_state, noise_scope)
    if code_type == "shor":
        return create_shor_circuit(target_qubit, initial_state, noise_scope)

    raise ValueError(
        f"Unsupported code type: {code_type}. Choose from {SUPPORTED_CODES}."
    )
