"""Behavior tests for the production label registry snapshot and cache helpers."""
from __future__ import annotations

import ast
from pathlib import Path
import unittest
from types import SimpleNamespace


ROOT = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "__init__.py"
HELPERS = {
    "_build_label_data",
    "_get_cached_label_data",
    "_invalidate_label_cache",
    "_schedule_targets_entity",
    "_register_label_cache_listeners",
}


class FakeEventBus:
    def __init__(self):
        self.listeners = {}

    def async_listen(self, event_type, callback):
        self.listeners.setdefault(event_type, []).append(callback)
        return lambda: None

    def fire(self, event_type):
        for callback in self.listeners.get(event_type, []):
            callback({})


class FakeEntry:
    def __init__(self):
        self.unload_callbacks = []

    def async_on_unload(self, callback):
        self.unload_callbacks.append(callback)


class FakeHass:
    def __init__(self):
        self.config_entries = SimpleNamespace(
            async_entries=lambda: [SimpleNamespace(entry_id="entry-1")]
        )
        self.active = set()
        self.states = SimpleNamespace(
            get=lambda entity_id: object() if entity_id in self.active else None
        )
        self.bus = FakeEventBus()


def load_production_helpers(namespace):
    """Compile the real helper functions without importing the HA integration."""
    source = ast.parse(ROOT.read_text(encoding="utf-8"))
    functions = [
        node for node in source.body
        if isinstance(node, ast.FunctionDef) and node.name in HELPERS
    ]
    if {node.name for node in functions} != HELPERS:
        raise AssertionError("Could not locate all production label-cache helpers")
    module = ast.Module(
        body=[
            ast.ImportFrom(
                module="__future__",
                names=[ast.alias(name="annotations")],
                level=0,
            ),
            *functions,
        ],
        type_ignores=[],
    )
    ast.fix_missing_locations(module)
    exec(compile(module, str(ROOT), "exec"), namespace)


