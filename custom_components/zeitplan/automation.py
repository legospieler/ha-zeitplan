"""Shared automation data model for the ZeitPlan 0.7 architecture.

This module deliberately has no Home Assistant imports.  The first migration
step is model-only: legacy schedules are represented through an adapter and
continue to be persisted and executed by the 0.6.x implementation.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any
import re


AUTOMATION_SCHEMA_VERSION = 1
AUTOMATION_TYPES = frozenset({"schedule", "event", "heating"})
_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")


class AutomationError(ValueError):
    """Raised when a shared automation definition is invalid."""


def _is_json_value(value: Any, depth: int = 0) -> bool:
    if depth > 12:
        return False
    if value is None or isinstance(value, (str, int, float, bool)):
        return True
    if isinstance(value, list):
        return len(value) <= 500 and all(_is_json_value(item, depth + 1) for item in value)
    if isinstance(value, dict):
        return len(value) <= 500 and all(
            isinstance(key, str) and _is_json_value(item, depth + 1)
            for key, item in value.items()
        )
    return False


def _require_id(value: Any, label: str) -> str:
    if not isinstance(value, str) or not _ID_PATTERN.fullmatch(value):
        raise AutomationError(f"{label} requires a stable identifier")
    return value


@dataclass(frozen=True, slots=True)
class AutomationTrigger:
    """One trigger definition; trigger-specific configuration stays opaque."""

    id: str
    type: str
    config: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "type": self.type, "config": deepcopy(self.config)}


@dataclass(frozen=True, slots=True)
class AutomationAction:
    """One action definition; execution semantics are provided by action handlers."""

    id: str
    type: str
    config: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "type": self.type, "config": deepcopy(self.config)}


@dataclass(frozen=True, slots=True)
class AutomationDefinition:
    """Versioned, storage-neutral representation of a ZeitPlan automation."""

    id: str
    name: str
    automation_type: str
    enabled: bool
    triggers: tuple[AutomationTrigger, ...]
    conditions: dict[str, Any] | None
    actions: tuple[AutomationAction, ...]
    source: dict[str, Any] = field(default_factory=dict)
    execution: dict[str, Any] = field(default_factory=dict)
    schema_version: int = AUTOMATION_SCHEMA_VERSION

    def to_dict(self) -> dict[str, Any]:
        result = {
            "schema_version": self.schema_version,
            "id": self.id,
            "name": self.name,
            "type": self.automation_type,
            "enabled": self.enabled,
            "triggers": [item.to_dict() for item in self.triggers],
            "conditions": deepcopy(self.conditions),
            "actions": [item.to_dict() for item in self.actions],
            "source": deepcopy(self.source),
        }
        if self.execution:
            result["execution"] = deepcopy(self.execution)
        return result


def validate_automation(data: dict[str, Any]) -> AutomationDefinition:
    """Validate the common envelope without interpreting handler-specific data."""
    if not isinstance(data, dict):
        raise AutomationError("Automation must be an object")

    version = data.get("schema_version", AUTOMATION_SCHEMA_VERSION)
    if type(version) is not int or version != AUTOMATION_SCHEMA_VERSION:
        raise AutomationError(f"Unsupported automation schema version: {version!r}")

    automation_id = _require_id(data.get("id"), "Automation")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise AutomationError("Automation name is required")
    name = name.strip()[:100]

    automation_type = data.get("type")
    if automation_type not in AUTOMATION_TYPES:
        raise AutomationError("Unknown automation type")
    enabled = data.get("enabled", True)
    if type(enabled) is not bool:
        raise AutomationError("Automation enabled must be a boolean")

    raw_triggers = data.get("triggers")
    raw_actions = data.get("actions")
    if not isinstance(raw_triggers, list) or not raw_triggers:
        raise AutomationError("An automation requires at least one trigger")
    if not isinstance(raw_actions, list) or not raw_actions:
        raise AutomationError("An automation requires at least one action")

    triggers: list[AutomationTrigger] = []
    actions: list[AutomationAction] = []
    seen_ids = {automation_id}

    for raw, target, label in (
        *((item, triggers, "Trigger") for item in raw_triggers),
        *((item, actions, "Action") for item in raw_actions),
    ):
        if not isinstance(raw, dict):
            raise AutomationError(f"{label} must be an object")
        item_id = _require_id(raw.get("id"), label)
        if item_id in seen_ids:
            raise AutomationError(f"Duplicate identifier: {item_id}")
        seen_ids.add(item_id)
        item_type = raw.get("type")
        config = raw.get("config", {})
        if not isinstance(item_type, str) or not item_type.strip() or len(item_type) > 64:
            raise AutomationError(f"{label} type is required")
        if not isinstance(config, dict) or not _is_json_value(config):
            raise AutomationError(f"{label} configuration must contain JSON-compatible values")
        target.append((AutomationTrigger if label == "Trigger" else AutomationAction)(
            id=item_id, type=item_type.strip(), config=deepcopy(config)
        ))

    conditions = data.get("conditions")
    if conditions is not None and (
        not isinstance(conditions, dict) or not _is_json_value(conditions)
    ):
        raise AutomationError("Conditions must be a JSON-compatible object or null")

    source = data.get("source", {})
    if not isinstance(source, dict) or not _is_json_value(source):
        raise AutomationError("Automation source metadata must be JSON-compatible")

    execution = data.get('execution', {})
    if not isinstance(execution, dict) or not _is_json_value(execution):
        raise AutomationError('Execution policy must be a JSON-compatible object')
    cooldown = execution.get('cooldown_seconds', 0)
    if type(cooldown) not in (int, float) or not 0 <= cooldown <= 86400:
        raise AutomationError('Cooldown must be between 0 and 86400 seconds')
    normalized_execution = {'cooldown_seconds': float(cooldown)} if 'cooldown_seconds' in execution else {}
    max_runs = execution.get('max_runs')
    period = execution.get('period')
    if max_runs is not None or period is not None:
        if type(max_runs) is not int or not 1 <= max_runs <= 100000:
            raise AutomationError('Execution limit must be an integer between 1 and 100000')
        if not isinstance(period, str) or period not in {'minute', 'hour', 'day', 'month'}:
            raise AutomationError('Execution limit period must be minute, hour, day or month')
        normalized_execution.update({'max_runs': max_runs, 'period': period})
    time_window = execution.get('time_window')
    if time_window is not None:
        if not isinstance(time_window, dict):
            raise AutomationError('Execution time window must be an object')
        start = time_window.get('start')
        end = time_window.get('end')
        def valid_time(value: Any) -> bool:
            if not isinstance(value, str) or len(value) != 5 or value[2] != ':':
                return False
            hour, minute = value.split(':')
            return (
                hour.isdigit() and minute.isdigit()
                and 0 <= int(hour) <= 23 and 0 <= int(minute) <= 59
            )
        if not valid_time(start):
            raise AutomationError('Execution time window start must be HH:MM')
        if not valid_time(end):
            raise AutomationError('Execution time window end must be HH:MM')
        if start == end:
            raise AutomationError('Execution time window start and end must differ')
        normalized_execution['time_window'] = {'start': start, 'end': end}
    execution = normalized_execution


    return AutomationDefinition(
        id=automation_id,
        name=name,
        automation_type=automation_type,
        enabled=enabled,
        triggers=tuple(triggers),
        conditions=deepcopy(conditions),
        actions=tuple(actions),
        source=deepcopy(source),
        execution=execution,
        schema_version=version,
    )


def schedule_to_automation(schedule: dict[str, Any]) -> AutomationDefinition:
    """Expose a legacy schedule as a shared automation without changing its data.

    The complete legacy schedule is retained in the time trigger config.  Target
    dictionaries are carried verbatim as legacy_schedule_target actions so that
    label resolution, service validation, ordering and continue_on_error remain
    owned by the existing execution path until a later dispatcher migration.
    """
    if not isinstance(schedule, dict):
        raise AutomationError("Legacy schedule must be an object")
    schedule_id = _require_id(schedule.get("id"), "Legacy schedule")
    name = schedule.get("name")
    if not isinstance(name, str) or not name.strip():
        raise AutomationError("Legacy schedule name is required")
    targets = schedule.get("targets")
    if not isinstance(targets, list) or not targets:
        raise AutomationError("Legacy schedule requires at least one target")

    trigger = AutomationTrigger(
        id=f"{schedule_id}:time",
        type="time",
        config={"legacy_schedule": deepcopy(schedule)},
    )
    actions = tuple(
        AutomationAction(
            id=f"{schedule_id}:target:{index}",
            type="legacy_schedule_target",
            config={"target": deepcopy(target)},
        )
        for index, target in enumerate(targets)
    )
    return validate_automation({
        "schema_version": AUTOMATION_SCHEMA_VERSION,
        "id": schedule_id,
        "name": name,
        "type": "schedule",
        "enabled": schedule.get("enabled", True),
        "triggers": [trigger.to_dict()],
        "conditions": deepcopy(schedule.get("condition")),
        "actions": [item.to_dict() for item in actions],
        "source": {"kind": "legacy_schedule", "schedule_id": schedule_id},
        "execution": deepcopy(schedule.get("execution", {})),
    })


def schedules_to_automations(schedules: list[dict[str, Any]]) -> list[AutomationDefinition]:
    """Adapt a collection of legacy schedules, rejecting duplicate stable IDs."""
    if not isinstance(schedules, list):
        raise AutomationError("Legacy schedules must be a list")
    result: list[AutomationDefinition] = []
    seen: set[str] = set()
    for schedule in schedules:
        automation = schedule_to_automation(schedule)
        if automation.id in seen:
            raise AutomationError(f"Duplicate legacy schedule identifier: {automation.id}")
        seen.add(automation.id)
        result.append(automation)
    return result
)
        if not isinstance(start, str) or not time_pattern.fullmatch(start):
            raise AutomationError('Execution time window start must be HH:MM')
        if not isinstance(end, str) or not time_pattern.fullmatch(end):
            raise AutomationError('Execution time window end must be HH:MM')
        if start == end:
            raise AutomationError('Execution time window start and end must differ')
        normalized_execution['time_window'] = {'start': start, 'end': end}
    execution = normalized_execution

    return AutomationDefinition(
        id=automation_id,
        name=name,
        automation_type=automation_type,
        enabled=enabled,
        triggers=tuple(triggers),
        conditions=deepcopy(conditions),
        actions=tuple(actions),
        source=deepcopy(source),
        execution=execution,
        schema_version=version,
    )


def schedule_to_automation(schedule: dict[str, Any]) -> AutomationDefinition:
    """Expose a legacy schedule as a shared automation without changing its data.

    The complete legacy schedule is retained in the time trigger config.  Target
    dictionaries are carried verbatim as legacy_schedule_target actions so that
    label resolution, service validation, ordering and continue_on_error remain
    owned by the existing execution path until a later dispatcher migration.
    """
    if not isinstance(schedule, dict):
        raise AutomationError("Legacy schedule must be an object")
    schedule_id = _require_id(schedule.get("id"), "Legacy schedule")
    name = schedule.get("name")
    if not isinstance(name, str) or not name.strip():
        raise AutomationError("Legacy schedule name is required")
    targets = schedule.get("targets")
    if not isinstance(targets, list) or not targets:
        raise AutomationError("Legacy schedule requires at least one target")

    trigger = AutomationTrigger(
        id=f"{schedule_id}:time",
        type="time",
        config={"legacy_schedule": deepcopy(schedule)},
    )
    actions = tuple(
        AutomationAction(
            id=f"{schedule_id}:target:{index}",
            type="legacy_schedule_target",
            config={"target": deepcopy(target)},
        )
        for index, target in enumerate(targets)
    )
    return validate_automation({
        "schema_version": AUTOMATION_SCHEMA_VERSION,
        "id": schedule_id,
        "name": name,
        "type": "schedule",
        "enabled": schedule.get("enabled", True),
        "triggers": [trigger.to_dict()],
        "conditions": deepcopy(schedule.get("condition")),
        "actions": [item.to_dict() for item in actions],
        "source": {"kind": "legacy_schedule", "schedule_id": schedule_id},
        "execution": deepcopy(schedule.get("execution", {})),
    })


def schedules_to_automations(schedules: list[dict[str, Any]]) -> list[AutomationDefinition]:
    """Adapt a collection of legacy schedules, rejecting duplicate stable IDs."""
    if not isinstance(schedules, list):
        raise AutomationError("Legacy schedules must be a list")
    result: list[AutomationDefinition] = []
    seen: set[str] = set()
    for schedule in schedules:
        automation = schedule_to_automation(schedule)
        if automation.id in seen:
            raise AutomationError(f"Duplicate legacy schedule identifier: {automation.id}")
        seen.add(automation.id)
        result.append(automation)
    return result
