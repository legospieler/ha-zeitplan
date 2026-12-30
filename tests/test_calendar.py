"""Regression tests for the native read-only Zeitplan calendar."""
from __future__ import annotations

import importlib.util
import sys
import types
import unittest
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).parents[1] / "custom_components" / "zeitplan"
BERLIN = ZoneInfo("Europe/Berlin")
NOW = datetime(2026, 12, 11, 12, 0, tzinfo=BERLIN)


class FakeCalendarEntity:
    def async_on_remove(self, callback):
        pass


@dataclass
class FakeCalendarEvent:
    start: datetime
    end: datetime
    summary: str
    description: str | None = None
    location: str | None = None
    uid: str | None = None
    recurrence_id: str | None = None
    rrule: str | None = None
    status: str | None = None

    @property
    def start_datetime_local(self):
        return self.start.astimezone(BERLIN)

    @property
    def end_datetime_local(self):
        return self.end.astimezone(BERLIN)


def install_home_assistant_stubs():
    ha = types.ModuleType("homeassistant")
    components = types.ModuleType("homeassistant.components")
    calendar_component = types.ModuleType("homeassistant.components.calendar")
    calendar_component.CalendarEntity = FakeCalendarEntity
    calendar_component.CalendarEvent = FakeCalendarEvent

    config_entries = types.ModuleType("homeassistant.config_entries")
    config_entries.ConfigEntry = object

    core = types.ModuleType("homeassistant.core")
    core.HomeAssistant = object
    core.callback = lambda function: function

    helpers = types.ModuleType("homeassistant.helpers")
    entity_platform = types.ModuleType("homeassistant.helpers.entity_platform")
    entity_platform.AddEntitiesCallback = object
    event_helper = types.ModuleType("homeassistant.helpers.event")
    event_helper.async_track_state_change_event = lambda hass, entity_ids, callback: (lambda: None)
    event_helper.async_track_time_change = lambda hass, callback, **kwargs: (lambda: None)

    util = types.ModuleType("homeassistant.util")
    dt_util = types.ModuleType("homeassistant.util.dt")
    dt_util.now = lambda: NOW
    dt_util.as_local = lambda value: value.astimezone(BERLIN)
    dt_util.parse_datetime = lambda value: datetime.fromisoformat(value) if value else None
    util.dt = dt_util

    const = types.ModuleType("zeitplan_calendar_test_package.const")
    const.DOMAIN = "zeitplan"
    package = types.ModuleType("zeitplan_calendar_test_package")
    package.__path__ = [str(ROOT)]

    sys.modules.update({
        "homeassistant": ha,
        "homeassistant.components": components,
        "homeassistant.components.calendar": calendar_component,
        "homeassistant.config_entries": config_entries,
        "homeassistant.core": core,
        "homeassistant.helpers": helpers,
        "homeassistant.helpers.entity_platform": entity_platform,
        "homeassistant.helpers.event": event_helper,
        "homeassistant.util": util,
        "homeassistant.util.dt": dt_util,
        "zeitplan_calendar_test_package": package,
        "zeitplan_calendar_test_package.const": const,
    })


install_home_assistant_stubs()
spec = importlib.util.spec_from_file_location(
    "zeitplan_calendar_test_package.calendar", ROOT / "calendar.py"
)
calendar_module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = calendar_module
spec.loader.exec_module(calendar_module)


class FakeEngine:
    def __init__(self, occurrences):
        self.occurrences = occurrences
        self.calls = []

    def due_for_day(self, schedule, day):
        self.calls.append((schedule["id"], day))
        return self.occurrences.get((schedule["id"], day))


class FakeStates:
    def get(self, entity_id):
        return None


class FakeConfigEntries:
    def __init__(self, options=None):
        self.entry = types.SimpleNamespace(options=options or {})

    def async_get_entry(self, entry_id):
        return self.entry if entry_id == "entry-1" else None


class FakeHass:
    def __init__(self, data, options=None):
        self.data = {"zeitplan": {"entry-1": data}}
        self.states = FakeStates()
        self.config_entries = FakeConfigEntries(options)

    def async_create_task(self, coroutine):
        import asyncio
        return asyncio.create_task(coroutine)


