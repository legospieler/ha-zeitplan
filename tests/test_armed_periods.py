from __future__ import annotations

import asyncio
import importlib.util
import sys
import types
import unittest
from datetime import datetime, date, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).parents[1] / "custom_components" / "zeitplan"
package = types.ModuleType("zeitplan")
package.__path__ = [str(ROOT)]
sys.modules["zeitplan"] = package
BERLIN = ZoneInfo("Europe/Berlin")


def install_ha_stubs():
    homeassistant = types.ModuleType("homeassistant")
    util = types.ModuleType("homeassistant.util")
    dt_util = types.ModuleType("homeassistant.util.dt")
    dt_util.as_local = lambda value: value.astimezone(BERLIN)
    dt_util.parse_datetime = lambda value: datetime.fromisoformat(value) if "T" in value else None
    dt_util.parse_date = lambda value: date.fromisoformat(value) if "T" not in value else None
    util.dt = dt_util
    homeassistant.util = util
    sys.modules["homeassistant"] = homeassistant
    sys.modules["homeassistant.util"] = util
    sys.modules["homeassistant.util.dt"] = dt_util


install_ha_stubs()
spec = importlib.util.spec_from_file_location("zeitplan.armed_periods", ROOT / "armed_periods.py")
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)


class FakeStates:
    def get(self, entity_id):
        return types.SimpleNamespace(state="on") if entity_id == "calendar.vacation" else None


class FakeServices:
    def __init__(self, events=None):
        self.events = events or []
        self.calls = 0

    async def async_call(self, domain, service, data, **kwargs):
        self.calls += 1
        return {data["entity_id"]: {"events": self.events}}


class FakeHass:
    config = types.SimpleNamespace(time_zone="Europe/Berlin")

    def __init__(self, events=None):
        self.states = FakeStates()
        self.services = FakeServices(events)


class FakeEngine:
    def due_for_day(self, schedule, day):
        if day.weekday() in schedule.get("weekdays", range(7)):
            return datetime.combine(day, time(7), tzinfo=BERLIN)
        return None


async def always_true(*args, **kwargs):
    return True, "ok"


