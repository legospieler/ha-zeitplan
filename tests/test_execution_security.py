"""Boundary tests for WebSocket previews and scheduled HA service execution."""
import importlib.util
import sys
import types
import unittest
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).parents[1]
PACKAGE_PATH = ROOT / "custom_components" / "zeitplan"

# Load the integration's pure-Python modules without importing Home Assistant's
# integration package initializer; CI intentionally tests these boundaries with
# deterministic Home Assistant fakes.
custom_components = types.ModuleType("custom_components")
custom_components.__path__ = [str(ROOT / "custom_components")]
sys.modules.setdefault("custom_components", custom_components)

zeitplan_package = types.ModuleType("custom_components.zeitplan")
zeitplan_package.__path__ = [str(PACKAGE_PATH)]
sys.modules.setdefault("custom_components.zeitplan", zeitplan_package)


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


access = load_module(
    "custom_components.zeitplan.access_control",
    PACKAGE_PATH / "access_control.py",
)
security = load_module(
    "custom_components.zeitplan.security",
    PACKAGE_PATH / "security.py",
)

# Do not leave the lightweight package stub in sys.modules: the real Home
# Assistant integration tests must import custom_components.zeitplan.__init__.
sys.modules.pop("custom_components.zeitplan", None)
sys.modules.pop("custom_components", None)


@dataclass
class FakeContext:
    user_id: str


class FakePermissions:
    def __init__(self, allowed):
        self.allowed = set(allowed)

    def check_entity(self, entity_id, policy):
        return (entity_id, policy) in self.allowed


class FakeUser:
    def __init__(self, active=True, allowed=()):
        self.is_active = active
        self.permissions = FakePermissions(allowed)


class FakeAuth:
    def __init__(self, users):
        self.users = users
        self.lookups = []

    async def async_get_user(self, user_id):
        self.lookups.append(user_id)
        return self.users.get(user_id)


class FakeServices:
    def __init__(self, registered=True):
        self.registered = registered
        self.calls = []

    def has_service(self, domain, service):
        return self.registered

    async def async_call(self, domain, service, service_data, **kwargs):
        self.calls.append((domain, service, service_data, kwargs))


class FakeHass:
    def __init__(self, users, registered=True):
        self.auth = FakeAuth(users)
        self.services = FakeServices(registered)


class UpcomingSecurityTests(unittest.TestCase):
    def setUp(self):
        access_data = access.normalize_access_control({
            "groups": [
                {"id": "g1", "name": "Allowed"},
                {"id": "g2", "name": "Private"},
            ],
            "entity_groups": {
                "light.allowed": ["g1"],
                "switch.private": ["g2"],
            },
            "roles": [{
                "id": "r1",
                "name": "Viewer",
                "groups": ["g1"],
                "floors": ["f1"],
                "areas": ["a1"],
                "types": ["light"],
                "permissions": {"view": True},
            }],
            "users": {"viewer": {"roles": ["r1"]}},
        })
        class Connection:
            user = types.SimpleNamespace(id="viewer", is_admin=False)

        self.profile = access.profile_for(Connection(), access_data)
        self.schedules = [
            {"id": "allowed", "targets": [{"entity_id": "light.allowed"}]},
            {"id": "private", "targets": [{"entity_id": "switch.private"}]},
        ]
        self.events = [
            {"schedule_id": "allowed", "name": "Visible"},
            {"schedule_id": "private", "name": "Hidden"},
            {"schedule_id": "deleted", "name": "Orphan"},
        ]
        self.entity_groups = access_data["entity_groups"]
        self.entity_areas = {"light.allowed": "a1", "switch.private": "a2"}
        self.entity_floors = {"light.allowed": "f1", "switch.private": "f2"}

    def test_upcoming_denies_without_view_before_computing_events(self):
        called = []
        with self.assertRaises(PermissionError):
            security.get_authorized_upcoming_events(
                None, 14, lambda days: called.append(days) or self.events,
                self.schedules, self.entity_groups, self.entity_areas,
                self.entity_floors,
            )
        self.assertEqual(called, [])

    def test_upcoming_filters_out_of_scope_and_orphan_events(self):
        computed = []
        result = security.get_authorized_upcoming_events(
            self.profile, 14, lambda days: computed.append(days) or self.events,
            self.schedules, self.entity_groups, self.entity_areas,
            self.entity_floors,
        )
        self.assertEqual(computed, [14])
        self.assertEqual([event["schedule_id"] for event in result], ["allowed"])

    def test_upcoming_rejects_days_outside_one_to_365_before_computation(self):
        for days in (0, -1, 366, True, "14"):
            with self.subTest(days=days):
                called = []
                with self.assertRaises(ValueError):
                    security.get_authorized_upcoming_events(
                        self.profile, days, lambda value: called.append(value) or self.events,
                        self.schedules, self.entity_groups, self.entity_areas,
                        self.entity_floors,
                    )
                self.assertEqual(called, [])

    def test_upcoming_accepts_range_boundaries(self):
        for days in (1, 365):
            with self.subTest(days=days):
                called = []
                security.get_authorized_upcoming_events(
                    self.profile, days, lambda value: called.append(value) or [],
                    self.schedules, self.entity_groups, self.entity_areas,
                    self.entity_floors,
                )
                self.assertEqual(called, [days])


class ScheduledServiceSecurityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.schedule = {"id": "schedule-1", "created_by": "creator"}
        self.target = {
            "entity_id": "light.kitchen",
            "domain": "light",
            "service": "turn_on",
        }
        self.service_data = {"brightness": 120, "entity_id": "light.kitchen"}

    async def execute(self, hass, schedule=None):
        return await security.async_execute_as_creator(
            hass,
            schedule if schedule is not None else self.schedule,
            "light.kitchen",
            "light",
            "turn_on",
            dict(self.service_data),
            FakeContext,
            "control",
        )

    async def test_service_runs_with_creator_context_and_target(self):
        hass = FakeHass({
            "creator": FakeUser(allowed={("light.kitchen", "control")})
        })
        executed, reason = await self.execute(hass)
        self.assertTrue(executed)
        self.assertIsNone(reason)
        self.assertEqual(hass.auth.lookups, ["creator"])
        self.assertEqual(len(hass.services.calls), 1)
        domain, service, data, kwargs = hass.services.calls[0]
        self.assertEqual((domain, service), ("light", "turn_on"))
        self.assertEqual(data, self.service_data)
        self.assertEqual(kwargs["context"], FakeContext(user_id="creator"))
        self.assertTrue(kwargs["blocking"])

    async def test_missing_creator_is_denied_without_user_lookup_or_service_call(self):
        hass = FakeHass({"creator": FakeUser(allowed={("light.kitchen", "control")})})
        executed, reason = await self.execute(hass, {"id": "legacy"})
        self.assertFalse(executed)
        self.assertIn("keinen gespeicherten Ersteller", reason)
        self.assertEqual(hass.auth.lookups, [])
        self.assertEqual(hass.services.calls, [])

    async def test_unknown_or_inactive_creator_is_denied(self):
        for users in (
            {},
            {"creator": FakeUser(active=False, allowed={("light.kitchen", "control")})},
        ):
            with self.subTest(users=users):
                hass = FakeHass(users)
                executed, reason = await self.execute(hass)
                self.assertFalse(executed)
                self.assertIn("Erstellerkonto", reason)
                self.assertEqual(hass.services.calls, [])

    async def test_revoked_native_control_permission_denies_service_call(self):
        hass = FakeHass({"creator": FakeUser(allowed=set())})
        executed, reason = await self.execute(hass)
        self.assertFalse(executed)
        self.assertIn("Steuerrecht", reason)
        self.assertEqual(hass.services.calls, [])

    async def test_unregistered_service_is_not_called(self):
        hass = FakeHass(
            {"creator": FakeUser(allowed={("light.kitchen", "control")})},
            registered=False,
        )
        with self.assertRaisesRegex(RuntimeError, "nicht mehr registriert"):
            await self.execute(hass)
        self.assertEqual(hass.services.calls, [])



    async def test_last_editor_permissions_and_context_are_used(self):
        self.schedule["updated_by"] = "editor"
        hass = FakeHass({
            "creator": FakeUser(allowed={("light.kitchen", "control")}),
            "editor": FakeUser(allowed={("light.kitchen", "control")}),
        })
        executed, reason = await self.execute(hass)
        self.assertTrue(executed)
        self.assertIsNone(reason)
        self.assertEqual(hass.auth.lookups, ["editor"])
        self.assertEqual(hass.services.calls[0][3]["context"], FakeContext(user_id="editor"))

    async def test_last_editor_without_permission_cannot_use_creator_rights(self):
        self.schedule["updated_by"] = "editor"
        hass = FakeHass({
            "creator": FakeUser(allowed={("light.kitchen", "control")}),
            "editor": FakeUser(allowed=set()),
        })
        executed, reason = await self.execute(hass)
        self.assertFalse(executed)
        self.assertIn("letzte Bearbeiter", reason)
        self.assertEqual(hass.auth.lookups, ["editor"])
        self.assertEqual(hass.services.calls, [])

    async def test_legacy_schedule_falls_back_to_creator(self):
        hass = FakeHass({
            "creator": FakeUser(allowed={("light.kitchen", "control")}),
        })
        executed, reason = await self.execute(hass)
        self.assertTrue(executed)
        self.assertIsNone(reason)
        self.assertEqual(hass.auth.lookups, ["creator"])
        self.assertEqual(hass.services.calls[0][3]["context"], FakeContext(user_id="creator"))


if __name__ == "__main__":
    unittest.main()
