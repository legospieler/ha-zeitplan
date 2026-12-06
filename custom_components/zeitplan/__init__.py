from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from pathlib import Path
from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.const import EVENT_CORE_CONFIG_UPDATE
from homeassistant.helpers.storage import Store
from homeassistant.helpers import area_registry, device_registry, entity_registry
from homeassistant.components import websocket_api, persistent_notification
from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.http import StaticPathConfig

from .const import DOMAIN, STORAGE_KEY, STORAGE_VERSION, MAX_HISTORY
from .model import ScheduleError, async_condition_matches, condition_matches, validate_schedule
from .scheduler import ScheduleEngine

_LOGGER = logging.getLogger(__name__)
PLATFORMS: list[str] = []


async def async_setup(hass: HomeAssistant, config: dict[str, Any]) -> bool:
    hass.data.setdefault(DOMAIN, {})
    return True


def _area_data(hass: HomeAssistant) -> tuple[list[dict[str, str]], dict[str, str]]:
    """Return areas and effective area assignments for entities."""
    areas = area_registry.async_get(hass)
    entities = entity_registry.async_get(hass)
    devices = device_registry.async_get(hass)
    device_areas = {
        device.id: device.area_id
        for device in devices.devices.values()
        if device.area_id
    }
    entity_areas: dict[str, str] = {}
    for entity in entities.entities.values():
        area_id = entity.area_id or device_areas.get(entity.device_id)
        if area_id:
            entity_areas[entity.entity_id] = area_id
    area_list = [
        {"area_id": area.id, "name": area.name}
        for area in areas.areas.values()
    ]
    area_list.sort(key=lambda item: item["name"].casefold())
    return area_list, entity_areas


def _zone_list(hass: HomeAssistant) -> list[dict[str, str]]:
    return [
        {"entity_id": state.entity_id, "name": state.attributes.get("friendly_name", state.entity_id)}
        for state in hass.states.async_all("zone")
    ]


