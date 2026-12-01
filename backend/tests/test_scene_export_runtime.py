"""Runtime tests for the generated standalone ``load_scene.py``.

The export package is useless if the script only *looks* right, so these tests
actually execute the generated script. A tiny in-memory stand-in for
``sionna.rt`` is injected into ``sys.modules``; it mirrors the parts of the
Sionna 2.0.1 API the script touches (``PlanarArray``, ``Transmitter`` /
``Receiver``, ``Scene`` add/remove semantics, ``PathSolver`` and ``Paths``) and
records every solve. Nothing here needs a GPU, Mitsuba, or a real scene build.

What is asserted:

* one array-compatible group writes ``cir.npz``; heterogeneous groups write one
  tensor per exact Tx×Rx array pair under ``channels/`` with distinct names;
* every ``PathSolver`` dispatch sees *only* the devices of its own group and
  the ``PlanarArray`` sizes of its own group (nothing leaks from the previous
  group);
* the global device indices stored in each group map back to the correct
  devices — the NPZ ``tx_ids`` / ``rx_ids`` order matches the tensor axes and
  the positions / powers come from the global device tables;
* a geometry-only or one-sided export loads the scene, prints a hint, never
  calls ``PathSolver`` and never invents the missing counterpart;
* ``manifest.json``'s ``channelExportMode`` / ``arrayGroups`` match the files
  the script actually writes;
* every emitted script is valid Python (``compile()``).

Run with:  .venv/bin/python -m unittest discover backend/tests
"""
from __future__ import annotations

import contextlib
import io
import sys
import tempfile
import types
import unittest
from pathlib import Path

import numpy as np

from backend.models import (
    BuildingFootprint,
    ENUVector,
    MaterialConfig,
    Receiver,
    SceneExportRequest,
    SolverOptions,
    Transmitter,
)
from backend.scene_export import _array_groups, _device_specs, _load_scene_script, _manifest

_MISSING = object()


def _building(height: float = 20.0) -> BuildingFootprint:
    return BuildingFootprint(
        id="b1",
        enuPoints=[
            ENUVector(x=0.0, y=0.0, z=0.0),
            ENUVector(x=10.0, y=0.0, z=0.0),
            ENUVector(x=10.0, y=10.0, z=0.0),
            ENUVector(x=0.0, y=10.0, z=0.0),
        ],
        height=height,
        category="building",
    )


class _FakeState:
    """Records what the executed script did to the fake scene."""

    def __init__(self) -> None:
        self.scene = None
        self.calls: list[dict] = []


