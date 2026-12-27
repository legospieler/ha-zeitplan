"""Tests for safe Home Assistant device registry lookups."""
from __future__ import annotations

import ast
from pathlib import Path
import unittest
from types import SimpleNamespace


SOURCE = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "__init__.py"


def load_device_lookup():
    """Load the production lookup helper without importing Home Assistant."""
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    function = next(
        node for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "_device_entries_by_id"
    )
    module = ast.Module(
        body=[
            ast.ImportFrom(
                module="__future__",
                names=[ast.alias(name="annotations")],
                level=0,
            ),
            function,
        ],
        type_ignores=[],
    )
    ast.fix_missing_locations(module)
    namespace = {"device_registry": SimpleNamespace(async_get=lambda hass: hass.registry)}
    exec(compile(module, str(SOURCE), "exec"), namespace)
    return namespace["_device_entries_by_id"]


class DeviceRegistryLookupTests(unittest.TestCase):
    def test_resolves_existing_and_skips_removed_devices(self):
        existing = SimpleNamespace(id="device-1", area_id="area-1")
        calls = []

        def get_device(device_id, *, include_child_devices=True):
            calls.append((device_id, include_child_devices))
            return existing if device_id == "device-1" else None

        hass = SimpleNamespace(registry=SimpleNamespace(async_get=get_device))
        result = load_device_lookup()(hass, {"device-1", "removed-device"})

        self.assertEqual(result, {"device-1": existing})
        self.assertCountEqual(
            calls,
            [("device-1", False), ("removed-device", False)],
        )

    def test_empty_device_ids_do_not_require_registry_lookups(self):
        calls = []
        hass = SimpleNamespace(
            registry=SimpleNamespace(
                async_get=lambda *args, **kwargs: calls.append((args, kwargs))
            )
        )

        self.assertEqual(
            load_device_lookup()(hass, set()),
            {},
        )
        self.assertEqual(calls, [])
