import importlib.util
from pathlib import Path
import unittest

MODEL = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "model.py"
spec = importlib.util.spec_from_file_location("zeitplan_model", MODEL)
model = importlib.util.module_from_spec(spec)
spec.loader.exec_module(model)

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

    def test_allows_sequential_actions_on_same_entity(self):
        s = self.base(); s["targets"].append({"entity_id":"cover.kueche", "service":"cover.close_cover", "service_data":{}})
        schedule = model.validate_schedule(s)
        self.assertEqual(len(schedule["targets"]), 2)

    def test_rejects_invalid_interval(self):
        s = self.base(); s["interval_weeks"] = 5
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

    def test_nested_and_or(self):
        hass = FakeHass({"person.a":"home", "device_tracker.car":"work", "person.b":"not_home", "zone.work":"z"})
        node = {"operator":"and", "children":[{"type":"home","entity_id":"person.a"},{"operator":"or","children":[{"type":"zone","entity_id":"device_tracker.car","zone_entity_id":"zone.work"},{"type":"away","entity_id":"person.b"}]}]}
        self.assertTrue(model.condition_matches(hass, node)[0])

if __name__ == "__main__": unittest.main()
