import importlib.util
from pathlib import Path
import unittest

MODEL = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "model.py"
spec = importlib.util.spec_from_file_location("zeitplan_model", MODEL)
model = importlib.util.module_from_spec(spec)
spec.loader.exec_module(model)
SEASON_DAYS_PATH = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "season_days.py"
season_spec = importlib.util.spec_from_file_location("zeitplan_season_days", SEASON_DAYS_PATH)
season_days_module = importlib.util.module_from_spec(season_spec)
season_spec.loader.exec_module(season_days_module)

class FakeState:
    def __init__(self, state): self.state = state; self.attributes = {}

class FakeStates:
    def __init__(self, values): self.values = values
    def get(self, entity_id):
        value = self.values.get(entity_id)
        return FakeState(value) if value is not None else None

class FakeHass:
    def __init__(self, values): self.states = FakeStates(values)

class ScheduleModelTests(unittest.TestCase):
    def base(self):
        return {"id":"a", "name":"Test", "targets":[{"entity_id":"cover.kueche", "service":"cover.set_cover_position", "service_data":{"position":33}}], "time_type":"fixed", "time":"07:00", "start_date":"2026-12-01", "interval_weeks":1, "weekdays":[0,1,2,3,4]}

    def test_valid_target_with_individual_value(self):
        schedule = model.validate_schedule(self.base())
        self.assertEqual(schedule["targets"][0]["service_data"]["position"], 33)

    def test_homeassistant_turn_on_and_turn_off_are_allowed_for_entity_targets(self):
        for service in ("homeassistant.turn_on", "homeassistant.turn_off"):
            schedule = self.base()
            schedule["targets"] = [{"entity_id": "light.kitchen", "service": service}]
            self.assertEqual(model.validate_schedule(schedule)["targets"][0]["service"], service)

    def test_global_homeassistant_services_are_rejected_for_entity_targets(self):
        for service in (
            "homeassistant.reload_core_config",
            "homeassistant.restart",
            "homeassistant.toggle",
        ):
            schedule = self.base()
            schedule["targets"] = [{"entity_id": "light.kitchen", "service": service}]
            with self.subTest(service=service), self.assertRaises(model.ScheduleError):
                model.validate_schedule(schedule)

    def test_valid_label_target(self):
        s = self.base()
        s["targets"] = [{"label_id": "lights", "service": "homeassistant.turn_on", "service_data": {}}]
        target = model.validate_schedule(s)["targets"][0]
        self.assertEqual(target["label_id"], "lights")
        self.assertNotIn("entity_id", target)

    def test_label_action_resolves_command_for_each_entity_domain(self):
        target = {
            "label_id": "mixed",
            "service": "homeassistant.turn_on",
            "label_actions": {
                "light": {"service": "light.turn_on", "service_data": {"brightness_pct": 45}},
                "switch": {"action": "none"},
            },
        }
        light = model.resolve_label_target_action(target, "light.kitchen")
        self.assertEqual(light["service"], "light.turn_on")
        self.assertEqual(light["service_data"], {"brightness_pct": 45})
        switch = model.resolve_label_target_action(target, "switch.socket")
        self.assertTrue(switch["_no_action"])
        self.assertEqual(switch["label_id"], "mixed")

    def test_label_action_for_new_domain_defaults_to_no_action(self):
        target = {
            "label_id": "mixed",
            "label_actions": {"light": {"service": "light.turn_on", "service_data": {}}},
        }
        resolved = model.resolve_label_target_action(target, "cover.blind")
        self.assertTrue(resolved["_no_action"])
        self.assertEqual(resolved["entity_id"], "cover.blind")

    def test_legacy_label_action_keeps_generic_service(self):
        target = {"label_id": "lights", "service": "homeassistant.turn_off", "service_data": {}}
        resolved = model.resolve_label_target_action(target, "light.kitchen")
        self.assertEqual(resolved["service"], "homeassistant.turn_off")
        self.assertEqual(resolved["entity_id"], "light.kitchen")

    def test_label_target_accepts_domain_specific_actions(self):
        s = self.base()
        s["targets"] = [{
            "label_id": "mixed",
            "label_actions": {
                "light": {"service": "light.turn_on", "service_data": {"brightness_pct": 45}},
                "cover": {"service": "cover.set_cover_position", "service_data": {"position": 60}},
                "switch": {"action": "none"},
            },
        }]
        target = model.validate_schedule(s)["targets"][0]
        self.assertEqual(target["label_actions"]["light"]["service_data"], {"brightness_pct": 45})
        self.assertEqual(target["label_actions"]["cover"]["service"], "cover.set_cover_position")
        self.assertEqual(target["label_actions"]["switch"], {"action": "none"})
        self.assertEqual(target["service"], "homeassistant.turn_on")

    def test_label_target_rejects_cross_domain_service(self):
        s = self.base()
        s["targets"] = [{
            "label_id": "lights",
            "label_actions": {"light": {"service": "cover.open_cover", "service_data": {}}},
        }]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_label_target_rejects_unsafe_custom_service_data(self):
        s = self.base()
        s["targets"] = [{
            "label_id": "lights",
            "label_actions": {"light": {"service": "light.turn_on", "service_data": {"entity_id": "light.other"}}},
        }]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_label_target_rejects_invalid_action_types(self):
        s = self.base()
        s["targets"] = [{
            "label_id": "lights",
            "label_actions": {"light": {"service": "homeassistant.restart", "service_data": {}}},
        }]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_label_target_only_allows_generic_on_off(self):
        s = self.base()
        s["targets"] = [{"label_id": "lights", "service": "light.turn_on", "service_data": {}}]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_label_target_rejects_entity_id_mixture(self):
        s = self.base()
        s["targets"] = [{"label_id": "lights", "entity_id": "light.kitchen", "service": "homeassistant.turn_on", "service_data": {}}]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_label_target_rejects_custom_service_data(self):
        s = self.base()
        s["targets"] = [{"label_id": "lights", "service": "homeassistant.turn_on", "service_data": {"brightness_pct": 50}}]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)


    def test_shared_label_override_validation_normalizes_and_rejects_invalid_payloads(self):
        target = {
            "excluded_entity_ids": ["cover.old_blind"],
            "entity_overrides": {
                "cover.office": {"mode": "skip", "ignored": True},
                "cover.kitchen": {
                    "mode": "custom",
                    "service": "cover.set_cover_position",
                    "service_data": {"position": 40},
                    "value_label": "Position 40",
                    "ignored": "not persisted",
                },
            },
        }
        normalized = model.validate_label_entity_overrides(target)
        self.assertEqual(normalized["excluded_entity_ids"], ["cover.old_blind"])
        self.assertEqual(normalized["entity_overrides"]["cover.office"], {"mode": "skip"})
        self.assertEqual(normalized["entity_overrides"]["cover.kitchen"], {
            "mode": "custom",
            "service": "cover.set_cover_position",
            "service_data": {"position": 40},
            "value_label": "Position 40",
        })
        invalid_targets = (
            {"entity_overrides": {"cover.office": {"mode": "unknown"}}},
            {"entity_overrides": {"cover.office": {"mode": "custom", "service": "light.turn_on"}}},
            {"entity_overrides": {"cover.office": {"mode": "custom", "service": "cover.open_cover", "service_data": {"entity_id": "cover.other"}}}},
            {"entity_overrides": {"cover.office": {"mode": "custom", "service": "cover.open_cover", "service_data": {"bad": object()}}}},
            {"excluded_entity_ids": ["cover.one", "cover.one"]},
        )
        for invalid in invalid_targets:
            with self.subTest(invalid=invalid), self.assertRaises(model.ScheduleError):
                model.validate_label_entity_overrides(invalid)

    def test_label_override_resolution_executes_custom_action_and_skips_individual(self):
        target = {
            "label_id": "covers",
            "label_actions": {"cover": {"service": "cover.close_cover", "service_data": {}}},
            "entity_overrides": {
                "cover.office": {"mode": "skip"},
                "cover.kitchen": {
                    "mode": "custom",
                    "service": "cover.set_cover_position",
                    "service_data": {"position": 40},
                },
            },
        }
        skipped = model.resolve_label_target_action(target, "cover.office")
        self.assertTrue(skipped["_no_action"])
        custom = model.resolve_label_target_action(target, "cover.kitchen")
        self.assertEqual(
            (custom["entity_id"], custom["service"], custom["service_data"]),
            ("cover.kitchen", "cover.set_cover_position", {"position": 40}),
        )
        default = model.resolve_label_target_action(target, "cover.bedroom")
        self.assertEqual(default["service"], "cover.close_cover")

    def test_label_entity_overrides_are_validated_and_preserved(self):
        s = self.base()
        s["targets"] = [{
            "label_id": "covers",
            "label_actions": {
                "cover": {"service": "cover.close_cover", "service_data": {}},
            },
            "excluded_entity_ids": ["cover.old_blind"],
            "entity_overrides": {
                "cover.office": {"mode": "skip"},
                "cover.kitchen": {
                    "mode": "custom",
                    "service": "cover.set_cover_position",
                    "service_data": {"position": 40},
                    "value_label": "Position: 40",
                },
            },
        }]
        target = model.validate_schedule(s)["targets"][0]
        self.assertEqual(target["excluded_entity_ids"], ["cover.old_blind"])
        self.assertEqual(target["entity_overrides"]["cover.office"], {"mode": "skip"})
        self.assertEqual(target["entity_overrides"]["cover.kitchen"]["service_data"], {"position": 40})

    def test_label_entity_override_precedence_and_skip(self):
        target = {
            "label_id": "covers",
            "label_actions": {"cover": {"service": "cover.close_cover", "service_data": {}}},
            "entity_overrides": {
                "cover.office": {"mode": "skip"},
                "cover.kitchen": {
                    "mode": "custom",
                    "service": "cover.set_cover_position",
                    "service_data": {"position": 40},
                },
            },
        }
        skipped = model.resolve_label_target_action(target, "cover.office")
        self.assertTrue(skipped["_no_action"])
        custom = model.resolve_label_target_action(target, "cover.kitchen")
        self.assertEqual(custom["service"], "cover.set_cover_position")
        self.assertEqual(custom["service_data"], {"position": 40})
        default = model.resolve_label_target_action(target, "cover.bedroom")
        self.assertEqual(default["service"], "cover.close_cover")
        excluded = model.resolve_label_target_action(
            {**target, "excluded_entity_ids": ["cover.bedroom"]}, "cover.bedroom"
        )
        self.assertTrue(excluded["_no_action"])

    def test_label_entity_override_rejects_cross_domain_service(self):
        s = self.base()
        s["targets"] = [{
            "label_id": "covers",
            "entity_overrides": {
                "cover.office": {"mode": "custom", "service": "light.turn_on", "service_data": {}},
            },
        }]
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)



    def test_allows_sequential_actions_on_same_entity(self):
        s = self.base(); s["targets"].append({"entity_id":"cover.kueche", "service":"cover.close_cover", "service_data":{}})
        schedule = model.validate_schedule(s)
        self.assertEqual(len(schedule["targets"]), 2)

    def test_annual_repeat_preserves_season_day_mode(self):
        s = self.base()
        s.update(repeat_type="annual", annual_mode="season", season_day_id="good_friday")
        result = model.validate_schedule(s)
        self.assertEqual(result["repeat_type"], "annual")
        self.assertEqual(result["annual_mode"], "season")
        self.assertEqual(result["season_day_id"], "good_friday")
        self.assertNotIn("annual_date", result)
        self.assertEqual(result["weekdays"], [])
        self.assertEqual(result["interval_weeks"], 1)

    def test_annual_repeat_accepts_fixed_month_and_day(self):
        s = self.base()
        s.update(repeat_type="annual", annual_mode="fixed", annual_date="12-24")
        result = model.validate_schedule(s)
        self.assertEqual(result["annual_mode"], "fixed")
        self.assertEqual(result["annual_date"], "12-24")
        self.assertNotIn("season_day_id", result)

    def test_annual_fixed_date_rejects_invalid_month_and_day(self):
        for value in ("13-01", "04-31", "1-01", "abcd-ef"):
            s = self.base()
            s.update(repeat_type="annual", annual_mode="fixed", annual_date=value)
            with self.subTest(value=value), self.assertRaises(model.ScheduleError):
                model.validate_schedule(s)

    def test_annual_repeat_requires_a_date_for_fixed_mode(self):
        s = self.base()
        s.update(repeat_type="annual", annual_mode="fixed")
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_annual_repeat_requires_a_season_day_id_in_season_mode(self):
        s = self.base()
        s.update(repeat_type="annual", annual_mode="season")
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_non_annual_repeat_does_not_keep_season_day_reference(self):
        s = self.base()
        s.update(repeat_type="once", season_day_id="good_friday")
        result = model.validate_schedule(s)
        self.assertNotIn("season_day_id", result)

    def test_accepts_long_weekly_interval(self):
        s = self.base(); s["interval_weeks"] = 52
        self.assertEqual(model.validate_schedule(s)["interval_weeks"], 52)

    def test_rejects_interval_over_one_year(self):
        s = self.base(); s["interval_weeks"] = 53
        with self.assertRaises(model.ScheduleError): model.validate_schedule(s)

    def test_rejects_non_five_minute_offset(self):
        s = self.base(); s["time_type"] = "sunrise"; s["offset"] = 7
        with self.assertRaises(model.ScheduleError): model.validate_schedule(s)

    def test_calendar_condition_is_valid(self):
        s = self.base()
        s["condition"] = {
            "type": "calendar",
            "calendar_entity_id": "calendar.familie",
            "calendar_match": "title",
            "calendar_title": "Müll",
            "invert": True,
        }
        schedule = model.validate_schedule(s)
        self.assertTrue(schedule["condition"]["invert"])

    def test_calendar_title_search_requires_text(self):
        s = self.base()
        s["condition"] = {
            "type": "calendar",
            "calendar_entity_id": "calendar.familie",
            "calendar_match": "title",
            "calendar_title": " ",
        }
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_movable_holiday_anchors(self):
        easter = model._easter_sunday(2026)
        self.assertEqual(model._season_anchor("ascension_day", 2026), easter + model.timedelta(days=39))
        self.assertEqual(model._season_anchor("pentecost_sunday", 2026), easter + model.timedelta(days=49))
        self.assertEqual(model._season_anchor("pentecost_monday", 2026), easter + model.timedelta(days=50))
        self.assertEqual(model._season_anchor("corpus_christi", 2026), easter + model.timedelta(days=60))

    def test_penitence_day_anchor(self):
        self.assertEqual(model._season_anchor("penitence_day", 2026), model.date(2026, 11, 18))
        self.assertEqual(model._season_anchor("penitence_day", 2027), model.date(2027, 11, 17))

    def test_season_inversion(self):
        season = {"enabled": True, "start_anchor": "fixed", "start_date": "01-01", "end_anchor": "fixed", "end_date": "01-10", "invert": True}
        self.assertFalse(model.season_matches(season, model.date(2026, 1, 5)))
        self.assertTrue(model.season_matches(season, model.date(2026, 1, 11)))

    def test_advent_to_epiphany_season_crosses_new_year(self):
        season = {
            "enabled": True,
            "start_anchor": "first_advent",
            "start_offset_days": 0,
            "end_anchor": "epiphany",
            "end_offset_days": 0,
        }
        self.assertTrue(model.season_matches(season, model.date(2026, 12, 1)))
        self.assertTrue(model.season_matches(season, model.date(2027, 1, 6)))
        self.assertFalse(model.season_matches(season, model.date(2027, 1, 7)))

    def test_good_friday_offset_is_applied(self):
        season = {
            "enabled": True,
            "start_anchor": "good_friday",
            "start_offset_days": -2,
            "end_anchor": "easter_monday",
            "end_offset_days": 0,
        }
        self.assertTrue(model.season_matches(season, model.date(2026, 4, 1)))
        self.assertFalse(model.season_matches(season, model.date(2026, 4, 7)))

    def test_fixed_annual_season(self):
        season = {
            "enabled": True,
            "start_anchor": "fixed",
            "start_date": "12-01",
            "start_offset_days": 0,
            "end_anchor": "fixed",
            "end_date": "01-06",
            "end_offset_days": 0,
        }
        self.assertTrue(model.season_matches(season, model.date(2026, 12, 24)))
        self.assertTrue(model.season_matches(season, model.date(2027, 1, 6)))
        self.assertFalse(model.season_matches(season, model.date(2027, 1, 7)))

    def test_season_configuration_validation(self):
        s = self.base()
        s["season"] = {
            "enabled": True,
            "start_anchor": "first_advent",
            "end_anchor": "epiphany",
            "start_offset_days": -2,
            "end_offset_days": 0,
        }
        self.assertTrue(model.validate_schedule(s)["season"]["enabled"])
        s["season"]["start_anchor"] = "invalid"
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_vacation_condition_validation(self):
        s = self.base()
        s["condition"] = {"type":"vacation", "vacation_mode":"during"}
        self.assertEqual(model.validate_schedule(s)["condition"]["vacation_mode"], "during")
        s["condition"]["vacation_mode"] = "none"
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_binary_condition_validation(self):
        s = self.base()
        s["condition"] = {"type":"binary", "entity_id":"binary_sensor.fenster", "state":"off", "invert":True}
        self.assertTrue(model.validate_schedule(s)["condition"]["invert"])
        s["condition"]["state"] = "maybe"
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_vacation_condition_modes(self):
        hass = FakeHass({"switch.zeitplan_urlaub":"on"})
        self.assertTrue(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"during"})[0])
        self.assertFalse(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"outside"})[0])
        hass = FakeHass({"switch.zeitplan_urlaub":"off"})
        self.assertTrue(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"outside"})[0])

    def test_binary_condition_always_expects_on_and_can_be_inverted(self):
        hass = FakeHass({"binary_sensor.fenster":"on"})
        self.assertTrue(model.condition_matches(hass, {"type":"binary", "entity_id":"binary_sensor.fenster", "state":"on"})[0])
        self.assertFalse(model.condition_matches(hass, {"type":"binary", "entity_id":"binary_sensor.fenster", "state":"on", "invert":True})[0])
        hass = FakeHass({"binary_sensor.fenster":"off"})
        self.assertFalse(model.condition_matches(hass, {"type":"binary", "entity_id":"binary_sensor.fenster", "state":"on"})[0])
        self.assertTrue(model.condition_matches(hass, {"type":"binary", "entity_id":"binary_sensor.fenster", "state":"on", "invert":True})[0])

    def test_vacation_uses_shared_switch_entity(self):
        hass = FakeHass({"switch.zeitplan_urlaub":"on"})
        self.assertTrue(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"during"})[0])
        self.assertFalse(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"outside"})[0])
        hass = FakeHass({"switch.zeitplan_urlaub":"off"})
        self.assertTrue(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"outside"})[0])

    def test_unavailable_conditions_fail_safe(self):
        hass = FakeHass({"switch.zeitplan_urlaub":"unavailable", "binary_sensor.fenster":"unavailable"})
        self.assertFalse(model.condition_matches(hass, {"type":"vacation", "vacation_mode":"outside"})[0])
        self.assertFalse(model.condition_matches(hass, {"type":"binary", "entity_id":"binary_sensor.fenster", "state":"on", "invert":True})[0])

    def test_unknown_location_never_matches(self):
        hass = FakeHass({"person.alex":"unknown"})
        self.assertFalse(model.condition_matches(hass, {"type":"home", "entity_id":"person.alex"})[0])

    def test_away_in_named_zone_is_away_from_home(self):
        hass = FakeHass({"device_tracker.car":"work"})
        self.assertTrue(model.condition_matches(hass, {"type":"away", "entity_id":"device_tracker.car"})[0])

    def test_zone_match(self):
        class ZoneState:
            state = "home"
            attributes = {"friendly_name":"Zuhause"}
        class States:
            def get(self, entity_id):
                if entity_id == "person.alex": return FakeState("work")
                if entity_id == "zone.work": return ZoneState()
                return None
        class Hass: states = States()
        self.assertTrue(model.condition_matches(Hass(), {"type":"zone", "entity_id":"person.alex", "zone_entity_id":"zone.work"})[0])

    def test_gps_coordinates_match_ha_zone_radius(self):
        class LocationState:
            state = "unknown-but-coordinate-backed"
            attributes = {"latitude": 48.4, "longitude": 9.9}
        class HomeZone:
            state = "0"
            attributes = {"friendly_name":"Zuhause", "latitude":48.4, "longitude":9.9, "radius":250}
        class States:
            def get(self, entity_id):
                return {"sensor.auto_gps":LocationState(), "zone.home":HomeZone(), "zone.work":HomeZone()}.get(entity_id)
        class Hass: states = States()
        self.assertTrue(model.condition_matches(Hass(), {"type":"home", "entity_id":"sensor.auto_gps"})[0])
        self.assertTrue(model.condition_matches(Hass(), {"type":"zone", "entity_id":"sensor.auto_gps", "zone_entity_id":"zone.work"})[0])

    def test_async_condition_report_without_condition(self):
        import asyncio
        ok, details = asyncio.run(model.async_condition_report(FakeHass({}), None))
        self.assertTrue(ok)
        self.assertTrue(details[0]["ok"])

    def test_async_condition_report_returns_overall_group_result_and_only_leaf_details(self):
        import asyncio
        hass = FakeHass({"person.a":"home", "binary_sensor.window":"off"})
        node = {"operator":"and", "children":[{"type":"home", "entity_id":"person.a"}, {"type":"binary", "entity_id":"binary_sensor.window", "state":"on"}]}
        ok, details = asyncio.run(model.async_condition_report(hass, node))
        self.assertFalse(ok)
        self.assertEqual(len(details),  2)
        self.assertTrue(details[0]["ok"])
        self.assertFalse(details[1]["ok"])

    def test_async_condition_report_nested_and_or_uses_group_logic(self):
        import asyncio
        hass = FakeHass({
            "person.home":"home",
            "person.away":"not_home",
            "binary_sensor.window":"off",
        })
        node = {
            "operator":"and",
            "children":[
                {"type":"home", "entity_id":"person.home"},
                {"operator":"or", "children":[
                    {"type":"binary", "entity_id":"binary_sensor.window", "state":"on"},
                    {"type":"away", "entity_id":"person.away"},
                ]},
            ],
        }
        ok, details = asyncio.run(model.async_condition_report(hass, node))
        self.assertTrue(ok)
        self.assertEqual(len(details), 3)
        self.assertTrue(all(item["ok"] for item in (details[0], details[2])))
        self.assertFalse(details[1]["ok"])

        # If both leaves in the nested OR fail, the outer AND must fail too.
        hass.states.values["person.away"] = "home"
        ok, details = asyncio.run(model.async_condition_report(hass, node))
        self.assertFalse(ok)
        self.assertEqual([item["ok"] for item in details], [True, False, False])

    def test_async_condition_report_nested_group_with_calendar_condition(self):
        import asyncio
        from datetime import datetime, timezone
        hass = FakeHass({"person.home":"home", "calendar.family":"on"})
        node = {
            "operator":"and",
            "children":[
                {"type":"home", "entity_id":"person.home"},
                {"operator":"or", "children":[
                    {"type":"calendar", "calendar_entity_id":"calendar.family"},
                    {"type":"binary", "entity_id":"binary_sensor.window", "state":"on"},
                ]},
            ],
        }
        from datetime import date
        from types import SimpleNamespace
        from unittest.mock import patch
        import homeassistant.util as ha_util
        evaluation_at = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        calendar_cache = {"calendar.family":[{"start":"2026-12-08T09:00:00+00:00","end":"2026-12-08T11:00:00+00:00","summary":"Familie"}]}
        fake_dt = SimpleNamespace(
            as_local=lambda value: value,
            parse_datetime=lambda value: datetime.fromisoformat(value) if value else None,
            parse_date=lambda value: date.fromisoformat(value) if value else None,
        )
        with patch.object(ha_util, "dt", fake_dt, create=True):
            ok, details = asyncio.run(model.async_condition_report(hass, node, evaluation_at, calendar_cache))
        self.assertTrue(ok)
        self.assertEqual([item["ok"] for item in details], [True, True, False])

    def test_nested_and_or(self):
        hass = FakeHass({"person.a":"home", "device_tracker.car":"work", "person.b":"not_home", "zone.work":"z"})
        node = {"operator":"and", "children":[{"type":"home","entity_id":"person.a"},{"operator":"or","children":[{"type":"zone","entity_id":"device_tracker.car","zone_entity_id":"zone.work"},{"type":"away","entity_id":"person.b"}]}]}
        self.assertTrue(model.condition_matches(hass, node)[0])

