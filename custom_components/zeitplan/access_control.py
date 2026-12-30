"""Central user, role, entity-group and entity-scope access rules for Zeitplan.

Individual entity targets use the role's group, floor, area and domain scopes.
Label targets are authorized independently by explicitly granted label IDs;
their members are deliberately not evaluated against individual-entity scopes.
Multiple roles are additive. An empty selection never grants access.
"""
from __future__ import annotations
from copy import deepcopy
from typing import Any

PERMISSIONS = ("view", "create", "edit", "delete", "toggle")
SCOPE_KEYS = ("groups", "floors", "areas", "types")


def empty_access_control() -> dict[str, Any]:
    return {"groups": [], "entity_groups": {}, "users": {}, "roles": [], "attendance_device_trackers": None}


def _normalize_scope(value: dict[str, Any], seen_groups: set[str]) -> dict[str, Any]:
    return {
        "groups": sorted({str(x) for x in value.get("groups", []) if str(x) in seen_groups}),
        "floors": sorted({str(x) for x in value.get("floors", []) if str(x)}),
        "areas": sorted({str(x) for x in value.get("areas", []) if str(x)}),
        "types": sorted({str(x) for x in value.get("types", []) if str(x)}),
        # Existing roles retain their former individual-entity behavior.
        "allow_entity_targets": bool(value.get("allow_entity_targets", True)),
        "allow_label_targets": bool(value.get("allow_label_targets", False)),
        "labels": sorted({str(x) for x in value.get("labels", []) if str(x)}),
    }


