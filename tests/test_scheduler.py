"""Scheduler tests with small Home Assistant API stubs (no HA install needed)."""
from __future__ import annotations

import importlib.util
import sys
import asyncio
import types
import unittest
from datetime import datetime, date
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).parents[1] / "custom_components" / "zeitplan"

ha = types.ModuleType("homeassistant")
core = types.ModuleType("homeassistant.core")
core.HomeAssistant = object
helpers = types.ModuleType("homeassistant.helpers")
event = types.ModuleType("homeassistant.helpers.event")
REGISTERED_CALLBACKS = []
def track_point_in_time(hass, callback, when):
    REGISTERED_CALLBACKS.append((callback, when))
    return lambda: None
event.async_track_point_in_time = track_point_in_time
sun = types.ModuleType("homeassistant.helpers.sun")
sun.get_astral_observer = lambda hass: object()
util = types.ModuleType("homeassistant.util")
dt = types.ModuleType("homeassistant.util.dt")
dt.get_time_zone = lambda name: ZoneInfo(name)
dt.now = lambda: datetime.now(ZoneInfo("Europe/Berlin"))
util.dt = dt
components = types.ModuleType("homeassistant.components")
astral = types.ModuleType("astral")
astral_sun = types.ModuleType("astral.sun")
astral_sun.sunrise = lambda observer, date, tzinfo: datetime.combine(date, datetime.min.time(), tzinfo=tzinfo).replace(hour=5)
astral_sun.sunset = lambda observer, date, tzinfo: datetime.combine(date, datetime.min.time(), tzinfo=tzinfo).replace(hour=18)
astral.sun = astral_sun
sys.modules.update({
    "homeassistant": ha,
    "homeassistant.core": core,
    "homeassistant.helpers": helpers,
    "homeassistant.helpers.event": event,
    "homeassistant.helpers.sun": sun,
    "homeassistant.util": util,
    "homeassistant.util.dt": dt,
    "homeassistant.components": components,
    "astral": astral,
    "astral.sun": astral_sun,
})
# Load the integration modules as a package so scheduler's relative import works.
package = types.ModuleType("zeitplan_test_package")
package.__path__ = [str(ROOT)]
sys.modules["zeitplan_test_package"] = package
model_spec = importlib.util.spec_from_file_location("zeitplan_test_package.model", ROOT / "model.py")
model = importlib.util.module_from_spec(model_spec)
sys.modules[model_spec.name] = model
model_spec.loader.exec_module(model)
spec = importlib.util.spec_from_file_location("zeitplan_test_package.scheduler", ROOT / "scheduler.py")
scheduler = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = scheduler
spec.loader.exec_module(scheduler)


class FakeHass:
    class Config:
        time_zone = "Europe/Berlin"
    config = Config()
    def async_create_task(self, coro):
        return asyncio.create_task(coro)
    def add_job(self, target, *args):
        return asyncio.create_task(target(*args))


class SchedulerTests(unittest.TestCase):
    def setUp(self):
        self.engine = scheduler.ScheduleEngine(
            FakeHass(), schedules=lambda: [], execute=lambda *_: None,
            log=lambda *_: None, persist=lambda: None,
        )

    def schedule(self, **kwargs):
        result = {
            "id": "test", "name": "Test", "enabled": True,
            "start_date": "2026-12-01", "end_date": None,
            "weekdays": [0, 1, 2, 3, 4], "interval_weeks": 1,
            "time_type": "fixed", "time": "07:00", "offset": 0,
        }
        result.update(kwargs)
        return result

    def test_weekly_occurrence(self):
        s = self.schedule()
        self.assertEqual(self.engine.due_for_day(s, date(2026, 12, 7)).hour, 7)
        self.assertIsNone(self.engine.due_for_day(s, date(2026, 12, 6)))

    def test_two_week_anchor(self):
        s = self.schedule(start_date="2026-12-07", interval_weeks=2)
        self.assertIsNotNone(self.engine.due_for_day(s, date(2026, 12, 7)))
        self.assertIsNone(self.engine.due_for_day(s, date(2026, 12, 14)))
        self.assertIsNotNone(self.engine.due_for_day(s, date(2026, 12, 21)))

    def test_nonexistent_dst_wall_time_is_skipped(self):
        s = self.schedule(start_date="2027-03-01", weekdays=[6], time="02:30")
        self.assertIsNone(self.engine.due_for_day(s, date(2027, 3, 28)))

    def test_ambiguous_dst_wall_time_uses_first_occurrence(self):
        s = self.schedule(start_date="2027-10-01", weekdays=[6], time="02:30")
        due = self.engine.due_for_day(s, date(2027, 10, 31))
        self.assertEqual(due.fold, 0)
        self.assertEqual(due.utcoffset().total_seconds(), 7200)

    def test_timer_callback_dispatches_coroutine_as_task(self):
        from datetime import timedelta
        now = dt.now()
        tomorrow = now.date() + timedelta(days=1)
        schedule = self.schedule(start_date=tomorrow.isoformat(), weekdays=[tomorrow.weekday()], time="00:01")
        self.engine._schedules = lambda: [schedule]
        called = []
        async def execute(item, due):
            called.append((item["id"], due))
        self.engine._execute = execute
        self.engine.reschedule()
        callback, due = REGISTERED_CALLBACKS[-1]
        async def run_callback():
            callback(due)
            await asyncio.sleep(0)
            await asyncio.sleep(0)
        asyncio.run(run_callback())
        self.assertEqual(called[0][0], "test")

    def test_engine_enters_safety_stop_after_three_consecutive_critical_errors(self):
        async def broken_execute(*_args):
            raise RuntimeError("simulierter kritischer Fehler")
        self.engine._execute = broken_execute
        self.engine._log = lambda *_args: None
        self.engine._persist = lambda: asyncio.sleep(0)
        now = dt.now()
        schedules = [self.schedule(id=f"test-{index}") for index in range(3)]
        asyncio.run(self.engine._on_timer(0, now, schedules, now))
        self.assertTrue(self.engine.safety_status["paused"])
        self.assertEqual(self.engine.safety_status["consecutive_failures"], 3)
        self.assertIsNone(self.engine.next_run)

    def test_safety_stop_can_only_be_cleared_by_manual_resume(self):
        self.engine._paused = True
        self.engine._pause_reason = "Testfehler"
        self.assertIsNone(self.engine.next_run)
        resumed = asyncio.run(self.engine.async_resume())
        self.assertTrue(resumed)
        self.assertFalse(self.engine.safety_status["paused"])

    def test_persisted_safety_stop_is_restored(self):
        restored = scheduler.ScheduleEngine(
            FakeHass(), schedules=lambda: [], execute=lambda *_: None,
            log=lambda *_: None, persist=lambda: None,
            initial_safety_state={"paused": True, "reason": "Persistierter Fehler"},
        )
        restored.reschedule()
        self.assertTrue(restored.safety_status["paused"])
        self.assertIsNone(restored.next_run)

    def test_sunrise_uses_local_timezone_and_offset(self):
        s = self.schedule(time_type="sunrise", offset=-15)
        due = self.engine.due_for_day(s, date(2026, 12, 7))
        self.assertEqual(due.hour, 5)
        self.assertEqual(due.minute, 45)
        self.assertEqual(str(due.tzinfo), "Europe/Berlin")


if __name__ == "__main__":
    unittest.main()