if __name__ == "__main__": unittest.main()


class TestSeasonDayCatalogue(unittest.TestCase):
    def test_default_catalogue_and_protected_easter(self):
        DEFAULT_SEASON_DAYS, normalize_season_days = season_days_module.DEFAULT_SEASON_DAYS, season_days_module.normalize_season_days
        days = normalize_season_days(None)
        self.assertGreaterEqual(len(days), 20)
        easter = next(item for item in days if item["id"] == "easter_sunday")
        self.assertTrue(easter["protected"])
        self.assertEqual(easter["kind"], "easter_offset")

    def test_easter_offsets(self):
        season_day_date = season_days_module.season_day_date
        days = {item["id"]: item for item in model_season_defaults()}
        easter = model._easter_sunday(2027)
        self.assertEqual(season_day_date(days["good_friday"], 2027), easter - model.timedelta(days=2))
        self.assertEqual(season_day_date(days["easter_monday"], 2027), easter + model.timedelta(days=1))
        self.assertEqual(season_day_date(days["corpus_christi"], 2027), easter + model.timedelta(days=60))

    def test_weekday_rules(self):
        season_day_date = season_days_module.season_day_date
        mothers_day = {"id":"mothers_day","name":"Muttertag","kind":"weekday_nth","month":5,"weekday":6,"occurrence":2}
        self.assertEqual(season_day_date(mothers_day, 2027), model.date(2027, 5, 9))
        last_sunday_october = {"id":"dst_winter","name":"Winterzeit","kind":"weekday_nth","month":10,"weekday":6,"occurrence":-1}
        self.assertEqual(season_day_date(last_sunday_october, 2027), model.date(2027, 10, 31))

    def test_weekday_before_and_after_date_rules(self):
        season_day_date = season_days_module.season_day_date
        before = {"id":"before","name":"Mittwoch vor dem 23.","kind":"weekday_before","month":11,"day":23,"weekday":2}
        after = {"id":"after","name":"Mittwoch nach dem 23.","kind":"weekday_after","month":11,"day":23,"weekday":2}
        self.assertEqual(season_day_date(before, 2026), model.date(2026, 11, 18))
        self.assertEqual(season_day_date(after, 2026), model.date(2026, 11, 25))
        same_weekday_after = {"id":"same_day_after","name":"Montag nach dem 2.","kind":"weekday_after","month":11,"day":2,"weekday":0}
        self.assertEqual(season_day_date(same_weekday_after, 2026), model.date(2026, 11, 9))
        self.assertEqual(season_days_module.validate_season_day(after)["kind"], "weekday_after")

    def test_custom_catalogue_anchor_is_used(self):
        normalize_season_days = season_days_module.normalize_season_days
        days = normalize_season_days(None)
        days.append({"id":"custom_easter_plus_30","name":"30 Tage nach Ostern","kind":"easter_offset","offset":30})
        season = {"enabled":True,"start_anchor":"custom_easter_plus_30","end_anchor":"custom_easter_plus_30"}
        self.assertTrue(model.season_matches(season, model._easter_sunday(2027)+model.timedelta(days=30), days))
        self.assertFalse(model.season_matches(season, model._easter_sunday(2027)+model.timedelta(days=31), days))


    def test_islamic_catalogue_and_tabular_dates(self):
        days = season_days_module.normalize_season_days(None)
        ramadan = next(item for item in days if item["id"] == "ramadan_start")
        self.assertEqual(ramadan["calendar"], "islamic")
        self.assertEqual(ramadan["kind"], "hijri_date")
        self.assertEqual(
            season_days_module.season_day_date(
                {"id":"test_hijri","name":"Islamisches Neujahr","kind":"hijri_date","hijri_month":1,"hijri_day":1,"calendar":"islamic"},
                2025,
                {"islamic_convention":"tabular","islamic_offset":0},
            ),
            model.date(2025, 6, 27),
        )

    def test_islamic_calendar_anchor_and_settings(self):
        day = {"id":"ramadan_start","name":"Beginn Ramadan","kind":"hijri_date","hijri_month":9,"hijri_day":1,"calendar":"islamic"}
        season = {"enabled":True,"start_anchor":"ramadan_start","end_anchor":"ramadan_start"}
        expected = season_days_module.season_day_date(day, 2027, {"islamic_convention":"tabular"})
        self.assertTrue(model.season_matches(season, expected, [day], {"islamic_convention":"tabular"}))
        self.assertFalse(model.season_matches(season, expected + model.timedelta(days=1), [day], {"islamic_convention":"tabular"}))

    def test_calendar_settings_defaults_and_validation(self):
        settings = season_days_module.normalize_season_settings(None)
        self.assertTrue(settings["christian_enabled"])
        self.assertFalse(settings["islamic_enabled"])
        self.assertEqual(settings["islamic_convention"], "umm_al_qura")
        with self.assertRaises(ValueError):
            season_days_module.validate_season_day({"id":"bad_hijri","name":"Bad","kind":"hijri_date","hijri_month":13,"hijri_day":1})


    def test_umm_al_qura_library_and_diyanet_adjustment(self):
        day = {"id":"islamic_new_year","name":"Islamisches Neujahr","kind":"hijri_date","hijri_month":1,"hijri_day":1,"calendar":"islamic"}
        umm = season_days_module.season_day_date(day, 2025, {"islamic_convention":"umm_al_qura","islamic_offset":0})
        diyanet = season_days_module.season_day_date(day, 2025, {"islamic_convention":"diyanet","islamic_offset":1})
        self.assertEqual(umm.year, 2025)
        self.assertEqual(diyanet, umm + model.timedelta(days=1))

    def test_german_non_religious_holidays(self):
        settings = season_days_module.normalize_season_settings(None)
        self.assertFalse(settings["german_enabled"])
        labor = {"id":"german_labor_day","name":"Tag der Arbeit","kind":"fixed","month":5,"day":1,"calendar":"german"}
        unity = {"id":"german_unity_day","name":"Tag der Deutschen Einheit","kind":"fixed","month":10,"day":3,"calendar":"german"}
        self.assertEqual(season_days_module.season_day_date(labor, 2027), model.date(2027, 5, 1))
        self.assertEqual(season_days_module.season_day_date(unity, 2027), model.date(2027, 10, 3))
        self.assertEqual(season_days_module.validate_season_day(labor)["calendar"], "german")



    def test_repeated_outside_zone_conditions_are_allowed(self):
        s = {"id":"a", "name":"Test", "targets":[{"entity_id":"cover.kueche", "service":"cover.set_cover_position", "service_data":{"position":33}}], "time_type":"fixed", "time":"07:00", "start_date":"2026-12-01", "interval_weeks":1, "weekdays":[0,1,2,3,4]}
        s["condition"] = {"operator":"and","children":[
            {"type":"zone","entity_id":"person.a","zone_entity_id":"zone.home","invert":True},
            {"type":"zone","entity_id":"person.a","zone_entity_id":"zone.work","invert":True},
        ]}
        self.assertEqual(len(model.validate_schedule(s)["condition"]["children"]), 2)

    def test_repeated_inside_zone_condition_is_rejected(self):
        s = {"id":"a", "name":"Test", "targets":[{"entity_id":"cover.kueche", "service":"cover.set_cover_position", "service_data":{"position":33}}], "time_type":"fixed", "time":"07:00", "start_date":"2026-12-01", "interval_weeks":1, "weekdays":[0,1,2,3,4]}
        s["condition"] = {"operator":"and","children":[
            {"type":"zone","entity_id":"person.a","zone_entity_id":"zone.home"},
            {"type":"zone","entity_id":"person.a","zone_entity_id":"zone.work"},
        ]}
        with self.assertRaisesRegex(model.ScheduleError, "Muss in der Zone sein"):
            model.validate_schedule(s)

    def test_inside_and_outside_reuse_is_rejected(self):
        s = {"id":"a", "name":"Test", "targets":[{"entity_id":"cover.kueche", "service":"cover.set_cover_position", "service_data":{"position":33}}], "time_type":"fixed", "time":"07:00", "start_date":"2026-12-01", "interval_weeks":1, "weekdays":[0,1,2,3,4]}
        s["condition"] = {"operator":"and","children":[
            {"type":"zone","entity_id":"device_tracker.car","zone_entity_id":"zone.home","invert":True},
            {"type":"zone","entity_id":"device_tracker.car","zone_entity_id":"zone.work"},
        ]}
        with self.assertRaises(model.ScheduleError):
            model.validate_schedule(s)

    def test_zone_inversion_requires_entity_and_zone_to_be_available(self):
        class ZoneState:
            state = "home"
            attributes = {"friendly_name": "Zuhause"}
        class States:
            def __init__(self, values): self.values = values
            def get(self, entity_id):
                if entity_id == "zone.home": return ZoneState()
                return self.values.get(entity_id)
        class Hass: pass
        hass = Hass()
        hass.states = States({"person.a": FakeState("work"), "person.b": FakeState("home"), "person.c": FakeState("unavailable")})
        condition = {"type":"zone", "entity_id":"person.a", "zone_entity_id":"zone.home", "invert":True}
        self.assertTrue(model.condition_matches(hass, condition)[0])
        condition["entity_id"] = "person.b"
        self.assertFalse(model.condition_matches(hass, condition)[0])
        condition["entity_id"] = "person.c"
        self.assertFalse(model.condition_matches(hass, condition)[0])

    def test_advanced_presence_group_uses_and_for_inside_and_outside_zones(self):
        class ZoneState:
            state = "home"
            attributes = {"friendly_name": "Zuhause"}
        class States:
            def get(self, entity_id):
                if entity_id == "zone.home": return ZoneState()
                return {"person.a": FakeState("home"), "device_tracker.car": FakeState("work")}.get(entity_id)
        class Hass: states = States()
        condition = {"operator":"and","children":[
            {"type":"zone","entity_id":"person.a","zone_entity_id":"zone.home"},
            {"type":"zone","entity_id":"device_tracker.car","zone_entity_id":"zone.home","invert":True},
        ]}
        self.assertTrue(model.condition_matches(Hass(), condition)[0])
        condition["children"][1]["invert"] = False
        self.assertFalse(model.condition_matches(Hass(), condition)[0])