def _location_entities(hass: HomeAssistant) -> list[dict[str, str]]:
    """Person/device_tracker entities and entities exposing GPS coordinates."""
    found = []
    for state in hass.states.async_all():
        domain = state.entity_id.split(".", 1)[0]
        attrs = state.attributes
        has_coordinates = attrs.get("latitude") is not None and attrs.get("longitude") is not None
        if domain in ("person", "device_tracker") or has_coordinates:
            found.append({
                "entity_id": state.entity_id,
                "name": attrs.get("friendly_name", state.entity_id),
                "domain": domain,
            })
    return found


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    hass.data.setdefault(DOMAIN, {})
    domain_data = hass.data[DOMAIN]

    card_url = "/zeitplan/zeitplan-card.js"
    if not domain_data.get("frontend_registered"):
        card_path = Path(__file__).parent / "www" / "zeitplan-card.js"
        await hass.http.async_register_static_paths([
            StaticPathConfig(card_url, str(card_path), cache_headers=False)
        ])
        domain_data["frontend_registered"] = True
    if not domain_data.get("frontend_module_registered"):
        add_extra_js_url(hass, card_url)
        domain_data["frontend_module_registered"] = True

    store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    saved = await store.async_load() or {}
    schedules: list[dict[str, Any]] = []
    for raw in saved.get("schedules", []):
        try:
            schedules.append(validate_schedule(raw))
        except (ScheduleError, ValueError, TypeError, KeyError):
            _LOGGER.exception("Invalid stored schedule ignored: %s", raw.get("id", "?"))

    data: dict[str, Any] = {
        "store": store,
        "schedules": schedules,
        "history": saved.get("history", [])[-MAX_HISTORY:],
        "entity_locks": saved.get("entity_locks") or {},
        "engine_safety": saved.get("engine_safety") or {},
        "persist_lock": asyncio.Lock(),
        "engine": None,
    }
    domain_data[entry.entry_id] = data

    async def persist() -> None:
        async with data["persist_lock"]:
            payload = {
                "schedules": data["schedules"],
                "history": data["history"][-MAX_HISTORY:],
                "entity_locks": data["entity_locks"],
                "engine_safety": data.get("engine_safety", {}),
            }
            await store.async_save(payload)

    def log(schedule: dict[str, Any], status: str, message: str, when=None) -> None:
        from homeassistant.util import dt as dt_util
        data["history"].append({
            "at": (when or dt_util.now()).isoformat(),
            "schedule_id": schedule.get("id"),
            "name": schedule.get("name", "Zeitplan"),
            "status": status,
            "message": str(message)[:500],
        })
        data["history"] = data["history"][-MAX_HISTORY:]

    async def execute(schedule: dict[str, Any], due) -> None:
        """Evaluate once, then run each target independently and sequentially."""
        current = next((item for item in data["schedules"] if item.get("id") == schedule.get("id")), None)
        if current is None:
            return
        schedule = current
        if not schedule.get("enabled", True):
            log(schedule, "skipped", "Zeitplan deaktiviert", due)
            await persist()
            return

        condition_ok, reason = await async_condition_matches(hass, schedule.get("condition"))
        if not condition_ok:
            log(schedule, "skipped", f"Bedingung nicht erfüllt: {reason}", due)
            await persist()
            return

        ran = 0
        for index, target in enumerate(schedule["targets"], start=1):
            latest = next((item for item in data["schedules"] if item.get("id") == schedule.get("id")), None)
            if latest is None or latest is not schedule or not latest.get("enabled", True):
                log(schedule, "skipped", "Zeitplan wurde während der Ausführung geändert oder deaktiviert; Rest abgebrochen", due)
                break
            entity_id = target["entity_id"]
            if data["entity_locks"].get(entity_id, False):
                log(schedule, "skipped", f"Aktion {index}: {entity_id}: globale Entitätssperre aktiv", due)
                await persist()
                continue
            if schedule.get("entity_enabled", {}).get(entity_id, True) is False:
                log(schedule, "skipped", f"Aktion {index}: {entity_id}: Ziel in diesem Zeitplan deaktiviert", due)
                await persist()
                continue
            if hass.states.get(entity_id) is None:
                log(schedule, "error", f"Aktion {index}: {entity_id}: Entität nicht vorhanden oder nicht geladen", due)
                await persist()
                continue

            domain, service = target["service"].split(".", 1)
            service_data = dict(target.get("service_data", {}))
            service_data["entity_id"] = entity_id
            try:
                if not hass.services.has_service(domain, service):
                    raise RuntimeError(f"Dienst {domain}.{service} ist nicht mehr registriert")
                await hass.services.async_call(domain, service, service_data, blocking=True)
                ran += 1
                log(schedule, "executed", f"Aktion {index}: {entity_id}: {domain}.{service} ({target.get('value_label', '')})", due)
                await persist()
            except Exception as err:
                _LOGGER.exception("Zeitplan-Aktion fehlgeschlagen: %s / %s", schedule.get("name"), entity_id)
                log(schedule, "error", f"Aktion {index}: {entity_id}: {type(err).__name__}: {err}", due)
                await persist()
                if not target.get("continue_on_error", True):
                    log(schedule, "skipped", "Weitere Aktionen wegen continue_on_error=false abgebrochen", due)
                    break

        if ran == 0:
            log(schedule, "skipped", "Keine Zielaktion wurde ausgeführt", due)
        await persist()

    async def safety_changed(status: dict[str, Any]) -> None:
        data["engine_safety"] = dict(status)
        notification_id = f"zeitplan_safety_{entry.entry_id}"
        try:
            if status.get("paused"):
                persistent_notification.async_create(
                    hass,
                    "Die Zeitplan-Engine wurde aus Sicherheitsgründen angehalten. "
                    f"Grund: {status.get('reason') or 'Unbekannter Fehler'}. "
                    "Bitte das Ausführungsprotokoll prüfen und die Engine anschließend "
                    "über die Zeitplan-Karte manuell wiederherstellen.",
                    title="Zeitplan: Sicherheitsmodus aktiv",
                    notification_id=notification_id,
                )
            else:
                persistent_notification.async_dismiss(hass, notification_id)
        except Exception:
            _LOGGER.exception("Could not update Zeitplan safety notification")
        await persist()

    engine = ScheduleEngine(
        hass,
        schedules=lambda: data["schedules"],
        execute=execute,
        log=log,
        persist=persist,
        initial_safety_state=data.get("engine_safety"),
        safety_changed=safety_changed,
    )
    data["engine"] = engine

    def upcoming(days: int = 14) -> list[dict[str, Any]]:
        from homeassistant.util import dt as dt_util
        events = []
        for due, schedule in engine.occurrences(dt_util.now(), days):
            events.append({
                "schedule_id": schedule["id"],
                "name": schedule["name"],
                "at": due.isoformat(),
                "enabled": schedule.get("enabled", True),
                "targets": schedule["targets"],
                "condition": schedule.get("condition"),
            })
        return events

    def calendar_events(days_back: int = 45, days_forward: int = 180) -> list[dict[str, Any]]:
        """Build live occurrences and retain past occurrences from execution history."""
        from homeassistant.util import dt as dt_util
        now = dt_util.now()
        start = now - timedelta(days=days_back)
        end = now + timedelta(days=days_forward)
        execution_statuses = {"executed", "error", "skipped"}
        history = [
            item for item in data["history"]
            if item.get("status") in execution_statuses and item.get("schedule_id") and item.get("at")
        ]
        history_by_occurrence: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for item in history:
            history_by_occurrence.setdefault((item["schedule_id"], item["at"]), []).append({
                "status": item["status"], "message": item.get("message", ""),
                "at": item["at"],
            })

        events = []
        active_ids = {schedule["id"] for schedule in data["schedules"]}
        for schedule in data["schedules"]:
            for offset in range(days_back + days_forward + 1):
                day = start.date() + timedelta(days=offset)
                due = engine.due_for_day(schedule, day, include_excluded=True)
                if due is not None and start <= due <= end:
                    due_key = due.isoformat()
                    events.append({
                        "schedule_id": schedule["id"], "name": schedule["name"],
                        "at": due_key, "enabled": schedule.get("enabled", True),
                        "targets": schedule["targets"], "condition": schedule.get("condition"),
                        "time_type": schedule.get("time_type", "fixed"),
                        "offset": schedule.get("offset", 0),
                        "excluded": day.isoformat() in schedule.get("excluded_dates", []),
                        "execution_log": history_by_occurrence.get((schedule["id"], due_key), []),
                        "deleted": False,
                    })

        # A deleted series no longer produces occurrences. Reconstruct only its
        # past, actually logged occurrences; no future dates are fabricated.
        deleted_occurrences: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for item in history:
            if item["schedule_id"] in active_ids:
                continue
            due = dt_util.parse_datetime(item["at"])
            if due is None:
                continue
            due = dt_util.as_local(due)
            if start <= due <= now:
                key = (item["schedule_id"], item["at"])
                deleted_occurrences.setdefault(key, []).append({
                    "status": item["status"], "message": item.get("message", ""),
                    "at": item["at"],
                })
        for (schedule_id, at), logs in deleted_occurrences.items():
            first = next((item for item in history if item.get("schedule_id") == schedule_id and item.get("at") == at), {})
            events.append({
                "schedule_id": schedule_id, "name": first.get("name", "Gelöschter Zeitplan"),
                "at": at, "enabled": False, "targets": [], "condition": None,
                "time_type": "fixed", "offset": 0, "excluded": False,
                "execution_log": logs, "deleted": True,
            })
        return sorted(events, key=lambda event: event["at"])

    def find_conflicts(days: int = 90) -> list[dict[str, Any]]:
        events = []
        from homeassistant.util import dt as dt_util
        for due, schedule in engine.occurrences(dt_util.now(), days):
            events.append((due.isoformat(), schedule))
        by_target: dict[tuple[str, str], tuple[dict[str, Any], dict[str, Any]]] = {}
        conflicts = []
        for at, schedule in events:
            for target in schedule["targets"]:
                entity_id = target["entity_id"]
                if data["entity_locks"].get(entity_id, False) or schedule.get("entity_enabled", {}).get(entity_id, True) is False:
                    continue
                key = (at, entity_id)
                previous = by_target.get(key)
                if previous is None:
                    by_target[key] = (schedule, target)
                    continue
                previous_schedule, previous_target = previous
                if previous_schedule["id"] == schedule["id"]:
                    continue
                if (previous_target["service"], previous_target.get("service_data", {})) != (target["service"], target.get("service_data", {})):
                    conflicts.append({
                        "at": at, "entity_id": entity_id,
                        "first": previous_schedule["name"], "second": schedule["name"],
                        "first_id": previous_schedule["id"], "second_id": schedule["id"],
                    })
        return conflicts

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/list"})
    @websocket_api.async_response
    async def ws_list(hass, connection, msg):
        areas, entity_areas = _area_data(hass)
        connection.send_result(msg["id"], {
            "schedules": data["schedules"],
            "history": data["history"][-100:],
            "upcoming": upcoming(90),
            "calendar_events": calendar_events(),
            "conflicts": find_conflicts(90),
            "entity_locks": data["entity_locks"],
            "zones": _zone_list(hass),
            "predefined_entities": entry.options.get("predefined_entities", []),
            "areas": areas,
            "entity_areas": entity_areas,
            "location_entities": _location_entities(hass),
            "calendar_entities": [
                {"entity_id": state.entity_id, "name": state.attributes.get("friendly_name", state.entity_id)}
                for state in hass.states.async_all("calendar")
            ],
            "next_run": engine.next_run.isoformat() if engine.next_run else None,
            "engine_safety": engine.safety_status,
        })

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/save", vol.Required("schedule"): dict})
    @websocket_api.async_response
    async def ws_save(hass, connection, msg):
        try:
            item = validate_schedule(msg["schedule"])
            for target in item["targets"]:
                if hass.states.get(target["entity_id"]) is None:
                    raise ScheduleError(f"Zielentität {target['entity_id']} ist in Home Assistant nicht vorhanden")
                domain, service = target["service"].split(".", 1)
                if not hass.services.has_service(domain, service):
                    raise ScheduleError(f"Home-Assistant-Dienst {target['service']} ist nicht registriert")
            _validate_condition_entities(hass, item.get("condition"))
            old = next((schedule for schedule in data["schedules"] if schedule["id"] == item["id"]), None)
            if old:
                data["schedules"][data["schedules"].index(old)] = item
            else:
                data["schedules"].append(item)
            log(item, "planned", "Zeitplan gespeichert")
            for conflict in find_conflicts(90):
                if item["id"] in (conflict["first_id"], conflict["second_id"]):
                    log(item, "conflict", f"Konflikt am {conflict['at']}: {conflict['entity_id']} wird durch {conflict['first']} und {conflict['second']} unterschiedlich geschaltet")
            await persist()
            engine.reschedule()
            connection.send_result(msg["id"], item)
        except (ScheduleError, ValueError, TypeError, KeyError) as err:
            connection.send_error(msg["id"], "invalid_schedule", str(err))

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/delete", vol.Required("schedule_id"): str})
    @websocket_api.async_response
    async def ws_delete(hass, connection, msg):
        before = len(data["schedules"])
        data["schedules"] = [item for item in data["schedules"] if item.get("id") != msg["schedule_id"]]
        if len(data["schedules"]) == before:
            connection.send_error(msg["id"], "not_found", "Zeitplan nicht gefunden")
            return
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/exclude_occurrence",
        vol.Required("schedule_id"): str,
        vol.Required("date"): str,
    })
    @websocket_api.async_response
    async def ws_exclude_occurrence(hass, connection, msg):
        from datetime import date as date_type
        try:
            occurrence_date = date_type.fromisoformat(msg["date"]).isoformat()
        except (TypeError, ValueError):
            connection.send_error(msg["id"], "invalid_date", "Ungültiges Termindatum")
            return
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        if item is None:
            connection.send_error(msg["id"], "not_found", "Zeitplan nicht gefunden")
            return
        due = engine.due_for_day(item, date_type.fromisoformat(occurrence_date))
        if due is None:
            connection.send_error(msg["id"], "not_found", "An diesem Tag existiert kein Termin dieser Serie")
            return
        excluded = set(item.get("excluded_dates", []))
        excluded.add(occurrence_date)
        item["excluded_dates"] = sorted(excluded)
        log(item, "occurrence_excluded", f"Einzeltermin am {occurrence_date} aus der Serie entfernt")
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], {"excluded": True, "date": occurrence_date})

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/include_occurrence",
        vol.Required("schedule_id"): str,
        vol.Required("date"): str,
    })
    @websocket_api.async_response
    async def ws_include_occurrence(hass, connection, msg):
        from datetime import date as date_type
        try:
            occurrence_date = date_type.fromisoformat(msg["date"]).isoformat()
        except (TypeError, ValueError):
            connection.send_error(msg["id"], "invalid_date", "Ungültiges Termindatum")
            return
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        if item is None:
            connection.send_error(msg["id"], "not_found", "Zeitplan nicht gefunden")
            return
        excluded = set(item.get("excluded_dates", []))
        if occurrence_date not in excluded:
            connection.send_error(msg["id"], "not_excluded", "Dieser Termin ist nicht ausgenommen")
            return
        excluded.remove(occurrence_date)
        item["excluded_dates"] = sorted(excluded)
        log(item, "occurrence_included", f"Einzeltermin am {occurrence_date} wieder in die Serie aufgenommen")
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], {"included": True, "date": occurrence_date})

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/toggle", vol.Required("schedule_id"): str, vol.Required("enabled"): bool})
    @websocket_api.async_response
    async def ws_toggle(hass, connection, msg):
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        if item is None:
            connection.send_error(msg["id"], "not_found", "Zeitplan nicht gefunden")
            return
        item["enabled"] = msg["enabled"]
        log(item, "enabled" if item["enabled"] else "disabled", "Zeitplanstatus geändert")
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/entity_toggle", vol.Required("schedule_id"): str, vol.Required("entity_id"): str, vol.Required("enabled"): bool})
    @websocket_api.async_response
    async def ws_entity_toggle(hass, connection, msg):
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        if item is None or msg["entity_id"] not in [target["entity_id"] for target in item["targets"]]:
            connection.send_error(msg["id"], "not_found", "Zeitplan oder Zielentität nicht gefunden")
            return
        item.setdefault("entity_enabled", {})[msg["entity_id"]] = msg["enabled"]
        log(item, "entity_enabled" if msg["enabled"] else "entity_disabled", f"Ziel {msg['entity_id']} geändert")
        await persist()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/safety_resume"})
    @websocket_api.async_response
    async def ws_safety_resume(hass, connection, msg):
        if not engine.safety_status["paused"]:
            connection.send_result(msg["id"], {"resumed": False, "reason": "Engine ist nicht angehalten", "engine_safety": engine.safety_status})
            return
        resumed = await engine.async_resume()
        if resumed:
            log({"id": "engine", "name": "Zeitplan-Engine"}, "safety_resumed", "Sicherheitsmodus manuell aufgehoben; Engine wieder gestartet")
            await persist()
        connection.send_result(msg["id"], {"resumed": resumed, "engine_safety": engine.safety_status})

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/upcoming", vol.Required("days"): int})
    @websocket_api.async_response
    async def ws_upcoming(hass, connection, msg):
        connection.send_result(msg["id"], upcoming(msg["days"]))

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/entity_global_toggle", vol.Required("entity_id"): str, vol.Required("enabled"): bool})
    @websocket_api.async_response
    async def ws_entity_global_toggle(hass, connection, msg):
        if hass.states.get(msg["entity_id"]) is None:
            connection.send_error(msg["id"], "not_found", "Entität nicht gefunden")
            return
        data["entity_locks"][msg["entity_id"]] = not msg["enabled"]
        log({"id": "global", "name": "Entitätssperre"}, "entity_enabled" if msg["enabled"] else "entity_disabled", f"Globale Sperre für {msg['entity_id']} geändert")
        await persist()
        connection.send_result(msg["id"], True)

    for command in (ws_list, ws_save, ws_delete, ws_exclude_occurrence, ws_include_occurrence, ws_toggle, ws_entity_toggle, ws_upcoming, ws_entity_global_toggle, ws_safety_resume):
        websocket_api.async_register_command(hass, command)

    engine.reschedule()
    entry.async_on_unload(engine.stop)
    entry.async_on_unload(
        hass.bus.async_listen(EVENT_CORE_CONFIG_UPDATE, lambda _event: engine.reschedule())
    )
    return True


