"""Behaviour of the extracted automation commands, without a Home Assistant install."""
import ast
import builtins
import symtable
from pathlib import Path

ROOT = Path(__file__).parents[1] / "custom_components/zeitplan"
MODULE = ROOT / "websocket_automations.py"


def test_every_handler_is_returned_and_registered():
    tree = ast.parse(MODULE.read_text(encoding="utf-8"))
    factory = next(n for n in tree.body if isinstance(n, ast.FunctionDef))
    defined = [n.name for n in factory.body if isinstance(n, ast.AsyncFunctionDef)]
    returned = [n.id for n in factory.body[-1].value.elts]
    assert defined == returned
    registry = (ROOT / "__init__.py").read_text(encoding="utf-8").split("command_handlers = {", 1)[1]
    registry = registry.split('data["websocket_handlers"]', 1)[0]
    assert all(name in registry for name in defined)


def test_module_has_no_unbound_names():
    source = MODULE.read_text(encoding="utf-8")
    top = symtable.symtable(source, str(MODULE), "exec")
    bound = {s.get_name() for s in top.get_symbols() if s.is_imported() or s.is_assigned() or s.is_namespace()}
    bound |= set(dir(builtins))
    stack = [top]
    while stack:
        table = stack.pop()
        stack.extend(table.get_children())
        for symbol in table.get_symbols():
            if symbol.is_global() and symbol.is_referenced():
                assert symbol.get_name() in bound, symbol.get_name()