class AutomationSeasonConditionValidationTests(unittest.TestCase):
    def test_season_condition_accepts_builtin_and_custom_anchors(self):
        condition = {"type": "season", "season": {
            "enabled": True,
            "start_anchor": "first_advent",
            "start_offset_days": -2,
            "end_anchor": "custom_summer_start",
            "end_offset_days": 3,
        }}
        self.assertIsNone(model._validate_condition(condition))

    def test_season_condition_rejects_unknown_catalogue_anchors(self):
        condition = {"type": "season", "season": {
            "start_anchor": "custom_removed_day", "end_anchor": "fixed",
            "end_date": "12-31",
        }}
        with self.assertRaisesRegex(model.ScheduleError, "nicht vorhanden"):
            model._validate_condition(condition, season_day_ids={"easter_sunday", "custom_current_day"})
        # Legacy callers without a catalogue still perform structural validation.
        self.assertIsNone(model._validate_condition(condition))

    def test_season_condition_validates_fixed_dates_and_offsets(self):
        valid = {"type": "season", "season": {
            "enabled": True, "start_anchor": "fixed", "start_date": "02-29",
            "end_anchor": "fixed", "end_date": "12-31",
        }}
        self.assertIsNone(model._validate_condition(valid))
        invalid_date = {"type": "season", "season": {
            "enabled": True, "start_anchor": "fixed", "start_date": "02-30",
            "end_anchor": "fixed", "end_date": "12-31",
        }}
        with self.assertRaises(model.ScheduleError):
            model._validate_condition(invalid_date)
        invalid_offset = {"type": "season", "season": {
            "enabled": True, "start_anchor": "first_advent", "start_offset_days": 367,
            "end_anchor": "epiphany",
        }}
        with self.assertRaises(model.ScheduleError):
            model._validate_condition(invalid_offset)


