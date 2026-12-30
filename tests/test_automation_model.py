"""Tests for the 0.7 shared automation envelope and legacy adapter."""
import importlib.util
from pathlib import Path
import unittest
import sys


MODULE_PATH = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "automation.py"
SPEC = importlib.util.spec_from_file_location("zeitplan_automation_model", MODULE_PATH)
automation = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = automation
SPEC.loader.exec_module(automation)


class AutomationModelTests(unittest.TestCase):
    def valid(self):
        return {
            "schema_version": 1,
            "id": "automation.livingroom",
            "name": "Wohnzimmer",
            "type": "event",
            "enabled": True,
            "triggers": [{"id": "trigger.motion", "type": "state", "config": {
                "entity_id": "binary_sensor.motion", "to": "on"
            }}],
            "conditions": {"operator": "and", "children": [
                {"type": "vacation", "vacation_mode": "outside"}
            ]},
            "actions": [{"id": "action.light", "type": "service", "config": {
                "entity_id": "light.livingroom", "service": "light.turn_on"
            }}],
            "source": {"kind": "native"},
        }

    def legacy_schedule(self):
        return {
            "id": "schedule.morning",
            "name": "Morgen",
            "enabled": True,
            "time_type": "sunrise",
            "time": "07:00",
            "offset": -15,
            "start_date": "2026-12-01",
            "end_date": None,
            "repeat_type": "weekly",
            "weekdays": [0, 1, 2, 3, 4],
            "interval_weeks": 1,
            "condition": {"type": "home", "entity_id": "person.alex"},
            "targets": [
                {"entity_id": "cover.kitchen", "service": "cover.open_cover",
                 "service_data": {}, "continue_on_error": True},
                {"label_id": "lights", "service": "homeassistant.turn_on",
                 "service_data": {}, "continue_on_error": False},
            ],
        }

    def test_round_trip_preserves_common_model(self):
        original = self.valid()
        result = automation.validate_automation(original)
        self.assertEqual(result.to_dict(), original)

    def test_start_date_round_trip_and_validate(self):
        data = self.valid()
        data["start_date"] = "2026-12-29"
        result = automation.validate_automation(data)
        self.assertEqual(result.start_date, "2026-12-29")
        self.assertEqual(result.to_dict()["start_date"], "2026-12-29")
        for invalid in ("29.12.2026", "2026-02-30", 20261229):
            invalid_data = self.valid()
            invalid_data["start_date"] = invalid
            with self.subTest(value=invalid), self.assertRaises(automation.AutomationError):
                automation.validate_automation(invalid_data)

    def test_excluded_dates_round_trip_and_validate(self):
        data = self.valid()
        data["excluded_dates"] = ["2026-12-29", "2026-12-28", "2026-12-29"]
        result = automation.validate_automation(data)
        self.assertEqual(result.excluded_dates, ("2026-12-28", "2026-12-29"))
        self.assertEqual(result.to_dict()["excluded_dates"], ["2026-12-28", "2026-12-29"])
        for invalid in (["29.12.2026"], "2026-12-29", [None], ["2026-02-30"]):
            invalid_data = self.valid()
            invalid_data["excluded_dates"] = invalid
            with self.subTest(value=invalid), self.assertRaises(automation.AutomationError):
                automation.validate_automation(invalid_data)

    def test_validation_rejects_missing_stable_ids_and_duplicate_ids(self):
        data = self.valid()
        data["triggers"][0]["id"] = data["id"]
        with self.assertRaises(automation.AutomationError):
            automation.validate_automation(data)
        data = self.valid()
        data["actions"][0].pop("id")
        with self.assertRaises(automation.AutomationError):
            automation.validate_automation(data)

    def test_validation_rejects_invalid_envelope(self):
        for mutate in (
            lambda data: data.update({"schema_version": 2}),
            lambda data: data.update({"type": "unknown"}),
            lambda data: data.update({"enabled": 1}),
            lambda data: data.update({"triggers": []}),
            lambda data: data.update({"actions": []}),
            lambda data: data.update({"conditions": ["not", "an", "object"]}),
        ):
            data = self.valid()
            mutate(data)
            with self.subTest(data=data), self.assertRaises(automation.AutomationError):
                automation.validate_automation(data)

    def test_execution_policy_round_trips_and_validates_cooldown(self):
        data = self.valid()
        data["execution"] = {"cooldown_seconds": 45}
        result = automation.validate_automation(data)
        self.assertEqual(result.execution, {"cooldown_seconds": 45.0})
        self.assertEqual(result.to_dict()["execution"], {"cooldown_seconds": 45.0})
        for invalid in (-1, 86401, True, "30", float("inf")):
            invalid_data = self.valid()
            invalid_data["execution"] = {"cooldown_seconds": invalid}
            with self.subTest(value=invalid), self.assertRaises(automation.AutomationError):
                automation.validate_automation(invalid_data)

    def test_execution_time_window_round_trips_and_validates(self):
        data = self.valid()
        data["execution"] = {"time_window": {"start": "22:00", "end": "06:30"}}
        result = automation.validate_automation(data)
        self.assertEqual(result.execution["time_window"], {"start": "22:00", "end": "06:30"})
        self.assertEqual(result.to_dict()["execution"]["time_window"], {"start": "22:00", "end": "06:30"})
        for window in (
            {"start": "24:00", "end": "06:00"},
            {"start": "08:00", "end": "8:00"},
            {"start": "08:00", "end": "08:00"},
            {"start": "08:00"},
            "08:00-18:00",
        ):
            invalid_data = self.valid()
            invalid_data["execution"] = {"time_window": window}
            with self.subTest(window=window), self.assertRaises(automation.AutomationError):
                automation.validate_automation(invalid_data)

    def test_event_automation_label_overrides_round_trip_on_save_and_load(self):
        data = self.valid()
        target = {
            "label_id": "covers",
            "excluded_entity_ids": ["cover.legacy"],
            "entity_overrides": {
                "cover.office": {"mode": "skip"},
                "cover.kitchen": {
                    "mode": "custom",
                    "service": "cover.set_cover_position",
                    "service_data": {"position": 40},
                    "value_label": "Position 40",
                },
            },
        }
        data["actions"] = [{"id": "action.label", "type": "service", "config": {"target": target}}]
        saved = automation.validate_automation(data)
        loaded = automation.validate_automation(saved.to_dict())
        persisted_target = loaded.to_dict()["actions"][0]["config"]["target"]
        self.assertEqual(persisted_target, target)

    def test_legacy_adapter_preserves_schedule_and_target_payloads(self):
        schedule = self.legacy_schedule()
        adapted = automation.schedule_to_automation(schedule)
        payload = adapted.to_dict()

        self.assertEqual(payload["id"], schedule["id"])
        self.assertEqual(payload["type"], "schedule")
        self.assertEqual(payload["triggers"][0]["type"], "time")
        self.assertEqual(payload["triggers"][0]["config"]["legacy_schedule"], schedule)
        self.assertEqual(payload["conditions"], schedule["condition"])
        self.assertEqual(
            [item["config"]["target"] for item in payload["actions"]],
            schedule["targets"],
        )
        self.assertEqual(payload["source"], {
            "kind": "legacy_schedule", "schedule_id": schedule["id"]
        })

    def test_adapter_is_read_only_and_keeps_stable_derived_ids(self):
        schedule = self.legacy_schedule()
        before = repr(schedule)
        first = automation.schedule_to_automation(schedule).to_dict()
        second = automation.schedule_to_automation(schedule).to_dict()
        self.assertEqual(repr(schedule), before)
        self.assertEqual(first, second)
        self.assertEqual(first["triggers"][0]["id"], "schedule.morning:time")
        self.assertEqual(first["actions"][1]["id"], "schedule.morning:target:1")

    def test_adapter_preserves_disabled_state_and_legacy_series_metadata(self):
        schedule = self.legacy_schedule()
        schedule["enabled"] = False
        schedule["repeat_type"] = "annual"
        schedule["annual_mode"] = "season"
        schedule["season_day_id"] = "easter_monday"
        adapted = automation.schedule_to_automation(schedule).to_dict()
        self.assertFalse(adapted["enabled"])
        self.assertEqual(
            adapted["triggers"][0]["config"]["legacy_schedule"]["season_day_id"],
            "easter_monday",
        )

    def test_collection_adapter_rejects_duplicate_schedule_ids(self):
        schedule = self.legacy_schedule()
        with self.assertRaises(automation.AutomationError):
            automation.schedules_to_automations([schedule, schedule])


if __name__ == "__main__":
    unittest.main()
