"""Lifecycle behavior tests for ConfigEntry-managed Zeitplan resources."""
from __future__ import annotations

import ast
import asyncio
from pathlib import Path
import unittest
from types import SimpleNamespace


INIT = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "__init__.py"
HELPERS = {"_register_label_cache_listeners", "_register_runtime_cleanup", "_async_register_lovelace_resource", "async_unload_entry"}


class FakeBus:
    def __init__(self):
        self.listeners = {}

    def async_listen(self, event_type, callback):
        self.listeners.setdefault(event_type, []).append(callback)

        def unsubscribe():
            callbacks = self.listeners.get(event_type, [])
            if callback in callbacks:
                callbacks.remove(callback)
            if not callbacks:
                self.listeners.pop(event_type, None)

        return unsubscribe


class FakeEntry:
    def __init__(self):
        self.unload_callbacks = []

    def async_on_unload(self, callback):
        self.unload_callbacks.append(callback)

    def unload(self):
        # Home Assistant consumes unload callbacks once after a successful unload.
        callbacks, self.unload_callbacks = self.unload_callbacks, []
        for callback in callbacks:
            callback()


class FakeEngine:
    def __init__(self):
        self.stop_calls = 0

    def stop(self):
        self.stop_calls += 1


class FakeLovelaceResources:
    def __init__(self):
        self.items = []
        self.create_calls = 0
        self.update_calls = 0

    async def async_get_info(self):
        return {}

    def async_items(self):
        return list(self.items)

    async def async_create_item(self, data):
        self.create_calls += 1
        item = {**data, "id": f"resource-{self.create_calls}"}
        self.items.append(item)
        return item

    async def async_update_item(self, item_id, data):
        self.update_calls += 1
        item = next(item for item in self.items if item["id"] == item_id)
        item.update(data)
        return item