def model_season_defaults():
    return season_days_module.DEFAULT_SEASON_DAYS


    def test_zone_condition_multiple_zones_inside_uses_or(self):
        class ZoneState:
            def __init__(self, name):
                self.state = "0"
                self.attributes = {"friendly_name": name}
        class States:
            def get(self, entity_id):
                if entity_id == "zone.home": return ZoneState("Zuhause")
                if entity_id == "zone.work": return ZoneState("Arbeit")
                return {"person.a": FakeState("work")}.get(entity_id)
        class Hass: states = States()
        condition = {"type":"zone","entity_id":"person.a","zone_entity_ids":["zone.home","zone.work"]}
        self.assertTrue(model.condition_matches(Hass(), condition)[0])
        condition["zone_entity_ids"] = ["zone.home"]
        self.assertFalse(model.condition_matches(Hass(), condition)[0])

    def test_zone_condition_multiple_zones_outside_requires_all_exclusions(self):
        class ZoneState:
            def __init__(self, name):
                self.state = "0"
                self.attributes = {"friendly_name": name}
        class States:
            def get(self, entity_id):
                if entity_id == "zone.home": return ZoneState("Zuhause")
                if entity_id == "zone.work": return ZoneState("Arbeit")
                return {"person.a": FakeState("elsewhere")}.get(entity_id)
        class Hass: states = States()
        condition = {"type":"zone","entity_id":"person.a","zone_entity_ids":["zone.home","zone.work"],"invert":True}
        self.assertTrue(model.condition_matches(Hass(), condition)[0])
        condition["zone_entity_ids"] = ["zone.home","zone.missing"]
        self.assertFalse(model.condition_matches(Hass(), condition)[0])

    def test_zone_condition_multiple_zone_validation_and_legacy_compatibility(self):
        condition = {"type":"zone","entity_id":"person.a","zone_entity_ids":["zone.home","zone.work"]}
        self.assertEqual(model._validate_condition(condition), None)
        self.assertEqual(model._validate_condition({"type":"zone","entity_id":"person.a","zone_entity_id":"zone.home"}), None)
        with self.assertRaises(model.ScheduleError):
            model._validate_condition({"type":"zone","entity_id":"person.a","zone_entity_ids":[]})