class LabelCacheBehaviorTests(unittest.TestCase):
    def setUp(self):
        self.hass = FakeHass()
        self.entry = FakeEntry()
        self.label_registry = SimpleNamespace(labels={
            "label-1": SimpleNamespace(label_id="label-1", name="Testlabel")
        })
        self.area_registry = SimpleNamespace(areas={
            "area-1": SimpleNamespace(id="area-1", labels=set())
        })
        self.device_registry = SimpleNamespace(devices=[])
        self.entity_registry = SimpleNamespace(entities={})

        def getter(registry):
            return lambda _hass: registry

        def devices_for_entry(registry, entry_id):
            return [
                device for device in registry.devices
                if entry_id in device.config_entries
            ]

        self.namespace = {
            "callback": lambda function: function,
            "label_registry": SimpleNamespace(
                async_get=getter(self.label_registry),
                EVENT_LABEL_REGISTRY_UPDATED="label_registry_updated",
            ),
            "area_registry": SimpleNamespace(
                async_get=getter(self.area_registry),
                EVENT_AREA_REGISTRY_UPDATED="area_registry_updated",
            ),
            "device_registry": SimpleNamespace(
                async_get=getter(self.device_registry),
                async_entries_for_config_entry=devices_for_entry,
                EVENT_DEVICE_REGISTRY_UPDATED="device_registry_updated",
            ),
            "entity_registry": SimpleNamespace(
                async_get=getter(self.entity_registry),
                EVENT_ENTITY_REGISTRY_UPDATED="entity_registry_updated",
            ),
        }
        load_production_helpers(self.namespace)
        self.cache = {"value": None}
        self.namespace["_register_label_cache_listeners"](
            self.hass, self.entry, self.cache
        )

    def add_entity(self, entity_id, *, labels=(), device_id=None, area_id=None):
        self.entity_registry.entities[entity_id] = SimpleNamespace(
            entity_id=entity_id,
            labels=set(labels),
            device_id=device_id,
            area_id=area_id,
        )
        self.hass.active.add(entity_id)

    def add_device(self, device_id, *, labels=(), area_id=None):
        device = SimpleNamespace(
            id=device_id,
            labels=set(labels),
            area_id=area_id,
            config_entries={"entry-1"},
        )
        self.device_registry.devices.append(device)
        return device

    def cached_labels(self):
        return self.namespace["_get_cached_label_data"](
            self.hass, self.cache
        )[1]

    def fire(self, event_type):
        self.hass.bus.fire(event_type)

    def test_schedule_entity_toggle_accepts_current_label_members(self):
        self.add_entity("light.kitchen", labels={"label-1"})
        schedule = {"targets": [{"label_id": "label-1"}]}

        self.assertTrue(self.namespace["_schedule_targets_entity"](
            self.hass, self.cache, schedule, "light.kitchen"
        ))

    def test_schedule_entity_toggle_rejects_non_members_and_inactive_entities(self):
        self.add_entity("light.kitchen")
        schedule = {"targets": [{"label_id": "label-1"}]}

        self.assertFalse(self.namespace["_schedule_targets_entity"](
            self.hass, self.cache, schedule, "light.kitchen"
        ))
        self.assertFalse(self.namespace["_schedule_targets_entity"](
            self.hass, self.cache, schedule, "light.missing"
        ))

    def test_schedule_entity_toggle_accepts_direct_entity_targets(self):
        self.add_entity("light.kitchen")
        schedule = {"targets": [{"entity_id": "light.kitchen"}]}

        self.assertTrue(self.namespace["_schedule_targets_entity"](
            self.hass, self.cache, schedule, "light.kitchen"
        ))

    def test_schedule_entity_toggle_accepts_inherited_label_membership(self):
        device = self.add_device("device-1", labels={"label-1"})
        self.add_entity("light.kitchen", device_id=device.id)
        schedule = {"targets": [{"label_id": "label-1"}]}

        self.assertTrue(self.namespace["_schedule_targets_entity"](
            self.hass, self.cache, schedule, "light.kitchen"
        ))

    def test_entity_label_addition_and_removal_rebuilds_snapshot(self):
        self.add_entity("light.kitchen")
        self.assertNotIn("light.kitchen", self.cached_labels())

        self.entity_registry.entities["light.kitchen"].labels.add("label-1")
        self.fire("entity_registry_updated")
        self.assertEqual(self.cached_labels()["light.kitchen"], ["label-1"])

        self.entity_registry.entities["light.kitchen"].labels.remove("label-1")
        self.fire("entity_registry_updated")
        self.assertNotIn("light.kitchen", self.cached_labels())

    def test_new_entity_assigned_to_label_is_included_after_registry_event(self):
        self.add_entity("light.first", labels={"label-1"})
        self.assertEqual(set(self.cached_labels()), {"light.first"})

        self.add_entity("switch.second", labels={"label-1"})
        self.fire("entity_registry_updated")
        self.assertEqual(
            set(self.cached_labels()), {"light.first", "switch.second"}
        )

    def test_deleted_entity_is_removed_from_rebuilt_snapshot(self):
        self.add_entity("light.kitchen", labels={"label-1"})
        self.assertIn("light.kitchen", self.cached_labels())

        del self.entity_registry.entities["light.kitchen"]
        self.hass.active.discard("light.kitchen")
        self.fire("entity_registry_updated")
        self.assertNotIn("light.kitchen", self.cached_labels())

    def test_device_label_addition_and_removal_updates_linked_entities(self):
        device = self.add_device("device-1")
        self.add_entity("light.kitchen", device_id=device.id)
        self.add_entity("sensor.temperature", device_id=device.id)
        self.assertEqual(self.cached_labels(), {})

        device.labels.add("label-1")
        self.fire("device_registry_updated")
        self.assertEqual(self.cached_labels(), {
            "light.kitchen": ["label-1"],
            "sensor.temperature": ["label-1"],
        })

        device.labels.remove("label-1")
        self.fire("device_registry_updated")
        self.assertEqual(self.cached_labels(), {})

    def test_area_label_addition_and_removal_updates_area_entities(self):
        self.add_entity("light.kitchen", area_id="area-1")
        self.add_entity("switch.kitchen", area_id="area-1")
        self.assertEqual(self.cached_labels(), {})

        self.area_registry.areas["area-1"].labels.add("label-1")
        self.fire("area_registry_updated")
        self.assertEqual(self.cached_labels(), {
            "light.kitchen": ["label-1"],
            "switch.kitchen": ["label-1"],
        })

        self.area_registry.areas["area-1"].labels.remove("label-1")
        self.fire("area_registry_updated")
        self.assertEqual(self.cached_labels(), {})

    def test_device_area_label_is_inherited_when_entity_has_no_area(self):
        device = self.add_device("device-1", area_id="area-1")
        self.area_registry.areas["area-1"].labels.add("label-1")
        self.add_entity("sensor.temperature", device_id=device.id)

        self.assertEqual(self.cached_labels(), {
            "sensor.temperature": ["label-1"],
        })

    def test_cache_is_reused_until_a_registry_event_invalidates_it(self):
        self.add_entity("light.kitchen", labels={"label-1"})
        first = self.cached_labels()
        self.entity_registry.entities["light.kitchen"].labels.clear()

        self.assertIs(self.cached_labels(), first)
        self.fire("entity_registry_updated")
        self.assertNotIn("light.kitchen", self.cached_labels())

    def test_all_four_registry_events_are_wired_to_cache_invalidation(self):
        expected = {
            "label_registry_updated",
            "entity_registry_updated",
            "device_registry_updated",
            "area_registry_updated",
        }
        self.assertEqual(set(self.hass.bus.listeners), expected)
        self.assertEqual(len(self.entry.unload_callbacks), 4)

        for event_type in expected:
            self.cache["value"] = ([], {"stale.entity": ["label-1"]})
            self.fire(event_type)
            self.assertIsNone(self.cache["value"], event_type)


if __name__ == "__main__":
    unittest.main()