def normalize_access_control(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return empty_access_control()
    groups, seen = [], set()
    for item in raw.get("groups", []):
        if not isinstance(item, dict):
            continue
        ident, name = str(item.get("id", "")).strip()[:64], str(item.get("name", "")).strip()[:80]
        if not ident or not name or ident in seen:
            continue
        seen.add(ident)
        groups.append({"id": ident, "name": name, "description": str(item.get("description", "")).strip()[:200]})
    entity_groups = {}
    for entity_id, assigned in (raw.get("entity_groups") or {}).items():
        if isinstance(entity_id, str) and "." in entity_id and isinstance(assigned, list):
            valid = sorted({str(g) for g in assigned if str(g) in seen})
            if valid:
                entity_groups[entity_id] = valid
    roles, role_ids = [], set()
    for item in raw.get("roles", []):
        if not isinstance(item, dict):
            continue
        ident, name = str(item.get("id", "")).strip()[:64], str(item.get("name", "")).strip()[:80]
        if not ident or not name or ident in role_ids:
            continue
        role_ids.add(ident)
        perms = item.get("permissions") if isinstance(item.get("permissions"), dict) else {}
        roles.append({"id": ident, "name": name, "description": str(item.get("description", "")).strip()[:200],
                      **_normalize_scope(item, seen),
                      "permissions": {key: bool(perms.get(key, False)) for key in PERMISSIONS}})
    users = {}
    for user_id, value in (raw.get("users") or {}).items():
        if isinstance(user_id, str) and user_id and isinstance(value, dict):
            users[user_id] = {"roles": sorted({str(r) for r in value.get("roles", []) if str(r) in role_ids})}
    raw_trackers = raw.get("attendance_device_trackers")
    attendance_device_trackers = None if raw_trackers is None else sorted({
        str(entity_id) for entity_id in raw_trackers
        if isinstance(entity_id, str) and entity_id.startswith("device_tracker.")
    }) if isinstance(raw_trackers, (list, tuple, set)) else None
    return {"groups": groups, "entity_groups": entity_groups, "users": users, "roles": roles,
            "attendance_device_trackers": attendance_device_trackers}


def is_admin(connection: Any) -> bool:
    return bool(getattr(getattr(connection, "user", None), "is_admin", False))


def profile_for(connection: Any, access: dict[str, Any], roles_enabled: bool = True) -> dict[str, Any] | None:
    if not roles_enabled:
        return {"admin": is_admin(connection), "unrestricted": True, "groups_configured": bool(access.get("groups")),
                "groups": [], "floors": [], "areas": [], "types": [],
                "role_scopes": [], "permissions": {key: True for key in PERMISSIONS}}
    if is_admin(connection):
        return {"admin": True, "groups": [], "floors": [], "areas": [], "types": [],
                "role_scopes": [], "permissions": {key: True for key in PERMISSIONS}}
    user_id = getattr(getattr(connection, "user", None), "id", None)
    if not user_id or user_id not in access.get("users", {}):
        return None
    by_id = {role["id"]: role for role in access.get("roles", [])}
    assigned = [by_id[r] for r in access["users"][user_id].get("roles", []) if r in by_id]
    permissions = {key: any(role.get("permissions", {}).get(key, False) for role in assigned) for key in PERMISSIONS}
    # Union lists are display summaries only; authorization evaluates each complete role scope.
    return {"admin": False, "roles": [r["id"] for r in assigned],
            **{key: sorted({v for role in assigned for v in role.get(key, [])}) for key in SCOPE_KEYS},
            "role_scopes": [
                {
                    **{key: deepcopy(role.get(key, [])) for key in SCOPE_KEYS},
                    "allow_entity_targets": role.get("allow_entity_targets", True),
                    "allow_label_targets": role.get("allow_label_targets", False),
                    "labels": deepcopy(role.get("labels", [])),
                }
                for role in assigned
            ],
            "groups_configured": bool(access.get("groups")), "permissions": permissions}


def profile_can(profile: dict[str, Any] | None, permission: str) -> bool:
    return bool(profile and (profile.get("admin") or profile.get("unrestricted") or profile.get("permissions", {}).get(permission, False)))


def _scope_allows(entity_id: str, scope: dict[str, Any], entity_groups: dict[str, list[str]],
                  entity_areas: dict[str, str], entity_floors: dict[str, str], require_group: bool = True) -> bool:
    domain = entity_id.split(".", 1)[0]
    # Persons and zones are explicitly granted by role entity-type scope.
    if domain in ("person", "zone"):
        return domain in set(scope.get("types", []))
    assigned = set(entity_groups.get(entity_id, []))
    if require_group and (not assigned or not assigned.intersection(scope.get("groups", []))):
        return False
    floor_id = entity_floors.get(entity_id)
    allowed_floors = set(scope.get("floors", []))
    if (("__none__" if floor_id is None else floor_id) not in allowed_floors):
        return False
    area_id = entity_areas.get(entity_id)
    allowed_areas = set(scope.get("areas", []))
    if (("__none__" if area_id is None else area_id) not in allowed_areas):
        return False
    if entity_id.split(".", 1)[0] not in set(scope.get("types", [])):
        return False
    return True


def can_show_all_entities(profile: dict[str, Any] | None, groups_configured: bool) -> bool:
    """Only administrators may opt into entities outside configured groups."""
    return bool(profile and profile.get("admin") and groups_configured)


def entity_is_allowed(entity_id: str, profile: dict[str, Any] | None, entity_groups: dict[str, list[str]],
                      entity_areas: dict[str, str], entity_floors: dict[str, str]) -> bool:
    if profile is None:
        return False
    if profile.get("admin") or profile.get("unrestricted"):
        return True
    return any(_scope_allows(entity_id, scope, entity_groups, entity_areas, entity_floors,
                             require_group=profile.get("groups_configured", True))
               for scope in profile.get("role_scopes", []))


def condition_entity_ids(node: dict[str, Any] | None) -> set[str]:
    result: set[str] = set()
    if not isinstance(node, dict):
        return result
    if node.get("operator") in ("and", "or"):
        for child in node.get("children", []):
            result.update(condition_entity_ids(child))
        return result
    kind = node.get("type")
    if kind == "calendar":
        value = node.get("calendar_entity_id")
        if isinstance(value, str) and value:
            result.add(value)
    elif kind in ("home", "away", "zone", "binary"):
        value = node.get("entity_id")
        if isinstance(value, str) and value:
            result.add(value)
        if kind == "zone":
            zone_ids = node.get("zone_entity_ids")
            if not isinstance(zone_ids, list):
                zone_ids = [node.get("zone_entity_id")]
            result.update(zone_id for zone_id in zone_ids if isinstance(zone_id, str) and zone_id)
    return result


def schedule_entity_ids(schedule: dict[str, Any]) -> set[str]:
    result = {t["entity_id"] for t in schedule.get("targets", []) if isinstance(t.get("entity_id"), str)}
    result.update(condition_entity_ids(schedule.get("condition")))
    return result


def schedule_is_allowed(schedule: dict[str, Any], profile: dict[str, Any] | None,
                        entity_groups: dict[str, list[str]], entity_areas: dict[str, str],
                        entity_floors: dict[str, str]) -> bool:
    if profile is None:
        return False
    if profile.get("admin") or profile.get("unrestricted"):
        return True
    # Target modes are deliberately independent: individual targets must satisfy
    # the complete entity scope of one assigned role, while label targets require
    # an explicit label grant and bypass all individual-entity scope dimensions.
    role_scopes = profile.get("role_scopes", [])
    for target in schedule.get("targets", []):
        if not isinstance(target, dict):
            return False
        label_id = target.get("label_id")
        if isinstance(label_id, str) and label_id:
            if not any(
                scope.get("allow_label_targets", False) and label_id in scope.get("labels", [])
                for scope in role_scopes
            ):
                return False
            continue
        entity_id = target.get("entity_id")
        if not isinstance(entity_id, str) or not entity_id:
            return False
        if not any(
            scope.get("allow_entity_targets", True)
            and _scope_allows(
                entity_id, scope, entity_groups, entity_areas, entity_floors,
                require_group=profile.get("groups_configured", True),
            )
            for scope in role_scopes
        ):
            return False

    # Conditions are not label actions. Their entity references remain subject
    # to the normal individual-entity scope.
    return all(
        entity_is_allowed(entity_id, profile, entity_groups, entity_areas, entity_floors)
        for entity_id in condition_entity_ids(schedule.get("condition"))
    )



def automation_usage_is_allowed(automation: dict[str, Any], profile: dict[str, Any] | None,
                                entity_groups: dict[str, list[str]], entity_areas: dict[str, str],
                                entity_floors: dict[str, str]) -> bool:
    """Check whether every entity reference in an automation is visible to a user.

    Both current action targets and the legacy config.entity_id action format are
    included. Trigger entities and zone references are treated like schedule
    condition entities and must all be inside the user's entity scope.
    """
    targets: list[dict[str, Any]] = []
    referenced: set[str] = set()
    for action in automation.get("actions", []):
        if not isinstance(action, dict):
            continue
        config = action.get("config") or {}
        target = config.get("target")
        if isinstance(target, dict):
            if target.get("label_id"):
                targets.append({"label_id": target["label_id"]})
                referenced.add("label:" + str(target["label_id"]))
            elif isinstance(target.get("entity_id"), str):
                targets.append({"entity_id": target["entity_id"]})
                referenced.add(target["entity_id"])
        elif isinstance(config.get("entity_id"), str):
            targets.append({"entity_id": config["entity_id"]})
            referenced.add(config["entity_id"])

    for trigger in automation.get("triggers", []):
        if not isinstance(trigger, dict):
            continue
        config = trigger.get("config") or {}
        for key in ("entity_id", "zone_entity_id"):
            value = config.get(key)
            if isinstance(value, str) and value:
                referenced.add(value)
        for key in ("entity_ids", "zone_entity_ids"):
            values = config.get(key, [])
            if isinstance(values, list):
                referenced.update(value for value in values if isinstance(value, str) and value)

    if not referenced:
        return False
    condition = {"operator": "and", "children": [
        {"type": "binary", "entity_id": entity_id}
        for entity_id in sorted(value for value in referenced if not value.startswith("label:"))
    ]}
    return schedule_is_allowed(
        {"targets": targets, "condition": condition},
        profile, entity_groups, entity_areas, entity_floors,
    )


def user_can_control_entity(user: Any, entity_id: str, policy: str) -> bool:
    """Return whether an active Home Assistant user may control an entity."""
    permissions = getattr(user, "permissions", None)
    checker = getattr(permissions, "check_entity", None)
    return bool(
        user
        and getattr(user, "is_active", False)
        and callable(checker)
        and checker(entity_id, policy)
    )