def _fake_sionna_module(state: _FakeState) -> types.ModuleType:
    """Build a ``sionna.rt`` stand-in that behaves like Sionna 2.0.1 for the
    operations the generated script performs."""

    class PlanarArray:
        def __init__(self, *, num_rows, num_cols, vertical_spacing=0.5,
                     horizontal_spacing=0.5, pattern="iso", polarization="V",
                     **_kwargs):
            self.num_rows = int(num_rows)
            self.num_cols = int(num_cols)
            self.vertical_spacing = vertical_spacing
            self.horizontal_spacing = horizontal_spacing
            self.pattern = pattern
            self.polarization = polarization

        @property
        def array_size(self) -> int:
            return self.num_rows * self.num_cols

        @property
        def num_ant(self) -> int:
            return self.array_size * (2 if self.polarization in ("VH", "cross") else 1)

    class RadioDevice:
        def __init__(self, name, position, **_kwargs):
            self.name = name
            self.position = list(position)
            self.orientation = [0.0, 0.0, 0.0]

        def look_at(self, target):
            self.look_at_target = list(target)

    class Transmitter(RadioDevice):
        def __init__(self, name, position, power_dbm=30.0, **kwargs):
            super().__init__(name, position, **kwargs)
            self.power_dbm = power_dbm

    class Receiver(RadioDevice):
        pass

    class Scene:
        def __init__(self):
            self.transmitters: dict[str, RadioDevice] = {}
            self.receivers: dict[str, RadioDevice] = {}
            self.tx_array = None
            self.rx_array = None
            self.frequency = 0.0
            self.radio_materials: dict[str, object] = {}

        def add(self, item):
            target = self.transmitters if isinstance(item, Transmitter) else self.receivers
            if item.name in target:
                raise ValueError(f"Name '{item.name}' is already used by another item of the scene")
            target[item.name] = item

        def remove(self, name):
            self.transmitters.pop(name, None)
            self.receivers.pop(name, None)

    class Paths:
        def __init__(self, n_tx, n_rx, n_tx_ant, n_rx_ant):
            self.n_tx = n_tx
            self.n_rx = n_rx
            self.n_tx_ant = n_tx_ant
            self.n_rx_ant = n_rx_ant

        def cir(self, *, normalize_delays=True, out_type="numpy", **_kwargs):
            # a: [num_rx, num_rx_ant, num_tx, num_tx_ant, num_paths, num_time]
            a = np.zeros((self.n_rx, self.n_rx_ant, self.n_tx, self.n_tx_ant, 3, 1),
                         dtype=complex)
            for tx_index in range(self.n_tx):
                a[:, :, tx_index, :, 0, 0] = tx_index + 1
            tau = np.zeros((self.n_rx, self.n_tx, 3), dtype=float)
            return a, tau

        def cfr(self, frequencies, *, normalize_delays=True, normalize=False,
                out_type="numpy", **_kwargs):
            num_freq = int(np.asarray(frequencies).shape[-1])
            h = np.zeros((self.n_rx, self.n_rx_ant, self.n_tx, self.n_tx_ant, num_freq),
                         dtype=complex)
            for tx_index in range(self.n_tx):
                h[:, :, tx_index, :, :] = tx_index + 1
            return h

    class PathSolver:
        def __call__(self, scene, *, max_depth=3, samples_per_src=1_000_000,
                     synthetic_array=True, seed=42, **kwargs):
            # Sionna rejects a solve when either side (or its array) is unset.
            if scene.tx_array is None:
                raise ValueError("Transmitter array not set")
            if scene.rx_array is None:
                raise ValueError("Receiver array not set")
            if not scene.transmitters:
                raise ValueError("Scene has no transmitters")
            if not scene.receivers:
                raise ValueError("Scene has no receivers")
            state.calls.append({
                "tx_names": list(scene.transmitters.keys()),
                "rx_names": list(scene.receivers.keys()),
                "tx_array": (scene.tx_array.num_cols, scene.tx_array.num_rows),
                "rx_array": (scene.rx_array.num_cols, scene.rx_array.num_rows),
                "tx_array_obj": scene.tx_array,
                "rx_array_obj": scene.rx_array,
                "kwargs": dict(kwargs, max_depth=max_depth,
                               samples_per_src=samples_per_src,
                               synthetic_array=synthetic_array, seed=seed),
            })
            return Paths(len(scene.transmitters), len(scene.receivers),
                         scene.tx_array.num_ant, scene.rx_array.num_ant)

    def load_scene(_path):
        scene = Scene()
        state.scene = scene
        return scene

    def subcarrier_frequencies(num_subcarriers, subcarrier_spacing):
        count = int(num_subcarriers)
        if count % 2 == 0:
            start, limit = -count // 2, count // 2
        else:
            start, limit = -(count - 1) // 2, (count - 1) // 2 + 1
        return np.arange(start, limit) * float(subcarrier_spacing)

    module = types.ModuleType("sionna.rt")
    module.PlanarArray = PlanarArray
    module.Transmitter = Transmitter
    module.Receiver = Receiver
    module.PathSolver = PathSolver
    module.Paths = Paths
    module.load_scene = load_scene
    module.subcarrier_frequencies = subcarrier_frequencies

    # Radio-material patterns referenced only when an export carries overrides.
    for pattern_name in ("LambertianPattern", "DirectivePattern", "BackscatteringPattern"):
        setattr(module, pattern_name,
                type(pattern_name, (), {"__init__": lambda self, **kw: None}))
    return module


@contextlib.contextmanager
def _fake_sionna():
    """Install the fake under both ``sionna`` and ``sionna.rt``, restoring the
    real modules (or their absence) afterwards."""
    state = _FakeState()
    module = _fake_sionna_module(state)
    package = types.ModuleType("sionna")
    package.rt = module
    module.__name__ = "sionna.rt"

    saved = {name: sys.modules.get(name, _MISSING) for name in ("sionna", "sionna.rt")}
    sys.modules["sionna"] = package
    sys.modules["sionna.rt"] = module
    try:
        yield state
    finally:
        for name, previous in saved.items():
            if previous is _MISSING:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous


def _run_script(req: SceneExportRequest) -> tuple[_FakeState, Path, dict[str, np.ndarray], str]:
    """Execute the generated ``load_scene.py`` against the fake Sionna.

    Returns the recorded state, the temp directory, the loaded NPZ files keyed
    by their relocatable path, and the captured stdout.
    """
    script = _load_scene_script(req)
    compile(script, "load_scene.py", "exec")  # syntax gate for every variant

    directory = Path(tempfile.mkdtemp(prefix="export_runtime_"))
    (directory / "scene.xml").write_text("<scene/>", encoding="utf-8")
    buffer = io.StringIO()
    with _fake_sionna() as state:
        namespace = {"__file__": str(directory / "load_scene.py"), "__name__": "__main__"}
        with contextlib.redirect_stdout(buffer):
            exec(compile(script, str(directory / "load_scene.py"), "exec"), namespace)
        npz = {
            str(path.relative_to(directory)).replace("\\", "/"): dict(np.load(path))
            for path in sorted(directory.glob("**/*.npz"))
        }
    return state, directory, npz, buffer.getvalue()


def _uniform_request() -> SceneExportRequest:
    return SceneExportRequest(
        txs=[
            Transmitter(id="tx1", name="Site A", enu=ENUVector(x=5.0, y=5.0, z=0.0),
                        height=6.0, powerDbm=33.0, antennaArraySize=(4, 2)),
            Transmitter(id="tx2", name="Site B", enu=ENUVector(x=3.0, y=3.0, z=0.0),
                        powerDbm=30.0, antennaArraySize=(4, 2)),
        ],
        rxs=[
            Receiver(id="rx1", name="UE 1", enu=ENUVector(x=60.0, y=40.0, z=0.0),
                     antennaArraySize=(2, 2)),
        ],
        buildings=[_building()],
        freqGhz=28.0,
        maxDepth=3,
        numSubcarriers=8,
        subcarrierSpacing=30_000.0,
    )


def _heterogeneous_request() -> SceneExportRequest:
    """Two Tx array sizes × two Rx array sizes -> four exact groups.

    ``txC0`` and ``txC2`` (indices 0 and 2) share ``(4, 2)``, so that group
    covers two devices at non-contiguous global indices.
    """
    return SceneExportRequest(
        txs=[
            Transmitter(id="txC0", name="A0", enu=ENUVector(x=5.0, y=5.0, z=0.0),
                        height=6.0, powerDbm=33.0, antennaArraySize=(4, 2)),
            Transmitter(id="txB", name="B", enu=ENUVector(x=-20.0, y=20.0, z=0.0),
                        powerDbm=30.0, antennaArraySize=(2, 1)),
            Transmitter(id="txC2", name="A2", enu=ENUVector(x=0.0, y=-25.0, z=0.0),
                        powerDbm=36.0, antennaArraySize=(4, 2)),
        ],
        rxs=[
            Receiver(id="rx0", name="U0", enu=ENUVector(x=60.0, y=-10.0, z=0.0),
                     antennaArraySize=(2, 1)),
            Receiver(id="rx1", name="U1", enu=ENUVector(x=-60.0, y=10.0, z=0.0),
                     antennaArraySize=(1, 1)),
        ],
        buildings=[_building()],
        freqGhz=28.0,
        maxDepth=2,
        numSubcarriers=8,
        subcarrierSpacing=30_000.0,
    )


class TestSingleGroupRuntime(unittest.TestCase):
    def test_one_group_writes_cir_npz_with_full_metadata(self):
        spec = _uniform_request()
        state, _directory, npz, _out = _run_script(spec)

        self.assertEqual(list(npz), ["cir.npz"])
        self.assertEqual(len(state.calls), 1)
        arrays = npz["cir.npz"]
        for key in ("a", "tau", "h", "frequencies", "carrier_frequency",
                    "subcarrier_spacing", "tx_indices", "rx_indices",
                    "tx_ids", "rx_ids", "tx_positions", "rx_positions",
                    "tx_power_dbm", "tx_array_size", "rx_array_size"):
            self.assertIn(key, arrays)
        self.assertEqual(arrays["tx_ids"].tolist(), ["tx1", "tx2"])
        self.assertEqual(arrays["rx_ids"].tolist(), ["rx1"])
        self.assertEqual(arrays["tx_indices"].tolist(), [0, 1])
        self.assertEqual(arrays["rx_indices"].tolist(), [0])
        self.assertEqual(float(arrays["carrier_frequency"]), 28.0e9)
        self.assertEqual(float(arrays["subcarrier_spacing"]), 30_000.0)
        self.assertEqual(arrays["tx_power_dbm"].tolist(), [33.0, 30.0])
        self.assertEqual(arrays["tx_array_size"].tolist(), [4, 2])
        self.assertEqual(arrays["rx_array_size"].tolist(), [2, 2])
        self.assertEqual(arrays["frequencies"].shape, (8,))
        self.assertEqual(arrays["tx_positions"][0].tolist(), [5.0, 5.0, 26.0])

    def test_group_dispatch_uses_the_group_arrays(self):
        _state, _directory, _npz, _out = _run_script(_uniform_request())
        state = _state
        call = state.calls[0]
        self.assertEqual(call["tx_array"], (4, 2))  # [horizontal, vertical]
        self.assertEqual(call["rx_array"], (2, 2))


