from __future__ import annotations

import asyncio
import logging
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.const import EVENT_CORE_CONFIG_UPDATE
from homeassistant.helpers.storage import Store
from homeassistant.helpers import area_registry, device_registry, entity_registry, floor_registry, label_registry
from homeassistant.helpers import config_validation as cv
from homeassistant.components import websocket_api, persistent_notification
from homeassistant.components.frontend import remove_extra_js_url
from homeassistant.components.lovelace.const import LOVELACE_DATA
from homeassistant.components.http import StaticPathConfig

from .const import DOMAIN, STORAGE_KEY, STORAGE_VERSION
from .history import normalize_history_retention_days, prune_history_entries
from .access_control import (empty_access_control, normalize_access_control, profile_for, profile_can, entity_is_allowed, schedule_is_allowed, condition_entity_ids, is_admin, automation_usage_is_allowed, can_show_all_entities)
from .security import async_execute_as_creator, get_authorized_upcoming_events
from .model import ScheduleError, _validate_condition, async_condition_matches, async_condition_report, condition_matches, resolve_label_target_action, season_matches, validate_label_entity_overrides, validate_schedule
from .scheduler import ScheduleEngine
from .armed_periods import calculate_armed_periods
from .calendar_cache import (CalendarPeriodCache, calendar_config_signature, calendar_history_signature, calendar_dependency_entity_ids, invalidate_for_config_change)
from .automation import schedule_to_automation, validate_automation, AutomationError
from .event_triggers import EventTriggerManager, EventTriggerError, validate_event_trigger
from .dispatcher import AutomationDispatcher
from .season_days import (DEFAULT_GERMAN_SEASON_DAYS, DEFAULT_ISLAMIC_SEASON_DAYS, normalize_season_days, normalize_season_settings, season_day_date, validate_season_day)

_LOGGER = logging.getLogger(__name__)
SWITCH_PLATFORM = "switch"
CALENDAR_PLATFORM = "calendar"
PLATFORMS: list[str] = [SWITCH_PLATFORM, CALENDAR_PLATFORM]


def _platforms_for_entry(entry: ConfigEntry) -> list:
    """Return enabled platforms for this config entry."""
    platforms = [SWITCH_PLATFORM]
    if entry.options.get("calendar_enabled", True):
        platforms.append(CALENDAR_PLATFORM)
    return platforms
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

CARD_RESOURCE_URL = "/zeitplan/zeitplan-card-0.7.0-beta.137.js"
LEGACY_CARD_RESOURCE_URLS = (
    "/zeitplan/zeitplan-card-0.6.2-beta.3.js",
    "/zeitplan/zeitplan-card-0.6.2-beta.2.js",
    "/zeitplan/zeitplan-card-0.6.1-beta.3.js",
    "/zeitplan/zeitplan-card-0.6.1-beta.2.js",
    "/zeitplan/zeitplan-card-0.6.1-beta.1.js",
    "/zeitplan/zeitplan-card-0.6.0.js",
    "/zeitplan/zeitplan-card-0.5.6.js",
    "/zeitplan/zeitplan-card-0.5.9.js",
    "/zeitplan/zeitplan-card-0.5.9-beta.3.js",
    "/zeitplan/zeitplan-card-0.5.9-beta.4.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.1.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.2.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.3.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.4.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.5.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.6.js",
    "/zeitplan/zeitplan-card-0.5.10-beta.7.js",
)


async def async_setup(hass: HomeAssistant, config: dict[str, Any]) -> bool:
    hass.data.setdefault(DOMAIN, {})
    return True


async def _async_register_lovelace_resource(hass: HomeAssistant) -> None:
    """Register the bundled card as a dashboard resource before Lovelace renders it."""
    # Remove obsolete early-loaded modules from previous releases. Those URLs use
    # extra_module_url, whose parallel startup loading can race Lovelace's registry.
    for legacy_url in (*LEGACY_CARD_RESOURCE_URLS, CARD_RESOURCE_URL):
        try:
            remove_extra_js_url(hass, legacy_url)
        except KeyError:
            pass

    lovelace = hass.data.get(LOVELACE_DATA)
    resources = getattr(lovelace, "resources", None) if lovelace is not None else None
    if resources is None or not hasattr(resources, "async_create_item"):
        _LOGGER.warning(
            "ZeitPlan cards are not registered automatically because Lovelace "
            "resources are YAML-managed. Add %s as a JavaScript module under "
            "lovelace: resources in configuration.yaml.",
            CARD_RESOURCE_URL,
        )
        return

    # ResourceStorageCollection loads lazily. Ensure existing resources are loaded
    # before checking or creating an entry, otherwise an early create can overwrite
    # the user's saved resource collection.
    await resources.async_get_info()
    existing = list(resources.async_items())
    current = next(
        (
            item for item in existing
            if item.get("url", "").startswith("/zeitplan/zeitplan-card-")
        ),
        None,
    )
    if current is None:
        await resources.async_create_item(
            {"res_type": "module", "url": CARD_RESOURCE_URL}
        )
        _LOGGER.info("Registered ZeitPlan Lovelace resource: %s", CARD_RESOURCE_URL)
    elif current.get("url") != CARD_RESOURCE_URL or current.get("res_type") != "module":
        await resources.async_update_item(
            current["id"], {"res_type": "module", "url": CARD_RESOURCE_URL}
        )
        _LOGGER.info("Updated ZeitPlan Lovelace resource: %s", CARD_RESOURCE_URL)


def _device_entries_by_id(hass: HomeAssistant, device_ids: set[str]) -> dict[str, Any]:
    """Resolve referenced devices through the supported registry lookup API."""
    registry = device_registry.async_get(hass)
    return {
        device_id: device
        for device_id in device_ids
        if (
            device := registry.async_get(device_id, include_child_devices=False)
        ) is not None
    }


