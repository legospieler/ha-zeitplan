"""Regression tests for ZeitPlan state, numeric and presence triggers."""
import importlib.util
from pathlib import Path
import sys
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace


MODULE = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "event_triggers.py"
SPEC = importlib.util.spec_from_file_location("zeitplan_event_triggers", MODULE)
triggers = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = triggers
SPEC.loader.exec_module(triggers)


def state(value, **attributes):
    return SimpleNamespace(state=value, attributes=attributes)


def automation(trigger_type, config, *, enabled=True, automation_id="automation.test"):
    trigger = SimpleNamespace(id="trigger.one", type=trigger_type, config=config)
    return SimpleNamespace(id=automation_id, automation_type="event", enabled=enabled, triggers=[trigger])


class TriggerValidationTests(unittest.TestCase):
    def test_state_trigger_requires_from_or_to(self):
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("state", {"entity_id": "binary_sensor.window"})
        self.assertEqual(
            triggers.validate_event_trigger("state", {"entity_id": "binary_sensor.window", "to": "on"})["to"],
            "on",
        )

    def test_attribute_state_trigger_matches_attribute_only_changes(self):
        config = triggers.validate_event_trigger("state", {
            "entity_id": "light.living_room", "attribute": "brightness", "from": "120", "to": "180"
        })
        old = state("on", brightness=120)
        new = state("on", brightness=180)
        self.assertTrue(triggers.matches_state_trigger(config, old, new))
        self.assertFalse(triggers.matches_state_trigger(config, old, old))
        self.assertFalse(triggers.matches_state_trigger(config, old, state("off", brightness=120)))
        self.assertFalse(triggers.matches_state_trigger(config, state("on"), new))
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("state", {
                "entity_id": "light.living_room", "attribute": "", "to": "180"
            })

    def test_attribute_trigger_compares_complex_values_stably(self):
        config = {"attribute": "effect", "to": '["pulse","rainbow"]'}
        old = state("on", effect=["solid"])
        new = state("on", effect=["pulse", "rainbow"])
        self.assertTrue(triggers.matches_state_trigger(config, old, new))

    def test_numeric_trigger_requires_one_finite_threshold_and_valid_hysteresis(self):
        for config in (
            {"entity_id": "sensor.temp"},
            {"entity_id": "sensor.temp", "above": 5, "below": 2},
            {"entity_id": "sensor.temp", "above": True},
            {"entity_id": "sensor.temp", "below": 2, "hysteresis": -1},
            {"entity_id": "sensor.temp", "below": float("inf")},
        ):
            with self.subTest(config=config), self.assertRaises(triggers.EventTriggerError):
                triggers.validate_event_trigger("numeric_state", config)

    def test_presence_requires_person_or_device_tracker_and_zone_when_needed(self):
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("presence", {"entity_id": "sensor.phone", "event": "arrival"})
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("presence", {"entity_id": "person.alex", "event": "enter_zone"})
        result = triggers.validate_event_trigger("presence", {
            "entity_id": "person.alex", "event": "enter_zone", "zone_entity_id": "zone.office"
        })
        self.assertEqual(result["zone_entity_id"], "zone.office")

    def test_all_four_household_presence_events_are_valid(self):
        for event in ("first_arrival", "any_arrival", "any_departure", "last_departure"):
            with self.subTest(event=event):
                result = triggers.validate_event_trigger("presence", {
                    "entity_ids": ["person.alex", "person.sam"], "event": event
                })
                self.assertEqual(result["event"], event)
                self.assertEqual(result["entity_ids"], ["person.alex", "person.sam"])

    def test_weekdays_default_to_all_and_validate_unique_monday_based_indexes(self):
        default = triggers.validate_event_trigger("state", {
            "entity_id": "binary_sensor.window", "to": "on"
        })
        self.assertEqual(default["weekdays"], [0, 1, 2, 3, 4, 5, 6])
        configured = triggers.validate_event_trigger("state", {
            "entity_id": "binary_sensor.window", "to": "on", "weekdays": [0, 2, 6]
        })
        self.assertEqual(configured["weekdays"], [0, 2, 6])
        for invalid in ([], [7], [-1], [True], [1, 1], "0,1"):
            with self.subTest(invalid=invalid), self.assertRaises(triggers.EventTriggerError):
                triggers.validate_event_trigger("state", {
                    "entity_id": "binary_sensor.window", "to": "on", "weekdays": invalid
                })

    def test_trigger_filters_are_validated_and_preserved(self):
        result = triggers.validate_event_trigger("state", {
            "entity_id": "binary_sensor.window", "to": "on",
            "filters": {
                "status": "available", "type": "binary_sensor", "area": "kitchen",
                "floor": "ground", "group": "security", "label": "windows",
            },
        })
        self.assertEqual(result["filters"]["label"], "windows")
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("state", {
                "entity_id": "binary_sensor.window", "to": "on",
                "filters": {"status": "maybe"},
            })
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("state", {
                "entity_id": "binary_sensor.window", "to": "on",
                "filters": {"unsupported": "value"},
            })

    def test_multiple_entities_and_zones_are_normalized_with_legacy_aliases(self):
        result = triggers.validate_event_trigger("presence", {
            "entity_ids": ["person.alex", "device_tracker.phone"],
            "event": "leave_zone",
            "zone_entity_ids": ["zone.home", "zone.office"],
        })
        self.assertEqual(result["entity_id"], "person.alex")
        self.assertEqual(result["entity_ids"], ["person.alex", "device_tracker.phone"])
        self.assertEqual(result["zone_entity_ids"], ["zone.home", "zone.office"])
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("presence", {
                "entity_ids": ["person.alex", "person.alex"], "event": "departure"
            })


    def test_zone_change_validates_independent_arrival_and_leave_zones_per_entity(self):
        result = triggers.validate_event_trigger("presence", {
            "entity_ids": ["person.alex", "device_tracker.phone"],
            "event": "zone_change",
            "entity_zones": {
                "person.alex": {"arrival_zone_entity_id": "zone.office", "leave_zone_entity_id": "zone.home"},
                "device_tracker.phone": {"arrival_zone_entity_id": "", "leave_zone_entity_id": "zone.office"},
            },
        })
        self.assertEqual(result["entity_zones"]["person.alex"]["arrival_zone_entity_id"], "zone.office")
        self.assertEqual(result["entity_zones"]["person.alex"]["leave_zone_entity_id"], "zone.home")
        self.assertEqual(result["entity_zones"]["device_tracker.phone"]["arrival_zone_entity_id"], "")
        self.assertEqual(result["zone_entity_ids"], ["zone.home", "zone.office"])

    def test_zone_change_matches_each_entity_configuration_and_any_zone(self):
        config = triggers.validate_event_trigger("presence", {
            "entity_ids": ["person.alex", "device_tracker.phone"],
            "event": "zone_change",
            "entity_zones": {
                "person.alex": {"arrival_zone_entity_id": "zone.office", "leave_zone_entity_id": "zone.home"},
                "device_tracker.phone": {"arrival_zone_entity_id": "", "leave_zone_entity_id": "zone.office"},
            },
        })
        zones = {"zone.office": state("zoning", friendly_name="Büro"), "zone.home": state("zoning", friendly_name="Home")}
        self.assertTrue(triggers.matches_presence_trigger(config, state("home"), state("Büro"), zones.get, "person.alex"))
        self.assertFalse(triggers.matches_presence_trigger(config, state("Büro"), state("home"), zones.get, "person.alex"))
        self.assertTrue(triggers.matches_presence_trigger(config, state("Büro"), state("home"), zones.get, "device_tracker.phone"))

    def test_zone_change_rejects_unknown_entities_and_non_zone_targets(self):
        invalid = [
            {"entity_ids": ["person.alex"], "event": "zone_change", "entity_zones": {"device_tracker.phone": {}}},
            {"entity_ids": ["person.alex"], "event": "zone_change", "entity_zones": {"person.alex": {"arrival_zone_entity_id": "sensor.office"}}},
        ]
        for config in invalid:
            with self.subTest(config=config), self.assertRaises(triggers.EventTriggerError):
                triggers.validate_event_trigger("presence", config)

    def test_multiple_device_and_sensor_triggers_have_independent_configs(self):
        result = triggers.validate_event_trigger("state", {
            "entity_ids": ["light.living_room", "sensor.temperature"],
            "entity_configs": {
                "light.living_room": {"type": "state", "from": "off", "to": "on"},
                "sensor.temperature": {"type": "numeric_state", "above": 22, "hysteresis": 1},
            },
        })
        self.assertEqual(result["entity_configs"]["light.living_room"]["type"], "state")
        self.assertEqual(result["entity_configs"]["sensor.temperature"]["above"], 22.0)
        self.assertEqual(result["entity_configs"]["sensor.temperature"]["hysteresis"], 1.0)
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("state", {
                "entity_ids": ["light.living_room", "sensor.temperature"],
                "entity_configs": {"light.living_room": {"type": "state", "to": "on"}},
            })

    def test_entity_config_accepts_multiple_rules_and_attribute_changes(self):
        result = triggers.validate_event_trigger("state", {
            "entity_ids": ["light.living_room"],
            "entity_configs": {
                "light.living_room": [
                    {"type": "state", "from": "off", "to": "on"},
                    {"type": "state", "attribute": "brightness", "changed": True},
                    {"type": "numeric_state", "attribute": "brightness", "above": 180},
                ]
            },
        })
        rules = result["entity_configs"]["light.living_room"]
        self.assertEqual(len(rules), 3)
        self.assertEqual(rules[1]["attribute"], "brightness")
        self.assertTrue(triggers.matches_state_trigger(rules[1], state("on", brightness=100), state("on", brightness=150)))
        self.assertFalse(triggers.matches_state_trigger(rules[1], state("on", brightness=100), state("on", brightness=100)))
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("state", {
                "entity_id": "light.living_room",
                "entity_configs": {"light.living_room": [{"type": "state", "attribute": "brightness"}]},
            })

    def test_numeric_equal_operator_validates(self):
        result = triggers.validate_event_trigger("numeric_state", {
            "entity_id": "sensor.temperature", "equal": 21.5, "hysteresis": 0.5
        })
        self.assertEqual(result["equal"], 21.5)
        self.assertEqual(result["hysteresis"], 0.5)
        with self.assertRaises(triggers.EventTriggerError):
            triggers.validate_event_trigger("numeric_state", {
                "entity_id": "sensor.temperature", "equal": 21, "above": 20
            })


class EventTriggerManagerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 12, 9, 0, tzinfo=timezone.utc)
        self.automations = []
        self.current_states = {}
        self.dispatches = []
        self.subscriptions = []
        self.zone = state("zoning", friendly_name="Büro")
        def subscribe(entity_ids, callback):
            item = {"entity_ids": set(entity_ids), "callback": callback, "unsubscribed": False}
            self.subscriptions.append(item)
            return lambda: item.update(unsubscribed=True)
        async def dispatch(*args):
            self.dispatches.append(args)
        self.manager = triggers.EventTriggerManager(
            get_automations=lambda: self.automations,
            dispatch=dispatch,
            subscribe=subscribe,
            get_state=lambda entity_id: self.current_states.get(entity_id),
            zone_lookup=lambda entity_id: self.zone if entity_id == "zone.office" else None,
            now=lambda: self.now,
        )

    async def fire(self, entity_id, old, new):
        await self.subscriptions[-1]["callback"](
            SimpleNamespace(data={"entity_id": entity_id, "old_state": old, "new_state": new})
        )

    async def test_state_change_uses_from_and_to_and_dispatches_shared_trigger(self):
        self.automations = [automation("state", {
            "entity_id": "binary_sensor.window", "from": "off", "to": "on"
        })]
        self.manager.start()
        await self.fire("binary_sensor.window", state("off"), state("on"))
        await self.fire("binary_sensor.window", state("on"), state("off"))
        self.assertEqual(len(self.dispatches), 1)
        self.assertEqual(self.dispatches[0][0:2], ("automation.test", "trigger.one"))
        self.assertEqual(self.dispatches[0][3]["source"], "event")
        self.assertEqual(self.dispatches[0][3]["to_state"], "on")

    async def test_weekday_filter_uses_monday_zero_and_defaults_to_all_days(self):
        self.now = datetime(2026, 12, 14, 9, 0, tzinfo=timezone.utc)  # Monday
        self.automations = [
            automation("state", {"entity_id": "binary_sensor.monday", "to": "on", "weekdays": [0]}, automation_id="automation.monday"),
            automation("state", {"entity_id": "binary_sensor.tuesday", "to": "on", "weekdays": [1]}, automation_id="automation.tuesday"),
            automation("state", {"entity_id": "binary_sensor.everyday", "to": "on"}, automation_id="automation.everyday"),
        ]
        self.manager.start()
        await self.fire("binary_sensor.monday", state("off"), state("on"))
        await self.fire("binary_sensor.tuesday", state("off"), state("on"))
        await self.fire("binary_sensor.everyday", state("off"), state("on"))
        self.assertEqual([item[0] for item in self.dispatches], ["automation.monday", "automation.everyday"])

    async def test_numeric_above_hysteresis_prevents_threshold_chatter(self):
        self.current_states["sensor.temperature"] = state("19")
        self.automations = [automation("numeric_state", {
            "entity_id": "sensor.temperature", "above": 20, "hysteresis": 2
        })]
        self.manager.start()
        await self.fire("sensor.temperature", state("19"), state("20.5"))
        await self.fire("sensor.temperature", state("20.5"), state("21"))
        await self.fire("sensor.temperature", state("21"), state("17"))
        await self.fire("sensor.temperature", state("17"), state("20.2"))
        await self.fire("sensor.temperature", state("20.2"), state("22.1"))
        self.assertEqual(len(self.dispatches), 2)

    async def test_numeric_below_hysteresis_rearms_after_recovery(self):
        self.current_states["sensor.humidity"] = state("45")
        self.automations = [automation("numeric_state", {
            "entity_id": "sensor.humidity", "below": 40, "hysteresis": 5
        })]
        self.manager.start()
        await self.fire("sensor.humidity", state("45"), state("39"))
        await self.fire("sensor.humidity", state("39"), state("41"))
        await self.fire("sensor.humidity", state("41"), state("46"))
        await self.fire("sensor.humidity", state("46"), state("39"))
        self.assertEqual(len(self.dispatches), 2)

    async def test_numeric_equal_fires_once_and_rearms_after_hysteresis(self):
        self.current_states["sensor.target"] = state("19")
        self.automations = [automation("numeric_state", {
            "entity_id": "sensor.target", "equal": 20, "hysteresis": 1
        })]
        self.manager.start()
        await self.fire("sensor.target", state("19"), state("20"))
        await self.fire("sensor.target", state("20"), state("20.5"))
        await self.fire("sensor.target", state("20.5"), state("20"))
        await self.fire("sensor.target", state("20"), state("18.5"))
        await self.fire("sensor.target", state("18.5"), state("20"))
        self.assertEqual(len(self.dispatches), 2)

    async def test_multiple_rules_for_one_entity_dispatch_once_per_event(self):
        self.current_states["light.living_room"] = state("off", brightness=0)
        self.automations = [automation("state", {
            "entity_ids": ["light.living_room"],
            "entity_configs": {
                "light.living_room": [
                    {"type": "state", "from": "off", "to": "on"},
                    {"type": "state", "attribute": "brightness", "changed": True},
                    {"type": "numeric_state", "attribute": "brightness", "above": 180},
                ]
            },
        })]
        self.manager.start()
        await self.fire("light.living_room", state("off", brightness=0), state("on", brightness=120))
        # The state and attribute rules both match, but the automation dispatches once.
        self.assertEqual(len(self.dispatches), 1)
        await self.fire("light.living_room", state("on", brightness=120), state("on", brightness=200))
        # The attribute-change and numeric threshold rules both match; still one dispatch.
        self.assertEqual(len(self.dispatches), 2)
        self.assertEqual(self.dispatches[-1][0:2], ("automation.test", "trigger.one"))

    async def test_mixed_entity_trigger_configs_dispatch_independently(self):
        self.current_states.update({
            "light.living_room": state("off"),
            "sensor.temperature": state("20"),
        })
        self.automations = [automation("state", {
            "entity_ids": ["light.living_room", "sensor.temperature"],
            "entity_configs": {
                "light.living_room": {"type": "state", "from": "off", "to": "on"},
                "sensor.temperature": {"type": "numeric_state", "above": 22, "hysteresis": 1},
            },
        })]
        self.manager.start()
        await self.fire("light.living_room", state("off"), state("on"))
        await self.fire("sensor.temperature", state("20"), state("23"))
        self.assertEqual(len(self.dispatches), 2)
        self.assertEqual(
            [item[3]["trigger_type"] for item in self.dispatches],
            ["state", "numeric_state"],
        )

    async def test_presence_arrival_departure_and_zone_entry(self):
        self.automations = [
            automation("presence", {"entity_id": "person.alex", "event": "arrival"}, automation_id="automation.arrival"),
            automation("presence", {"entity_id": "person.alex", "event": "departure"}, automation_id="automation.departure"),
            automation("presence", {"entity_id": "person.alex", "event": "enter_zone", "zone_entity_id": "zone.office"}, automation_id="automation.office"),
        ]
        self.manager.start()
        await self.fire("person.alex", state("not_home"), state("home"))
        await self.fire("person.alex", state("home"), state("Büro"))
        self.assertEqual([item[0] for item in self.dispatches], [
            "automation.arrival", "automation.departure", "automation.office"
        ])
        await self.fire("person.alex", state("Büro"), state("home"))
        self.assertEqual([item[0] for item in self.dispatches][-1], "automation.arrival")

    async def test_multiple_selected_people_and_devices_dispatch_once_per_automation(self):
        self.current_states["person.alex"] = state("home")
        self.current_states["device_tracker.phone"] = state("home")
        self.automations = [automation("presence", {
            "entity_ids": ["person.alex", "device_tracker.phone"], "event": "departure"
        })]
        self.manager.start()
        self.assertEqual(self.subscriptions[-1]["entity_ids"], {"person.alex", "device_tracker.phone"})
        await self.fire("person.alex", state("home"), state("not_home"))
        await self.fire("device_tracker.phone", state("home"), state("not_home"))
        self.assertEqual(len(self.dispatches), 2)

    async def test_first_person_arrival_only_fires_when_household_changes_from_empty_to_occupied(self):
        people = ["person.alex", "person.sam"]
        self.current_states.update({people[0]: state("not_home"), people[1]: state("not_home")})
        self.automations = [automation("presence", {
            "entity_ids": people, "event": "first_arrival"
        }, automation_id="automation.first")]
        self.manager.start()

        await self.fire(people[0], state("not_home"), state("home"))
        self.current_states[people[0]] = state("home")
        await self.fire(people[1], state("not_home"), state("home"))
        self.assertEqual([item[0] for item in self.dispatches], ["automation.first"])

    async def test_first_arrival_counts_selected_device_trackers_as_household_members(self):
        members = ["person.alex", "device_tracker.phone"]
        self.current_states.update({
            members[0]: state("home"),
            members[1]: state("not_home"),
        })
        self.automations = [automation("presence", {
            "entity_ids": members, "event": "first_arrival"
        }, automation_id="automation.first")]
        self.manager.start()

        await self.fire("device_tracker.phone", state("not_home"), state("home"))
        self.assertEqual(self.dispatches, [])

    async def test_last_departure_waits_for_selected_device_tracker_to_leave(self):
        members = ["person.alex", "device_tracker.phone"]
        self.current_states.update({
            members[0]: state("home"),
            members[1]: state("home"),
        })
        self.automations = [automation("presence", {
            "entity_ids": members, "event": "last_departure"
        }, automation_id="automation.last")]
        self.manager.start()

        await self.fire("person.alex", state("home"), state("not_home"))
        self.current_states[members[0]] = state("not_home")
        self.assertEqual(self.dispatches, [])
        await self.fire("device_tracker.phone", state("home"), state("not_home"))
        self.assertEqual([item[0] for item in self.dispatches], ["automation.last"])

    async def test_anyone_arrives_fires_when_another_person_is_already_home(self):
        people = ["person.alex", "person.sam"]
        self.current_states.update({people[0]: state("home"), people[1]: state("not_home")})
        self.automations = [automation("presence", {
            "entity_ids": people, "event": "any_arrival"
        }, automation_id="automation.any_arrival")]
        self.manager.start()

        await self.fire(people[1], state("not_home"), state("home"))
        self.assertEqual([item[0] for item in self.dispatches], ["automation.any_arrival"])

    async def test_anyone_leaves_even_if_another_person_remains_home(self):
        people = ["person.alex", "person.sam"]
        self.current_states.update({people[0]: state("home"), people[1]: state("home")})
        self.automations = [automation("presence", {
            "entity_ids": people, "event": "any_departure"
        }, automation_id="automation.any_departure")]
        self.manager.start()

        await self.fire(people[0], state("home"), state("not_home"))
        self.assertEqual([item[0] for item in self.dispatches], ["automation.any_departure"])

    async def test_last_person_departure_only_fires_when_household_becomes_empty(self):
        people = ["person.alex", "person.sam"]
        self.current_states.update({people[0]: state("home"), people[1]: state("home")})
        self.automations = [automation("presence", {
            "entity_ids": people, "event": "last_departure"
        }, automation_id="automation.last")]
        self.manager.start()

        await self.fire(people[0], state("home"), state("not_home"))
        self.current_states[people[0]] = state("not_home")
        await self.fire(people[1], state("home"), state("not_home"))
        self.assertEqual([item[0] for item in self.dispatches], ["automation.last"])

    async def test_household_presence_events_ignore_unknown_member_states(self):
        people = ["person.alex", "person.sam"]
        self.current_states.update({people[0]: state("not_home"), people[1]: state("unavailable")})
        self.automations = [automation("presence", {
            "entity_ids": people, "event": "first_arrival"
        })]
        self.manager.start()

        await self.fire(people[0], state("not_home"), state("home"))
        self.assertEqual(self.dispatches, [])

    async def test_leave_zone_matches_any_selected_zone(self):
        self.zone = state("zoning", friendly_name="Büro")
        self.automations = [automation("presence", {
            "entity_id": "person.alex", "event": "leave_zone",
            "zone_entity_ids": ["zone.home", "zone.office"],
        })]
        self.manager.start()
        await self.fire("person.alex", state("Büro"), state("home"))
        self.assertEqual(len(self.dispatches), 1)
        payload = self.dispatches[0][3]
        self.assertEqual(payload["zone_entity_id"], "zone.office")
        self.assertEqual(payload["zone_name"], "Büro")
        self.assertEqual(payload["from_state"], "Büro")
        self.assertEqual(payload["to_state"], "home")

    async def test_refresh_unsubscribes_old_entities_and_stop_cleans_up(self):
        self.automations = [automation("state", {"entity_id": "binary_sensor.old", "to": "on"})]
        self.manager.start()
        old_subscription = self.subscriptions[-1]
        self.automations = [automation("state", {"entity_id": "binary_sensor.new", "to": "on"})]
        self.manager.refresh()
        self.assertTrue(old_subscription["unsubscribed"])
        self.assertEqual(self.subscriptions[-1]["entity_ids"], {"binary_sensor.new"})
        self.manager.stop()
        self.assertTrue(self.subscriptions[-1]["unsubscribed"])


if __name__ == "__main__":
    unittest.main()