def _validate_condition_entities(hass: HomeAssistant, node: dict[str, Any] | None) -> None:
    if not node:
        return
    if node.get("operator") in ("and", "or"):
        for child in node.get("children", []):
            _validate_condition_entities(hass, child)
        return
    kind = node.get("type")
    if kind == "calendar":
        calendar_entity_id = node.get("calendar_entity_id", "")
        if not calendar_entity_id.startswith("calendar.") or hass.states.get(calendar_entity_id) is None:
            raise ScheduleError(f"Kalender-Entität {calendar_entity_id} ist nicht vorhanden")
        return
    entity_id = node["entity_id"]
    state = hass.states.get(entity_id)
    if state is None:
        raise ScheduleError(f"Bedingungsentität {entity_id} ist nicht vorhanden")
    domain = entity_id.split(".", 1)[0]
    has_coordinates = state.attributes.get("latitude") is not None and state.attributes.get("longitude") is not None
    if kind in ("home", "away", "zone") and domain not in ("person", "device_tracker") and not has_coordinates:
        raise ScheduleError(f"{entity_id} liefert keine unterstützten Standortinformationen")
    if kind == "zone":
        zone_id = node.get("zone_entity_id", "")
        if not zone_id.startswith("zone.") or hass.states.get(zone_id) is None:
            raise ScheduleError(f"Home-Assistant-Zone {zone_id} ist nicht vorhanden")


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    domain_data = hass.data.get(DOMAIN, {})
    data = domain_data.pop(entry.entry_id, None)
    if data and data.get("engine"):
        data["engine"].stop()
    active_entries = [
        key for key in domain_data
        if key not in ("frontend_registered", "frontend_module_registered")
    ]
    if not active_entries and domain_data.get("frontend_module_registered"):
        remove_extra_js_url(hass, "/zeitplan/zeitplan-card.js")
        domain_data["frontend_module_registered"] = False
    return True
