import importlib.util
import unittest
from pathlib import Path

ACCESS = Path(__file__).parents[1] / "custom_components" / "zeitplan" / "access_control.py"
spec = importlib.util.spec_from_file_location("zeitplan_access_control", ACCESS)
access = importlib.util.module_from_spec(spec)
spec.loader.exec_module(access)

condition_entity_ids = access.condition_entity_ids
entity_is_allowed = access.entity_is_allowed
normalize_access_control = access.normalize_access_control
profile_for = access.profile_for
profile_can = access.profile_can
schedule_is_allowed = access.schedule_is_allowed
automation_usage_is_allowed = access.automation_usage_is_allowed
user_can_control_entity = access.user_can_control_entity
can_show_all_entities = access.can_show_all_entities


class User:
    def __init__(self, user_id="u1", is_admin=False):
        self.id, self.is_admin = user_id, is_admin


class Connection:
    def __init__(self, user=None):
        self.user = user or User()


class Permissions:
    def __init__(self, allowed):
        self.allowed = allowed

    def check_entity(self, entity_id, policy):
        return (entity_id, policy) in self.allowed


class ControlledUser:
    def __init__(self, active=True, allowed=()):
        self.is_active = active
        self.permissions = Permissions(set(allowed))


class AccessControlTests(unittest.TestCase):
    def setUp(self):
        self.groups = {"light.kitchen": ["g1"], "switch.garage": ["g2"]}
        self.areas = {"light.kitchen": "a1", "switch.garage": "a2"}
        self.floors = {"light.kitchen": "f1", "switch.garage": "f0"}
        self.role = {"id": "r1", "name": "Test", "groups": ["g1"], "floors": ["f1"],
                     "areas": ["a1"], "types": ["light"],
                     "permissions": {"view": True, "toggle": True}}

    def normalize(self, raw):
        raw.setdefault("groups", [{"id": "g1", "name": "Group 1"}, {"id": "g2", "name": "Group 2"}])
        return normalize_access_control(raw)

    def test_device_tracker_allowlist_defaults_to_all_trackers(self):
        data = self.normalize({})
        self.assertIsNone(data["attendance_device_trackers"])

    def test_device_tracker_allowlist_can_be_explicitly_empty(self):
        data = self.normalize({"attendance_device_trackers": []})
        self.assertEqual(data["attendance_device_trackers"], [])

    def test_device_tracker_allowlist_keeps_only_tracker_entities_and_deduplicates(self):
        data = self.normalize({"attendance_device_trackers": [
            "device_tracker.phone", "person.alex", "device_tracker.phone", "sensor.location"
        ]})
        self.assertEqual(data["attendance_device_trackers"], ["device_tracker.phone"])

    def test_normalize_keeps_only_valid_role_assignments(self):
        result = self.normalize({"groups": [{"id": "g1", "name": "EG"}],
            "entity_groups": {"light.kitchen": ["g1", "missing"]}, "roles": [self.role],
            "users": {"u1": {"roles": ["r1", "missing"], "groups": ["g1"]}}})
        self.assertEqual(result["entity_groups"], {"light.kitchen": ["g1"]})
        self.assertEqual(result["users"]["u1"], {"roles": ["r1"]})
        self.assertEqual(result["roles"][0]["areas"], ["a1"])

    def test_roles_disabled_grants_unrestricted_access_without_role(self):
        profile = profile_for(Connection(), {"users": {}, "groups": []}, roles_enabled=False)
        self.assertTrue(profile_can(profile, "view"))
        self.assertTrue(profile_can(profile, "create"))
        admin_profile = profile_for(Connection(User(is_admin=True)), {"users": {}, "groups": []}, roles_enabled=False)
        self.assertTrue(admin_profile["admin"])
        self.assertTrue(entity_is_allowed("switch.garage", profile, {}, {}, {}))
        self.assertTrue(schedule_is_allowed({"targets": [{"entity_id": "switch.garage"}]},
                                             profile, {}, {}, {}))

    def test_no_groups_means_role_scope_does_not_require_group_membership(self):
        role = {**self.role, "groups": []}
        data = self.normalize({"groups": [], "roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertFalse(profile["groups_configured"])
        self.assertTrue(entity_is_allowed("light.kitchen", profile, {}, self.areas, self.floors))

    def test_user_without_role_has_no_access(self):
        self.assertIsNone(profile_for(Connection(), {"users": {}}))
        data = self.normalize({"roles": [self.role], "users": {"u1": {"roles": []}}})
        profile = profile_for(Connection(), data)
        self.assertFalse(profile_can(profile, "view"))
        self.assertFalse(entity_is_allowed("light.kitchen", profile, self.groups, self.areas, self.floors))

    def test_empty_selection_in_any_dimension_denies_access(self):
        for dimension in ("groups", "floors", "areas", "types"):
            role = {**self.role, dimension: []}
            data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
            profile = profile_for(Connection(), data)
            self.assertFalse(entity_is_allowed("light.kitchen", profile, self.groups, self.areas, self.floors), dimension)

    def test_unassigned_area_and_floor_tokens_are_valid_role_scope_values(self):
        role = {**self.role, "floors": ["__none__"], "areas": ["__none__"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(entity_is_allowed("light.kitchen", profile, self.groups,
                                           {"light.kitchen": None}, {"light.kitchen": None}))

    def test_all_four_scope_dimensions_must_match(self):
        data = self.normalize({"roles": [self.role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(entity_is_allowed("light.kitchen", profile, self.groups, self.areas, self.floors))
        self.assertFalse(entity_is_allowed("switch.garage", profile, self.groups, self.areas, self.floors))

    def test_multiple_roles_are_additive_without_cross_product(self):
        second = {"id": "r2", "name": "Second", "groups": ["g2"], "floors": ["f0"],
                  "areas": ["a2"], "types": ["switch"], "permissions": {"view": True, "edit": True}}
        data = self.normalize({"roles": [self.role, second], "users": {"u1": {"roles": ["r1", "r2"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(profile_can(profile, "view"))
        self.assertTrue(profile_can(profile, "toggle"))
        self.assertTrue(profile_can(profile, "edit"))
        self.assertFalse(profile_can(profile, "delete"))
        self.assertTrue(entity_is_allowed("light.kitchen", profile, self.groups, self.areas, self.floors))
        self.assertTrue(entity_is_allowed("switch.garage", profile, self.groups, self.areas, self.floors))
        self.assertFalse(entity_is_allowed("light.garage", profile, {"light.garage": ["g2"]},
                                           {"light.garage": "a2"}, {"light.garage": "f0"}))

    def test_personal_scope_fields_are_ignored(self):
        data = self.normalize({"roles": [self.role],
            "users": {"u1": {"roles": ["r1"], "groups": [], "areas": []}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(entity_is_allowed("light.kitchen", profile, self.groups, self.areas, self.floors))

    def test_only_admins_can_opt_into_all_entities_when_groups_exist(self):
        normal_unrestricted = profile_for(Connection(), {"users": {}, "groups": [{"id": "g1"}]}, roles_enabled=False)
        admin_unrestricted = profile_for(Connection(User(is_admin=True)), {"users": {}, "groups": [{"id": "g1"}]}, roles_enabled=False)
        admin_without_groups = profile_for(Connection(User(is_admin=True)), {"users": {}, "groups": []}, roles_enabled=False)
        self.assertFalse(can_show_all_entities(normal_unrestricted, True))
        self.assertTrue(can_show_all_entities(admin_unrestricted, True))
        self.assertFalse(can_show_all_entities(admin_without_groups, False))

    def test_admin_is_unrestricted(self):
        profile = profile_for(Connection(User(is_admin=True)), {"users": {}})
        self.assertTrue(profile["admin"])
        self.assertTrue(entity_is_allowed("light.kitchen", profile, {}, {}, {}))

    def test_condition_entity_ids_include_person_and_all_zone_entities(self):
        condition = {"operator": "and", "children": [
            {"type": "binary", "entity_id": "input_boolean.guest"},
            {"type": "calendar", "calendar_entity_id": "calendar.work"},
            {"type": "zone", "entity_id": "person.alex",
             "zone_entity_ids": ["zone.home", "zone.work"]},
            {"type": "zone", "entity_id": "device_tracker.phone",
             "zone_entity_id": "zone.gym"}]}
        self.assertEqual(condition_entity_ids(condition), {
            "input_boolean.guest", "calendar.work", "person.alex",
            "device_tracker.phone", "zone.home", "zone.work", "zone.gym"
        })

    def test_person_and_zone_scope_requires_explicit_role_entity_types(self):
        role = {**self.role, "types": ["light", "person"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(entity_is_allowed("person.alex", profile, {}, {}, {}))
        self.assertFalse(entity_is_allowed("zone.home", profile, {}, {}, {}))
        role["types"] = ["light", "zone"]
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(entity_is_allowed("zone.home", profile, {}, {}, {}))
        self.assertFalse(entity_is_allowed("person.alex", profile, {}, {}, {}))

    def test_schedule_scope_includes_person_and_zone_condition_references(self):
        role = {**self.role, "types": ["light", "person", "zone"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        schedule = {"targets": [{"entity_id": "light.kitchen"}],
                    "condition": {"type": "zone", "entity_id": "person.alex",
                                  "zone_entity_id": "zone.home"}}
        self.assertTrue(schedule_is_allowed(schedule, profile, self.groups, self.areas, self.floors))
        role["types"] = ["light", "person"]
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertFalse(schedule_is_allowed(schedule, profile, self.groups, self.areas, self.floors))

    def test_schedule_requires_all_target_and_condition_entities(self):
        data = self.normalize({"roles": [self.role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        schedule = {"targets": [{"entity_id": "light.kitchen"}],
                    "condition": {"type": "binary", "entity_id": "switch.garage"}}
        self.assertFalse(schedule_is_allowed(schedule, profile, self.groups, self.areas, self.floors))

    def test_execution_user_must_be_active_and_have_native_control_permission(self):
        user = ControlledUser(allowed={("light.kitchen", "control")})
        self.assertTrue(user_can_control_entity(user, "light.kitchen", "control"))
        self.assertFalse(user_can_control_entity(user, "switch.garage", "control"))
        self.assertFalse(user_can_control_entity(ControlledUser(active=False, allowed={
            ("light.kitchen", "control")
        }), "light.kitchen", "control"))
        self.assertFalse(user_can_control_entity(None, "light.kitchen", "control"))


    def test_automation_usage_includes_legacy_and_current_action_targets(self):
        profile = {"admin": True, "permissions": {"view": True}}
        automation = {"actions": [
            {"type": "service", "config": {"entity_id": "light.kitchen", "domain": "light", "service": "turn_on"}},
            {"type": "service", "config": {"target": {"entity_id": "switch.garage", "service": "switch.turn_on"}}},
        ], "triggers": [{"type": "state", "config": {"entity_ids": ["sensor.temp", "binary_sensor.door"]}}]}
        self.assertTrue(automation_usage_is_allowed(automation, profile, {}, {}, {}))

    def test_automation_usage_checks_every_trigger_entity_and_zone(self):
        data = self.normalize({"roles": [self.role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        automation = {"actions": [{"config": {"target": {"entity_id": "light.kitchen"}}}],
            "triggers": [{"type": "presence", "config": {
                "entity_ids": ["person.alex"], "zone_entity_ids": ["zone.home"]}}]}
        # A light-only role cannot see the person's presence/zone trigger.
        self.assertFalse(automation_usage_is_allowed(automation, profile, self.groups, self.areas, self.floors))
        role = {**self.role, "types": ["light", "person", "zone"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(automation_usage_is_allowed(automation, profile, self.groups, self.areas, self.floors))

    def test_automation_label_target_requires_explicit_label_grant(self):
        role = {**self.role, "allow_label_targets": True, "labels": ["label_lights"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        automation = {"actions": [{"config": {"target": {"label_id": "label_lights"}}}],
                      "triggers": [{"config": {"entity_id": "light.kitchen"}}]}
        self.assertTrue(automation_usage_is_allowed(automation, profile, self.groups, self.areas, self.floors))
        denied_role = {**self.role, "allow_label_targets": False, "labels": []}
        denied_data = self.normalize({"roles": [denied_role], "users": {"u1": {"roles": ["r1"]}}})
        denied_profile = profile_for(Connection(), denied_data)
        self.assertFalse(automation_usage_is_allowed(
            automation, denied_profile, self.groups, self.areas, self.floors
        ))


if __name__ == "__main__":
    unittest.main()


    def test_existing_roles_default_to_individual_actions_only(self):
        data = self.normalize({"roles": [self.role], "users": {"u1": {"roles": ["r1"]}}})
        role = data["roles"][0]
        self.assertTrue(role["allow_entity_targets"])
        self.assertFalse(role["allow_label_targets"])
        self.assertEqual(role["labels"], [])

    def test_label_grant_bypasses_all_individual_entity_scopes(self):
        role = {**self.role, "groups": [], "floors": [], "areas": [], "types": [],
                "allow_entity_targets": False, "allow_label_targets": True,
                "labels": ["label_outdoor"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        schedule = {"targets": [{"label_id": "label_outdoor"}]}
        # The label itself is the grant. Its members and their domains/areas/floors/groups
        # are intentionally not part of this authorization decision.
        self.assertTrue(schedule_is_allowed(schedule, profile, self.groups, self.areas, self.floors))
        self.assertFalse(schedule_is_allowed(
            {"targets": [{"label_id": "label_other"}]}, profile, self.groups, self.areas, self.floors
        ))

    def test_individual_action_requires_its_own_target_mode(self):
        role = {**self.role, "allow_entity_targets": False,
                "allow_label_targets": True, "labels": ["label_outdoor"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertFalse(schedule_is_allowed(
            {"targets": [{"entity_id": "light.kitchen"}]}, profile,
            self.groups, self.areas, self.floors
        ))

    def test_mixed_schedule_requires_both_independent_target_grants(self):
        role = {**self.role, "allow_entity_targets": True,
                "allow_label_targets": True, "labels": ["label_outdoor"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        self.assertTrue(schedule_is_allowed(
            {"targets": [{"entity_id": "light.kitchen"}, {"label_id": "label_outdoor"}]},
            profile, self.groups, self.areas, self.floors
        ))
        self.assertFalse(schedule_is_allowed(
            {"targets": [{"entity_id": "light.kitchen"}, {"label_id": "label_other"}]},
            profile, self.groups, self.areas, self.floors
        ))

    def test_label_grant_does_not_bypass_condition_entity_scope(self):
        role = {**self.role, "allow_label_targets": True, "labels": ["label_outdoor"]}
        data = self.normalize({"roles": [role], "users": {"u1": {"roles": ["r1"]}}})
        profile = profile_for(Connection(), data)
        schedule = {
            "targets": [{"label_id": "label_outdoor"}],
            "condition": {"type": "binary", "entity_id": "switch.garage"},
        }
        self.assertFalse(schedule_is_allowed(schedule, profile, self.groups, self.areas, self.floors))