class CalendarTests(unittest.TestCase):
    def setUp(self):
        self.past = NOW - timedelta(days=1)
        self.future = NOW + timedelta(days=1)
        self.schedule = {
            "id": "pool",
            "name": "Poolpumpe",
            "enabled": True,
            "start_date": self.past.date().isoformat(),
            "repeat_type": "weekly",
            "weekdays": [self.past.weekday()],
            "interval_weeks": 1,
            "condition": {"type": "home", "entity_id": "person.alex"},
            "excluded_dates": [],
            "targets": [{"entity_id": "switch.pool_pump"}],
        }

    def entity(self, schedules=None, history=None, occurrences=None, options=None):
        data = {
            "schedules": schedules if schedules is not None else [self.schedule],
            "history": history or [],
            "engine": FakeEngine(occurrences or {
                ("pool", self.past.date()): self.past,
                ("pool", self.future.date()): self.future,
            }),
        }
        entity = calendar_module.ZeitplanCalendar(
            types.SimpleNamespace(entry_id="entry-1")
        )
        entity.hass = FakeHass(data, options)
        return entity

    def events_for(self, entity, due):
        return entity._calendar_events(
            due - timedelta(minutes=1), due + timedelta(minutes=2)
        )

    def test_past_occurrence_without_log_is_not_claimed_as_not_executed(self):
        entity = self.entity()
        events = self.events_for(entity, self.past)
        self.assertEqual(len(events), 1)
        self.assertIn("Kein Ausführungsnachweis", events[0].description)
        self.assertNotIn("Nicht ausgeführt", events[0].description)

    def test_skipped_occurrence_is_marked_not_executed(self):
        entity = self.entity(history=[{
            "schedule_id": "pool", "at": self.past.isoformat(),
            "status": "skipped", "event_type": "execution",
            "message": "Bedingung nicht erfüllt",
        }])
        events = self.events_for(entity, self.past)
        self.assertIn("Nicht ausgeführt", events[0].description)
        self.assertIn("Bedingung nicht erfüllt", events[0].description)

    def test_successful_occurrence_status_is_in_description_only(self):
        entity = self.entity(history=[{
            "schedule_id": "pool", "at": self.past.isoformat(),
            "status": "executed", "event_type": "execution",
            "message": "Aktion ausgeführt",
        }])
        events = self.events_for(entity, self.past)
        self.assertIsNone(events[0].status)
        self.assertIn("Ausgeführt", events[0].description)

    def test_error_occurrence_is_marked_as_error(self):
        entity = self.entity(history=[{
            "schedule_id": "pool", "at": self.past.isoformat(),
            "status": "error", "event_type": "execution",
            "message": "Dienstaufruf fehlgeschlagen",
        }])
        events = self.events_for(entity, self.past)
        self.assertIn("Fehler", events[0].description)

    def test_mixed_target_results_are_partially_executed(self):
        records = [
            {"schedule_id": "pool", "at": self.past.isoformat(),
             "status": "executed", "event_type": "execution"},
            {"schedule_id": "pool", "at": self.past.isoformat(),
             "status": "skipped", "event_type": "execution"},
        ]
        entity = self.entity(history=records)
        events = self.events_for(entity, self.past)
        self.assertIn("Teilweise ausgeführt", events[0].description)

    def test_audit_entries_do_not_count_as_execution_evidence(self):
        entity = self.entity(history=[{
            "schedule_id": "pool", "at": self.past.isoformat(),
            "status": "executed", "event_type": "audit",
            "message": "Zeitplan bearbeitet",
        }])
        events = self.events_for(entity, self.past)
        self.assertIn("Kein Ausführungsnachweis", events[0].description)

    def test_future_event_is_kept_even_with_conditions(self):
        entity = self.entity()
        events = self.events_for(entity, self.future)
        self.assertEqual(len(events), 1)
        self.assertIn("Bedingungen werden", events[0].description)

    def test_condition_refresh_reuses_occurrence_snapshot(self):
        import asyncio

        entity = self.entity()
        entity.async_write_ha_state = lambda: None

        async def keep_events(events, _start, _end):
            return events

        entity._filter_visible_events = keep_events
        asyncio.run(entity._async_refresh_event_state())
        calls_after_first_refresh = len(entity._data["engine"].calls)
        self.assertGreater(calls_after_first_refresh, 0)

        asyncio.run(entity._async_refresh_event_state())
        self.assertEqual(
            len(entity._data["engine"].calls), calls_after_first_refresh
        )


    def test_midnight_handler_invalidates_and_rebuilds_rolling_snapshot(self):
        import asyncio

        entity = self.entity()
        entity.async_write_ha_state = lambda: None
        asyncio.run(entity._async_refresh_event_state())
        calls_before = len(entity._data["engine"].calls)

        async def trigger_midnight():
            entity._handle_midnight()
            await asyncio.sleep(0)
            await asyncio.sleep(0)

        asyncio.run(trigger_midnight())
        self.assertGreater(len(entity._data["engine"].calls), calls_before)
        self.assertEqual(entity._state_events_cache_date, NOW.date())

    def test_concurrent_refreshes_share_one_snapshot_rebuild(self):
        import asyncio

        entity = self.entity()
        entity.async_write_ha_state = lambda: None
        started = asyncio.Event()
        release = asyncio.Event()
        calls = 0

        async def calculate(_start, _end):
            nonlocal calls
            calls += 1
            started.set()
            await release.wait()
            return ["shared-snapshot"]

        entity._calculate_armed_calendar_events = calculate

        async def run():
            first = asyncio.create_task(entity._async_refresh_event_state())
            await started.wait()
            second = asyncio.create_task(entity._async_refresh_event_state())
            await asyncio.sleep(0)
            release.set()
            await asyncio.gather(first, second)

        asyncio.run(run())
        self.assertEqual(calls, 1)
        self.assertEqual(entity._state_events_cache, ["shared-snapshot"])

    def test_superseded_snapshot_calculation_is_discarded(self):
        import asyncio

        entity = self.entity()
        entity.async_write_ha_state = lambda: None
        calls = 0

        async def calculate(_start, _end):
            nonlocal calls
            calls += 1
            if calls == 1:
                entity._invalidate_state_events_cache()
            return [f"generation-{calls}"]

        entity._calculate_armed_calendar_events = calculate
        asyncio.run(entity._async_refresh_event_state())
        self.assertEqual(calls, 2)
        self.assertEqual(entity._state_events_cache, ["generation-2"])

    def test_condition_description_shows_configured_home_requirement_only(self):
        entity = self.entity()
        description = entity._event_description(
            dict(self.schedule, condition={"type": "home", "entity_id": "person.alex"}),
            [], past=False,
        )
        self.assertIn("Bedingungen:", description)
        self.assertIn("Alex muss zu Hause sein", description)
        self.assertIn("aktuell verfügbaren Zustände", description)
        self.assertNotIn("zu Hause sein (aktuell", description)

    def test_nested_and_or_groups_are_preserved_in_condition_description(self):
        condition = {
            "operator": "and",
            "children": [
                {"type": "vacation", "vacation_mode": "outside"},
                {"operator": "or", "children": [
                    {"type": "binary", "entity_id": "input_boolean.night", "state": "on"},
                    {"type": "state", "entity_id": "sensor.mode", "state": "eco"},
                ]},
            ],
        }
        lines = calendar_module._condition_lines(self.entity().hass, condition)
        rendered = "\\n".join(lines)
        self.assertIn("UND:", rendered)
        self.assertIn("ODER:", rendered)
        self.assertIn("Urlaubsmodus darf nicht aktiv sein", rendered)
        self.assertIn("Night muss eingeschaltet sein", rendered)
        self.assertIn("Mode muss den Zustand „eco“ haben", rendered)

    def test_zone_condition_shows_all_zones_and_inversion(self):
        condition = {
            "type": "zone",
            "entity_id": "device_tracker.phone",
            "zone_entity_ids": ["zone.home", "zone.work"],
            "invert": True,
        }
        rendered = "\\n".join(calendar_module._condition_lines(self.entity().hass, condition))
        self.assertIn("darf sich in keiner dieser Zonen befinden", rendered)
        self.assertIn("Home, Work", rendered)

    def test_calendar_condition_shows_calendar_title_filter_and_inversion(self):
        condition = {
            "type": "calendar",
            "calendar_entity_id": "calendar.family",
            "calendar_match": "title",
            "calendar_title": "Urlaub",
            "invert": True,
        }
        rendered = "\\n".join(calendar_module._condition_lines(self.entity().hass, condition))
        self.assertIn("Kalender Family", rendered)
        self.assertIn("Urlaub", rendered)
        self.assertIn("darf keinen Termin mit", rendered)

    def test_no_condition_does_not_add_condition_section(self):
        entity = self.entity()
        description = entity._event_description(dict(self.schedule, condition=None), [], past=False)
        self.assertNotIn("Bedingungen:", description)

    def test_targets_are_included_in_description(self):
        entity = self.entity()
        events = self.events_for(entity, self.future)
        self.assertIn("switch.pool_pump", events[0].description)

    def test_deleted_schedule_occurrence_remains_visible_from_history(self):
        history = [{
            "schedule_id": "deleted",
            "name": "Alte Beleuchtung",
            "at": self.past.isoformat(),
            "status": "executed",
            "event_type": "execution",
            "message": "Aktion ausgeführt",
            "entity_ids": ["light.garden"],
        }]
        entity = self.entity(schedules=[], history=history, occurrences={})
        events = self.events_for(entity, self.past)
        self.assertEqual(len(events), 1)
        self.assertIn("(gelöscht)", events[0].summary)
        self.assertIn("Ausgeführt", events[0].description)
        self.assertIn("light.garden", events[0].description)

    def test_current_exclusion_hides_the_individual_occurrence(self):
        schedule = dict(
            self.schedule,
            excluded_dates=[self.past.date().isoformat()],
        )
        entity = self.entity(schedules=[schedule])
        self.assertEqual(self.events_for(entity, self.past), [])

    def test_disabled_schedule_is_visible_but_marked_disabled(self):
        schedule = dict(self.schedule, enabled=False)
        entity = self.entity(schedules=[schedule])
        events = self.events_for(entity, self.past)
        self.assertEqual(len(events), 1)
        self.assertIn("Zeitplan ist deaktiviert", events[0].description)

    def test_query_includes_previous_day_occurrence_that_overlaps_range(self):
        due = datetime(2026, 12, 10, 23, 59, 30, tzinfo=BERLIN)
        schedule = dict(self.schedule, id="late", targets=[])
        entity = self.entity(
            schedules=[schedule],
            occurrences={("late", due.date()): due},
        )
        events = entity._calendar_events(
            datetime(2026, 12, 11, 0, 0, tzinfo=BERLIN),
            datetime(2026, 12, 11, 1, 0, tzinfo=BERLIN),
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].start, due)
        self.assertEqual(events[0].end.astimezone(timezone.utc),
                         due.astimezone(timezone.utc) + timedelta(minutes=1))

    def test_spring_dst_marker_uses_elapsed_time(self):
        due = datetime(2026, 3, 29, 1, 59, tzinfo=BERLIN)
        schedule = dict(self.schedule, id="dst", targets=[])
        entity = self.entity(
            schedules=[schedule],
            occurrences={("dst", due.date()): due},
        )
        events = self.events_for(entity, due)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].end.astimezone(BERLIN),
                         datetime(2026, 3, 29, 3, 0, tzinfo=BERLIN))

    def test_autumn_dst_fold_is_preserved(self):
        due = datetime(2026, 10, 25, 2, 30, tzinfo=BERLIN, fold=0)
        schedule = dict(self.schedule, id="fold", targets=[])
        entity = self.entity(
            schedules=[schedule],
            occurrences={("fold", due.date()): due},
        )
        events = self.events_for(entity, due)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].start.fold, 0)

    def test_calendar_has_no_write_features(self):
        entity = self.entity()
        self.assertEqual(entity._attr_supported_features, 0)

    def test_series_and_annual_occurrences_are_delegated_to_060_engine(self):
        weekly_day = self.future.date()
        annual_fixed_day = datetime(2027, 1, 1, 8, 0, tzinfo=BERLIN).date()
        annual_seasonal_day = datetime(2027, 4, 5, 8, 0, tzinfo=BERLIN).date()
        schedules = [
            dict(self.schedule, id="series", repeat_type="weekly", targets=[]),
            dict(self.schedule, id="annual-fixed", repeat_type="annual",
                 annual_mode="fixed", annual_date="01-01", targets=[]),
            dict(self.schedule, id="annual-seasonal", repeat_type="annual",
                 annual_mode="season", season_day_id="easter", targets=[]),
        ]
        occurrences = {
            ("series", weekly_day): datetime(weekly_day.year, weekly_day.month, weekly_day.day, 12, 0, tzinfo=BERLIN),
            ("annual-fixed", annual_fixed_day): datetime(2027, 1, 1, 8, 0, tzinfo=BERLIN),
            ("annual-seasonal", annual_seasonal_day): datetime(2027, 4, 5, 8, 0, tzinfo=BERLIN),
        }
        entity = self.entity(schedules=schedules, occurrences=occurrences)
        events = entity._calendar_events(
            self.future - timedelta(minutes=1),
            datetime(2027, 4, 6, 0, 0, tzinfo=BERLIN),
        )
        self.assertEqual(len(events), 3)
        self.assertEqual({event.summary for event in events}, {"Poolpumpe"})
        # The calendar asks the 0.6.0 engine for each schedule/date; it does not
        # implement a second recurrence or annual-date calculation.
        called_ids = {schedule_id for schedule_id, _day in entity._data["engine"].calls}
        self.assertEqual(called_ids, {"series", "annual-fixed", "annual-seasonal"})


class CalendarConditionVisibilityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.base = CalendarTests()
        self.base.setUp()
        import importlib
        self.model = importlib.import_module("zeitplan_calendar_test_package.model")

    async def _filter(self, condition, *, options=None, result=False, detail="condition false"):
        from unittest.mock import patch

        schedule = dict(self.base.schedule, condition=condition)
        entity = self.base.entity(schedules=[schedule], options=options)
        event = self.base.events_for(entity, self.base.future)[0]

        async def fake_condition_matches(*args, **kwargs):
            return result, detail

        with patch.object(self.model, "async_condition_matches", fake_condition_matches):
            return await entity._filter_visible_events(
                [event],
                self.base.future - timedelta(days=1),
                self.base.future + timedelta(days=1),
            )

    async def test_vacation_condition_is_hidden_by_default_when_false(self):
        events = await self._filter({"type": "vacation", "vacation_mode": "during"})
        self.assertEqual(events, [])

    async def test_calendar_condition_is_hidden_by_default_when_false(self):
        events = await self._filter({
            "type": "calendar",
            "calendar_entity_id": "calendar.family",
        })
        self.assertEqual(events, [])

    async def test_other_condition_types_remain_visible_but_disabled_by_default(self):
        for kind, condition in (
            ("home", {"type": "home", "entity_id": "person.alex"}),
            ("away", {"type": "away", "entity_id": "person.alex"}),
            ("zone", {"type": "zone", "entity_id": "person.alex", "zone_entity_ids": ["zone.home"]}),
            ("binary", {"type": "binary", "entity_id": "input_boolean.night"}),
            ("state", {"type": "state", "entity_id": "sensor.mode", "state": "eco"}),
        ):
            with self.subTest(kind=kind):
                events = await self._filter(condition)
                self.assertEqual(len(events), 1)
                self.assertIn("(deaktiviert)", events[0].summary)

    async def test_visibility_can_be_enabled_for_vacation_and_calendar_independently(self):
        for kind, condition in (
            ("vacation", {"type": "vacation", "vacation_mode": "during"}),
            ("calendar", {"type": "calendar", "calendar_entity_id": "calendar.family"}),
        ):
            with self.subTest(kind=kind):
                events = await self._filter(
                    condition, options={f"calendar_show_{kind}_when_false": True}
                )
                self.assertEqual(len(events), 1)
                self.assertIn("(deaktiviert)", events[0].summary)

    async def test_and_or_groups_apply_visibility_preferences_recursively(self):
        condition = {
            "operator": "and",
            "children": [
                {"type": "vacation", "vacation_mode": "during"},
                {"type": "home", "entity_id": "person.alex"},
            ],
        }
        events = await self._filter(condition)
        self.assertEqual(events, [])

        condition["operator"] = "or"
        events = await self._filter(condition)
        self.assertEqual(len(events), 1)
        self.assertIn("(deaktiviert)", events[0].summary)


    async def test_past_events_are_not_re_evaluated_against_current_conditions(self):
        from unittest.mock import patch

        schedule = dict(
            self.base.schedule,
            condition={"type": "vacation", "vacation_mode": "during"},
        )
        entity = self.base.entity(schedules=[schedule])
        event = self.base.events_for(entity, self.base.past)[0]

        async def false_condition(*args, **kwargs):
            return False, "Urlaubsmodus ist inaktiv"

        with patch.object(self.model, "async_condition_matches", false_condition):
            events = await entity._filter_visible_events(
                [event],
                self.base.past - timedelta(days=1),
                self.base.past + timedelta(days=1),
            )
        self.assertEqual(len(events), 1)
        self.assertNotIn("(deaktiviert)", events[0].summary)

    async def test_unknown_condition_state_remains_visible_without_false_classification(self):
        events = await self._filter(
            {"type": "vacation", "vacation_mode": "during"},
            detail="Urlaubsmodus ist nicht verfügbar",
        )
        self.assertEqual(len(events), 1)
        self.assertNotIn("(deaktiviert)", events[0].summary)
        self.assertIn("nicht vollständig geprüft", events[0].description)



    def test_occurrence_history_index_groups_by_schedule_and_timestamp(self):
        records = [
            {"schedule_id": "pool", "at": self.base.past.isoformat(),
             "status": "executed", "event_type": "execution", "message": "ok"},
            {"schedule_id": "pool", "at": self.base.past.isoformat(),
             "status": "executed", "event_type": "audit", "message": "audit"},
            {"schedule_id": "other", "at": self.base.past.isoformat(),
             "status": "error", "event_type": "execution", "message": "other"},
        ]
        indexed = calendar_module._occurrence_history_index(records)
        key = ("pool", self.base.past.astimezone(timezone.utc))
        self.assertEqual(indexed[key], [records[0]])
        self.assertEqual(
            indexed[("other", self.base.past.astimezone(timezone.utc))],
            [records[2]],
        )


if __name__ == "__main__":
    unittest.main()
