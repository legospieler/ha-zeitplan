from __future__ import annotations

import asyncio
import importlib.util
from pathlib import Path
import unittest

MODULE = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "calendar_cache.py"
SPEC = importlib.util.spec_from_file_location("zeitplan_calendar_cache", MODULE)
CACHE_MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CACHE_MODULE)


class CalendarPeriodCacheTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.cache = CACHE_MODULE.CalendarPeriodCache()

    async def test_same_range_reuses_calculation_and_returns_defensive_copies(self):
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return [{"start": "2026-12-29T08:00:00+01:00"}]

        first = await self.cache.async_get(("range", "week"), calculate)
        first[0]["start"] = "modified"
        second = await self.cache.async_get(("range", "week"), calculate)

        self.assertEqual(calls, 1)
        self.assertEqual(second[0]["start"], "2026-12-29T08:00:00+01:00")

    async def test_season_change_invalidates_cached_periods(self):
        before = CACHE_MODULE.calendar_config_signature(
            [], [], [{"id": "winter", "start": "2026-11-01"}], {"christian": True}
        )
        after = CACHE_MODULE.calendar_config_signature(
            [], [], [{"id": "winter", "start": "2026-11-15"}], {"christian": True}
        )
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return [{"generation": calls}]

        await self.cache.async_get("range", calculate)
        self.assertTrue(CACHE_MODULE.invalidate_for_config_change(self.cache, before, after))
        result = await self.cache.async_get("range", calculate)

        self.assertEqual(calls, 2)
        self.assertEqual(result, [{"generation": 2}])

    async def test_schedule_or_automation_edit_invalidates_cached_periods(self):
        before = CACHE_MODULE.calendar_config_signature(
            [{"id": "schedule-1", "name": "Alt"}], [], [], {}
        )
        after = CACHE_MODULE.calendar_config_signature(
            [{"id": "schedule-1", "name": "Neu"}],
            [{"id": "automation-1", "conditions": None}],
            [],
            {},
        )
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return [{"generation": calls}]

        await self.cache.async_get("range", calculate)
        self.assertTrue(CACHE_MODULE.invalidate_for_config_change(self.cache, before, after))
        await self.cache.async_get("range", calculate)
        self.assertEqual(calls, 2)

    async def test_unchanged_persisted_configuration_does_not_invalidate(self):
        signature = CACHE_MODULE.calendar_config_signature([], [], [], {})
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return []

        await self.cache.async_get("range", calculate)
        self.assertFalse(
            CACHE_MODULE.invalidate_for_config_change(self.cache, signature, signature)
        )
        await self.cache.async_get("range", calculate)
        self.assertEqual(calls, 1)

    def test_audit_history_does_not_change_calendar_history_signature(self):
        before = CACHE_MODULE.calendar_history_signature([])
        after = CACHE_MODULE.calendar_history_signature([{
            "schedule_id": "schedule-1",
            "at": "2026-12-30T08:00:00+01:00",
            "status": "executed",
            "event_type": "audit",
            "message": "Zeitplan bearbeitet",
        }])
        self.assertEqual(before, after)

    def test_execution_history_changes_calendar_history_signature(self):
        before = CACHE_MODULE.calendar_history_signature([])
        after = CACHE_MODULE.calendar_history_signature([{
            "schedule_id": "schedule-1",
            "at": "2026-12-30T08:00:00+01:00",
            "status": "executed",
            "event_type": "execution",
            "message": "Aktion ausgeführt",
        }])
        self.assertNotEqual(before, after)

    async def test_vacation_switch_change_invalidates_periods(self):
        dependencies = CACHE_MODULE.calendar_dependency_entity_ids(
            [{"condition": {"type": "vacation", "vacation_mode": "during"}}], []
        )
        self.assertIn("switch.zeitplan_urlaub", dependencies)
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return [{"generation": calls}]

        await self.cache.async_get("range", calculate)
        self.assertTrue(
            self.cache.invalidate_for_dependency("switch.zeitplan_urlaub", dependencies)
        )
        await self.cache.async_get("range", calculate)
        self.assertEqual(calls, 2)

    async def test_external_calendar_change_invalidates_periods(self):
        dependencies = CACHE_MODULE.calendar_dependency_entity_ids(
            [],
            [{
                "id": "automation-1",
                "conditions": {
                    "operator": "and",
                    "children": [
                        {"type": "calendar", "calendar_entity_id": "calendar.holidays"},
                        {"type": "calendar", "calendar_entity_id": "calendar.school"},
                    ],
                },
            }],
        )
        self.assertEqual(dependencies, {"calendar.holidays", "calendar.school"})
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return [{"generation": calls}]

        await self.cache.async_get("range", calculate)
        self.assertTrue(
            self.cache.invalidate_for_dependency("calendar.holidays", dependencies)
        )
        await self.cache.async_get("range", calculate)
        self.assertEqual(calls, 2)

    async def test_unrelated_entity_change_keeps_cached_periods(self):
        dependencies = CACHE_MODULE.calendar_dependency_entity_ids(
            [{"condition": {"type": "calendar", "calendar_entity_id": "calendar.holidays"}}],
            [],
        )
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            return []

        await self.cache.async_get("range", calculate)
        self.assertFalse(
            self.cache.invalidate_for_dependency("sensor.unrelated", dependencies)
        )
        await self.cache.async_get("range", calculate)
        self.assertEqual(calls, 1)

    async def test_change_during_calculation_never_returns_stale_result(self):
        started = asyncio.Event()
        release = asyncio.Event()
        calls = 0

        async def calculate():
            nonlocal calls
            calls += 1
            current = calls
            if current == 1:
                started.set()
                await release.wait()
            return [{"generation": current}]

        task = asyncio.create_task(self.cache.async_get("range", calculate))
        await started.wait()
        self.cache.invalidate()
        release.set()
        result = await task

        self.assertEqual(calls, 2)
        self.assertEqual(result, [{"generation": 2}])


if __name__ == "__main__":
    unittest.main()