def _area_data(hass: HomeAssistant) -> tuple[list[dict[str, str]], dict[str, str]]:
    """Return areas and effective area assignments for entities."""
    areas = area_registry.async_get(hass)
    entities = entity_registry.async_get(hass)
    device_entries = _device_entries_by_id(
        hass, {entry.device_id for entry in entities.entities.values() if entry.device_id}
    )
    device_areas = {
        device_id: device.area_id
        for device_id, device in device_entries.items()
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


def _floor_data(hass: HomeAssistant) -> tuple[list[dict[str, str]], dict[str, str]]:
    """Return Home Assistant floors and each entity's effective floor."""
    floors = floor_registry.async_get(hass)
    areas = area_registry.async_get(hass)
    entities = entity_registry.async_get(hass)
    device_entries = _device_entries_by_id(
        hass, {entry.device_id for entry in entities.entities.values() if entry.device_id}
    )
    device_areas = {
        device_id: device.area_id
        for device_id, device in device_entries.items()
        if device.area_id
    }
    area_floors = {
        area.id: area.floor_id
        for area in areas.areas.values()
        if area.floor_id
    }
    entity_floors: dict[str, str] = {}
    for entity in entities.entities.values():
        area_id = entity.area_id or device_areas.get(entity.device_id)
        floor_id = area_floors.get(area_id)
        if floor_id:
            entity_floors[entity.entity_id] = floor_id
    floor_list = [
        {"floor_id": floor.floor_id, "name": floor.name}
        for floor in floors.async_list_floors()
    ]
    floor_list.sort(key=lambda item: item["name"].casefold())
    return floor_list, entity_floors


def _build_label_data(hass: HomeAssistant) -> tuple[list[dict[str, str]], dict[str, list[str]]]:
    """Build effective label assignments once from Home Assistant registries."""
    labels = label_registry.async_get(hass)
    areas = area_registry.async_get(hass)
    devices = device_registry.async_get(hass)
    entities = entity_registry.async_get(hass)

    # Iterate devices through the supported config-entry API, not the deprecated mapping.
    device_entries = {}
    for config_entry in hass.config_entries.async_entries():
        for device in device_registry.async_entries_for_config_entry(devices, config_entry.entry_id):
            device_entries[device.id] = device

    label_list = [
        {"label_id": item.label_id, "name": item.name}
        for item in labels.labels.values()
    ]
    label_list.sort(key=lambda item: item["name"].casefold())
    area_labels = {item.id: set(item.labels) for item in areas.areas.values()}
    entity_labels: dict[str, list[str]] = {}
    for entity in entities.entities.values():
        assigned = set(entity.labels)
        device = device_entries.get(entity.device_id) if entity.device_id else None
        if device:
            assigned.update(device.labels)
        area_id = entity.area_id or (device.area_id if device else None)
        if area_id:
            assigned.update(area_labels.get(area_id, set()))
        if assigned:
            entity_labels[entity.entity_id] = sorted(assigned)
    return label_list, entity_labels


def _get_cached_label_data(hass: HomeAssistant, cache: dict[str, Any]) -> tuple[list[dict[str, str]], dict[str, list[str]]]:
    """Return cached labels, rebuilding only after a registry change."""
    if cache.get("value") is None:
        cache["value"] = _build_label_data(hass)
    return cache["value"]


def _invalidate_label_cache(cache: dict[str, Any]) -> None:
    """Invalidate the effective-label snapshot after a registry update."""
    cache["value"] = None


def _schedule_targets_entity(
    hass: HomeAssistant,
    cache: dict[str, Any],
    schedule: dict[str, Any],
    entity_id: str,
) -> bool:
    """Return whether an active entity is a direct or current label target."""
    if hass.states.get(entity_id) is None:
        return False

    effective_labels = None
    for target in schedule.get("targets", []):
        if not isinstance(target, dict):
            continue
        if target.get("entity_id") == entity_id:
            return True

        label_id = target.get("label_id")
        if not isinstance(label_id, str) or not label_id:
            continue
        if effective_labels is None:
            _labels, effective_labels = _get_cached_label_data(hass, cache)
        if label_id in effective_labels.get(entity_id, []):
            return True

    return False


def _register_label_cache_listeners(hass: HomeAssistant, entry: ConfigEntry, cache: dict[str, Any]) -> None:
    """Invalidate effective label data for every registry that can change inheritance."""
    @callback
    def invalidate_label_cache(_event) -> None:
        _invalidate_label_cache(cache)

    for registry_event in (
        label_registry.EVENT_LABEL_REGISTRY_UPDATED,
        entity_registry.EVENT_ENTITY_REGISTRY_UPDATED,
        device_registry.EVENT_DEVICE_REGISTRY_UPDATED,
        area_registry.EVENT_AREA_REGISTRY_UPDATED,
    ):
        entry.async_on_unload(hass.bus.async_listen(registry_event, invalidate_label_cache))

def _register_runtime_cleanup(
    entry: ConfigEntry,
    engine: ScheduleEngine,
    unsubscribe_history_prune,
    unsubscribe_core_config,
) -> None:
    """Attach runtime cleanup to the ConfigEntry unload lifecycle exactly once."""
    entry.async_on_unload(unsubscribe_history_prune)
    entry.async_on_unload(engine.stop)
    entry.async_on_unload(unsubscribe_core_config)


def _entity_catalogue(hass: HomeAssistant, areas: dict[str, str], floors: dict[str, str], labels: dict[str, list[str]] | None = None) -> list[dict[str, Any]]:
    """Build the central catalogue from Home Assistant's entity registry."""
    registry = entity_registry.async_get(hass)
    registry_devices = _device_entries_by_id(
        hass, {entry.device_id for entry in registry.entities.values() if entry.device_id}
    )
    result = []
    for entry in registry.entities.values():
        state = hass.states.get(entry.entity_id)
        device = registry_devices.get(entry.device_id) if entry.device_id else None
        result.append({
            "entity_id": entry.entity_id,
            "name": state.attributes.get("friendly_name", entry.entity_id) if state else entry.entity_id,
            "domain": entry.domain,
            "device_id": entry.device_id,
            "device_name": (device.name_by_user or device.name) if device else None,
            "manufacturer": device.manufacturer if device else None,
            "model": device.model if device else None,
            "area_id": areas.get(entry.entity_id),
            "floor_id": floors.get(entry.entity_id),
            "labels": (labels or {}).get(entry.entity_id, []),
        })
    return sorted(result, key=lambda item: (item["domain"], item["name"].casefold()))


def _zone_list(hass: HomeAssistant, allowed_entities: set[str] | None = None) -> list[dict[str, str]]:
    return [
        {"entity_id": state.entity_id, "name": state.attributes.get("friendly_name", state.entity_id)}
        for state in hass.states.async_all("zone")
        if allowed_entities is None or state.entity_id in allowed_entities
    ]


def _location_entities(
    hass: HomeAssistant,
    allowed_device_trackers: list[str] | None = None,
    allowed_entities: set[str] | None = None,
) -> list[dict[str, str]]:
    """Return only persons and trackers within the caller's effective scope."""
    allowed_trackers = None if allowed_device_trackers is None else set(allowed_device_trackers)
    found = []
    for state in hass.states.async_all():
        domain = state.entity_id.split(".", 1)[0]
        if domain == "person":
            if allowed_entities is not None and state.entity_id not in allowed_entities:
                continue
        elif domain == "device_tracker":
            if allowed_trackers is not None and state.entity_id not in allowed_trackers:
                continue
            if allowed_entities is not None and state.entity_id not in allowed_entities:
                continue
        else:
            continue
        found.append({
            "entity_id": state.entity_id,
            "name": state.attributes.get("friendly_name", state.entity_id),
            "domain": domain,
        })
    return sorted(found, key=lambda item: item["name"].casefold())


def _register_websocket_dispatchers(hass: HomeAssistant, handlers: dict[str, Any]) -> None:
    """Register stable WebSocket dispatchers once; resolve the live entry per call."""
    for command_handler in handlers.values():
        command = command_handler._ws_command
        schema = command_handler._ws_schema

        def dispatch_factory(command_name: str, command_schema):
            def dispatch(ws_hass, connection, msg):
                current_domain_data = ws_hass.data.get(DOMAIN, {})
                active_handlers = [
                    entry_data.get("websocket_handlers", {}).get(command_name)
                    for entry_id, entry_data in current_domain_data.items()
                    if isinstance(entry_data, dict) and entry_data.get("websocket_active")
                ]
                active_handlers = [handler for handler in active_handlers if handler is not None]
                if len(active_handlers) != 1:
                    connection.send_error(
                        msg["id"], "not_loaded",
                        "Die Zeitplan-Integration ist derzeit nicht geladen",
                    )
                    return
                active_handlers[0](ws_hass, connection, msg)

            # Home Assistant uses False as the schema marker for commands that
            # only require the base "type" field. Do not redecorate the dispatcher:
            # websocket_command(False) attempts to access False.validators.
            # async_register_command reads these two attributes directly.
            dispatch._ws_command = command_name
            dispatch._ws_schema = command_schema
            return dispatch

        websocket_api.async_register_command(hass, dispatch_factory(command, schema))

async def async_reload_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Reload the integration after an options change."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    entry.async_on_unload(entry.add_update_listener(async_reload_entry))
    hass.data.setdefault(DOMAIN, {})
    domain_data = hass.data[DOMAIN]

    www_path = Path(__file__).parent / "www"
    card_url = CARD_RESOURCE_URL
    if not domain_data.get("frontend_registered"):
        card_path = www_path / "zeitplan-card.js"
        await hass.http.async_register_static_paths([
            StaticPathConfig(card_url, str(card_path), cache_headers=False),
        ])
        domain_data["frontend_registered"] = True

    # Translation paths have their own registration flag. Older releases already
    # set frontend_registered before these paths existed, so sharing that flag
    # would skip translation registration after an in-place integration update.
    if not domain_data.get("translations_registered"):
        await hass.http.async_register_static_paths([
            StaticPathConfig(
                "/zeitplan/translations/de.json",
                str(www_path / "translations" / "de.json"),
                cache_headers=False,
            ),
            StaticPathConfig(
                "/zeitplan/translations/en.json",
                str(www_path / "translations" / "en.json"),
                cache_headers=False,
            ),
        ])
        domain_data["translations_registered"] = True

    await _async_register_lovelace_resource(hass)

    store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    saved = await store.async_load() or {}
    schedules: list[dict[str, Any]] = []
    for raw in saved.get("schedules", []):
        try:
            schedules.append(validate_schedule(raw))
        except (ScheduleError, ValueError, TypeError, KeyError):
            _LOGGER.exception("Invalid stored schedule ignored: %s", raw.get("id", "?"))

    season_days = normalize_season_days(saved.get("season_days"))
    catalogue_version = int(saved.get("season_catalogue_version", 0) or 0)
    if catalogue_version < 2:
        existing_ids = {item["id"] for item in season_days}
        season_days.extend(dict(item) for item in DEFAULT_ISLAMIC_SEASON_DAYS if item["id"] not in existing_ids)
    if catalogue_version < 3:
        existing_ids = {item["id"] for item in season_days}
        season_days.extend(dict(item) for item in DEFAULT_GERMAN_SEASON_DAYS if item["id"] not in existing_ids)
    catalogue_migrated = catalogue_version < 3

    automations = []
    used_automation_ids = {item["id"] for item in schedules}
    for raw in saved.get("automations", []):
        try:
            automation = validate_automation(raw)
            normalized_payload = automation.to_dict()
            for stored_action in normalized_payload["actions"]:
                stored_target = stored_action.get("config", {}).get("target")
                if isinstance(stored_target, dict) and stored_target.get("label_id"):
                    try:
                        stored_target.update(validate_label_entity_overrides(stored_target))
                    except ScheduleError as err:
                        raise AutomationError(str(err)) from err
            automation = validate_automation(normalized_payload)
            if automation.id in used_automation_ids:
                raise AutomationError(f"Duplicate automation ID: {automation.id}")
            used_automation_ids.add(automation.id)
            if automation.automation_type != "event":
                raise AutomationError("Only event automations are supported by this trigger provider")
            if automation.source.get("kind") != "native_event" or not isinstance(automation.source.get("created_by"), str):
                raise AutomationError("Stored event automation has invalid creator metadata")
            for trigger in automation.triggers:
                validate_event_trigger(trigger.type, trigger.config)
            _validate_condition(automation.conditions, season_day_ids={item["id"] for item in season_days})
            automations.append(automation)
        except (AutomationError, EventTriggerError, ScheduleError, ValueError, TypeError, KeyError):
            _LOGGER.exception("Invalid stored event automation ignored: %s", raw.get("id", "?") if isinstance(raw, dict) else "?")
    data: dict[str, Any] = {
        "store": store,
        "schedules": schedules,
        "automations": automations,
        "history": saved.get("history", []),
        "execution_limits": saved.get("execution_limits") or {},
        "history_retention_days": normalize_history_retention_days(saved.get("history_retention_days", 90)),
        "entity_locks": saved.get("entity_locks") or {},
        "engine_safety": saved.get("engine_safety") or {},
        "season_days": season_days,
        "season_settings": normalize_season_settings(saved.get("season_settings")),
        "season_catalogue_version": 3,
        "access_control": normalize_access_control(saved.get("access_control")),
        "roles_enabled": bool(saved.get("roles_enabled", False)),
        "persist_lock": asyncio.Lock(),
        "engine": None,
        "label_cache": {"value": None},
    }
    domain_data[entry.entry_id] = data

    _register_label_cache_listeners(hass, entry, data["label_cache"])

    data["calendar_period_cache"] = CalendarPeriodCache()
    data["calendar_dependency_entities"] = set()
    data["calendar_dependency_unsub"] = None
    data["calendar_config_signature"] = calendar_config_signature(
        data["schedules"],
        [item.to_dict() for item in data["automations"]],
        data["season_days"],
        data["season_settings"],
    )
    data["calendar_history_signature"] = calendar_history_signature(data["history"])

    from homeassistant.helpers.event import async_track_state_change_event

    def refresh_calendar_dependency_listener() -> None:
        entity_ids = calendar_dependency_entity_ids(
            data["schedules"],
            [item.to_dict() for item in data["automations"]],
        )
        if entity_ids == data["calendar_dependency_entities"]:
            return
        unsubscribe = data.get("calendar_dependency_unsub")
        if unsubscribe is not None:
            unsubscribe()
        data["calendar_dependency_entities"] = entity_ids
        data["calendar_dependency_unsub"] = (
            async_track_state_change_event(
                hass, entity_ids, handle_calendar_dependency_change
            )
            if entity_ids else None
        )

    @callback
    def handle_calendar_dependency_change(event: Any) -> None:
        entity_id = event.data.get("entity_id")
        if isinstance(entity_id, str):
            data["calendar_period_cache"].invalidate_for_dependency(
                entity_id, data["calendar_dependency_entities"]
            )

    def unload_calendar_dependency_listener() -> None:
        unsubscribe = data.get("calendar_dependency_unsub")
        if unsubscribe is not None:
            unsubscribe()
            data["calendar_dependency_unsub"] = None
        data["calendar_dependency_entities"] = set()

    refresh_calendar_dependency_listener()
    entry.async_on_unload(unload_calendar_dependency_listener)

    async def persist() -> None:
        async with data["persist_lock"]:
            payload = {
                "schedules": data["schedules"],
                "automations": [item.to_dict() for item in data["automations"]],
                "history": data["history"],
                "execution_limits": data["execution_limits"],
                "history_retention_days": data["history_retention_days"],
                "entity_locks": data["entity_locks"],
                "engine_safety": data.get("engine_safety", {}),
                "season_days": data["season_days"],
                "season_settings": data["season_settings"],
                "season_catalogue_version": data["season_catalogue_version"],
                "access_control": data["access_control"],
                "roles_enabled": data["roles_enabled"],
            }
            await store.async_save(payload)
            current_signature = calendar_config_signature(
                data["schedules"],
                [item.to_dict() for item in data["automations"]],
                data["season_days"],
                data["season_settings"],
            )
            config_changed = invalidate_for_config_change(
                data["calendar_period_cache"],
                data["calendar_config_signature"],
                current_signature,
            )
            if config_changed:
                data["calendar_config_signature"] = current_signature
                refresh_calendar_dependency_listener()

            current_history_signature = calendar_history_signature(data["history"])
            history_changed = (
                current_history_signature != data["calendar_history_signature"]
            )
            if history_changed:
                data["calendar_history_signature"] = current_history_signature

            # Native calendar snapshots depend on schedule configuration and
            # execution history, not on unrelated persisted settings.
            if config_changed or history_changed:
                hass.bus.async_fire("zeitplan_calendar_updated")

    pruned_history = prune_history_entries(data["history"], data["history_retention_days"])
    history_was_pruned = len(pruned_history) != len(data["history"])
    data["history"] = pruned_history
    if catalogue_migrated or history_was_pruned:
        await persist()

    def access_context(connection):
        areas, entity_areas = _area_data(hass)
        floors, entity_floors = _floor_data(hass)
        profile = profile_for(connection, data["access_control"], data["roles_enabled"])
        return profile, areas, entity_areas, floors, entity_floors

    def can_use_schedule(connection, schedule):
        profile, _areas, entity_areas, _floors, entity_floors = access_context(connection)
        return schedule_is_allowed(
            schedule, profile, data["access_control"]["entity_groups"],
            entity_areas, entity_floors,
        )

    def require_admin(connection, msg_id) -> bool:
        if is_admin(connection):
            return True
        connection.send_error(msg_id, "not_authorized", "Diese Funktion ist nur für Administratoren verfügbar")
        return False


    def active_season_days() -> list[dict[str, Any]]:
        settings = data["season_settings"]
        # User-defined entries are independent of the optional religious calendars.
        # Disabling both calendars hides only built-in Christian/Islamic entries.
        return [
            item for item in data["season_days"]
            if item.get("calendar") == "custom"
            or (item.get("calendar", "christian") == "christian" and settings["christian_enabled"])
            or (item.get("calendar") == "islamic" and settings["islamic_enabled"])
            or (item.get("calendar") == "german" and settings["german_enabled"])
        ]

    def season_preview() -> list[dict[str, Any]]:
        from homeassistant.util import dt as dt_util
        today = dt_util.now().date()
        result = []
        for item in active_season_days():
            for year in range(today.year, today.year + 4):
                try:
                    occurrence = season_day_date(item, year, data["season_settings"])
                except (ValueError, TypeError, OverflowError):
                    continue
                if occurrence >= today:
                    result.append({"id": item["id"], "name": item["name"], "date": occurrence.isoformat(), "calendar": item.get("calendar", "custom")})
                    break
        return sorted(result, key=lambda item: item["date"])

    from homeassistant.helpers.event import async_track_time_interval

    @callback
    def prune_history_periodically(_now) -> None:
        previous_count = len(data["history"])
        data["history"] = prune_history_entries(data["history"], data["history_retention_days"])
        if len(data["history"]) != previous_count:
            hass.async_create_task(persist())

    data["unsub_history_prune"] = async_track_time_interval(
        hass, prune_history_periodically, timedelta(hours=1)
    )

    def log(schedule: dict[str, Any], status: str, message: str, when=None, user=None, event_type=None, entity_id=None, label_id=None) -> None:
        from homeassistant.util import dt as dt_util
        actor = user or {}
        entity_ids = {target.get("entity_id") for target in schedule.get("targets", []) if isinstance(target.get("entity_id"), str)}
        entity_ids.update(condition_entity_ids(schedule.get("condition")))
        if isinstance(entity_id, str):
            entity_ids.add(entity_id)
        entry = {
            "at": (when or dt_util.now()).isoformat(),
            "schedule_id": schedule.get("id"),
            "name": schedule.get("name", "Zeitplan"),
            "status": status,
            "event_type": event_type or ("audit" if user else "execution"),
            "message": str(message)[:500],
            "user_id": actor.get("id"),
            "user_name": actor.get("name"),
            "entity_ids": sorted(entity_ids),
        }
        if isinstance(entity_id, str):
            entry["entity_id"] = entity_id
        if isinstance(label_id, str):
            entry["label_id"] = label_id
        data["history"].append(entry)
        data["history"] = prune_history_entries(data["history"], data["history_retention_days"])

    async def execute_legacy_actions(schedule: dict[str, Any], due, abort_event=None) -> bool:
        """Run legacy targets after the shared dispatcher approved the automation."""
        current = next((item for item in data["schedules"] if item.get("id") == schedule.get("id")), None)
        if current is None:
            return False
        schedule = current
        if not schedule.get("enabled", True):
            log(schedule, "skipped", "Zeitplan deaktiviert", due)
            await persist()
            return False

        # Resolve label targets at execution time so newly assigned entities are included.
        # The registry snapshot is cached and invalidated by HA registry update events.
        expanded_targets: list[dict[str, Any]] = []
        _labels, effective_entity_labels = _get_cached_label_data(hass, data["label_cache"])
        for configured_target in schedule["targets"]:
            label_id = configured_target.get("label_id")
            if label_id:
                excluded_entity_ids = set(configured_target.get("excluded_entity_ids", []))
                matching_ids = sorted(
                    entity_id for entity_id, assigned_labels in effective_entity_labels.items()
                    if label_id in assigned_labels and entity_id not in excluded_entity_ids
                    and hass.states.get(entity_id) is not None
                )
                if not matching_ids:
                    log(schedule, "skipped", f"Label {label_id}: keine aktiven Entitäten zugeordnet", due, label_id=label_id)
                    continue
                if len(matching_ids) > 500:
                    log(schedule, "error", f"Label {label_id}: {len(matching_ids)} Entitäten überschreiten das Sicherheitslimit von 500", due, label_id=label_id)
                    continue
                for entity_id in matching_ids:
                    # Legacy label schedules retain their original generic on/off action.
                    expanded_targets.append(
                        resolve_label_target_action(configured_target, entity_id)
                    )
            else:
                expanded_targets.append(configured_target)

        ran = 0
        for index, target in enumerate(expanded_targets, start=1):
            if abort_event is not None and abort_event.is_set():
                for remaining in expanded_targets[index - 1:]:
                    remaining_id = remaining.get('entity_id')
                    log(schedule, 'aborted', f'{remaining_id}: Ausführung kontrolliert abgebrochen', due, entity_id=remaining_id, label_id=remaining.get('label_id'))
                break
            latest = next((item for item in data["schedules"] if item.get("id") == schedule.get("id")), None)
            if latest is None or latest is not schedule or not latest.get("enabled", True):
                for remaining in expanded_targets[index - 1:]:
                    remaining_id = remaining.get("entity_id")
                    log(
                        schedule, "skipped",
                        f"{remaining_id}: Zeitplan während der Ausführung geändert oder deaktiviert",
                        due, entity_id=remaining_id, label_id=remaining.get("label_id"),
                    )
                break
            entity_id = target["entity_id"]
            if data["entity_locks"].get(entity_id, False):
                log(schedule, "skipped", f"Aktion {index}: {entity_id}: globale Entitätssperre aktiv", due, entity_id=entity_id, label_id=target.get("label_id"))
                await persist()
                continue
            if schedule.get("entity_enabled", {}).get(entity_id, True) is False:
                log(schedule, "skipped", f"Aktion {index}: {entity_id}: Ziel in diesem Zeitplan deaktiviert", due, entity_id=entity_id, label_id=target.get("label_id"))
                await persist()
                continue
            if hass.states.get(entity_id) is None:
                log(schedule, "error", f"Aktion {index}: {entity_id}: Entität nicht vorhanden oder nicht geladen", due, entity_id=entity_id, label_id=target.get("label_id"))
                await persist()
                continue

            if target.get("_no_action"):
                log(
                    schedule, "skipped",
                    f"Aktion {index}: {entity_id}: {target.get('_skip_reason', 'Keine Aktion')}",
                    due, entity_id=entity_id, label_id=target.get("label_id"),
                )
                await persist()
                continue

            domain, service = target["service"].split(".", 1)
            service_data = dict(target.get("service_data", {}))
            service_data["entity_id"] = entity_id
            try:
                executed, denial_reason = await async_execute_as_creator(
                    hass, schedule, entity_id, domain, service, service_data, Context, POLICY_CONTROL
                )
                if not executed:
                    log(schedule, "skipped", f"Aktion {index}: {denial_reason}", due, entity_id=entity_id, label_id=target.get("label_id"))
                    await persist()
                    continue
                ran += 1
                log(schedule, "executed", f"Aktion {index}: {entity_id}: {domain}.{service} ({target.get('value_label', '')})", due, entity_id=entity_id, label_id=target.get("label_id"))
                await persist()
            except Exception as err:
                _LOGGER.exception("Zeitplan-Aktion fehlgeschlagen: %s / %s", schedule.get("name"), entity_id)
                log(schedule, "error", f"Aktion {index}: {entity_id}: {type(err).__name__}: {err}", due, entity_id=entity_id, label_id=target.get("label_id"))
                await persist()
                if not target.get("continue_on_error", True):
                    for remaining in expanded_targets[index:]:
                        remaining_id = remaining.get("entity_id")
                        log(
                            schedule, "skipped",
                            f"{remaining_id}: wegen vorherigem Fehler und continue_on_error=false nicht ausgeführt",
                            due, entity_id=remaining_id, label_id=remaining.get("label_id"),
                        )
                    break

        if ran == 0:
            log(schedule, "skipped", "Keine Zielaktion wurde ausgeführt", due)
        await persist()
        return ran > 0

    def resolve_automation(automation_id: str):
        native = next((item for item in data["automations"] if item.id == automation_id), None)
        if native is not None:
            return native
        current = next(
            (item for item in data["schedules"] if item.get("id") == automation_id),
            None,
        )
        return schedule_to_automation(current) if current is not None else None

    async def evaluate_automation_conditions(automation, triggered_at):
        return await async_condition_matches(
            hass,
            automation.conditions,
            triggered_at,
            season_days=data["season_days"],
            season_settings=data["season_settings"],
        )

    async def execute_automation_actions(automation, trigger_id, triggered_at, payload):
        if automation.source.get("kind") == "native_event":
            creator_schedule = {"created_by": automation.source.get("created_by")}
            audit_context = {"id": automation.id, "name": automation.name, "targets": []}
            trigger = next((item for item in automation.triggers if item.id == trigger_id), None)
            trigger_config = trigger.config if trigger is not None else {}
            entity_id = payload.get("entity_id")
            entity_state = hass.states.get(entity_id) if isinstance(entity_id, str) else None
            entity_name = (
                entity_state.attributes.get("friendly_name", entity_id)
                if entity_state is not None else entity_id or "Unbekannte Entität"
            )
            trigger_description = "Ereignisauslöser wurde erkannt"
            trigger_type = trigger.type if trigger is not None else payload.get("trigger_type")
            if trigger_type == "state":
                trigger_description = (
                    f"Zustandsänderung bei {entity_name}: "
                    f"{payload.get('from_state', '?')} → {payload.get('to_state', '?')}"
                )
            elif trigger_type == "numeric_state":
                direction = "überschritt" if "above" in trigger_config else "unterschritt"
                threshold = trigger_config.get("above", trigger_config.get("below", "?"))
                trigger_description = f"{entity_name} {direction} den Grenzwert {threshold}"
            elif trigger_type == "presence":
                presence_event = trigger_config.get("event")
                if presence_event == "arrival":
                    trigger_description = f"{entity_name} kam nach Hause"
                elif presence_event == "departure":
                    trigger_description = f"{entity_name} verließ das Zuhause"
                elif presence_event == "enter_zone":
                    trigger_description = f"{entity_name} betrat die Zone {payload.get('zone_name') or payload.get('zone_entity_id') or 'unbekannt'}"
                elif presence_event == "leave_zone":
                    trigger_description = f"{entity_name} verließ die Zone {payload.get('zone_name') or payload.get('zone_entity_id') or 'unbekannt'}"
            log(
                audit_context, "executed", f"Auslöser: {trigger_description}",
                triggered_at, entity_id=entity_id if isinstance(entity_id, str) else None,
            )
            await persist()
            ran = 0
            for index, action in enumerate(automation.actions, start=1):
                abort_event = payload.get("_abort_event")
                if abort_event is not None and abort_event.is_set():
                    break
                if action.type != "service":
                    raise RuntimeError(f"Nicht unterstützter Aktionstyp: {action.type}")
                config = action.config
                target = config.get("target")
                if target is None:
                    # Backward compatibility for automations saved by 0.7.0b1.
                    target = {
                        "entity_id": config["entity_id"],
                        "service": f"{config['domain']}.{config['service']}",
                        "service_data": config.get("service_data", {}),
                    }
                label_id = target.get("label_id")
                if label_id:
                    _labels, entity_labels = _get_cached_label_data(hass, data["label_cache"])
                    excluded_entity_ids = set(target.get("excluded_entity_ids", []))
                    matching_ids = sorted(entity_id for entity_id, assigned in entity_labels.items()
                                          if label_id in assigned and entity_id not in excluded_entity_ids
                                          and hass.states.get(entity_id) is not None)
                    if len(matching_ids) > 500:
                        raise RuntimeError(f"Label {label_id} überschreitet das Sicherheitslimit von 500 Entitäten")
                    expanded_targets = [resolve_label_target_action(target, entity_id) for entity_id in matching_ids]
                else:
                    expanded_targets = [target]
                for resolved in expanded_targets:
                    if abort_event is not None and abort_event.is_set():
                        break
                    entity_id = resolved.get("entity_id")
                    if resolved.get("_no_action"):
                        log(audit_context, "skipped", f"Ereignisaktion {index}: {entity_id}: {resolved.get('_skip_reason', 'Keine Aktion für diesen Entitätstyp')}", triggered_at, entity_id=entity_id, label_id=label_id)
                        continue
                    service_name = resolved.get("service")
                    if not isinstance(entity_id, str) or not isinstance(service_name, str) or "." not in service_name:
                        raise RuntimeError("Aktionsziel oder Dienst ist ungültig")
                    domain, service = service_name.split(".", 1)
                    service_data = dict(resolved.get("service_data", {}))
                    service_data["entity_id"] = entity_id
                    try:
                        executed, denial_reason = await async_execute_as_creator(
                            hass, creator_schedule, entity_id, domain, service,
                            service_data, Context, "control",
                        )
                        if not executed:
                            raise PermissionError(denial_reason or "Aktion nicht berechtigt")
                        ran += 1
                        log(audit_context, "executed", f"Ereignisaktion {index}: {entity_id}: {domain}.{service}", triggered_at, entity_id=entity_id, label_id=label_id)
                        await persist()
                    except Exception as err:
                        log(audit_context, "error", f"Ereignisaktion {index}: {entity_id}: {type(err).__name__}: {err}", triggered_at, entity_id=entity_id, label_id=label_id)
                        await persist()
                        if not config.get("continue_on_error", False):
                            raise
            return ran > 0
        schedule_id = automation.source.get("schedule_id")
        current = next(
            (item for item in data["schedules"] if item.get("id") == schedule_id),
            None,
        )
        if current is None:
            return False
        return await execute_legacy_actions(current, triggered_at, payload.get("_abort_event"))

    async def log_dispatch(automation_id, status, message, triggered_at):
        current = next(
            (item for item in data["schedules"] if item.get("id") == automation_id),
            None,
        )
        if current is None:
            native = next((item for item in data["automations"] if item.id == automation_id), None)
            current = {"id": automation_id, "name": native.name if native else automation_id, "targets": []}
        log(current, status, message, triggered_at)
        await persist()

    dispatcher = AutomationDispatcher(
        resolve_automation=resolve_automation,
        evaluate_conditions=evaluate_automation_conditions,
        execute_actions=execute_automation_actions,
        log=log_dispatch,
        max_concurrent=1,
        execution_limits=data["execution_limits"],
        persist_execution_limits=persist,
    )
    data["dispatcher"] = dispatcher
    entry.async_on_unload(dispatcher.stop)

    from homeassistant.helpers.event import async_track_state_change_event
    from homeassistant.util import dt as dt_util

    event_trigger_manager = EventTriggerManager(
        get_automations=lambda: data["automations"],
        dispatch=dispatcher.async_dispatch,
        subscribe=lambda entity_ids, callback: async_track_state_change_event(
            hass, entity_ids, callback
        ),
        get_state=hass.states.get,
        zone_lookup=hass.states.get,
        now=dt_util.now,
    )
    data["event_trigger_manager"] = event_trigger_manager
    event_trigger_manager.start()
    entry.async_on_unload(event_trigger_manager.stop)

    async def execute(schedule: dict[str, Any], due) -> None:
        """Route legacy time occurrences through the shared automation dispatcher."""
        # Validate the adapter representation before dispatching. The dispatcher
        # resolves the latest stored definition again after acquiring its lock.
        definition = schedule_to_automation(schedule)
        await dispatcher.async_dispatch(
            definition.id,
            f"{definition.id}:time",
            due,
            {"source": "legacy_schedule"},
        )

    async def safety_changed(status: dict[str, Any]) -> None:
        data["engine_safety"] = dict(status)
        notification_id = f"zeitplan_safety_{entry.entry_id}"
        try:
            if status.get("paused"):
                persistent_notification.async_create(
                    hass,
                    "Die Ausführung wurde aus Sicherheitsgründen angehalten. "
                    f"Grund: {status.get('reason') or 'Unbekannter Fehler'}. "
                    "Bitte das Ausführungsprotokoll prüfen und die Ausführung anschließend "
                    "über die Zeitplan-Karte manuell fortsetzen.",
                    title="Zeitplan: Ausführung angehalten",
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
        season_days=active_season_days,
        season_settings=lambda: data["season_settings"],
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

    def calendar_events(
        days_back: int = 45,
        days_forward: int = 180,
        start_at: datetime | None = None,
        end_at: datetime | None = None,
    ) -> list[dict[str, Any]]:
        """Build only occurrences inside the requested visible calendar range."""
        from homeassistant.util import dt as dt_util
        now = dt_util.now()
        start = dt_util.as_local(start_at) if start_at is not None else now - timedelta(days=days_back)
        end = dt_util.as_local(end_at) if end_at is not None else now + timedelta(days=days_forward)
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

        from .performance import calendar_candidate_days
        events = []
        active_ids = {schedule["id"] for schedule in data["schedules"]}
        for schedule in data["schedules"]:
            candidate_days = calendar_candidate_days(
                schedule,
                start.date(),
                max(1, (end.date() - start.date()).days + (0 if start_at is not None and end_at is not None else 1)),
            )
            for day in candidate_days:
                due = engine.due_for_day(schedule, day, include_excluded=True)
                if due is not None and start <= due < end:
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
            if start <= due < end and due <= now:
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
        # Resolve label membership once per request, not once per occurrence.
        # The previous inner-loop lookup repeatedly scanned the complete entity
        # label map for every scheduled date and every label target.
        _labels, effective_entity_labels = _get_cached_label_data(hass, data["label_cache"])
        label_targets: dict[str, list[str]] = {}
        for entity_id, assigned_labels in effective_entity_labels.items():
            if hass.states.get(entity_id) is None:
                continue
            for label_id in assigned_labels:
                label_targets.setdefault(label_id, []).append(entity_id)
        for at, schedule in events:
            for target in schedule["targets"]:
                if target.get("label_id"):
                    target_ids = label_targets.get(target["label_id"], [])
                else:
                    target_ids = [target["entity_id"]]
                for entity_id in target_ids:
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


    async def live_condition_status(schedule: dict[str, Any], occurrence_at, calendar_cache: dict[str, list[dict[str, Any]]], calendar_range) -> dict[str, Any]:
        """Evaluate current conditions for display only; never execute schedule targets."""
        if not schedule.get("enabled", True):
            return {"status": "disabled", "ok": False, "details": [{"ok": False, "label": "Zeitplan ist deaktiviert"}]}
        from homeassistant.util import dt as dt_util
        target_at = dt_util.parse_datetime(occurrence_at) if isinstance(occurrence_at, str) else occurrence_at
        if target_at is None:
            return {"status": "unknown", "ok": False, "details": [{"ok": False, "label": "Terminzeitpunkt ist ungültig"}]}
        target_at = dt_util.as_local(target_at)
        ok, details = await async_condition_report(hass, schedule.get("condition"), target_at, calendar_cache, calendar_range)
        season = schedule.get("season")
        if season and season.get("enabled", True):
            from homeassistant.util import dt as dt_util
            season_catalogue = {item["id"]: item for item in data["season_days"]}
            def season_boundary(anchor: str, year: int, fixed_value: str | None) -> date:
                if anchor == "fixed":
                    month, day = (int(part) for part in str(fixed_value or "01-01").split("-", 1))
                    from datetime import date
                    return date(year, month, day)
                return season_day_date(season_catalogue[anchor], year, data["season_settings"])
            start_anchor = str(season.get("start_anchor", ""))
            end_anchor = str(season.get("end_anchor", ""))
            start_offset = int(season.get("start_offset_days", 0))
            end_offset = int(season.get("end_offset_days", 0))
            matching_window = None
            for start_year in (target_at.year - 1, target_at.year):
                start_date = season_boundary(start_anchor, start_year, season.get("start_date")) + timedelta(days=start_offset)
                end_year = start_year
                end_date = season_boundary(end_anchor, end_year, season.get("end_date"))
                if end_date < start_date:
                    end_year += 1
                    end_date = season_boundary(end_anchor, end_year, season.get("end_date"))
                end_date += timedelta(days=end_offset)
                if start_date <= target_at.date() <= end_date:
                    matching_window = (start_date, end_date)
                    break
            if matching_window is None:
                # Show the closest annual window even when the occurrence is outside it.
                start_year = target_at.year
                start_date = season_boundary(start_anchor, start_year, season.get("start_date")) + timedelta(days=start_offset)
                end_year = start_year
                end_date = season_boundary(end_anchor, end_year, season.get("end_date"))
                if end_date < start_date:
                    end_year += 1
                    end_date = season_boundary(end_anchor, end_year, season.get("end_date"))
                matching_window = (start_date, end_date + timedelta(days=end_offset))
            start_date, end_date = matching_window
            season_ok = season_matches(season, target_at.date(), active_season_days(), data["season_settings"])
            details.append({"ok": season_ok, "label": f"Saison: {start_date.strftime('%d.%m.%Y')} bis {end_date.strftime('%d.%m.%Y')} (Zeitraum {'gültig' if season_ok else 'nicht gültig'})"})
            ok = ok and season_ok
        unknown_markers = ("nicht verfügbar", "unbekannt", "nicht vorhanden", "konnte nicht abgefragt werden", "prüfung nicht möglich", "kein gültiger binärer zustand")
        has_unknown = any(any(marker in str(item.get("label", "")).casefold() for marker in unknown_markers) for item in details)
        status = "ok" if ok else "unknown" if has_unknown else "blocked"
        return {"status": status, "ok": ok, "details": details}

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/list",
        vol.Optional("calendar_start"): str,
        vol.Optional("calendar_end"): str,
        vol.Optional("calendar_only", default=False): bool,
    })
    @websocket_api.async_response
    async def ws_list(hass, connection, msg):
        profile, areas, entity_areas, floors, entity_floors = access_context(connection)
        if profile is None or not profile_can(profile, "view"):
            # Return only an empty response shape. Do not expose configuration,
            # entity metadata, calendars, zones, or runtime state without view rights.
            connection.send_result(msg["id"], {
                "access_configured": False, "schedules": [], "history": [],
                "upcoming": [], "calendar_events": [], "armed_periods": [], "conflicts": [],
                "predefined_entities": [], "all_entities": [],
                "all_entities_allowed": False, "location_entities": [],
                "areas": [], "floors": [], "labels": [], "entity_areas": {},
                "entity_floors": {}, "entity_labels": {}, "access_profile": None,
                "zones": [], "season_days": [], "season_settings": {},
                "season_preview": [], "engine_safety": {},
            })
            return

        labels, entity_labels = _get_cached_label_data(hass, data["label_cache"])
        entity_groups = data["access_control"]["entity_groups"]
        all_states = hass.states.async_all()
        allowed_entities = [
            state.entity_id for state in all_states
            if entity_is_allowed(state.entity_id, profile, entity_groups, entity_areas, entity_floors)
        ]
        allowed_set = set(allowed_entities)
        # Entity groups define the default target-entity catalogue independently
        # of role enforcement. With groups configured, only assigned entities are
        # shown by default; administrators can still explicitly enable "show all".
        grouped_entities = (
            list(allowed_entities)
            if not data["access_control"]["groups"]
            else [entity_id for entity_id in allowed_entities if entity_groups.get(entity_id)]
        )
        visible_schedules = [
            schedule for schedule in data["schedules"]
            if schedule_is_allowed(schedule, profile, entity_groups, entity_areas, entity_floors)
        ]
        visible_ids = {schedule["id"] for schedule in visible_schedules}
        from homeassistant.util import dt as dt_util
        now = dt_util.now()
        calendar_only = bool(msg.get("calendar_only", False))
        range_start = dt_util.parse_datetime(msg.get("calendar_start", "")) if calendar_only else None
        range_end = dt_util.parse_datetime(msg.get("calendar_end", "")) if calendar_only else None
        if calendar_only and (range_start is None or range_end is None or range_end <= range_start):
            connection.send_error(msg["id"], "invalid_calendar_range", "Ungültiger Kalenderzeitraum")
            return
        if range_start is not None:
            range_start = dt_util.as_local(range_start).replace(hour=0, minute=0, second=0, microsecond=0)
            range_end = dt_util.as_local(range_end).replace(hour=0, minute=0, second=0, microsecond=0)
            calendar_range = (range_start, range_end)
            events = [
                event for event in calendar_events(start_at=range_start, end_at=range_end)
                if event.get("schedule_id") in visible_ids and not event.get("deleted")
            ]
        else:
            calendar_range = (
                (now - timedelta(days=45)).replace(hour=0, minute=0, second=0, microsecond=0),
                (now + timedelta(days=181)).replace(hour=0, minute=0, second=0, microsecond=0),
            )
            events = [
                event for event in calendar_events()
                if event.get("schedule_id") in visible_ids and not event.get("deleted")
            ]
        calendar_cache: dict[str, list[dict[str, Any]]] = {}
        schedules_by_id = {schedule["id"]: schedule for schedule in visible_schedules}
        for event in events:
            schedule = schedules_by_id.get(event["schedule_id"])
            if schedule is None:
                continue
            try:
                event["live_condition"] = await live_condition_status(schedule, event["at"], calendar_cache, calendar_range)
            except Exception as err:
                _LOGGER.exception("Aktuelle Bedingungsprüfung fehlgeschlagen: %s", schedule.get("name"))
                event["live_condition"] = {"status": "unknown", "ok": False, "details": [{"ok": False, "label": f"Prüfung nicht möglich: {type(err).__name__}"}]}

        visible_automations = [
            item.to_dict() for item in data["automations"]
            if automation_usage_is_allowed(
                item.to_dict(), profile, entity_groups, entity_areas, entity_floors
            )
        ]
        async def calculate_visible_armed_periods():
            return await calculate_armed_periods(
                hass,
                visible_schedules,
                engine,
                calendar_range[0],
                calendar_range[1],
                data["season_days"],
                data["season_settings"],
                async_condition_matches,
                automations=visible_automations,
            )

        cache_scope = (
            tuple(sorted(visible_ids)),
            tuple(sorted(item.get("id", "") for item in visible_automations)),
        )
        armed_periods = await data["calendar_period_cache"].async_get(
            (calendar_range[0].isoformat(), calendar_range[1].isoformat(), cache_scope),
            calculate_visible_armed_periods,
        )
        upcoming_events = [] if calendar_only else [event for event in upcoming(90) if event["schedule_id"] in visible_ids]
        visible_conflicts = [] if calendar_only else [
            item for item in find_conflicts(90)
            if item.get("first_id") in visible_ids and item.get("second_id") in visible_ids
        ]
        history = [
            item for item in data["history"]
            if (not calendar_only or (
                range_start is not None and range_end is not None
                and (parsed_at := dt_util.parse_datetime(item.get("at", ""))) is not None
                and range_start <= dt_util.as_local(parsed_at) < range_end
            ))
            and (
                profile.get("admin") or profile.get("unrestricted")
                or item.get("schedule_id") in visible_ids
                or (item.get("entity_ids") and all(
                    entity_is_allowed(entity_id, profile, entity_groups, entity_areas, entity_floors)
                    for entity_id in item["entity_ids"]
                ))
            )
        ]
        configured_trackers = data["access_control"].get("attendance_device_trackers")
        if configured_trackers is None:
            visible_trackers = None
        else:
            # The allowlist limits new selections. Trackers already used by a
            # visible schedule stay available while editing that schedule.
            visible_trackers = set(configured_trackers)
            for schedule in visible_schedules:
                visible_trackers.update(
                    entity_id for entity_id in condition_entity_ids(schedule.get("condition"))
                    if entity_id.startswith("device_tracker.")
                )
            visible_trackers = sorted(visible_trackers)
        profile_view = dict(profile)
        connection.send_result(msg["id"], {
            "access_configured": True,
            "schedules": visible_schedules,
            "history": history,
            "history_retention_days": data["history_retention_days"],
            "upcoming": upcoming_events,
            "calendar_events": events,
            "armed_periods": armed_periods,
            "automations": visible_automations,
            "conflicts": visible_conflicts,
            "entity_locks": {key: value for key, value in data["entity_locks"].items() if key in allowed_set},
            "zones": _zone_list(hass, allowed_set),
            "predefined_entities": grouped_entities,
            "all_entities": allowed_entities,
            "entity_groups": {
                entity_id: group_ids for entity_id, group_ids in entity_groups.items()
                if entity_id in allowed_set
            },
            "groups": [
                group for group in data["access_control"]["groups"]
                if any(
                    group["id"] in group_ids
                    for entity_id, group_ids in entity_groups.items()
                    if entity_id in allowed_set
                )
            ],
            # Label grants are independent of the current members' entity scopes.
            "labels": [
                item for item in labels
                if profile.get("admin") or profile.get("unrestricted")
                or any(
                    scope.get("allow_label_targets", False) and item["label_id"] in scope.get("labels", [])
                    for scope in profile.get("role_scopes", [])
                )
            ],
            "entity_labels": {key: value for key, value in entity_labels.items() if key in allowed_set},
            "all_entities_allowed": can_show_all_entities(profile, bool(data["access_control"]["groups"])),
            "areas": [
                area for area in areas
                if area["area_id"] in {
                    entity_areas[entity_id] for entity_id in allowed_set if entity_id in entity_areas
                }
            ],
            "floors": [
                floor for floor in floors
                if floor["floor_id"] in {
                    entity_floors[entity_id] for entity_id in allowed_set if entity_id in entity_floors
                }
            ],
            "entity_areas": {key: value for key, value in entity_areas.items() if key in allowed_set},
            "entity_floors": {key: value for key, value in entity_floors.items() if key in allowed_set},
            "entities": [
                item for item in _entity_catalogue(hass, entity_areas, entity_floors, entity_labels)
                if item["entity_id"] in allowed_set
            ],
            "location_entities": _location_entities(hass, visible_trackers, allowed_set),
            "calendar_entities": [
                {"entity_id": state.entity_id, "name": state.attributes.get("friendly_name", state.entity_id)}
                for state in hass.states.async_all("calendar") if state.entity_id in allowed_set
            ],
            "vacation_entity": "switch.zeitplan_urlaub",
            "vacation_active": hass.states.is_state("switch.zeitplan_urlaub", "on"),
            "next_run": engine.next_run.isoformat() if engine.next_run else None,
            "engine_safety": engine.safety_status if profile.get("admin") else {"paused": False},
            "season_days": data["season_days"],
            "season_settings": data["season_settings"],
            "season_preview": season_preview(),
            "access_profile": profile_view,
        })

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/history_settings", vol.Required("retention_days"): int})
    @websocket_api.async_response
    async def ws_history_settings(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        try:
            retention_days = normalize_history_retention_days(msg["retention_days"])
            if retention_days != msg["retention_days"]:
                raise ValueError("Ungültige Aufbewahrungsdauer")
            data["history_retention_days"] = retention_days
            data["history"] = prune_history_entries(data["history"], retention_days)
            log({"id": None, "name": "Protokolleinstellungen", "targets": []}, "settings_changed", f"Aufbewahrung auf {retention_days if retention_days else 'unbegrenzt'} gesetzt", user={"id": connection.user.id, "name": connection.user.name or connection.user.id}, event_type="audit")
            await persist()
            connection.send_result(msg["id"], {"retention_days": retention_days})
        except (ValueError, TypeError) as err:
            connection.send_error(msg["id"], "invalid_history_settings", str(err))

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/access_list"})
    @websocket_api.async_response
    async def ws_access_list(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        areas, entity_areas = _area_data(hass)
        floors, entity_floors = _floor_data(hass)
        labels, entity_labels = _get_cached_label_data(hass, data["label_cache"])
        users = await hass.auth.async_get_users()
        connection.send_result(msg["id"], {
            "roles_enabled": data["roles_enabled"],
            "groups": data["access_control"]["groups"],
            "entity_groups": data["access_control"]["entity_groups"],
            "attendance_device_trackers": data["access_control"].get("attendance_device_trackers"),
            "device_trackers": [{"entity_id": state.entity_id, "name": state.attributes.get("friendly_name", state.entity_id), "domain": "device_tracker"} for state in hass.states.async_all("device_tracker")],
            "roles": data["access_control"].get("roles", []),
            "users": [
                {"id": user.id, "name": user.name or user.id, "is_admin": user.is_admin, "is_active": user.is_active, "system_generated": user.system_generated}
                for user in users if user.is_active
            ],
            "profiles": data["access_control"]["users"],
            "areas": areas,
            "floors": floors,
            "entities": _entity_catalogue(hass, entity_areas, entity_floors, entity_labels),
            "labels": labels,
            "types": sorted({entry.domain for entry in entity_registry.async_get(hass).entities.values()} | {"person", "zone"}),
        })

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/access_settings_save", vol.Required("roles_enabled"): bool})
    @websocket_api.async_response
    async def ws_access_settings_save(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        data["roles_enabled"] = msg["roles_enabled"]
        await persist()
        connection.send_result(msg["id"], {"roles_enabled": data["roles_enabled"]})

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/access_save", vol.Required("access_control"): dict})
    @websocket_api.async_response
    async def ws_access_save(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        try:
            normalized = normalize_access_control(msg["access_control"])
            users = {user.id for user in await hass.auth.async_get_users() if user.is_active}
            unknown_users = set(normalized["users"]) - users
            if unknown_users:
                raise ValueError("Unbekannte Home-Assistant-Benutzer: " + ", ".join(sorted(unknown_users)))
            areas, entity_areas = _area_data(hass)
            floors, entity_floors = _floor_data(hass)
            catalogue = _entity_catalogue(hass, entity_areas, entity_floors)
            known_entities = {item["entity_id"] for item in catalogue}
            unknown_entities = set(normalized["entity_groups"]) - known_entities
            if unknown_entities:
                raise ValueError("Nicht vorhandene Entitäten: " + ", ".join(sorted(unknown_entities)))
            known_areas = {item["area_id"] for item in areas}
            known_floors = {item["floor_id"] for item in floors}
            # Presence and zone conditions are authorized explicitly by role type.
            known_types = {item["domain"] for item in catalogue} | {"person", "zone"}
            known_labels = {
                item["label_id"]
                for item in _get_cached_label_data(hass, data["label_cache"])[0]
            }
            # User entries contain role assignments only. Entity scopes belong
            # exclusively to roles; "__none__" is an intentional scope token.
            for role in normalized["roles"]:
                profile_id = role["id"]
                if set(role["labels"]) - known_labels:
                    raise ValueError(f"Ungültiges Label in Rolle {profile_id}")
                if set(role["areas"]) - known_areas - {"__none__"}:
                    raise ValueError(f"Ungültiger Bereich in Rolle {profile_id}")
                if set(role["floors"]) - known_floors - {"__none__"}:
                    raise ValueError(f"Ungültige Etage in Rolle {profile_id}")
                if set(role["types"]) - known_types:
                    raise ValueError(f"Ungültiger Entitätstyp in Rolle {profile_id}")
            data["access_control"] = normalized
            await persist()
            connection.send_result(msg["id"], normalized)
        except (ValueError, TypeError, KeyError) as err:
            connection.send_error(msg["id"], "invalid_access_control", str(err))

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/save", vol.Required("schedule"): dict})
    @websocket_api.async_response
    async def ws_save(hass, connection, msg):
        try:
            item = validate_schedule(msg["schedule"])
            if item.get("repeat_type") == "annual" and item.get("annual_mode", "season") == "season":
                season_day_id = item.get("season_day_id")
                if not any(entry.get("id") == season_day_id for entry in active_season_days()):
                    raise ScheduleError("Der ausgewählte saisonale Tag ist nicht vorhanden oder im Saisonkalender deaktiviert")
            profile, _areas, entity_areas, _floors, entity_floors = access_context(connection)
            if not schedule_is_allowed(item, profile, data["access_control"]["entity_groups"], entity_areas, entity_floors):
                raise ScheduleError("Der Zeitplan enthält mindestens eine Entität, für die du keine Berechtigung hast")
            for target in item["targets"]:
                label_id = target.get("label_id")
                if label_id:
                    labels, entity_labels = _get_cached_label_data(hass, data["label_cache"])
                    if label_id not in {label["label_id"] for label in labels}:
                        raise ScheduleError(f"Label {label_id} ist nicht vorhanden")
                    excluded_ids = set(target.get("excluded_entity_ids", []))
                    matching_ids = [
                        entity_id for entity_id, assigned in entity_labels.items()
                        if label_id in assigned and entity_id not in excluded_ids
                        and hass.states.get(entity_id) is not None
                    ]
                    if not matching_ids:
                        raise ScheduleError(f"Dem Label {label_id} sind keine aktiven Entitäten zugeordnet")
                    if len(matching_ids) > 500:
                        raise ScheduleError("Ein Label darf höchstens 500 aktive Entitäten schalten")
                    label_actions = target.get("label_actions")
                    if label_actions is None:
                        if target["service"] not in ("homeassistant.turn_on", "homeassistant.turn_off"):
                            raise ScheduleError("Ungültiger Dienst für ein bestehendes Label-Ziel")
                    else:
                        for domain, action in label_actions.items():
                            if action.get("action") == "none":
                                continue
                            service_domain, service_name = action["service"].split(".", 1)
                            if not hass.services.has_service(service_domain, service_name):
                                raise ScheduleError(f"Home-Assistant-Dienst {action['service']} ist für {domain} nicht registriert")
                    for override_entity, override in target["entity_overrides"].items():
                        if override["mode"] != "custom":
                            continue
                        override_domain, override_service = override["service"].split(".", 1)
                        if not hass.services.has_service(override_domain, override_service):
                            raise ScheduleError(
                                f"Individueller Dienst {override['service']} für {override_entity} ist nicht registriert"
                            )
                    continue
                if hass.states.get(target["entity_id"]) is None:
                    raise ScheduleError(f"Zielentität {target['entity_id']} ist in Home Assistant nicht vorhanden")
                domain, service = target["service"].split(".", 1)
                if not hass.services.has_service(domain, service):
                    raise ScheduleError(f"Home-Assistant-Dienst {target['service']} ist nicht registriert")
            _validate_condition_entities(hass, item.get("condition"))
            old = next((schedule for schedule in data["schedules"] if schedule["id"] == item["id"]), None)
            if old and not profile_can(profile, "edit"):
                raise ScheduleError("Du darfst Zeitpläne nicht bearbeiten")
            if not old and not profile_can(profile, "create"):
                raise ScheduleError("Du darfst keine Zeitpläne erstellen")
            if old and not can_use_schedule(connection, old):
                raise ScheduleError("Du darfst diesen bestehenden Zeitplan nicht bearbeiten")
            # Saving is not an alternate path for the dedicated toggle permission.
            state_changed = (
                item.get("enabled", True) != (old.get("enabled", True) if old else True)
                or item.get("entity_enabled", {}) != (old.get("entity_enabled", {}) if old else {})
            )
            if state_changed and not profile_can(profile, "toggle"):
                raise ScheduleError("Du darfst den Aktivierungsstatus nicht ändern")
            from homeassistant.util import dt as dt_util
            user = connection.user
            actor = {"id": getattr(user, "id", None), "name": getattr(user, "name", None) or getattr(user, "id", None) or "Unbekannt"}
            changed_at = dt_util.now()
            if old:
                # Legacy schedules without creator metadata are re-attributed to
                # the user explicitly saving them; they cannot run as the system.
                item["created_by"] = old.get("created_by") or actor["id"]
                item["created_by_name"] = old.get("created_by_name") or actor["name"]
                item["created_at"] = old.get("created_at") or changed_at.isoformat()
                item["updated_by"] = actor["id"]
                item["updated_by_name"] = actor["name"]
                item["updated_at"] = changed_at.isoformat()
                audit_status = "updated"
                audit_message = "Zeitplan bearbeitet"
                data["schedules"][data["schedules"].index(old)] = item
            else:
                item["created_by"] = actor["id"]
                item["created_by_name"] = actor["name"]
                item["created_at"] = changed_at.isoformat()
                item["updated_by"] = actor["id"]
                item["updated_by_name"] = actor["name"]
                item["updated_at"] = changed_at.isoformat()
                audit_status = "created"
                audit_message = "Zeitplan angelegt"
                data["schedules"].append(item)
            log(item, audit_status, audit_message, changed_at, user=actor, event_type="audit")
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
        existing = next((item for item in data["schedules"] if item.get("id") == msg["schedule_id"]), None)
        if existing is None:
            connection.send_error(msg["id"], "not_found", "Zeitplan nicht gefunden")
            return
        profile, _areas, _entity_areas, _floors, _entity_floors = access_context(connection)
        if not profile_can(profile, "delete") or not can_use_schedule(connection, existing):
            connection.send_error(msg["id"], "not_authorized", "Du darfst diesen Zeitplan nicht löschen")
            return
        from homeassistant.util import dt as dt_util
        user = connection.user
        actor = {"id": getattr(user, "id", None), "name": getattr(user, "name", None) or getattr(user, "id", None) or "Unbekannt"}
        log(existing, "deleted", "Zeitplan gelöscht", dt_util.now(), user=actor, event_type="audit")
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
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        profile, _areas, _entity_areas, _floors, _entity_floors = access_context(connection)
        if item is None or not profile_can(profile, "edit") or not can_use_schedule(connection, item):
            connection.send_error(msg["id"], "not_authorized", "Zeitplan nicht gefunden oder keine Berechtigung")
            return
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
        log(item, "occurrence_excluded", f"Einzeltermin am {occurrence_date} ausgesetzt", user={"id": connection.user.id, "name": connection.user.name or connection.user.id}, event_type="audit")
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
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        profile, _areas, _entity_areas, _floors, _entity_floors = access_context(connection)
        if item is None or not profile_can(profile, "edit") or not can_use_schedule(connection, item):
            connection.send_error(msg["id"], "not_authorized", "Zeitplan nicht gefunden oder keine Berechtigung")
            return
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
            connection.send_error(msg["id"], "not_excluded", "Dieser Termin ist nicht ausgesetzt")
            return
        excluded.remove(occurrence_date)
        item["excluded_dates"] = sorted(excluded)
        log(item, "occurrence_included", f"Einzeltermin am {occurrence_date} wieder aktiviert", user={"id": connection.user.id, "name": connection.user.name or connection.user.id}, event_type="audit")
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], {"included": True, "date": occurrence_date})

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/toggle", vol.Required("schedule_id"): str, vol.Required("enabled"): bool})
    @websocket_api.async_response
    async def ws_toggle(hass, connection, msg):
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        profile, _areas, _entity_areas, _floors, _entity_floors = access_context(connection)
        if item is None or not profile_can(profile, "toggle") or not can_use_schedule(connection, item):
            connection.send_error(msg["id"], "not_authorized", "Zeitplan nicht gefunden oder keine Berechtigung zum Aktivieren/Deaktivieren")
            return
        item["enabled"] = msg["enabled"]
        log(item, "enabled" if item["enabled"] else "disabled", "Zeitplanstatus geändert", user={"id": connection.user.id, "name": connection.user.name or connection.user.id}, event_type="audit")
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/entity_toggle", vol.Required("schedule_id"): str, vol.Required("entity_id"): str, vol.Required("enabled"): bool})
    @websocket_api.async_response
    async def ws_entity_toggle(hass, connection, msg):
        item = next((schedule for schedule in data["schedules"] if schedule.get("id") == msg["schedule_id"]), None)
        profile, _areas, _entity_areas, _floors, _entity_floors = access_context(connection)
        if (
            item is None
            or not profile_can(profile, "toggle")
            or not can_use_schedule(connection, item)
            or not _schedule_targets_entity(
                hass, data["label_cache"], item, msg["entity_id"]
            )
        ):
            connection.send_error(msg["id"], "not_authorized", "Zeitplan oder Zielentität nicht gefunden oder keine Berechtigung")
            return
        item.setdefault("entity_enabled", {})[msg["entity_id"]] = msg["enabled"]
        log(item, "entity_enabled" if msg["enabled"] else "entity_disabled", f"Ziel {msg['entity_id']} geändert")
        await persist()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/safety_resume"})
    @websocket_api.async_response
    async def ws_safety_resume(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        if not engine.safety_status["paused"]:
            connection.send_result(msg["id"], {"resumed": False, "reason": "Ausführung ist nicht angehalten", "engine_safety": engine.safety_status})
            return
        resumed = await engine.async_resume()
        if resumed:
            log({"id": "engine", "name": "Zeitplanausführung"}, "safety_resumed", "Ausführung nach Prüfung manuell fortgesetzt")
            await persist()
        connection.send_result(msg["id"], {"resumed": resumed, "engine_safety": engine.safety_status})

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/upcoming",
        vol.Required("days"): vol.All(int, vol.Range(min=1, max=365)),
    })
    @websocket_api.async_response
    async def ws_upcoming(hass, connection, msg):
        profile, _areas, entity_areas, _floors, entity_floors = access_context(connection)
        try:
            visible = get_authorized_upcoming_events(
                profile, msg["days"], upcoming, data["schedules"],
                data["access_control"]["entity_groups"], entity_areas, entity_floors,
            )
        except PermissionError as err:
            connection.send_error(msg["id"], "not_authorized", str(err))
            return
        except ValueError as err:
            connection.send_error(msg["id"], "invalid_days", str(err))
            return
        connection.send_result(msg["id"], visible)

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/entity_global_toggle", vol.Required("entity_id"): str, vol.Required("enabled"): bool})
    @websocket_api.async_response
    async def ws_entity_global_toggle(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        if hass.states.get(msg["entity_id"]) is None:
            connection.send_error(msg["id"], "not_found", "Entität nicht gefunden")
            return
        data["entity_locks"][msg["entity_id"]] = not msg["enabled"]
        log({"id": "global", "name": "Entitätssperre"}, "entity_enabled" if msg["enabled"] else "entity_disabled", f"Globale Sperre für {msg['entity_id']} geändert")
        await persist()
        connection.send_result(msg["id"], True)

    @websocket_api.websocket_command({
        vol.Required("type"): "zeitplan/season_settings_save",
        vol.Required("settings"): dict,
    })
    @websocket_api.async_response
    async def ws_season_settings_save(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        try:
            settings = normalize_season_settings(msg["settings"])
            data["season_settings"] = settings
            await persist()
            engine.reschedule()
            connection.send_result(msg["id"], settings)
        except (ValueError, TypeError, KeyError) as err:
            connection.send_error(msg["id"], "invalid_season_settings", str(err))

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/season_day_save", vol.Required("item"): dict})
    @websocket_api.async_response
    async def ws_season_day_save(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        try:
            item = validate_season_day(msg["item"])
            if item["id"] == "easter_sunday":
                raise ValueError("Ostersonntag ist die geschützte Berechnungsgrundlage und kann nicht bearbeitet werden")
            existing = next((entry for entry in data["season_days"] if entry["id"] == item["id"]), None)
            if existing is None:
                data["season_days"].append(item)
            else:
                data["season_days"][data["season_days"].index(existing)] = item
            data["season_days"] = normalize_season_days(data["season_days"])
            await persist()
            engine.reschedule()
            connection.send_result(msg["id"], data["season_days"])
        except (ValueError, TypeError, KeyError) as err:
            connection.send_error(msg["id"], "invalid_season_day", str(err))

    @websocket_api.websocket_command({vol.Required("type"): "zeitplan/season_day_delete", vol.Required("season_day_id"): str})
    @websocket_api.async_response
    async def ws_season_day_delete(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        ident = msg["season_day_id"]
        if ident == "easter_sunday":
            connection.send_error(msg["id"], "protected", "Ostersonntag ist die geschützte Berechnungsgrundlage")
            return
        referencing_schedules = [
            schedule for schedule in data["schedules"]
            if schedule.get("repeat_type") == "annual" and schedule.get("season_day_id") == ident
        ]
        if referencing_schedules:
            connection.send_error(
                msg["id"], "in_use",
                f"Der saisonale Tag wird von {len(referencing_schedules)} jährlichen Zeitplänen verwendet",
            )
            return
        before = len(data["season_days"])
        data["season_days"] = [entry for entry in data["season_days"] if entry["id"] != ident]
        if len(data["season_days"]) == before:
            connection.send_error(msg["id"], "not_found", "Saisonaler Tag nicht gefunden")
            return
        await persist()
        engine.reschedule()
        connection.send_result(msg["id"], True)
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
        vol.Required("type"): "zeitplan/automation/save",
        vol.Required("automation"): dict,
    })
    @websocket_api.async_response
    async def ws_automation_save(hass, connection, msg):
        if not require_admin(connection, msg["id"]):
            return
        try:
            candidate = validate_automation(msg["automation"])
            if any(item.get("id") == candidate.id for item in data["schedules"]):
                raise AutomationError("Die ID wird bereits von einem Zeitplan verwendet")
            if candidate.automation_type != "event":
                raise AutomationError("Dieser Speichervorgang unterstützt nur Ereignis-Automationen")
            for trigger in candidate.triggers:
                normalized_trigger = validate_event_trigger(trigger.type, trigger.config)
                for entity_id in normalized_trigger["entity_ids"]:
                    if hass.states.get(entity_id) is None:
                        raise AutomationError(f"Trigger-Entität {entity_id} ist nicht vorhanden")
                for zone_entity_id in normalized_trigger.get("zone_entity_ids", []):
                    if hass.states.get(zone_entity_id) is None:
                        raise AutomationError(f"Zone {zone_entity_id} ist nicht vorhanden")
            _validate_condition(candidate.conditions, season_day_ids={item["id"] for item in data["season_days"]})
            _validate_condition_entities(hass, candidate.conditions)
            normalized_actions = []
            for action in candidate.actions:
                if action.type != "service":
                    raise AutomationError(f"Nicht unterstützter Aktionstyp: {action.type}")
                config = dict(action.config)
                target = config.get("target")
                if target is None:
                    # Accept existing 0.7.0b1 action records without migration.
                    entity_id = config.get("entity_id")
                    domain = config.get("domain")
                    service = config.get("service")
                    service_data = config.get("service_data", {})
                    if not isinstance(entity_id, str) or hass.states.get(entity_id) is None:
                        raise AutomationError(f"Aktionsziel {entity_id!r} ist nicht vorhanden")
                    if not isinstance(domain, str) or not domain or not isinstance(service, str) or not service:
                        raise AutomationError("Jede Dienstaktion benötigt Domain und Dienst")
                    if not hass.services.has_service(domain, service) or not isinstance(service_data, dict):
                        raise AutomationError("Ungültige Dienstkonfiguration")
                    if "entity_id" in service_data and service_data["entity_id"] != entity_id:
                        raise AutomationError("service_data.entity_id muss mit dem Aktionsziel übereinstimmen")
                    if any(key in service_data for key in ("target", "area_id", "device_id", "floor_id")):
                        raise AutomationError("Dienstaktionen dürfen keine zusätzlichen Bereichs-, Geräte- oder Etagenziele enthalten")
                    normalized_config = {"entity_id": entity_id, "domain": domain, "service": service, "service_data": service_data}
                else:
                    if not isinstance(target, dict):
                        raise AutomationError("Aktionsziel muss ein Objekt sein")
                    target = dict(target)
                    label_id = target.get("label_id")
                    if label_id:
                        labels, _entity_labels = _get_cached_label_data(hass, data["label_cache"])
                        if not isinstance(label_id, str) or label_id not in {entry["label_id"] for entry in labels}:
                            raise AutomationError(f"Label {label_id} ist nicht vorhanden")
                        try:
                            target.update(validate_label_entity_overrides(target))
                        except ScheduleError as err:
                            raise AutomationError(str(err)) from err
                        excluded_entity_ids = target["excluded_entity_ids"]
                        if (not isinstance(excluded_entity_ids, list) or len(excluded_entity_ids) > 500
                                or any(not isinstance(entity_id, str) or "." not in entity_id or len(entity_id) > 255
                                       for entity_id in excluded_entity_ids)
                                or len(set(excluded_entity_ids)) != len(excluded_entity_ids)):
                            raise AutomationError("Label-Ausnahmen müssen eine eindeutige Liste gültiger Entitäten sein (maximal 500)")
                        excluded_set = set(excluded_entity_ids)
                        matching_ids = [
                            entity_id for entity_id, assigned in _entity_labels.items()
                            if label_id in assigned and entity_id not in excluded_set
                            and hass.states.get(entity_id) is not None
                        ]
                        if not matching_ids:
                            raise AutomationError(f"Dem Label {label_id} sind nach Abzug der Ausnahmen keine aktiven Entitäten zugeordnet")
                        if len(matching_ids) > 500:
                            raise AutomationError("Ein Label darf höchstens 500 aktive Entitäten schalten")
                        label_actions = target.get("label_actions", {})
                        if not isinstance(label_actions, dict):
                            raise AutomationError("Label-Aktionen müssen ein Objekt sein")
                        for domain_name, label_action in label_actions.items():
                            if not isinstance(label_action, dict):
                                raise AutomationError("Ungültige Label-Aktion")
                            if label_action.get("action") == "none":
                                continue
                            service_name = label_action.get("service")
                            if not isinstance(service_name, str) or "." not in service_name:
                                raise AutomationError(f"Ungültiger Dienst für Label-Entitätstyp {domain_name}")
                            service_domain, service = service_name.split(".", 1)
                            service_data = label_action.get("service_data", {})
                            if (not service_domain or not service or not hass.services.has_service(service_domain, service)
                                    or not isinstance(service_data, dict)
                                    or any(key in service_data for key in ("entity_id", "target", "area_id", "device_id", "floor_id"))):
                                raise AutomationError(f"Ungültige Dienstkonfiguration für Label-Entitätstyp {domain_name}")
                        for override_entity, override in target["entity_overrides"].items():
                            if override["mode"] != "custom":
                                continue
                            override_domain, override_service = override["service"].split(".", 1)
                            if not hass.services.has_service(override_domain, override_service):
                                raise AutomationError(
                                    f"Der individuelle Dienst {override['service']} für {override_entity} ist nicht vorhanden"
                                )
                    else:
                        entity_id = target.get("entity_id")
                        service_name = target.get("service")
                        service_data = target.get("service_data", {})
                        if not isinstance(entity_id, str) or hass.states.get(entity_id) is None:
                            raise AutomationError(f"Aktionsziel {entity_id!r} ist nicht vorhanden")
                        if not isinstance(service_name, str) or "." not in service_name:
                            raise AutomationError("Jede Aktion benötigt einen gültigen Dienst")
                        service_domain, service = service_name.split(".", 1)
                        if (not service_domain or not service or not hass.services.has_service(service_domain, service)
                                or not isinstance(service_data, dict)
                                or any(key in service_data for key in ("entity_id", "target", "area_id", "device_id", "floor_id"))):
                            raise AutomationError(f"Ungültige Dienstkonfiguration für {service_name}")
                    normalized_config = {"target": target}
                if "continue_on_error" in config and type(config["continue_on_error"]) is not bool:
                    raise AutomationError("continue_on_error muss ein Wahrheitswert sein")
                normalized_config["continue_on_error"] = config.get("continue_on_error", False)
                normalized_actions.append({"id": action.id, "type": action.type, "config": normalized_config})
            existing = next((item for item in data["automations"] if item.id == candidate.id), None)
            user = connection.user
            creator_id = (
                existing.source.get("created_by")
                if existing is not None
                else getattr(user, "id", None)
            )
            if not creator_id:
                raise AutomationError("Der Ersteller der Automation konnte nicht ermittelt werden")
            payload = candidate.to_dict()
            if existing is not None and "excluded_dates" not in msg["automation"]:
                payload["excluded_dates"] = list(existing.excluded_dates)
            payload["actions"] = normalized_actions
            payload["source"] = {"kind": "native_event", "created_by": creator_id}
            normalized = validate_automation(payload)
            data["automations"] = [
                item for item in data["automations"] if item.id != normalized.id
            ] + [normalized]
            await persist()
            event_trigger_manager.refresh()
            connection.send_result(msg["id"], normalized.to_dict())
        except (AutomationError, EventTriggerError, ScheduleError, ValueError, TypeError, KeyError) as err:
            connection.send_error(msg["id"], "invalid_automation", str(err))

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
        from datetime import date as date_type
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
        from datetime import date as date_type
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
    command_handlers = {
        handler._ws_command: handler
        for handler in (
            ws_list, ws_access_list, ws_access_settings_save, ws_access_save,
            ws_save, ws_delete, ws_exclude_occurrence, ws_include_occurrence,
            ws_toggle, ws_entity_toggle, ws_upcoming, ws_entity_global_toggle,
            ws_safety_resume, ws_season_settings_save, ws_season_day_save,
            ws_season_day_delete, ws_history_settings,
            ws_automation_list, ws_automation_save, ws_automation_delete,
            ws_automation_toggle, ws_automation_exclude_occurrence,
            ws_automation_include_occurrence,
        )
    }
    data["websocket_handlers"] = command_handlers
    data["websocket_active"] = False
    if not domain_data.get("websocket_dispatchers_registered"):
        _register_websocket_dispatchers(hass, command_handlers)
        domain_data["websocket_dispatchers_registered"] = True

    # Register every runtime cleanup callback before starting timers or platforms.
    # ConfigEntry unload callbacks are executed only after async_unload_entry succeeds.
    @callback
    def handle_core_config_update(_event) -> None:
        # Solar schedules and local date boundaries depend on HA's location/time zone.
        data["calendar_period_cache"].invalidate()
        hass.bus.async_fire("zeitplan_calendar_updated")
        engine.reschedule()

    unsubscribe_core_config = hass.bus.async_listen(
        EVENT_CORE_CONFIG_UPDATE, handle_core_config_update
    )
    _register_runtime_cleanup(
        entry, engine, data["unsub_history_prune"], unsubscribe_core_config
    )
    engine.reschedule()
    await hass.config_entries.async_forward_entry_setups(entry, _platforms_for_entry(entry))
    data["websocket_active"] = True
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
    if kind == "vacation":
        if hass.states.get("switch.zeitplan_urlaub") is None:
            raise ScheduleError("Der zentrale Schalter für den Urlaubsmodus switch.zeitplan_urlaub ist nicht verfügbar")
        return
    if kind == "season":
        return
    entity_id = node["entity_id"]
    state = hass.states.get(entity_id)
    if state is None:
        raise ScheduleError(f"Bedingungsentität {entity_id} ist nicht vorhanden")
    domain = entity_id.split(".", 1)[0]
    has_coordinates = state.attributes.get("latitude") is not None and state.attributes.get("longitude") is not None
    if kind == "binary" and domain not in ("input_boolean", "binary_sensor"):
        raise ScheduleError(f"{entity_id} ist keine unterstützte binäre Bedingungsentität")
    if kind in ("home", "away", "zone") and domain not in ("person", "device_tracker") and not has_coordinates:
        raise ScheduleError(f"{entity_id} liefert keine unterstützten Standortinformationen")
    if kind == "zone":
        zone_ids = node.get("zone_entity_ids")
        if not isinstance(zone_ids, list):
            zone_ids = [node.get("zone_entity_id", "")]
        zone_ids = [zone_id for zone_id in zone_ids if isinstance(zone_id, str) and zone_id]
        if not zone_ids:
            raise ScheduleError("Bitte mindestens eine Home-Assistant-Zone auswählen")
        for zone_id in zone_ids:
            if not zone_id.startswith("zone.") or hass.states.get(zone_id) is None:
                raise ScheduleError(f"Home-Assistant-Zone {zone_id} ist nicht vorhanden")


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    domain_data = hass.data.get(DOMAIN, {})
    entry_data = domain_data.get(entry.entry_id)
    if entry_data is not None:
        # Block WebSocket calls before platform teardown starts. Restore availability
        # if Home Assistant refuses the unload.
        entry_data["websocket_active"] = False
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if not unload_ok:
        if entry_data is not None:
            entry_data["websocket_active"] = True
        return False
    # Runtime resources (registry listeners, interval tracker, engine timer and
    # core-config listener) are released by ConfigEntry unload callbacks. Do not
    # stop them here as well: that caused duplicate stop/unsubscribe calls.
    data = domain_data.pop(entry.entry_id, None)
    # Keep the frontend module registered for this Home Assistant runtime.
    # Its custom elements remain defined in already-open browser documents after
    # a ConfigEntry unload, and the same module URL serves newly opened dashboards.
    return True
