"""WebSocket handler lifecycle and registration behavior tests."""
from __future__ import annotations

import ast
from pathlib import Path
import unittest
from types import SimpleNamespace


INIT = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "__init__.py"


class FakeWebsocketAPI:
    def __init__(self):
        self.registered = {}

    @staticmethod
    def websocket_command(_schema):
        raise AssertionError("Dispatcher must not be decorated a second time")

    def async_register_command(self, hass, handler):
        # Match Home Assistant's registration contract: metadata is read directly
        # from the handler, and False is a valid schema for type-only commands.
        self.registered[handler._ws_command] = (handler, handler._ws_schema)


class FakeConnection:
    def __init__(self):
        self.errors = []

    def send_error(self, *args):
        self.errors.append(args)


def load_dispatcher():
    source = ast.parse(INIT.read_text(encoding="utf-8"))
    function = next(
        node for node in source.body
        if isinstance(node, ast.FunctionDef)
        and node.name == "_register_websocket_dispatchers"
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
    api = FakeWebsocketAPI()
    namespace = {"DOMAIN": "zeitplan", "websocket_api": api}
    exec(compile(module, str(INIT), "exec"), namespace)
    return namespace["_register_websocket_dispatchers"], api


class WebsocketLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.register_dispatchers, self.api = load_dispatcher()
        self.hass = SimpleNamespace(data={"zeitplan": {}})
        self.schema = {"type": "zeitplan/list"}

    def make_handler(self, calls, label, schema=None, command=None):
        def handler(_hass, _connection, _msg):
            calls.append(label)
        handler._ws_command = self.schema["type"] if command is None else command
        handler._ws_schema = self.schema if schema is None else schema
        return handler

    def test_list_response_does_not_serialize_automation_dicts_as_models(self):
        tree = ast.parse(INIT.read_text(encoding="utf-8"))
        ws_list = next(
            node for node in ast.walk(tree)
            if isinstance(node, ast.AsyncFunctionDef) and node.name == "ws_list"
        )
        automation_values = [
            node.value
            for node in ast.walk(ws_list)
            if isinstance(node, ast.Dict)
            for key, node_value in zip(node.keys, node.values)
            if isinstance(key, ast.Constant) and key.value == "automations"
            for node in [node_value]
        ]
        self.assertEqual(len(automation_values), 1)
        self.assertIsInstance(automation_values[0], ast.Name)
        self.assertEqual(automation_values[0].id, "visible_automations")

    def test_dispatcher_resolves_current_handler_after_reload(self):
        calls = []
        first = self.make_handler(calls, "first")
        self.register_dispatchers(self.hass, {self.schema["type"]: first})
        self.assertEqual(len(self.api.registered), 1)

        self.hass.data["zeitplan"]["entry-1"] = {
            "websocket_active": True,
            "websocket_handlers": {self.schema["type"]: first},
        }
        connection = FakeConnection()
        dispatcher, registered_schema = self.api.registered[self.schema["type"]]
        self.assertEqual(registered_schema, self.schema)
        dispatcher(self.hass, connection, {"id": 1})
        self.assertEqual(calls, ["first"])

        second = self.make_handler(calls, "reloaded")
        self.hass.data["zeitplan"]["entry-1"]["websocket_handlers"] = {
            self.schema["type"]: second
        }
        dispatcher(self.hass, connection, {"id": 2})
        self.assertEqual(calls, ["first", "reloaded"])
        self.assertEqual(len(self.api.registered), 1)

    def test_type_only_command_registers_false_schema_and_dispatches(self):
        calls = []
        command = "zeitplan/list"
        handler = self.make_handler(calls, "type-only", schema=False)

        self.register_dispatchers(self.hass, {command: handler})

        dispatcher, registered_schema = self.api.registered[command]
        self.assertIs(registered_schema, False)
        self.assertIs(dispatcher._ws_schema, False)
        self.assertEqual(dispatcher._ws_command, command)

        self.hass.data["zeitplan"]["entry-1"] = {
            "websocket_active": True,
            "websocket_handlers": {command: handler},
        }
        dispatcher(self.hass, FakeConnection(), {"id": 3})
        self.assertEqual(calls, ["type-only"])

    def test_schema_based_command_keeps_original_schema(self):
        calls = []
        command = "zeitplan/upcoming"
        schema = {"type": command, "days": int}
        handler = self.make_handler(calls, "schema-based", schema=schema, command=command)

        self.register_dispatchers(self.hass, {command: handler})

        dispatcher, registered_schema = self.api.registered[command]
        self.assertIs(registered_schema, schema)
        self.assertIs(dispatcher._ws_schema, schema)
        self.assertEqual(dispatcher._ws_command, command)

        self.hass.data["zeitplan"]["entry-1"] = {
            "websocket_active": True,
            "websocket_handlers": {command: handler},
        }
        dispatcher(self.hass, FakeConnection(), {"id": 4, "days": 7})
        self.assertEqual(calls, ["schema-based"])

    def test_dispatcher_rejects_calls_while_entry_is_unloaded(self):
        calls = []
        handler = self.make_handler(calls, "should-not-run")
        self.register_dispatchers(self.hass, {self.schema["type"]: handler})
        self.hass.data["zeitplan"]["entry-1"] = {
            "websocket_active": False,
            "websocket_handlers": {self.schema["type"]: handler},
        }

        connection = FakeConnection()
        dispatcher, _schema = self.api.registered[self.schema["type"]]
        dispatcher(self.hass, connection, {"id": 7})

        self.assertEqual(calls, [])
        self.assertEqual(len(connection.errors), 1)
        self.assertEqual(connection.errors[0][1], "not_loaded")


if __name__ == "__main__":
    unittest.main()
