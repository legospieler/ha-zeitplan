"""Security gates shared by WebSocket previews and scheduled service execution."""
from __future__ import annotations

from typing import Any, Callable

from .access_control import profile_can, schedule_is_allowed, user_can_control_entity


def validate_upcoming_access(profile: dict[str, Any] | None, days: Any) -> None:
    """Fail closed before calculating or exposing upcoming schedule events."""
    if not profile_can(profile, "view"):
        raise PermissionError("Du darfst Zeitpläne nicht anzeigen")
    if type(days) is not int or not 1 <= days <= 365:
        raise ValueError("Die Vorschau muss zwischen 1 und 365 Tagen liegen")


def filter_upcoming_events(
    events: list[dict[str, Any]],
    schedules: list[dict[str, Any]],
    profile: dict[str, Any] | None,
    entity_groups: dict[str, list[str]],
    entity_areas: dict[str, str],
    entity_floors: dict[str, str],
) -> list[dict[str, Any]]:
    """Return only events whose complete schedule scope is visible."""
    allowed_schedules = {
        schedule["id"]: schedule
        for schedule in schedules
        if schedule_is_allowed(
            schedule, profile, entity_groups, entity_areas, entity_floors
        )
    }
    return [
        event for event in events
        if event.get("schedule_id") in allowed_schedules
    ]



def get_authorized_upcoming_events(
    profile: dict[str, Any] | None,
    days: Any,
    event_factory: Callable[[int], list[dict[str, Any]]],
    schedules: list[dict[str, Any]],
    entity_groups: dict[str, list[str]],
    entity_areas: dict[str, str],
    entity_floors: dict[str, str],
) -> list[dict[str, Any]]:
    """Authorize and bound the request before computing any upcoming events."""
    validate_upcoming_access(profile, days)
    events = event_factory(days)
    return filter_upcoming_events(
        events, schedules, profile, entity_groups, entity_areas, entity_floors
    )

async def async_execute_as_creator(
    hass: Any,
    schedule: dict[str, Any],
    entity_id: str,
    domain: str,
    service: str,
    service_data: dict[str, Any],
    context_factory: Callable[..., Any],
    policy: str,
) -> tuple[bool, str | None]:
    """Execute one action only with its active creator's current HA permission."""
    # The last editor is the effective actor for scheduled actions. This prevents
    # an editor from changing an administrator-created schedule and then having
    # the modified actions execute with the administrator's permissions. Older
    # stored schedules without updated_by retain their original creator identity.
    execution_user_id = schedule.get("updated_by") or schedule.get("created_by")
    if not execution_user_id:
        return False, (
            "Zeitplan hat keinen gespeicherten Ersteller oder Bearbeiter; "
            "bitte als berechtigter Benutzer erneut speichern"
        )

    execution_user = await hass.auth.async_get_user(execution_user_id)
    if execution_user is None or not execution_user.is_active:
        return False, "Erstellerkonto ist nicht mehr aktiv; Ausführung verweigert"

    if not user_can_control_entity(execution_user, entity_id, policy):
        return False, (
            f"{entity_id}: Der letzte Bearbeiter besitzt aktuell kein "
            "Home-Assistant-Steuerrecht"
        )

    if not hass.services.has_service(domain, service):
        raise RuntimeError(f"Dienst {domain}.{service} ist nicht mehr registriert")

    await hass.services.async_call(
        domain,
        service,
        service_data,
        context=context_factory(user_id=execution_user_id),
        blocking=True,
    )
    return True, None
