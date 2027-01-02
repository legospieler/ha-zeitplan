"""WebSocket commands for listing and managing existing automations."""
from __future__ import annotations

from datetime import date as date_type
from typing import Any, Callable

import voluptuous as vol

from homeassistant.components import websocket_api

from .access_control import automation_usage_is_allowed, profile_can
from .automation import validate_automation


def create_automation_handlers(
    data: dict[str, Any],
    *,
    persist: Callable,
    event_trigger_manager: Any,
    access_context: Callable,
    require_admin: Callable,
) -> tuple:
    """Return the handlers, bound to the state of one config entry."""

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/automation/list"})
    @websocket_api.async_response
    async def ws_automation_list(hass, connection, msg):
        profile, _areas, entity_areas, _floors, entity_floors = access_context(connection)
        if profile is None or not profile_can(profile, "view"):
            connection.send_error(msg["id"], "not_authorized", "Keine Berechtigung zum Anzeigen der Automationen")
            return
        entity_groups = data["access_control"]["entity_groups"]
        visible = []
        for item in data["automations"]:
            automation = item.to_dict()
            if automation_usage_is_allowed(
                automation, profile, entity_groups, entity_areas, entity_floors
            ):
                visible.append(automation)
        connection.send_result(msg["id"], visible)

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/automation/delete",
        vol.Required("automation_id"): str,
    })
    @websocket_api.async_response
    async def ws_automation_delete(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        existing = next((item for item in data["automations"] if item.id == msg["automation_id"]), None)
        if existing is None:
            connection.send_error(msg["id"], "not_found", "Automation nicht gefunden")
            return
        data["automations"] = [item for item in data["automations"] if item.id != msg["automation_id"]]
        await persist()
        event_trigger_manager.refresh()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/automation/toggle",
        vol.Required("automation_id"): str,
        vol.Required("enabled"): bool,
    })
    @websocket_api.async_response
    async def ws_automation_toggle(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        existing = next((item for item in data["automations"] if item.id == msg["automation_id"]), None)
        if existing is None:
            connection.send_error(msg["id"], "not_found", "Automation nicht gefunden")
            return
        payload = existing.to_dict()
        payload["enabled"] = msg["enabled"]
        data["automations"] = [validate_automation(payload) if item.id == existing.id else item for item in data["automations"]]
        await persist()
        event_trigger_manager.refresh()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/automation/exclude_occurrence",
        vol.Required("automation_id"): str,
        vol.Required("date"): str,
    })
    @websocket_api.async_response
    async def ws_automation_exclude_occurrence(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        existing = next((item for item in data["automations"] if item.id == msg["automation_id"]), None)
        if existing is None:
            connection.send_error(msg["id"], "not_found", "Automation nicht gefunden")
            return
        try:
            occurrence_date = date_type.fromisoformat(msg["date"]).isoformat()
        except (TypeError, ValueError):
            connection.send_error(msg["id"], "invalid_date", "Ungültiges Termindatum")
            return
        weekdays = set()
        for trigger in existing.triggers:
            if trigger.type in {"state", "numeric_state", "presence"}:
                weekdays.update((trigger.config or {}).get("weekdays", range(7)))
        if date_type.fromisoformat(occurrence_date).weekday() not in weekdays:
            connection.send_error(msg["id"], "not_found", "An diesem Tag ist kein Automationstermin konfiguriert")
            return
        payload = existing.to_dict()
        payload["excluded_dates"] = sorted(set(payload.get("excluded_dates", [])) | {occurrence_date})
        data["automations"] = [validate_automation(payload) if item.id == existing.id else item for item in data["automations"]]
        await persist()
        event_trigger_manager.refresh()
        connection.send_result(msg["id"], {"excluded": True, "date": occurrence_date})

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/automation/include_occurrence",
        vol.Required("automation_id"): str,
        vol.Required("date"): str,
    })
    @websocket_api.async_response
    async def ws_automation_include_occurrence(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        existing = next((item for item in data["automations"] if item.id == msg["automation_id"]), None)
        if existing is None:
            connection.send_error(msg["id"], "not_found", "Automation nicht gefunden")
            return
        try:
            occurrence_date = date_type.fromisoformat(msg["date"]).isoformat()
        except (TypeError, ValueError):
            connection.send_error(msg["id"], "invalid_date", "Ungültiges Termindatum")
            return
        payload = existing.to_dict()
        excluded = set(payload.get("excluded_dates", []))
        if occurrence_date not in excluded:
            connection.send_error(msg["id"], "not_excluded", "Dieser Automationstermin ist nicht ausgesetzt")
            return
        excluded.remove(occurrence_date)
        payload["excluded_dates"] = sorted(excluded)
        data["automations"] = [validate_automation(payload) if item.id == existing.id else item for item in data["automations"]]
        await persist()
        event_trigger_manager.refresh()
        connection.send_result(msg["id"], {"included": True, "date": occurrence_date})

    return (
        ws_automation_list,
        ws_automation_delete,
        ws_automation_toggle,
        ws_automation_exclude_occurrence,
        ws_automation_include_occurrence,
    )
