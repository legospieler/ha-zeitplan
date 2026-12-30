"""Generation-aware cache for calculated calendar armed periods."""
from __future__ import annotations

import asyncio
import copy
import json
from collections import OrderedDict
from typing import Any, Awaitable, Callable


class CalendarPeriodCache:
    """Share expensive period calculations until a relevant input changes."""

    def __init__(self, max_entries: int = 4) -> None:
        self._generation = 0
        self._values: OrderedDict[tuple[int, Any], list[dict[str, Any]]] = OrderedDict()
        self._lock = asyncio.Lock()
        self._max_entries = max(1, max_entries)

    def invalidate(self) -> None:
        """Invalidate every range after a relevant configuration or state change."""
        self._generation += 1
        self._values.clear()

    def invalidate_for_dependency(self, entity_id: str, dependencies: set[str]) -> bool:
        """Invalidate only when a configured condition dependency changed."""
        if entity_id not in dependencies:
            return False
        self.invalidate()
        return True

    async def async_get(
        self,
        key: Any,
        factory: Callable[[], Awaitable[list[dict[str, Any]]]],
    ) -> list[dict[str, Any]]:
        """Return a defensive copy and discard work superseded during calculation."""
        while True:
            generation = self._generation
            async with self._lock:
                if generation != self._generation:
                    continue
                cache_key = (generation, key)
                cached = self._values.get(cache_key)
                if cached is not None:
                    self._values.move_to_end(cache_key)
                    return copy.deepcopy(cached)

                value = await factory()
                if generation != self._generation:
                    # A state/configuration change happened while awaiting HA.
                    # Never publish or return a result calculated from old inputs.
                    continue
                self._values[cache_key] = copy.deepcopy(value)
                self._values.move_to_end(cache_key)
                while len(self._values) > self._max_entries:
                    self._values.popitem(last=False)
                return copy.deepcopy(value)


def calendar_config_signature(
    schedules: list[dict[str, Any]],
    automations: list[dict[str, Any]],
    season_days: list[dict[str, Any]],
    season_settings: dict[str, Any],
) -> str:
    """Stable signature for every persisted input that affects armed periods."""
    return json.dumps(
        [schedules, automations, season_days, season_settings],
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )



def calendar_history_signature(history: list[dict[str, Any]]) -> str:
    """Sign only execution records that can change native calendar descriptions."""
    relevant = [
        item for item in history
        if isinstance(item, dict)
        and item.get("status") in {"executed", "error", "skipped"}
        and item.get("event_type", "execution") != "audit"
    ]
    return calendar_config_signature(relevant, [], [], {})

def calendar_dependency_entity_ids(
    schedules: list[dict[str, Any]],
    automations: list[dict[str, Any]],
) -> set[str]:
    """Collect live entities whose state can change a calculated armed period."""
    result: set[str] = set()

    def visit(node: Any) -> None:
        if not isinstance(node, dict):
            return
        if node.get("operator") in ("and", "or"):
            for child in node.get("children", []):
                visit(child)
            return

        kind = node.get("type")
        if kind == "vacation":
            result.add("switch.zeitplan_urlaub")
        elif kind == "calendar":
            entity_id = node.get("calendar_entity_id")
            if isinstance(entity_id, str) and entity_id.startswith("calendar."):
                result.add(entity_id)
        else:
            entity_id = node.get("entity_id")
            if isinstance(entity_id, str) and "." in entity_id:
                result.add(entity_id)
            if kind in {"home", "away", "zone"}:
                result.add("zone.home")
            if kind == "zone":
                zone_ids = node.get("zone_entity_ids")
                if not isinstance(zone_ids, list):
                    zone_ids = [node.get("zone_entity_id")]
                result.update(
                    item for item in zone_ids
                    if isinstance(item, str) and item.startswith("zone.")
                )

    for schedule in schedules:
        visit(schedule.get("condition"))
    for automation in automations:
        raw = automation.to_dict() if hasattr(automation, "to_dict") else automation
        if isinstance(raw, dict):
            visit(raw.get("conditions"))
    return result

def invalidate_for_config_change(
    cache: CalendarPeriodCache,
    previous_signature: str,
    current_signature: str,
) -> bool:
    """Invalidate only when persisted calendar inputs actually changed."""
    if previous_signature == current_signature:
        return False
    cache.invalidate()
    return True
