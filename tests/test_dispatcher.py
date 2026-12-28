"""Tests for the shared ZeitPlan automation dispatcher."""
import asyncio
import importlib.util
from datetime import datetime, timezone
from pathlib import Path
import sys
import unittest
from types import SimpleNamespace


MODULE_PATH = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "dispatcher.py"
SPEC = importlib.util.spec_from_file_location("zeitplan_dispatcher", MODULE_PATH)
dispatcher_module = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = dispatcher_module
SPEC.loader.exec_module(dispatcher_module)
AutomationDispatcher = dispatcher_module.AutomationDispatcher


def definition(automation_id="automation.one", enabled=True, name="Automation", actions=None):
    return SimpleNamespace(
        id=automation_id,
        name=name,
        enabled=enabled,
        triggers=[SimpleNamespace(id=f"{automation_id}:trigger")],
        actions=actions or [SimpleNamespace(id=f"{automation_id}:action", config={"target": "old"})],
        execution={},
    )


class DispatcherTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 12, 8, 0, tzinfo=timezone.utc)
        self.definitions = {
            "automation.one": definition(),
            "automation.two": definition("automation.two"),
        }
        self.condition_results = []
        self.action_calls = []
        self.logs = []
        self.action_gate = None
        self.during_condition = None

        def resolve(automation_id):
            return self.definitions.get(automation_id)

        async def evaluate(automation, triggered_at):
            self.condition_results.append((automation.id, triggered_at))
            if self.during_condition is not None:
                await self.during_condition()
            return True, ""

        async def execute(automation, trigger_id, triggered_at, payload):
            self.action_calls.append((automation.id, trigger_id, triggered_at, payload))
            if self.action_gate is not None:
                await self.action_gate.wait()
            return True

        async def log(automation_id, status, message, triggered_at):
            self.logs.append((automation_id, status, message, triggered_at))

        self.dispatcher = AutomationDispatcher(
            resolve_automation=resolve,
            evaluate_conditions=evaluate,
            execute_actions=execute,
            log=log,
        )

    async def dispatch(self, automation_id="automation.one"):
        return await self.dispatcher.async_dispatch(
            automation_id,
            f"{automation_id}:trigger",
            self.now,
            {"origin": "test"},
        )

    async def test_dispatch_checks_latest_definition_conditions_and_actions(self):
        result = await self.dispatch()
        self.assertEqual(result.status, "executed")
        self.assertEqual(self.condition_results, [("automation.one", self.now)])
        self.assertEqual(
            self.action_calls[0][:3],
            ("automation.one", "automation.one:trigger", self.now),
        )
        self.assertEqual(self.action_calls[0][3]["origin"], "test")
        self.assertIsInstance(self.action_calls[0][3]["_abort_event"], asyncio.Event)

    async def test_disabled_automation_is_not_evaluated_or_executed(self):
        self.definitions["automation.one"] = definition(enabled=False)
        result = await self.dispatch()
        self.assertEqual(result.status, "skipped")
        self.assertEqual(self.condition_results, [])
        self.assertEqual(self.action_calls, [])
        self.assertEqual(self.logs[-1][1], "skipped")

    async def test_missing_automation_and_unknown_trigger_are_skipped(self):
        missing = await self.dispatch("automation.missing")
        self.assertEqual(missing.status, "skipped")
        self.definitions["automation.one"].triggers = []
        unknown = await self.dispatch()
        self.assertEqual(unknown.status, "skipped")
        self.assertEqual(self.condition_results, [])

    async def test_failed_conditions_skip_actions(self):
        async def fail_conditions(_automation, _triggered_at):
            return False, "presence absent"
        self.dispatcher._evaluate_conditions = fail_conditions
        result = await self.dispatch()
        self.assertEqual(result.status, "skipped")
        self.assertEqual(self.action_calls, [])
        self.assertIn("presence absent", self.logs[-1][2])

    async def test_definition_change_during_condition_check_aborts_actions(self):
        original = self.definitions["automation.one"]
        updated = definition(
            name="Edited automation",
            actions=[SimpleNamespace(id="replacement:action", config={"target": "new"})],
        )
        condition_started = asyncio.Event()
        continue_condition = asyncio.Event()

        async def pause_condition():
            condition_started.set()
            await continue_condition.wait()

        self.during_condition = pause_condition
        dispatch_task = asyncio.create_task(self.dispatch())
        await condition_started.wait()
        self.definitions["automation.one"] = updated
        continue_condition.set()
        result = await dispatch_task

        self.assertEqual(result.status, "skipped")
        self.assertEqual(self.action_calls, [])
        self.assertIn("changed", result.message.lower())
        self.assertEqual(self.logs[-1][1], "skipped")
        self.assertIn("changed", self.logs[-1][2].lower())
        self.assertIsNot(self.definitions["automation.one"], original)

    async def test_deletion_during_condition_check_aborts_actions(self):
        condition_started = asyncio.Event()
        continue_condition = asyncio.Event()

        async def pause_condition():
            condition_started.set()
            await continue_condition.wait()

        self.during_condition = pause_condition
        dispatch_task = asyncio.create_task(self.dispatch())
        await condition_started.wait()
        self.definitions.pop("automation.one")
        continue_condition.set()
        result = await dispatch_task

        self.assertEqual(result.status, "skipped")
        self.assertEqual(self.action_calls, [])
        self.assertIn("deleted", result.message.lower())
        self.assertEqual(self.logs[-1][1], "skipped")
        self.assertIn("deleted", self.logs[-1][2].lower())

    async def test_unchanged_definition_still_executes_after_condition_check(self):
        result = await self.dispatch()
        self.assertEqual(result.status, "executed")
        self.assertEqual(len(self.action_calls), 1)
        self.assertEqual(self.logs, [])

    async def test_duplicate_trigger_is_suppressed_while_run_is_active(self):
        self.action_gate = asyncio.Event()
        first = asyncio.create_task(self.dispatch())
        while not self.action_calls:
            await asyncio.sleep(0)
        second = await self.dispatch()
        self.assertEqual(second.status, "skipped")
        self.assertIn("Duplicate", self.logs[-1][2])
        self.action_gate.set()
        self.assertEqual((await first).status, "executed")
        self.assertEqual(len(self.action_calls), 1)
        self.assertEqual(self.dispatcher.active_automation_ids, frozenset())

    async def test_different_automations_are_serialized_by_default(self):
        self.action_gate = asyncio.Event()
        first = asyncio.create_task(self.dispatch("automation.one"))
        while not self.action_calls:
            await asyncio.sleep(0)
        second = asyncio.create_task(self.dispatch("automation.two"))
        await asyncio.sleep(0)
        self.assertEqual(len(self.action_calls), 1)
        self.action_gate.set()
        await asyncio.gather(first, second)
        self.assertEqual(len(self.action_calls), 2)

    async def test_action_errors_propagate_and_release_the_active_guard(self):
        async def fail_actions(*_args):
            raise RuntimeError("service failed")
        self.dispatcher._execute_actions = fail_actions
        with self.assertRaisesRegex(RuntimeError, "service failed"):
            await self.dispatch()
        self.assertEqual(self.dispatcher.active_automation_ids, frozenset())

    async def test_cooldown_blocks_repeat_until_expiry_and_can_be_reset(self):
        clock = [100.0]
        self.definitions["automation.one"].execution = {"cooldown_seconds": 30}
        self.dispatcher = AutomationDispatcher(
            resolve_automation=lambda ident: self.definitions.get(ident),
            evaluate_conditions=self.dispatcher._evaluate_conditions,
            execute_actions=self.dispatcher._execute_actions,
            log=self.dispatcher._log,
            monotonic=lambda: clock[0],
        )
        self.assertEqual((await self.dispatch()).status, "executed")
        self.assertEqual((await self.dispatch()).status, "cooldown")
        clock[0] = 131.0
        self.assertEqual((await self.dispatch()).status, "executed")
        self.dispatcher.reset_cooldown("automation.one")
        self.assertEqual((await self.dispatch()).status, "executed")

    async def test_abort_during_actions_is_cooperative(self):
        started = asyncio.Event()
        release = asyncio.Event()
        async def wait_for_abort(_automation, _trigger, _when, payload):
            started.set()
            await release.wait()
            return True
        self.dispatcher._execute_actions = wait_for_abort
        task = asyncio.create_task(self.dispatch())
        await started.wait()
        self.assertTrue(self.dispatcher.abort("automation.one"))
        release.set()
        self.assertEqual((await task).status, "aborted")
        self.assertFalse(self.dispatcher.abort("automation.one"))

    async def test_abort_while_queued_prevents_execution(self):
        await self.dispatcher._semaphore.acquire()
        task = asyncio.create_task(self.dispatch())
        while "automation.one" not in self.dispatcher.active_automation_ids:
            await asyncio.sleep(0)
        self.assertTrue(self.dispatcher.abort("automation.one"))
        self.dispatcher._semaphore.release()
        self.assertEqual((await task).status, "aborted")
        self.assertEqual(self.action_calls, [])

    async def test_stop_rejects_new_dispatches(self):
        self.dispatcher.stop()
        result = await self.dispatch()
        self.assertEqual(result.status, "stopped")
        self.assertEqual(self.action_calls, [])

    async def test_execution_limit_counts_whole_runs_and_resets_at_calendar_period(self):
        automation = self.definitions["automation.one"]
        automation.execution = {"max_runs": 2, "period": "day"}
        persisted = []
        async def persist():
            persisted.append(True)
        self.dispatcher = AutomationDispatcher(
            resolve_automation=lambda ident: self.definitions.get(ident),
            evaluate_conditions=self.dispatcher._evaluate_conditions,
            execute_actions=self.dispatcher._execute_actions,
            log=self.dispatcher._log,
            execution_limits={},
            persist_execution_limits=persist,
        )
        self.assertEqual((await self.dispatch()).status, "executed")
        self.assertEqual((await self.dispatch()).status, "executed")
        blocked = await self.dispatch()
        self.assertEqual(blocked.status, "limit")
        self.assertEqual(len(self.action_calls), 2)
        self.assertEqual(len(persisted), 2)
        next_day = self.now.replace(day=self.now.day + 1)
        result = await self.dispatcher.async_dispatch(
            "automation.one", "automation.one:trigger", next_day, {}
        )
        self.assertEqual(result.status, "executed")

    async def test_execution_time_window_blocks_outside_and_supports_midnight(self):
        automation = self.definitions["automation.one"]
        automation.execution = {"time_window": {"start": "08:00", "end": "18:00"}}
        outside = self.now.replace(hour=7, minute=59)
        blocked = await self.dispatcher.async_dispatch(
            "automation.one", "automation.one:trigger", outside, {}
        )
        self.assertEqual(blocked.status, "time_window")
        self.assertEqual(self.action_calls, [])
        inside = self.now.replace(hour=8, minute=0)
        self.assertEqual((await self.dispatcher.async_dispatch(
            "automation.one", "automation.one:trigger", inside, {}
        )).status, "executed")
        automation.execution = {"time_window": {"start": "22:00", "end": "06:00"}}
        late = self.now.replace(hour=23, minute=0)
        early = self.now.replace(hour=5, minute=59)
        daytime = self.now.replace(hour=12, minute=0)
        self.assertEqual((await self.dispatcher.async_dispatch(
            "automation.one", "automation.one:trigger", late, {}
        )).status, "executed")
        self.assertEqual((await self.dispatcher.async_dispatch(
            "automation.one", "automation.one:trigger", early, {}
        )).status, "executed")
        self.assertEqual((await self.dispatcher.async_dispatch(
            "automation.one", "automation.one:trigger", daytime, {}
        )).status, "time_window")

    async def test_execution_limit_is_unlimited_when_not_configured(self):
        for _ in range(5):
            self.assertEqual((await self.dispatch()).status, "executed")
        self.assertEqual(len(self.action_calls), 5)


if __name__ == "__main__":
    unittest.main()
