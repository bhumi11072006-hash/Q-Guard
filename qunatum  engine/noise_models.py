"""
Q-Guard - Quantum Noise Models

Creates quantum noise channels using Qiskit Aer for:
1. bit_flip          - Pauli X channel: E(rho) = (1-p)rho + p X rho X
2. phase_flip        - Pauli Z channel: E(rho) = (1-p)rho + p Z rho Z
3. bit_phase_flip    - Pauli Y channel: E(rho) = (1-p)rho + p Y rho Y
4. depolarizing      - Depolarizing channel: E(rho) = (1 - 3p/4)rho + (p/4)(X rho X + Y rho Y + Z rho Z) (Qiskit 1-qubit convention)
5. amplitude_damping - Energy relaxation T1 (Kraus operators K0, K1)
6. phase_damping     - Pure dephasing T2 (Kraus operators K0, K1)
"""

from typing import Iterable, Optional
from qiskit_aer.noise import (
    NoiseModel,
    pauli_error,
    depolarizing_error,
    amplitude_damping_error,
    phase_damping_error,
)

SUPPORTED_NOISES = [
    "bit_flip",
    "phase_flip",
    "bit_phase_flip",
    "depolarizing",
    "amplitude_damping",
    "phase_damping",
]

NOISE_METADATA = {
    "bit_flip": {
        "name": "Bit Flip (Pauli-X)",
        "type": "Unitary Pauli mixture",
        "kraus_count": 2,
        "formula": "E(ρ) = (1 - p)ρ + p XρX",
        "description": "Randomly flips |0⟩ ↔ |1⟩ with probability p.",
    },
    "phase_flip": {
        "name": "Phase Flip (Pauli-Z)",
        "type": "Unitary Pauli mixture",
        "kraus_count": 2,
        "formula": "E(ρ) = (1 - p)ρ + p ZρZ",
        "description": "Randomly inverts relative phase |+⟩ ↔ |-⟩ with probability p.",
    },
    "bit_phase_flip": {
        "name": "Bit-Phase Flip (Pauli-Y)",
        "type": "Unitary Pauli mixture",
        "kraus_count": 2,
        "formula": "E(ρ) = (1 - p)ρ + p YρY",
        "description": "Applies combined bit and phase flip (iXZ = Y) with probability p.",
    },
    "depolarizing": {
        "name": "Depolarizing Channel",
        "type": "Symmetric Pauli channel",
        "kraus_count": 4,
        "formula": "E(ρ) = (1 - 3p/4)ρ + (p/4)(XρX + YρY + ZρZ)",
        "description": "Qiskit 1-qubit depolarizing channel mixing toward the maximally mixed state I/2.",
    },
    "amplitude_damping": {
        "name": "Amplitude Damping (T1)",
        "type": "Non-unitary energy relaxation",
        "kraus_count": 2,
        "formula": "K0 = [[1, 0], [0, √(1-γ)]], K1 = [[0, √γ], [0, 0]]",
        "description": "Models spontaneous relaxation |1⟩ → |0⟩ with damping parameter γ = p.",
    },
    "phase_damping": {
        "name": "Phase Damping (T2)",
        "type": "Non-unitary pure dephasing",
        "kraus_count": 2,
        "formula": "K0 = [[1, 0], [0, √(1-λ)]], K1 = [[0, 0], [0, √λ]]",
        "description": "Decays off-diagonal coherence terms without changing computational basis populations.",
    },
}


def build_single_qubit_error(noise_type: str, probability: float):
    """Build a single-qubit Qiskit Aer QuantumError for the given channel."""
    if noise_type not in SUPPORTED_NOISES:
        raise ValueError(
            f"Unsupported noise model: {noise_type}. Choose from {SUPPORTED_NOISES}."
        )

    if not 0.0 <= probability <= 1.0:
        raise ValueError("Noise probability must be between 0.0 and 1.0.")

    if noise_type == "bit_flip":
        return pauli_error([("X", probability), ("I", 1.0 - probability)])

    if noise_type == "phase_flip":
        return pauli_error([("Z", probability), ("I", 1.0 - probability)])

    if noise_type == "bit_phase_flip":
        return pauli_error([("Y", probability), ("I", 1.0 - probability)])

    if noise_type == "depolarizing":
        return depolarizing_error(probability, 1)

    if noise_type == "amplitude_damping":
        return amplitude_damping_error(probability)

    if noise_type == "phase_damping":
        return phase_damping_error(probability)

    raise ValueError(f"Unsupported noise model: {noise_type}.")


def create_noise_model(
    noise_type: str,
    probability: float,
    max_probability: float = 0.5,
    target_gates: Optional[Iterable[str]] = None,
    affected_qubits: Optional[Iterable[int]] = None,
) -> NoiseModel:
    """
    Create a Qiskit Aer quantum noise model.

    By default, attaches the single-qubit error channel to 'id' gates across
    all qubits so QEC circuits can isolate channel noise from encoding/recovery.
    For custom circuit noise analysis, callers can specify target_gates and
    affected_qubits explicitly.
    """
    if noise_type not in SUPPORTED_NOISES:
        raise ValueError(
            f"Unsupported noise model: {noise_type}. "
            f"Choose from {SUPPORTED_NOISES}."
        )

    if not 0 <= probability <= max_probability:
        raise ValueError(
            f"Probability must be between 0 and {max_probability}."
        )

    noise_model = NoiseModel()

    if probability == 0:
        return noise_model

    error = build_single_qubit_error(noise_type, probability)
    gates = list(target_gates) if target_gates is not None else ["id"]

    if affected_qubits is None:
        noise_model.add_all_qubit_quantum_error(error, gates)
    else:
        for qubit in affected_qubits:
            noise_model.add_quantum_error(error, gates, [int(qubit)])

    return noise_model