class CalendarConditionRegressionTests(unittest.TestCase):
    """Regression coverage for calendar conditions evaluated at execution time."""

    def _evaluate(self, events, evaluation_at, *, invert=False):
        import asyncio
        from datetime import date, datetime
        from types import SimpleNamespace
        from unittest.mock import patch
        import homeassistant.util as ha_util

        class CalendarServices:
            def __init__(self, current_events):
                self.current_events = current_events
                self.calls = []

            async def async_call(self, domain, service, data, **kwargs):
                self.calls.append((domain, service, data, kwargs))
                return {"calendar.family": {"events": list(self.current_events)}}

        hass = FakeHass({"calendar.family": "off"})
        hass.services = CalendarServices(events)
        node = {
            "type": "calendar",
            "calendar_entity_id": "calendar.family",
            "invert": invert,
        }
        fake_dt = SimpleNamespace(
            as_local=lambda value: value,
            parse_datetime=lambda value: datetime.fromisoformat(value) if value else None,
            parse_date=lambda value: date.fromisoformat(value) if value else None,
        )
        with patch.object(ha_util, "dt", fake_dt, create=True):
            result = asyncio.run(model.async_condition_matches(hass, node, evaluation_at))
        return result, hass.services.calls

    def _evaluate_sequence(self, event_snapshots, evaluation_at):
        import asyncio
        from datetime import date, datetime
        from types import SimpleNamespace
        from unittest.mock import patch
        import homeassistant.util as ha_util

        class CalendarServices:
            def __init__(self, snapshots):
                self.snapshots = iter(snapshots)
                self.calls = []

            async def async_call(self, domain, service, data, **kwargs):
                self.calls.append((domain, service, data, kwargs))
                events = next(self.snapshots)
                return {"calendar.family": {"events": list(events)}}

        hass = FakeHass({"calendar.family": "off"})
        hass.services = CalendarServices(event_snapshots)
        node = {"type": "calendar", "calendar_entity_id": "calendar.family"}
        fake_dt = SimpleNamespace(
            as_local=lambda value: value,
            parse_datetime=lambda value: datetime.fromisoformat(value) if value else None,
            parse_date=lambda value: date.fromisoformat(value) if value else None,
        )

        async def evaluate_twice():
            first = await model.async_condition_matches(hass, node, evaluation_at)
            second = await model.async_condition_matches(hass, node, evaluation_at)
            return first, second

        with patch.object(ha_util, "dt", fake_dt, create=True):
            results = asyncio.run(evaluate_twice())
        return results, hass.services.calls

    def test_calendar_event_added_after_schedule_creation_is_seen_at_execution(self):
        from datetime import datetime, timezone

        target = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        results, calls = self._evaluate_sequence(
            [
                [],
                [{"start": "2026-12-08T09:30:00+00:00",
                  "end": "2026-12-08T10:30:00+00:00",
                  "summary": "Nachträglich eingetragen"}],
            ],
            target,
        )

        self.assertFalse(results[0][0])
        self.assertTrue(results[1][0])
        self.assertEqual(len(calls), 2)

    def test_deleted_calendar_event_no_longer_satisfies_condition(self):
        from datetime import datetime, timezone

        target = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        results, calls = self._evaluate_sequence(
            [
                [{"start": "2026-12-08T09:00:00+00:00",
                  "end": "2026-12-08T11:00:00+00:00",
                  "summary": "Termin"}],
                [],
            ],
            target,
        )

        self.assertTrue(results[0][0])
        self.assertFalse(results[1][0])
        self.assertEqual(len(calls), 2)

    def test_calendar_event_must_overlap_exact_execution_time(self):
        from datetime import datetime, timezone

        target = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        cases = (
            ("starts before and ends after target", "2026-12-08T09:00:00+00:00",
             "2026-12-08T11:00:00+00:00", True),
            ("ends exactly at target", "2026-12-08T09:00:00+00:00",
             "2026-12-08T10:00:00+00:00", False),
            ("starts exactly at target", "2026-12-08T10:00:00+00:00",
             "2026-12-08T11:00:00+00:00", True),
            ("starts after target", "2026-12-08T10:00:01+00:00",
             "2026-12-08T11:00:00+00:00", False),
        )
        for label, start, end, expected in cases:
            with self.subTest(label=label):
                result, _ = self._evaluate(
                    [{"start": start, "end": end, "summary": label}], target
                )
                self.assertEqual(result[0], expected)

    def test_all_day_calendar_event_covers_local_calendar_day(self):
        from datetime import datetime, timezone

        target = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
        result, calls = self._evaluate(
            [{"start": "2026-12-08", "end": "2026-12-09",
              "summary": "Ganztägiger Termin"}],
            target,
        )

        self.assertTrue(result[0])
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0:2], ("calendar", "get_events"))

    def test_inverted_calendar_condition_reverses_match_result(self):
        from datetime import datetime, timezone

        target = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        event = [{"start": "2026-12-08T09:00:00+00:00",
                  "end": "2026-12-08T11:00:00+00:00",
                  "summary": "Termin"}]

        matching_inverted, _ = self._evaluate(event, target, invert=True)
        missing_inverted, _ = self._evaluate([], target, invert=True)

        self.assertFalse(matching_inverted[0])
        self.assertTrue(missing_inverted[0])