def load_production_helpers(namespace):
    source = ast.parse(INIT.read_text(encoding="utf-8"))
    functions = [
        node for node in source.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in HELPERS
    ]
    if {node.name for node in functions} != HELPERS:
        raise AssertionError("Could not locate production lifecycle helpers")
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
    exec(compile(module, str(INIT), "exec"), namespace)


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.bus = FakeBus()
        self.entry = FakeEntry()
        self.engine = FakeEngine()
        interval_unsubscribed = [0]

        def unsubscribe_interval():
            interval_unsubscribed[0] += 1

        self.interval_unsubscribed_count = lambda: interval_unsubscribed[0]
        self.frontend_removed = []
        self.resources = FakeLovelaceResources()

        def remove_frontend_url(_hass, url):
            self.frontend_removed.append(url)
            raise KeyError(url)

        self.namespace = {
            "DOMAIN": "zeitplan",
            "callback": lambda function: function,
            "CARD_RESOURCE_URL": "/zeitplan/zeitplan-card-0.5.9-beta.3.js",
            "LEGACY_CARD_RESOURCE_URLS": (
                "/zeitplan/zeitplan-card-0.5.6.js",
                "/zeitplan/zeitplan-card-0.5.9.js",
            ),
            "LOVELACE_DATA": "lovelace",
            "_LOGGER": SimpleNamespace(info=lambda *args: None, warning=lambda *args: None),
            "remove_extra_js_url": remove_frontend_url,
            "PLATFORMS": ["switch"],
            "label_registry": SimpleNamespace(
                EVENT_LABEL_REGISTRY_UPDATED="label_registry_updated"
            ),
            "entity_registry": SimpleNamespace(
                EVENT_ENTITY_REGISTRY_UPDATED="entity_registry_updated"
            ),
            "device_registry": SimpleNamespace(
                EVENT_DEVICE_REGISTRY_UPDATED="device_registry_updated"
            ),
            "area_registry": SimpleNamespace(
                EVENT_AREA_REGISTRY_UPDATED="area_registry_updated"
            ),
        }
        load_production_helpers(self.namespace)
        self.namespace["_register_label_cache_listeners"](
            SimpleNamespace(bus=self.bus), self.entry, {"value": None}
        )
        self.namespace["_register_runtime_cleanup"](
            self.entry,
            self.engine,
            unsubscribe_interval,
            self.bus.async_listen("core_config_updated", lambda _event: None),
        )

    def test_lovelace_resource_is_registered_once_and_reused_on_reload(self):
        hass = SimpleNamespace(
            data={"lovelace": SimpleNamespace(resources=self.resources)}
        )

        asyncio.run(self.namespace["_async_register_lovelace_resource"](hass))
        asyncio.run(self.namespace["_async_register_lovelace_resource"](hass))

        self.assertEqual(self.resources.create_calls, 1)
        self.assertEqual(self.resources.update_calls, 0)
        self.assertEqual(
            self.resources.items,
            [{
                "id": "resource-1",
                "res_type": "module",
                "url": "/zeitplan/zeitplan-card-0.5.9-beta.3.js",
            }],
        )
        self.assertEqual(self.frontend_removed, [
            "/zeitplan/zeitplan-card-0.5.6.js",
            "/zeitplan/zeitplan-card-0.5.9.js",
            "/zeitplan/zeitplan-card-0.5.9-beta.3.js",
            "/zeitplan/zeitplan-card-0.5.6.js",
            "/zeitplan/zeitplan-card-0.5.9.js",
            "/zeitplan/zeitplan-card-0.5.9-beta.3.js",
        ])

    def test_successful_integration_unload_keeps_lovelace_resource(self):
        domain_data = {
            "frontend_registered": True,
            "entry-1": {"websocket_active": True},
        }

        async def unload_platforms(_entry, _platforms):
            return True

        resource = {
            "id": "resource-existing",
            "res_type": "module",
            "url": "/zeitplan/zeitplan-card-0.5.9-beta.3.js",
        }
        self.resources.items.append(resource)
        hass = SimpleNamespace(
            config_entries=SimpleNamespace(async_unload_platforms=unload_platforms),
            data={
                "zeitplan": domain_data,
                "lovelace": SimpleNamespace(resources=self.resources),
            },
        )
        entry = SimpleNamespace(entry_id="entry-1")

        result = asyncio.run(self.namespace["async_unload_entry"](hass, entry))

        self.assertTrue(result)
        self.assertNotIn("entry-1", domain_data)
        self.assertEqual(self.resources.items, [resource])
        self.assertEqual(self.frontend_removed, [])

    def test_successful_unload_releases_all_seven_resources(self):
        self.assertEqual(len(self.entry.unload_callbacks), 7)
        self.assertEqual(
            {event: len(callbacks) for event, callbacks in self.bus.listeners.items()},
            {
                "label_registry_updated": 1,
                "entity_registry_updated": 1,
                "device_registry_updated": 1,
                "area_registry_updated": 1,
                "core_config_updated": 1,
            },
        )

        self.entry.unload()

        self.assertEqual(self.bus.listeners, {})
        self.assertEqual(self.interval_unsubscribed_count(), 1)
        self.assertEqual(self.engine.stop_calls, 1)
        self.assertEqual(self.entry.unload_callbacks, [])

    def test_reload_does_not_accumulate_listeners_or_stop_callbacks(self):
        self.entry.unload()
        self.assertEqual(self.bus.listeners, {})

        second_entry = FakeEntry()
        second_engine = FakeEngine()
        self.namespace["_register_label_cache_listeners"](
            SimpleNamespace(bus=self.bus), second_entry, {"value": None}
        )
        self.namespace["_register_runtime_cleanup"](
            second_entry,
            second_engine,
            lambda: None,
            self.bus.async_listen("core_config_updated", lambda _event: None),
        )

        self.assertEqual(len(second_entry.unload_callbacks), 7)
        self.assertTrue(all(len(callbacks) == 1 for callbacks in self.bus.listeners.values()))
        second_entry.unload()
        self.assertEqual(self.bus.listeners, {})
        self.assertEqual(second_engine.stop_calls, 1)

    def test_failed_platform_unload_keeps_entry_and_runtime_resources(self):
        engine = FakeEngine()
        data = {"entry-1": {"engine": engine}}

        async def fail_unload(_entry, _platforms):
            return False

        hass = SimpleNamespace(
            config_entries=SimpleNamespace(async_unload_platforms=fail_unload),
            data={"zeitplan": data},
        )
        entry = SimpleNamespace(entry_id="entry-1")

        result = asyncio.run(self.namespace["async_unload_entry"](hass, entry))

        self.assertFalse(result)
        self.assertIn("entry-1", data)
        self.assertEqual(engine.stop_calls, 0)

    def test_engine_stop_is_registered_exactly_once(self):
        stop_callbacks = [
            callback for callback in self.entry.unload_callbacks
            if getattr(callback, "__self__", None) is self.engine
        ]
        self.assertEqual(len(stop_callbacks), 1)
        self.entry.unload()
        self.assertEqual(self.engine.stop_calls, 1)


if __name__ == "__main__":
    unittest.main()