class TestHeterogeneousGroupsRuntime(unittest.TestCase):
    def test_each_array_pair_is_solved_as_its_own_group(self):
        spec = _heterogeneous_request()
        state, _directory, npz, _out = _run_script(spec)
        groups = _array_groups(spec)

        # 2 Tx sizes × 2 Rx sizes.
        self.assertEqual(len(groups), 4)
        self.assertEqual(len(state.calls), 4)
        self.assertEqual(set(npz), {group["file"] for group in groups})
        self.assertTrue(all(name.startswith("channels/") for name in npz))
        self.assertEqual(len(set(npz)), len(npz))  # no duplicate member names

    def test_each_group_sees_only_its_own_devices_and_arrays(self):
        spec = _heterogeneous_request()
        state, _directory, _npz, _out = _run_script(spec)
        tx_specs, rx_specs = _device_specs(
            spec.transmitters(), spec.receivers(), spec.buildings
        )
        groups = _array_groups(spec)

        for group, call in zip(groups, state.calls):
            expected_tx = [tx_specs[index]["name"] for index in group["txIndices"]]
            expected_rx = [rx_specs[index]["name"] for index in group["rxIndices"]]
            # Only this group's devices are present: the previous group was
            # cleared before the new arrays/devices were installed.
            self.assertEqual(call["tx_names"], expected_tx)
            self.assertEqual(call["rx_names"], expected_rx)
            self.assertEqual(call["tx_array"], tuple(group["txArraySize"]))
            self.assertEqual(call["rx_array"], tuple(group["rxArraySize"]))

    def test_arrays_are_rebuilt_for_every_group(self):
        state, _directory, _npz, _out = _run_script(_heterogeneous_request())
        tx_ids = {id(call["tx_array_obj"]) for call in state.calls}
        rx_ids = {id(call["rx_array_obj"]) for call in state.calls}
        # A fresh PlanarArray per group, never the previous group's instance.
        self.assertEqual(len(tx_ids), len(state.calls))
        self.assertEqual(len(rx_ids), len(state.calls))


class TestIndexMappingRuntime(unittest.TestCase):
    def test_npz_device_axes_map_back_to_the_global_tables(self):
        spec = _heterogeneous_request()
        state, _directory, npz, _out = _run_script(spec)
        tx_specs, rx_specs = _device_specs(
            spec.transmitters(), spec.receivers(), spec.buildings
        )
        groups = _array_groups(spec)

        for group, call in zip(groups, state.calls):
            arrays = npz[group["file"]]
            expected_tx_ids = [tx_specs[i]["id"] for i in group["txIndices"]]
            expected_rx_ids = [rx_specs[i]["id"] for i in group["rxIndices"]]
            self.assertEqual(arrays["tx_ids"].tolist(), expected_tx_ids)
            self.assertEqual(arrays["rx_ids"].tolist(), expected_rx_ids)

            # Tensor axes must be ordered like the ids written alongside them.
            # The fake Paths tags tx axis `t` with `t + 1`.
            a = arrays["a"]
            self.assertEqual(a.shape[2], len(expected_tx_ids))
            self.assertEqual(a.shape[0], len(expected_rx_ids))
            for tx_index in range(len(expected_tx_ids)):
                self.assertEqual(a[0, 0, tx_index, 0, 0, 0], tx_index + 1)

            # Positions / powers come from the same global entries.
            self.assertEqual(arrays["tx_indices"].tolist(), group["txIndices"])
            self.assertEqual(arrays["rx_indices"].tolist(), group["rxIndices"])
            expected_positions = [tx_specs[i]["position"] for i in group["txIndices"]]
            expected_power = [tx_specs[i]["powerDbm"] for i in group["txIndices"]]
            np.testing.assert_allclose(arrays["tx_positions"], expected_positions)
            np.testing.assert_allclose(arrays["tx_power_dbm"], expected_power)

            # The scene the solver saw matches the NPZ device order as well.
            self.assertEqual(
                call["tx_names"],
                [tx_specs[i]["name"] for i in group["txIndices"]],
            )


