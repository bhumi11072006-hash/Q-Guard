"""
Unit tests for Q-Guard Python Quantum Engine.
Verifies exact quantum state math, gate matrices, tensor ordering, normalization,
noise channels, density matrix validity, OpenQASM 2.0 import/export, and QEC codes.
"""

import math
import os
import sys
import unittest

import numpy as np
from qiskit.quantum_info import DensityMatrix, Operator, Statevector

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from circuit_engine import (
    analyze_circuit_noise,
    build_quantum_circuit,
    import_qasm2_circuit,
    simulate_custom_circuit,
)
from noise_models import SUPPORTED_NOISES, build_single_qubit_error
from qec_lab import run_qec_step_lab
from quantum_simulator import run_quantum_simulation


class TestCircuitEngine(unittest.TestCase):
    def test_initial_state_zero_and_normalization(self):
        res = simulate_custom_circuit(num_qubits=2, gates=[], shots=256, seed=42)
        self.assertAlmostEqual(res["probabilities"]["00"], 1.0, places=5)
        self.assertAlmostEqual(res["bloch_vectors"][0]["z"], 1.0, places=5)
        norm = sum(entry["magnitude"] ** 2 for entry in res["final_state"])
        self.assertAlmostEqual(norm, 1.0, places=5)

    def test_x_gate_flips_zero_to_one(self):
        res = simulate_custom_circuit(
            num_qubits=1,
            gates=[{"gate": "x", "targets": [0], "column": 0}],
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res["probabilities"]["1"], 1.0, places=5)
        self.assertAlmostEqual(res["bloch_vectors"][0]["z"], -1.0, places=5)
        self.assertEqual(res["measurement_counts"]["1"], 256)

    def test_hadamard_superposition_and_50_50_measurement(self):
        res = simulate_custom_circuit(
            num_qubits=1,
            gates=[{"gate": "h", "targets": [0], "column": 0}],
            shots=4096,
            seed=42,
        )
        self.assertAlmostEqual(res["probabilities"]["0"], 0.5, places=5)
        self.assertAlmostEqual(res["probabilities"]["1"], 0.5, places=5)
        self.assertAlmostEqual(res["bloch_vectors"][0]["x"], 1.0, places=5)
        # Statistical 50/50 check over 4096 shots (within 4 sigma ~ 128 shots)
        c0 = res["measurement_counts"]["0"]
        c1 = res["measurement_counts"]["1"]
        self.assertEqual(c0 + c1, 4096)
        self.assertGreater(c0, 1900)
        self.assertGreater(c1, 1900)

    def test_gate_matrices_unitary_and_analytical(self):
        # Verify compiled circuit operators match textbook unitary matrices
        qc_h = build_quantum_circuit(1, [{"gate": "h", "targets": [0], "column": 0}])
        expected_h = np.array([[1, 1], [1, -1]], dtype=complex) / math.sqrt(2)
        self.assertTrue(np.allclose(Operator(qc_h).data, expected_h, atol=1e-8))

        qc_y = build_quantum_circuit(1, [{"gate": "y", "targets": [0], "column": 0}])
        expected_y = np.array([[0, -1j], [1j, 0]], dtype=complex)
        self.assertTrue(np.allclose(Operator(qc_y).data, expected_y, atol=1e-8))

        qc_s = build_quantum_circuit(1, [{"gate": "s", "targets": [0], "column": 0}])
        expected_s = np.array([[1, 0], [0, 1j]], dtype=complex)
        self.assertTrue(np.allclose(Operator(qc_s).data, expected_s, atol=1e-8))

        # Every gate circuit must be unitary (U†U = I)
        qc_combo = build_quantum_circuit(
            2,
            [
                {"gate": "rx", "targets": [0], "angle": 0.7, "column": 0},
                {"gate": "ry", "targets": [1], "angle": 1.2, "column": 0},
                {"gate": "cx", "controls": [0], "targets": [1], "column": 1},
                {"gate": "t", "targets": [0], "column": 2},
                {"gate": "cz", "controls": [1], "targets": [0], "column": 3},
                {"gate": "swap", "targets": [0, 1], "column": 4},
            ],
        )
        u = Operator(qc_combo).data
        self.assertTrue(np.allclose(u.conj().T @ u, np.eye(4), atol=1e-8))

    def test_tensor_ordering_little_endian(self):
        # X on q0 in 2-qubit system -> |q1 q0> = |01>
        res_q0 = simulate_custom_circuit(
            num_qubits=2,
            gates=[{"gate": "x", "targets": [0], "column": 0}],
            shots=128,
            seed=42,
        )
        self.assertAlmostEqual(res_q0["probabilities"]["01"], 1.0, places=5)

        # X on q1 in 2-qubit system -> |q1 q0> = |10>
        res_q1 = simulate_custom_circuit(
            num_qubits=2,
            gates=[{"gate": "x", "targets": [1], "column": 0}],
            shots=128,
            seed=42,
        )
        self.assertAlmostEqual(res_q1["probabilities"]["10"], 1.0, places=5)

    def test_z_s_t_and_rotations(self):
        res_z = simulate_custom_circuit(
            num_qubits=1,
            gates=[
                {"gate": "h", "targets": [0], "column": 0},
                {"gate": "z", "targets": [0], "column": 1},
            ],
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_z["bloch_vectors"][0]["x"], -1.0, places=5)

        res_s = simulate_custom_circuit(
            num_qubits=1,
            gates=[
                {"gate": "h", "targets": [0], "column": 0},
                {"gate": "s", "targets": [0], "column": 1},
            ],
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_s["bloch_vectors"][0]["y"], 1.0, places=5)

        res_tt = simulate_custom_circuit(
            num_qubits=1,
            gates=[
                {"gate": "h", "targets": [0], "column": 0},
                {"gate": "t", "targets": [0], "column": 1},
                {"gate": "t", "targets": [0], "column": 2},
            ],
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_tt["bloch_vectors"][0]["y"], 1.0, places=5)

        res_rx = simulate_custom_circuit(
            num_qubits=1,
            gates=[{"gate": "rx", "targets": [0], "angle": math.pi, "column": 0}],
            shots=128,
            seed=42,
        )
        self.assertAlmostEqual(res_rx["probabilities"]["1"], 1.0, places=5)

        res_ry = simulate_custom_circuit(
            num_qubits=1,
            gates=[{"gate": "ry", "targets": [0], "angle": math.pi / 2, "column": 0}],
            shots=128,
            seed=42,
        )
        self.assertAlmostEqual(res_ry["bloch_vectors"][0]["x"], 1.0, places=5)

        res_rz = simulate_custom_circuit(
            num_qubits=1,
            gates=[
                {"gate": "h", "targets": [0], "column": 0},
                {"gate": "rz", "targets": [0], "angle": math.pi, "column": 1},
            ],
            shots=128,
            seed=42,
        )
        self.assertAlmostEqual(res_rz["bloch_vectors"][0]["x"], -1.0, places=5)

    def test_bell_state_and_entanglement(self):
        res = simulate_custom_circuit(
            num_qubits=2,
            gates=[
                {"gate": "h", "targets": [0], "column": 0},
                {"gate": "cx", "controls": [0], "targets": [1], "column": 1},
            ],
            shots=1024,
            seed=42,
        )
        self.assertAlmostEqual(res["probabilities"]["00"], 0.5, places=5)
        self.assertAlmostEqual(res["probabilities"]["11"], 0.5, places=5)
        self.assertAlmostEqual(res["probabilities"]["01"], 0.0, places=5)
        self.assertAlmostEqual(res["probabilities"]["10"], 0.0, places=5)
        self.assertTrue(res["is_entangled"])
        self.assertAlmostEqual(res["bloch_vectors"][0]["purity"], 0.5, places=4)
        self.assertEqual(res["measurement_counts"]["01"], 0)
        self.assertEqual(res["measurement_counts"]["10"], 0)

    def test_cz_and_swap_gates(self):
        res_swap = simulate_custom_circuit(
            num_qubits=2,
            gates=[
                {"gate": "x", "targets": [0], "column": 0},
                {"gate": "swap", "targets": [0, 1], "column": 1},
            ],
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_swap["probabilities"]["10"], 1.0, places=5)

        res_cz = simulate_custom_circuit(
            num_qubits=2,
            gates=[
                {"gate": "x", "targets": [0], "column": 0},
                {"gate": "h", "targets": [1], "column": 0},
                {"gate": "cz", "controls": [0], "targets": [1], "column": 1},
                {"gate": "h", "targets": [1], "column": 2},
            ],
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_cz["probabilities"]["11"], 1.0, places=5)

    def test_quantum_teleportation_deferred(self):
        theta = 1.1
        gates = [
            {"gate": "ry", "targets": [0], "angle": theta, "column": 0},
            {"gate": "h", "targets": [1], "column": 0},
            {"gate": "cx", "controls": [1], "targets": [2], "column": 1},
            {"gate": "cx", "controls": [0], "targets": [1], "column": 2},
            {"gate": "h", "targets": [0], "column": 3},
            {"gate": "cx", "controls": [1], "targets": [2], "column": 4},
            {"gate": "cz", "controls": [0], "targets": [2], "column": 5},
        ]
        res = simulate_custom_circuit(num_qubits=3, gates=gates, shots=256, seed=42)
        q2 = res["bloch_vectors"][2]
        self.assertAlmostEqual(q2["x"], math.sin(theta), places=4)
        self.assertAlmostEqual(q2["z"], math.cos(theta), places=4)
        self.assertAlmostEqual(q2["purity"], 1.0, places=4)

    def test_qasm2_roundtrip_and_validation(self):
        sim = simulate_custom_circuit(
            num_qubits=2,
            gates=[
                {"gate": "h", "targets": [0], "column": 0},
                {"gate": "cx", "controls": [0], "targets": [1], "column": 1},
            ],
            shots=128,
            seed=42,
        )
        imported = import_qasm2_circuit(sim["circuit_info"]["qasm2"])
        self.assertEqual(imported["num_qubits"], 2)
        self.assertEqual(len(imported["gates"]), 2)

        with self.assertRaises(ValueError):
            import_qasm2_circuit("OPENQASM 2.0; qreg q[7];")

    def test_all_remaining_gate_matrices_exact(self):
        qc_i = build_quantum_circuit(1, [{"gate": "i", "targets": [0], "column": 0}])
        self.assertTrue(np.allclose(Operator(qc_i).data, np.eye(2, dtype=complex), atol=1e-8))

        qc_x = build_quantum_circuit(1, [{"gate": "x", "targets": [0], "column": 0}])
        self.assertTrue(np.allclose(Operator(qc_x).data, np.array([[0, 1], [1, 0]], dtype=complex), atol=1e-8))

        qc_z = build_quantum_circuit(1, [{"gate": "z", "targets": [0], "column": 0}])
        self.assertTrue(np.allclose(Operator(qc_z).data, np.array([[1, 0], [0, -1]], dtype=complex), atol=1e-8))

        qc_t = build_quantum_circuit(1, [{"gate": "t", "targets": [0], "column": 0}])
        expected_t = np.array([[1, 0], [0, np.exp(1j * math.pi / 4)]], dtype=complex)
        self.assertTrue(np.allclose(Operator(qc_t).data, expected_t, atol=1e-8))

        qc_cx = build_quantum_circuit(2, [{"gate": "cx", "controls": [0], "targets": [1], "column": 0}])
        # Qiskit little-endian CX(q0 -> q1): |00>->|00>, |01>->|11>, |10>->|10>, |11>->|01>
        expected_cx = np.array(
            [[1, 0, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0], [0, 1, 0, 0]], dtype=complex
        )
        self.assertTrue(np.allclose(Operator(qc_cx).data, expected_cx, atol=1e-8))

        qc_cz = build_quantum_circuit(2, [{"gate": "cz", "controls": [0], "targets": [1], "column": 0}])
        expected_cz = np.diag([1, 1, 1, -1]).astype(complex)
        self.assertTrue(np.allclose(Operator(qc_cz).data, expected_cz, atol=1e-8))

        qc_swap = build_quantum_circuit(2, [{"gate": "swap", "targets": [0, 1], "column": 0}])
        expected_swap = np.array(
            [[1, 0, 0, 0], [0, 0, 1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], dtype=complex
        )
        self.assertTrue(np.allclose(Operator(qc_swap).data, expected_swap, atol=1e-8))


class TestNoiseAnalyzer(unittest.TestCase):
    def test_all_six_noise_models_and_density_matrix_validity(self):
        self.assertEqual(len(SUPPORTED_NOISES), 6)
        plus_dm = DensityMatrix(Statevector.from_label("+"))
        for noise in SUPPORTED_NOISES:
            err = build_single_qubit_error(noise, 0.25)
            out_dm = plus_dm.evolve(err.to_quantumchannel())
            mat = out_dm.data
            # Density matrix validity: Hermitian, Trace = 1, Positive semidefinite
            self.assertTrue(np.allclose(mat, mat.conj().T, atol=1e-10))
            self.assertAlmostEqual(float(np.real(np.trace(mat))), 1.0, places=8)
            eigvals = np.linalg.eigvalsh(mat)
            self.assertTrue(np.all(eigvals >= -1e-10))

            res = analyze_circuit_noise(
                num_qubits=1,
                gates=[{"gate": "h", "targets": [0], "column": 0}],
                noise_type=noise,
                error_probability=0.2,
                shots=256,
                seed=42,
            )
            self.assertGreaterEqual(res["state_fidelity"], 0.0)
            self.assertLessEqual(res["state_fidelity"], 1.0)
            prob_sum = sum(res["noisy_probabilities"].values())
            self.assertAlmostEqual(prob_sum, 1.0, places=5)

    def test_pauli_and_depolarizing_analytical_fidelities(self):
        # Bit flip p=0.2 on |0> -> fidelity = 0.8
        res_bf = analyze_circuit_noise(
            num_qubits=1,
            gates=[],
            noise_type="bit_flip",
            error_probability=0.2,
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_bf["state_fidelity"], 0.8, places=5)

        # Phase flip p=0.2 on |+> -> fidelity = 0.8
        res_pf = analyze_circuit_noise(
            num_qubits=1,
            gates=[{"gate": "h", "targets": [0], "column": 0}],
            noise_type="phase_flip",
            error_probability=0.2,
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_pf["state_fidelity"], 0.8, places=5)

        # Depolarizing p=0.4 on |0> -> (1 - 0.4)*1 + 0.4*0.5 = 0.8
        res_dep = analyze_circuit_noise(
            num_qubits=1,
            gates=[],
            noise_type="depolarizing",
            error_probability=0.4,
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_dep["state_fidelity"], 0.8, places=5)

    def test_amplitude_and_phase_damping_physics(self):
        # Amplitude damping gamma=1.0 maps |1> -> |0> completely
        res_amp = analyze_circuit_noise(
            num_qubits=1,
            gates=[{"gate": "x", "targets": [0], "column": 0}],
            noise_type="amplitude_damping",
            error_probability=1.0,
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_amp["noisy_probabilities"]["0"], 1.0, places=5)
        self.assertAlmostEqual(res_amp["state_fidelity"], 0.0, places=5)

        # Phase damping lambda=1.0 on |+> decoheres to I/2 (fidelity 0.5, purity 0.5)
        res_pd = analyze_circuit_noise(
            num_qubits=1,
            gates=[{"gate": "h", "targets": [0], "column": 0}],
            noise_type="phase_damping",
            error_probability=1.0,
            shots=256,
            seed=42,
        )
        self.assertAlmostEqual(res_pd["state_fidelity"], 0.5, places=5)
        self.assertAlmostEqual(res_pd["noisy_purity"], 0.5, places=5)


class TestErrorCorrection(unittest.TestCase):
    def test_step_lab_bit_flip_phase_flip_and_shor(self):
        for q in (0, 1, 2):
            res_bf = run_qec_step_lab("bit_flip", "+", "X", q, True)
            self.assertTrue(res_bf["stages"]["9_evaluation"]["recovery_success"])
            self.assertAlmostEqual(res_bf["stages"]["9_evaluation"]["fidelity"], 1.0, places=4)

            res_pf = run_qec_step_lab("phase_flip", "+", "Z", q, True)
            self.assertTrue(res_pf["stages"]["9_evaluation"]["recovery_success"])
            self.assertAlmostEqual(res_pf["stages"]["9_evaluation"]["fidelity"], 1.0, places=4)

        # Bit-flip code cannot protect |+> from Z error
        res_blind = run_qec_step_lab("bit_flip", "+", "Z", 0, True)
        self.assertFalse(res_blind["stages"]["9_evaluation"]["recovery_success"])
        self.assertAlmostEqual(res_blind["stages"]["9_evaluation"]["fidelity"], 0.0, places=4)

        # Shor code corrects X, Z, AND Y on any qubit 0..8 across |+> and |->
        for err in ("X", "Z", "Y"):
            for q in (0, 4, 8):
                res_shor = run_qec_step_lab("shor", "+", err, q, True)
                self.assertTrue(
                    res_shor["stages"]["9_evaluation"]["recovery_success"],
                    f"Shor failed for err={err}, q={q}: {res_shor['stages']['9_evaluation']}",
                )
                self.assertAlmostEqual(res_shor["stages"]["9_evaluation"]["fidelity"], 1.0, places=4)

        # Shor with recovery disabled leaves Y error on q0 uncorrected (0% fidelity)
        res_shor_norec = run_qec_step_lab("shor", "+", "Y", 0, False)
        self.assertFalse(res_shor_norec["stages"]["9_evaluation"]["recovery_success"])
        self.assertAlmostEqual(res_shor_norec["stages"]["9_evaluation"]["fidelity"], 0.0, places=4)

    def test_qec_aer_simulator_codes(self):
        res_bf = run_quantum_simulation(
            code_type="bit_flip",
            noise_type="bit_flip",
            error_probability=0.15,
            shots=256,
            target_qubit=1,
            initial_state="+",
            noise_scope="single",
            seed=42,
        )
        self.assertGreater(res_bf["fidelity"], 0.99)

        # Multi-qubit low-noise advantage: 3-qubit bit-flip theoretical survival = 1 - (3p^2 - 2p^3)
        # At p=0.1, theoretical survival = 1 - 0.028 = 0.972 > 0.90 unencoded
        res_bf_all = run_quantum_simulation(
            code_type="bit_flip",
            noise_type="bit_flip",
            error_probability=0.1,
            shots=1024,
            target_qubit=0,
            initial_state="0",
            noise_scope="all",
            seed=42,
        )
        self.assertGreater(res_bf_all["fidelity"], res_bf_all["unencoded_fidelity"])

        res_pf = run_quantum_simulation(
            code_type="phase_flip",
            noise_type="phase_flip",
            error_probability=0.15,
            shots=256,
            target_qubit=2,
            initial_state="+",
            noise_scope="single",
            seed=42,
        )
        self.assertGreater(res_pf["fidelity"], 0.99)

        res_shor = run_quantum_simulation(
            code_type="shor",
            noise_type="depolarizing",
            error_probability=0.15,
            shots=256,
            target_qubit=4,
            initial_state="+",
            noise_scope="single",
            seed=42,
        )
        self.assertGreater(res_shor["fidelity"], 0.99)
        self.assertTrue(len(res_shor["syndrome_summary"]["syndrome_descriptions"]) > 0)

    def test_controlled_noise_and_qec_metric_separation(self):
        # 1. Ideal simulation without noise: 100% fidelity, 0% logical error, None recovery attempts
        res_ideal = run_quantum_simulation("bit_flip", "bit_flip", 0.0, 256, 0, "0", "all", seed=42)
        self.assertAlmostEqual(res_ideal["fidelity"], 1.0, places=5)
        self.assertAlmostEqual(res_ideal["logical_error_rate"], 0.0, places=5)
        self.assertIsNone(res_ideal["recovery_success_rate"])
        self.assertEqual(res_ideal["valid_correction_attempts"], 0)

        # 2. Bit-flip noise p=0.30 on |0> -> fidelity 0.70, drop 0.30
        res_bf30 = analyze_circuit_noise(1, [], "bit_flip", 0.30, shots=512, seed=42)
        self.assertAlmostEqual(res_bf30["state_fidelity"], 0.70, places=5)
        self.assertAlmostEqual(res_bf30["fidelity_drop"], 0.30, places=5)

        # 3. Phase-flip noise p=0.30 on |+> -> fidelity 0.70, drop 0.30
        res_pf30 = analyze_circuit_noise(
            1, [{"gate": "h", "targets": [0], "column": 0}], "phase_flip", 0.30, shots=512, seed=42
        )
        self.assertAlmostEqual(res_pf30["state_fidelity"], 0.70, places=5)
        self.assertAlmostEqual(res_pf30["fidelity_drop"], 0.30, places=5)

        # 4. Depolarizing noise p=0.30 on |0> -> 1 - p/2 = 0.85
        res_dep30 = analyze_circuit_noise(1, [], "depolarizing", 0.30, shots=512, seed=42)
        self.assertAlmostEqual(res_dep30["state_fidelity"], 0.85, places=5)
        self.assertAlmostEqual(res_dep30["fidelity_drop"], 0.15, places=5)

        # 5. Bit-flip QEC with all-qubit noise p=0.30: logical_error_rate > 0 and recovery_success_rate < 1.0
        res_qec_bf = run_quantum_simulation("bit_flip", "bit_flip", 0.30, 4096, 0, "0", "all", seed=42)
        self.assertGreater(res_qec_bf["logical_error_rate"], 0.15)
        self.assertLess(res_qec_bf["fidelity"], 0.85)
        self.assertIsNotNone(res_qec_bf["recovery_success_rate"])
        self.assertLess(res_qec_bf["recovery_success_rate"], 0.85)

        # 6. Phase-flip QEC with all-qubit phase-flip noise p=0.30 on |0> (2+ Z flips cause logical |0>_L <-> |1>_L)
        res_qec_pf = run_quantum_simulation("phase_flip", "phase_flip", 0.30, 4096, 0, "0", "all", seed=42)
        self.assertGreater(res_qec_pf["logical_error_rate"], 0.15)
        self.assertLess(res_qec_pf["fidelity"], 0.85)
        self.assertIsNotNone(res_qec_pf["recovery_success_rate"])
        self.assertLess(res_qec_pf["recovery_success_rate"], 0.85)

        # 7. Blind-spot error (Z noise on bit_flip code for |+>): 0 syndrome attempts -> recovery_success_rate=None
        res_blind_sim = run_quantum_simulation("bit_flip", "phase_flip", 0.30, 1024, 0, "+", "single", seed=42)
        self.assertIsNone(res_blind_sim["recovery_success_rate"])
        self.assertGreater(res_blind_sim["logical_error_rate"], 0.20)
        self.assertLess(res_blind_sim["fidelity"], 0.80)

    def test_invalid_inputs_raise_value_error(self):
        with self.assertRaises(ValueError):
            simulate_custom_circuit(num_qubits=6, gates=[], shots=128)
        with self.assertRaises(ValueError):
            run_quantum_simulation("invalid_code", "bit_flip", 0.1, 256)
        with self.assertRaises(ValueError):
            run_qec_step_lab("bit_flip", "+", "X", 5, True)


if __name__ == "__main__":
    unittest.main()