class ArmedPeriodTests(unittest.TestCase):
    def setUp(self):
        self.start = datetime(2026, 12, 28, 0, tzinfo=BERLIN)
        self.end = datetime(2026, 12, 30, 0, tzinfo=BERLIN)
        self.engine = FakeEngine()

    def run_calc(self, schedule=None, evaluator=always_true, hass=None, automations=None, condition_visibility=None):
        import homeassistant.util.dt as dt_util
        dt_util.as_local = lambda value: value.astimezone(BERLIN)
        dt_util.parse_datetime = lambda value: datetime.fromisoformat(value) if "T" in value else None
        dt_util.parse_date = lambda value: date.fromisoformat(value) if "T" not in value else None
        return asyncio.run(module.calculate_armed_periods(
            hass or FakeHass(), [schedule] if schedule else [], self.engine,
            self.start, self.end, [], {}, evaluator, automations=automations,
            condition_visibility=condition_visibility,
        ))

    def base(self, **kwargs):
        return {
            "id": "test", "name": "Test", "enabled": True,
            "weekdays": [0], "execution": {}, "condition": None,
            **kwargs,
        }

    def test_legacy_time_schedule_uses_exact_execution_time(self):
        periods = self.run_calc(self.base())
        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["start"], "2026-12-28T07:00:00+01:00")
        self.assertEqual(periods[0]["end"], "2026-12-28T07:01:00+01:00")
        self.assertFalse(periods[0]["all_day"])
        self.assertEqual(periods[0]["owner_kind"], "schedule")

    def test_time_window_is_a_continuous_interval(self):
        automation = self.event_automation(execution={"time_window": {"start": "06:30", "end": "09:15"}})
        periods = self.run_calc(automations=[automation])
        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["start"], "2026-12-28T06:30:00+01:00")
        self.assertEqual(periods[0]["end"], "2026-12-28T09:15:00+01:00")
        self.assertFalse(periods[0]["all_day"])

    def test_overnight_window_continues_into_next_day(self):
        automation = self.event_automation(execution={"time_window": {"start": "22:00", "end": "06:00"}})
        periods = self.run_calc(automations=[automation])
        self.assertEqual(periods[0]["start"], "2026-12-28T22:00:00+01:00")
        self.assertEqual(periods[0]["end"], "2026-12-29T06:00:00+01:00")

    def test_condition_false_suppresses_armed_interval(self):
        async def false_condition(*args, **kwargs):
            return False, "blocked"
        self.assertEqual(self.run_calc(self.base(), evaluator=false_condition), [])

    def test_calendar_events_split_and_filter_the_interval(self):
        events = [{
            "start": "2026-12-28T08:00:00+01:00",
            "end": "2026-12-28T10:00:00+01:00",
            "summary": "Urlaub",
        }]
        hass = FakeHass(events)

        async def outside_vacation(_hass, _condition, evaluation_at=None, **kwargs):
            return not (datetime(2026, 12, 28, 8, tzinfo=BERLIN) <= evaluation_at < datetime(2026, 12, 28, 10, tzinfo=BERLIN)), "ok"

        automation = self.event_automation(conditions={"type": "calendar", "calendar_entity_id": "calendar.vacation", "invert": True})
        periods = self.run_calc(evaluator=outside_vacation, hass=hass, automations=[automation])
        self.assertEqual(hass.services.calls, 1)
        self.assertEqual(
            [(item["start"], item["end"]) for item in periods],
            [
                ("2026-12-28T00:00:00+01:00", "2026-12-28T08:00:00+01:00"),
                ("2026-12-28T10:00:00+01:00", "2026-12-29T00:00:00+01:00"),
            ],
        )

    def test_unavailable_calendar_condition_keeps_event_visible(self):
        hass = FakeHass()
        hass.states.get = lambda _entity_id: None
        schedule = self.base(condition={"type": "calendar", "calendar_entity_id": "calendar.vacation"})

        async def unknown_but_visible(*args, **kwargs):
            return None, True

        periods = self.run_calc(schedule, hass=hass, condition_visibility=unknown_but_visible)
        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["owner_kind"], "schedule")

    def event_automation(self, **kwargs):
        return {
            "id": "event-1",
            "name": "Ereignis",
            "type": "event",
            "enabled": True,
            "triggers": [{
                "id": "trigger-1",
                "type": "state",
                "config": {"entity_ids": ["binary_sensor.motion"], "weekdays": [0]},
            }],
            "conditions": None,
            "execution": {},
            **kwargs,
        }

    def test_event_automation_excluded_date_is_not_armed(self):
        automation = self.event_automation(excluded_dates=["2026-12-28"])
        self.assertEqual(self.run_calc(automations=[automation]), [])

    def test_event_automation_without_window_is_armed_all_day(self):
        periods = self.run_calc(automations=[self.event_automation()])
        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["start"], "2026-12-28T00:00:00+01:00")
        self.assertEqual(periods[0]["end"], "2026-12-29T00:00:00+01:00")
        self.assertTrue(periods[0]["all_day"])
        self.assertEqual(periods[0]["automation_type"], "devices_sensors")
        self.assertEqual(periods[0]["owner_kind"], "automation")

    def test_event_automation_uses_execution_time_window(self):
        automation = self.event_automation(execution={"time_window": {"start": "06:30", "end": "09:15"}})
        periods = self.run_calc(automations=[automation])
        self.assertEqual([(item["start"], item["end"]) for item in periods], [
            ("2026-12-28T06:30:00+01:00", "2026-12-28T09:15:00+01:00"),
        ])
        self.assertFalse(periods[0]["all_day"])

    def test_event_automation_overnight_window_continues_after_trigger_day(self):
        automation = self.event_automation(execution={"time_window": {"start": "22:00", "end": "06:00"}})
        periods = self.run_calc(automations=[automation])
        self.assertEqual([(item["start"], item["end"]) for item in periods], [
            ("2026-12-28T22:00:00+01:00", "2026-12-29T06:00:00+01:00"),
        ])

    def test_event_automation_calendar_condition_splits_armed_window(self):
        events = [{
            "start": "2026-12-28T08:00:00+01:00",
            "end": "2026-12-28T10:00:00+01:00",
            "summary": "Urlaub",
        }]
        hass = FakeHass(events)
        async def outside_calendar(_hass, _condition, evaluation_at=None, **kwargs):
            return not (datetime(2026, 12, 28, 8, tzinfo=BERLIN) <= evaluation_at < datetime(2026, 12, 28, 10, tzinfo=BERLIN)), "ok"
        automation = self.event_automation(conditions={
            "type": "calendar", "calendar_entity_id": "calendar.vacation", "invert": True,
        })
        periods = self.run_calc(automations=[automation], evaluator=outside_calendar, hass=hass)
        self.assertEqual(hass.services.calls, 1)
        self.assertEqual([(item["start"], item["end"]) for item in periods], [
            ("2026-12-28T00:00:00+01:00", "2026-12-28T08:00:00+01:00"),
            ("2026-12-28T10:00:00+01:00", "2026-12-29T00:00:00+01:00"),
        ])
    def test_presence_automation_gets_presence_calendar_type(self):
        automation = self.event_automation(triggers=[{
            "id": "trigger-1", "type": "presence",
            "config": {"entity_ids": ["person.alex"], "weekdays": [0]},
        }])
        periods = self.run_calc(automations=[automation])
        self.assertEqual(periods[0]["automation_type"], "presence")

    def test_season_condition_splits_armed_days_without_snapshot_flag(self):
        async def winter_only(_hass, condition, evaluation_at=None, **kwargs):
            return evaluation_at.date() == date(2026, 12, 28), "season"
        automation = self.event_automation(conditions={"type": "season", "season": {"enabled": True}})
        periods = self.run_calc(automations=[automation], evaluator=winter_only)
        self.assertEqual([(item["start"], item["end"]) for item in periods], [
            ("2026-12-28T00:00:00+01:00", "2026-12-29T00:00:00+01:00"),
        ])
        self.assertFalse(periods[0]["condition_snapshot"])

    def test_vacation_switch_condition_is_marked_as_live_snapshot(self):
        async def vacation_active(_hass, condition, **kwargs):
            return condition.get("type") == "vacation", "vacation"
        automation = self.event_automation(conditions={"type": "vacation", "vacation_mode": "during"})
        periods = self.run_calc(automations=[automation], evaluator=vacation_active)
        self.assertEqual(len(periods), 1)
        self.assertTrue(periods[0]["condition_snapshot"])


if __name__ == "__main__":
    unittest.main()