class TestIncompleteExportsRuntime(unittest.TestCase):
    def test_no_devices_loads_prints_and_never_solves(self):
        spec = SceneExportRequest(buildings=[_building()])
        state, _directory, npz, out = _run_script(spec)

        self.assertEqual(npz, {})
        self.assertEqual(state.calls, [])
        self.assertEqual(state.scene.transmitters, {})
        self.assertEqual(state.scene.receivers, {})
        self.assertIn("No CIR/CFR generated", out)

    def test_tx_only_does_not_invent_a_receiver_or_solve(self):
        spec = SceneExportRequest(
            txs=[Transmitter(id="tx", name="Tx", enu=ENUVector(x=5.0, y=5.0, z=0.0),
                             antennaArraySize=(4, 2))],
            buildings=[_building()],
        )
        state, _directory, npz, out = _run_script(spec)

        self.assertEqual(npz, {})
        self.assertEqual(state.calls, [])
        self.assertEqual(list(state.scene.transmitters), ["tx_00_Tx"])
        self.assertEqual(state.scene.receivers, {})  # no fabricated counterpart
        self.assertIn("No CIR/CFR generated", out)

    def test_rx_only_does_not_invent_a_transmitter_or_solve(self):
        spec = SceneExportRequest(
            rxs=[Receiver(id="rx", name="Rx", enu=ENUVector(x=5.0, y=5.0, z=0.0),
                          antennaArraySize=(2, 2))],
            buildings=[_building()],
        )
        state, _directory, npz, out = _run_script(spec)

        self.assertEqual(npz, {})
        self.assertEqual(state.calls, [])
        self.assertEqual(state.scene.transmitters, {})
        self.assertEqual(list(state.scene.receivers), ["rx_00_Rx"])
        self.assertIn("No CIR/CFR generated", out)


class TestManifestMatchesWrittenFiles(unittest.TestCase):
    def test_uniform_export_manifest_matches_cir_npz(self):
        spec = _uniform_request()
        _state, _directory, npz, _out = _run_script(spec)
        manifest = _manifest(spec, [])
        self.assertEqual(manifest["channelExportMode"], "uniform")
        self.assertEqual(
            [group["file"] for group in manifest["arrayGroups"]], list(npz)
        )

    def test_grouped_export_manifest_matches_channel_files(self):
        spec = _heterogeneous_request()
        _state, _directory, npz, _out = _run_script(spec)
        manifest = _manifest(spec, [])
        self.assertEqual(manifest["channelExportMode"], "grouped")
        self.assertEqual(
            sorted(group["file"] for group in manifest["arrayGroups"]),
            sorted(npz),
        )
        # Every manifest group name is unique and lives under channels/.
        files = [group["file"] for group in manifest["arrayGroups"]]
        self.assertEqual(len(set(files)), len(files))
        self.assertTrue(all(name.startswith("channels/") for name in files))

    def test_no_device_manifest_matches_the_empty_script_output(self):
        spec = SceneExportRequest(buildings=[_building()])
        _state, _directory, npz, _out = _run_script(spec)
        manifest = _manifest(spec, [])
        self.assertEqual(manifest["channelExportMode"], "none")
        self.assertEqual(manifest["arrayGroups"], [])
        self.assertEqual(npz, {})


class TestGeneratedScriptSyntax(unittest.TestCase):
    def test_every_export_shape_compiles(self):
        common = dict(buildings=[_building()])
        variants = {
            "uniform": _uniform_request(),
            "heterogeneous": _heterogeneous_request(),
            "no_devices": SceneExportRequest(**common),
            "tx_only": SceneExportRequest(
                txs=[Transmitter(id="t", enu=ENUVector(x=0.0, y=0.0, z=0.0))],
                **common),
            "rx_only": SceneExportRequest(
                rxs=[Receiver(id="r", enu=ENUVector(x=0.0, y=0.0, z=0.0))],
                **common),
            "materials": SceneExportRequest(
                txs=[Transmitter(id="t", enu=ENUVector(x=0.0, y=0.0, z=0.0))],
                rxs=[Receiver(id="r", enu=ENUVector(x=1.0, y=0.0, z=0.0))],
                materials=[MaterialConfig(id="itu_brick", scatteringCoefficient=0.3,
                                          scatteringPattern="directive")],
                **common),
            "dual_polarized": SceneExportRequest(
                txs=[Transmitter(id="t", enu=ENUVector(x=0.0, y=0.0, z=0.0))],
                rxs=[Receiver(id="r", enu=ENUVector(x=1.0, y=0.0, z=0.0))],
                options=SolverOptions(txPolarization="VH", rxPolarization="cross"),
                **common),
        }
        for name, spec in variants.items():
            with self.subTest(name=name):
                compile(_load_scene_script(spec), f"{name}_load_scene.py", "exec")


if __name__ == "__main__":
    unittest.main()
