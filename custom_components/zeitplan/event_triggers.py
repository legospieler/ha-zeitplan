"""Home Assistant state-event trigger provider for ZeitPlan automations.

The provider is deliberately separate from execution: matching events are
submitted to the shared dispatcher and never invoke actions directly.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from math import isfinite
from typing import Any, Awaitable, Callable


SUPPORTED_TRIGGER_TYPES = frozenset({"state", "numeric_state", "presence"})
PRESENCE_EVENTS = frozenset({"arrival", "departure", "any_arrival", "any_departure", "first_arrival", "last_departure", "enter_zone", "leave_zone", "zone_change"})


class EventTriggerError(ValueError):
    """Raised when an event trigger configuration is invalid."""


def _entity_id(value: Any, label: str = "entity_id") -> str:
    if not isinstance(value, str) or value.count(".") != 1:
        raise EventTriggerError(f"{label} must be a Home Assistant entity ID")
    domain, object_id = value.split(".", 1)
    if not domain or not object_id or not all(part.replace("_", "").isalnum() for part in (domain, object_id)):
        raise EventTriggerError(f"{label} must be a Home Assistant entity ID")
    return value


def validate_event_trigger(trigger_type: str, config: dict[str, Any]) -> dict[str, Any]:
    """Normalize and validate a supported event trigger configuration."""
    if trigger_type not in SUPPORTED_TRIGGER_TYPES:
        raise EventTriggerError(f"Unsupported event trigger type: {trigger_type}")
    if not isinstance(config, dict):
        raise EventTriggerError("Trigger configuration must be an object")
    result = dict(config)
    raw_entity_ids = result.get("entity_ids")
    if raw_entity_ids is None:
        raw_entity_ids = [result.get("entity_id")]
    if not isinstance(raw_entity_ids, list) or not raw_entity_ids or len(raw_entity_ids) > 500:
        raise EventTriggerError("Trigger requires between 1 and 500 entity IDs")
    entity_ids = list(dict.fromkeys(_entity_id(item) for item in raw_entity_ids))
    if len(entity_ids) != len(raw_entity_ids):
        raise EventTriggerError("Trigger entity IDs must be unique")
    result["entity_ids"] = entity_ids
    # Keep entity_id as a compatibility alias for existing b1/b2 records.
    result["entity_id"] = entity_ids[0]
    filters = result.get("filters", {})
    allowed_filters = {"status", "type", "area", "floor", "group", "label"}
    if not isinstance(filters, dict) or set(filters) - allowed_filters or any(
        not isinstance(value, str) or len(value) > 128 for value in filters.values()
    ):
        raise EventTriggerError("Trigger filters must contain supported string values")
    if filters.get("status", "") not in {"", "available", "unavailable"}:
        raise EventTriggerError("Trigger availability filter is invalid")
    result["filters"] = dict(filters)
    weekdays = result.get("weekdays", list(range(7)))
    if (
        not isinstance(weekdays, list)
        or not weekdays
        or any(type(day) is not int or day < 0 or day > 6 for day in weekdays)
        or len(set(weekdays)) != len(weekdays)
    ):
        raise EventTriggerError("Weekdays must contain unique weekday indexes from 0 to 6")
    result["weekdays"] = sorted(weekdays)

    entity_configs = result.get("entity_configs")
    if trigger_type in {"state", "numeric_state"} and entity_configs is not None:
        if not isinstance(entity_configs, dict) or set(entity_configs) != set(entity_ids):
            raise EventTriggerError("Each selected trigger entity requires its own configuration")
        normalized_configs = {}
        for selected_id in entity_ids:
            raw_rules = entity_configs[selected_id]
            # A single object is the legacy format. New definitions store a list
            # so one entity can independently contribute several OR-connected rules.
            rules = raw_rules if isinstance(raw_rules, list) else [raw_rules]
            if not rules or len(rules) > 20:
                raise EventTriggerError("Each entity requires between 1 and 20 trigger rules")
            normalized_rules = []
            for raw in rules:
                if not isinstance(raw, dict):
                    raise EventTriggerError("Entity trigger configuration must be an object")
                entity_kind = raw.get("type", "state")
                if entity_kind not in {"state", "numeric_state"}:
                    raise EventTriggerError("Entity trigger type must be state or numeric_state")
                entity_values = {key: value for key, value in raw.items() if key != "type"}
                entity_values.update({"entity_id": selected_id, "weekdays": result["weekdays"]})
                normalized = validate_event_trigger(entity_kind, entity_values)
                normalized_rules.append({"type": entity_kind, **{
                    key: value for key, value in normalized.items()
                    if key not in {"entity_id", "entity_ids", "filters", "weekdays"}
                }})
            normalized_configs[selected_id] = normalized_rules if isinstance(raw_rules, list) else normalized_rules[0]
        result["entity_configs"] = normalized_configs
    elif trigger_type == "state":
        attribute = result.get("attribute")
        if attribute is not None and (not isinstance(attribute, str) or not attribute or len(attribute) > 128):
            raise EventTriggerError("State trigger attribute must be a non-empty string of at most 128 characters")
        if "from" not in result and "to" not in result and result.get("changed") is not True:
            raise EventTriggerError("State trigger requires 'from', 'to' or changed=true")
        if "changed" in result and type(result["changed"]) is not bool:
            raise EventTriggerError("State trigger changed must be a boolean")
        for key in ("from", "to"):
            if key in result and not isinstance(result[key], str):
                raise EventTriggerError(f"State trigger '{key}' must be a string")
    elif trigger_type == "numeric_state":
        attribute = result.get("attribute")
        if attribute is not None and (not isinstance(attribute, str) or not attribute or len(attribute) > 128):
            raise EventTriggerError("Numeric trigger attribute must be a non-empty string of at most 128 characters")
        if sum(key in result for key in ("above", "below", "equal")) != 1:
            raise EventTriggerError("Numeric state trigger requires exactly one of 'above', 'below' or 'equal'")
        key = next(key for key in ("above", "below", "equal") if key in result)
        threshold = result[key]
        if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not isfinite(threshold):
            raise EventTriggerError("Numeric threshold must be a finite number")
        hysteresis = result.get("hysteresis", 0)
        if isinstance(hysteresis, bool) or not isinstance(hysteresis, (int, float)) or not isfinite(hysteresis) or hysteresis < 0:
            raise EventTriggerError("Hysteresis must be a finite non-negative number")
        result[key] = float(threshold)
        result["hysteresis"] = float(hysteresis)
    else:
        event = result.get("event")
        if event not in PRESENCE_EVENTS:
            raise EventTriggerError("Presence event must be a supported arrival, departure or zone event")
        if any(item.split(".", 1)[0] not in {"person", "device_tracker"} for item in entity_ids):
            raise EventTriggerError("Presence triggers require person or device_tracker entities")
        if event == "zone_change":
            raw_entity_zones = result.get("entity_zones")
            if not isinstance(raw_entity_zones, dict) or set(raw_entity_zones) - set(entity_ids):
                raise EventTriggerError("Zone-change settings must be provided for selected entities only")
            normalized_entity_zones = {}
            for selected_id in entity_ids:
                settings = raw_entity_zones.get(selected_id, {})
                if not isinstance(settings, dict) or set(settings) - {"arrival_zone_entity_id", "leave_zone_entity_id"}:
                    raise EventTriggerError("Invalid per-entity zone-change settings")
                normalized = {}
                for key in ("arrival_zone_entity_id", "leave_zone_entity_id"):
                    zone_id = settings.get(key, "")
                    if zone_id == "":
                        normalized[key] = ""
                    else:
                        zone_id = _entity_id(zone_id, key)
                        if not zone_id.startswith("zone."):
                            raise EventTriggerError("Presence zones must be zone entities")
                        normalized[key] = zone_id
                normalized_entity_zones[selected_id] = normalized
            result["entity_zones"] = normalized_entity_zones
            result["zone_entity_ids"] = sorted({zone_id for settings in normalized_entity_zones.values() for zone_id in settings.values() if zone_id})
        elif event in {"enter_zone", "leave_zone"}:
            raw_zones = result.get("zone_entity_ids")
            if raw_zones is None:
                raw_zones = [result.get("zone_entity_id")]
            if not isinstance(raw_zones, list) or not raw_zones or len(raw_zones) > 100:
                raise EventTriggerError("Presence triggers require between 1 and 100 zones")
            zone_ids = list(dict.fromkeys(_entity_id(item, "zone_entity_id") for item in raw_zones))
            if len(zone_ids) != len(raw_zones) or any(not item.startswith("zone.") for item in zone_ids):
                raise EventTriggerError("Presence zones must be unique zone entities")
            result["zone_entity_ids"] = zone_ids
            result["zone_entity_id"] = zone_ids[0]
    return result


def _state_value(state: Any) -> str | None:
    value = getattr(state, "state", None)
    return value if isinstance(value, str) else None


def _numeric_state(state: Any, attribute: str | None = None) -> float | None:
    if attribute:
        value = getattr(state, "attributes", {}).get(attribute) if state is not None else None
    else:
        value = _state_value(state)
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if isfinite(number) else None


def _zone_value(zone_entity_id: str, zone_lookup: Callable[[str], Any | None]) -> str | None:
    zone = zone_lookup(zone_entity_id)
    if zone is None:
        return None
    return getattr(zone, "attributes", {}).get("friendly_name") or zone_entity_id.split(".", 1)[1]


def _trigger_value(state: Any, attribute: str | None = None) -> str | None:
    """Return a stable comparable representation of a state or entity attribute."""
    if state is None:
        return None
    if attribute is None:
        return _state_value(state)
    attributes = getattr(state, "attributes", {})
    if attribute not in attributes:
        return None
    value = attributes[attribute]
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    import json
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def matches_state_trigger(config: dict[str, Any], old_state: Any, new_state: Any) -> bool:
    """Match exact state or attribute transitions; supports attribute-only changes."""
    attribute = config.get("attribute")
    old_value, new_value = _trigger_value(old_state, attribute), _trigger_value(new_state, attribute)
    if old_value is None or new_value is None or old_value == new_value:
        return False
    if config.get("changed") is True and "from" not in config and "to" not in config:
        return True
    if "from" in config and old_value != config["from"]:
        return False
    if "to" in config and new_value != config["to"]:
        return False
    return True


def matches_presence_group_trigger(
    config: dict[str, Any],
    changed_entity_id: str,
    old_state: Any,
    new_state: Any,
    get_state: Callable[[str], Any | None],
) -> bool:
    """Match household-wide transitions from nobody to somebody, or vice versa."""
    event = config.get("event")
    if event not in {"first_arrival", "last_departure"}:
        return False

    old_home = 0
    new_home = 0
    for entity_id in config.get("entity_ids", ()):
        before = old_state if entity_id == changed_entity_id else get_state(entity_id)
        after = new_state if entity_id == changed_entity_id else get_state(entity_id)
        before_value, after_value = _state_value(before), _state_value(after)
        # Unknown members make the household total indeterminate. Suppress
        # first/last transitions during startup or tracker outages.
        if (before_value is None or after_value is None
            or before_value in {"unknown", "unavailable"}
            or after_value in {"unknown", "unavailable"}):
            return False
        old_home += before_value == "home"
        new_home += after_value == "home"

    if event == "first_arrival":
        return old_home == 0 and new_home > 0
    return old_home > 0 and new_home == 0


def matches_presence_trigger(
    config: dict[str, Any],
    old_state: Any,
    new_state: Any,
    zone_lookup: Callable[[str], Any | None],
    entity_id: str | None = None,
) -> bool:
    """Match arrival/departure or transitions into/out of a configured HA zone."""
    old_value, new_value = _state_value(old_state), _state_value(new_state)
    if old_value is None or new_value is None or old_value == new_value:
        return False
    if old_value in {"unknown", "unavailable"} or new_value in {"unknown", "unavailable"}:
        return False
    event = config["event"]
    if event == "zone_change":
        settings = (config.get("entity_zones") or {}).get(entity_id or config.get("entity_id"), {})
        arrival_zone = settings.get("arrival_zone_entity_id", "")
        leave_zone = settings.get("leave_zone_entity_id", "")
        def matches_zone(value: str, selected_zone: str) -> bool:
            if not selected_zone:
                return True
            zone_value = _zone_value(selected_zone, zone_lookup)
            if selected_zone == "zone.home":
                zone_value = "home"
            return zone_value is not None and value == zone_value
        return matches_zone(new_value, arrival_zone) and matches_zone(old_value, leave_zone)
    if event in {"arrival", "any_arrival"}:
        return old_value != "home" and new_value == "home"
    if event in {"departure", "any_departure"}:
        return old_value == "home" and new_value != "home"
    if event == "zone_change":
        return False
    zone_ids = config.get("zone_entity_ids") or [config["zone_entity_id"]]
    for zone_entity_id in zone_ids:
        zone_value = _zone_value(zone_entity_id, zone_lookup)
        if zone_value is None:
            continue
        if zone_entity_id == "zone.home":
            zone_value = "home"
        if event == "enter_zone" and old_value != zone_value and new_value == zone_value:
            return True
        if event == "leave_zone" and old_value == zone_value and new_value != zone_value:
            return True
    return False


@dataclass(slots=True)
class _NumericState:
    config: dict[str, Any]
    armed: bool


class EventTriggerManager:
    """Subscribe to configured entity changes and submit matches to dispatcher."""

    def __init__(
        self,
        *,
        get_automations: Callable[[], list[Any]],
        dispatch: Callable[[str, str, datetime, dict[str, Any]], Awaitable[Any]],
        subscribe: Callable[[set[str], Callable[[Any], Awaitable[None]]], Callable[[], None]],
        get_state: Callable[[str], Any | None],
        zone_lookup: Callable[[str], Any | None],
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self._get_automations = get_automations
        self._dispatch = dispatch
        self._subscribe = subscribe
        self._get_state = get_state
        self._zone_lookup = zone_lookup
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._unsubscribe: Callable[[], None] | None = None
        self._triggers: dict[str, list[tuple[Any, str, str, dict[str, Any], int]]] = {}
        self._numeric: dict[tuple[str, str, str, int], _NumericState] = {}

    def start(self) -> None:
        self.refresh()

    def refresh(self) -> None:
        """Replace subscriptions after automation create/update/delete."""
        if self._unsubscribe is not None:
            self._unsubscribe()
            self._unsubscribe = None
        self._triggers.clear()
        self._numeric.clear()
        entity_ids: set[str] = set()
        for automation in self._get_automations():
            if not getattr(automation, "enabled", False) or getattr(automation, "automation_type", None) != "event":
                continue
            for trigger in getattr(automation, "triggers", ()):
                trigger_type = getattr(trigger, "type", None)
                if trigger_type not in SUPPORTED_TRIGGER_TYPES:
                    continue
                try:
                    config = validate_event_trigger(trigger_type, trigger.config)
                except EventTriggerError:
                    continue
                for entity_id in config["entity_ids"]:
                    raw_specific = (config.get("entity_configs") or {}).get(entity_id)
                    specific_rules = raw_specific if isinstance(raw_specific, list) else ([raw_specific] if raw_specific else [None])
                    for rule_index, specific in enumerate(specific_rules):
                        effective_type = specific.get("type", trigger_type) if specific else trigger_type
                        entity_config = dict(config, entity_id=entity_id)
                        if specific:
                            entity_config.update({key: value for key, value in specific.items() if key != "type"})
                        self._triggers.setdefault(entity_id, []).append((automation, trigger.id, effective_type, entity_config, rule_index))
                        entity_ids.add(entity_id)
                        if effective_type == "numeric_state":
                            attribute = entity_config.get("attribute")
                            current = _numeric_state(self._get_state(entity_id), attribute)
                            threshold = next(entity_config[key] for key in ("above", "below", "equal") if key in entity_config)
                            # Attribute-only numeric rules are armed from their current value too.
                            armed = current is not None and (
                                current <= threshold if "above" in entity_config
                                else current >= threshold if "below" in entity_config
                                else current != threshold
                            )
                            self._numeric[(automation.id, trigger.id, entity_id, rule_index)] = _NumericState(entity_config, armed)
        if entity_ids:
            self._unsubscribe = self._subscribe(entity_ids, self._async_state_changed)

    async def _async_state_changed(self, event: Any) -> None:
        event_data = getattr(event, "data", event)
        entity_id = event_data.get("entity_id")
        old_state = event_data.get("old_state")
        new_state = event_data.get("new_state")
        if not isinstance(entity_id, str) or new_state is None:
            return
        dispatched_automations: set[str] = set()
        for automation, trigger_id, trigger_type, config, rule_index in tuple(self._triggers.get(entity_id, ())):
            now = self._now()
            if getattr(automation, "start_date", None) and now.date().isoformat() < automation.start_date:
                continue
            if now.date().isoformat() in getattr(automation, "excluded_dates", ()):
                continue
            if now.weekday() not in config.get("weekdays", range(7)):
                continue
            if automation.id in dispatched_automations:
                continue
            matched = False
            if trigger_type == "state":
                matched = matches_state_trigger(config, old_state, new_state)
            elif trigger_type == "presence":
                try:
                    normalized = validate_event_trigger(trigger_type, config)
                    if normalized.get("event") in {"first_arrival", "last_departure"}:
                        matched = matches_presence_group_trigger(
                            normalized, entity_id, old_state, new_state, self._get_state
                        )
                    else:
                        matched = matches_presence_trigger(normalized, old_state, new_state, self._zone_lookup, entity_id)
                except EventTriggerError:
                    matched = False
            elif trigger_type == "numeric_state":
                key = (automation.id, trigger_id, entity_id, rule_index)
                runtime = self._numeric.get(key)
                if runtime is None:
                    continue
                attribute = runtime.config.get("attribute")
                value = _numeric_state(new_state, attribute)
                if value is None:
                    continue
                old_value = _numeric_state(old_state, attribute)
                threshold = next(runtime.config[key] for key in ("above", "below", "equal") if key in runtime.config)
                hysteresis = runtime.config["hysteresis"]
                if "above" in runtime.config:
                    if runtime.armed and old_value is not None and old_value <= threshold < value:
                        matched = True
                        runtime.armed = False
                    elif not runtime.armed and value <= threshold - hysteresis:
                        runtime.armed = True
                elif "below" in runtime.config:
                    if runtime.armed and old_value is not None and old_value >= threshold > value:
                        matched = True
                        runtime.armed = False
                    elif not runtime.armed and value >= threshold + hysteresis:
                        runtime.armed = True
                else:
                    if runtime.armed and old_value is not None and old_value != threshold and value == threshold:
                        matched = True
                        runtime.armed = False
                    elif not runtime.armed and abs(value - threshold) > hysteresis:
                        runtime.armed = True
            if matched:
                dispatched_automations.add(automation.id)
                event_payload = {
                    "source": "event",
                    "entity_id": entity_id,
                    "trigger_type": trigger_type,
                    "from_state": _state_value(old_state),
                    "to_state": _state_value(new_state),
                }
                if config.get("attribute"):
                    event_payload["attribute"] = config["attribute"]
                    event_payload["from_attribute"] = _trigger_value(old_state, config["attribute"])
                    event_payload["to_attribute"] = _trigger_value(new_state, config["attribute"])
                if trigger_type == "presence" and config.get("event") in {"enter_zone", "leave_zone"}:
                    zone_ids = config.get("zone_entity_ids") or [config.get("zone_entity_id")]
                    relevant_state = _state_value(new_state if config.get("event") == "enter_zone" else old_state)
                    for zone_entity_id in zone_ids:
                        zone_name = _zone_value(zone_entity_id, self._zone_lookup)
                        if zone_entity_id == "zone.home":
                            zone_name = "home"
                        if zone_name == relevant_state:
                            event_payload["zone_entity_id"] = zone_entity_id
                            event_payload["zone_name"] = zone_name
                            break
                await self._dispatch(automation.id, trigger_id, self._now(), event_payload)

    def stop(self) -> None:
        if self._unsubscribe is not None:
            self._unsubscribe()
            self._unsubscribe = None
        self._triggers.clear()
        self._numeric.clear()
