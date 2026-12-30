"""Calculate effective armed intervals for legacy schedules and event automations."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any, Awaitable, Callable
from zoneinfo import ZoneInfo

from .performance import calendar_candidate_days


def _calendar_ids(node: Any) -> set[str]:
    if not isinstance(node, dict):
        return set()
    if node.get("operator") in ("and", "or"):
        result: set[str] = set()
        for child in node.get("children", []):
            result.update(_calendar_ids(child))
        return result
    entity_id = node.get("calendar_entity_id")
    return {
        entity_id
    } if node.get("type") == "calendar" and isinstance(entity_id, str) and entity_id.startswith("calendar.") else set()


def _has_dynamic_condition(node: Any) -> bool:
    """Whether a condition depends on live HA state rather than a dated interval."""
    if not isinstance(node, dict):
        return False
    if node.get("operator") in ("and", "or"):
        return any(_has_dynamic_condition(child) for child in node.get("children", []))
    return node.get("type") not in {"calendar", "season"}


def _event_datetime(value: Any, tz: Any) -> datetime | None:
    from homeassistant.util import dt as dt_util

    if not isinstance(value, str):
        return None
    parsed = dt_util.parse_datetime(value)
    if parsed is not None:
        return dt_util.as_local(parsed) if parsed.tzinfo else parsed.replace(tzinfo=tz)
    parsed_date = dt_util.parse_date(value)
    if parsed_date is None:
        return None
    # Home Assistant calendar end dates are exclusive for all-day events.
    return datetime.combine(parsed_date, time.min, tzinfo=tz)


def _window_for_day(day: date, execution: Any, tz: Any) -> tuple[datetime, datetime] | None:
    """Apply the execution policy's optional HH:MM time window.

    A missing time_window means the automation is armed for the complete local
    day. This is intentionally not the legacy schedule's trigger time: the
    calendar represents the armed period, not the instant an action fires.
    """
    window = execution.get("time_window") if isinstance(execution, dict) else None
    if window is None:
        start = datetime.combine(day, time.min, tzinfo=tz)
        return start, start + timedelta(days=1)
    if not isinstance(window, dict):
        return None
    try:
        start_time = time.fromisoformat(window["start"])
        end_time = time.fromisoformat(window["end"])
    except (KeyError, TypeError, ValueError):
        return None
    if start_time == end_time:
        return None
    start = datetime.combine(day, start_time, tzinfo=tz)
    end_day = day + timedelta(days=1) if end_time <= start_time else day
    end = datetime.combine(end_day, end_time, tzinfo=tz)
    return (start, end) if end > start else None


def _automation_trigger_weekdays(automation: dict[str, Any]) -> set[int]:
    """Union the weekdays configured on its event triggers."""
    weekdays: set[int] = set()
    for trigger in automation.get("triggers", []):
        if not isinstance(trigger, dict) or trigger.get("type") not in {"state", "numeric_state", "presence"}:
            continue
        config = trigger.get("config") or {}
        values = config.get("weekdays", list(range(7))) if isinstance(config, dict) else list(range(7))
        if isinstance(values, list):
            weekdays.update(value for value in values if type(value) is int and 0 <= value <= 6)
    return weekdays


def _automation_calendar_type(automation: dict[str, Any]) -> str:
    trigger_types = {
        item.get("type")
        for item in automation.get("triggers", [])
        if isinstance(item, dict)
    }
    if trigger_types and trigger_types <= {"presence"}:
        return "presence"
    if trigger_types and trigger_types <= {"state", "numeric_state"}:
        return "devices_sensors"
    return "event"


async def calculate_armed_periods(
    hass: Any,
    schedules: list[dict[str, Any]],
    engine: Any,
    start: datetime,
    end: datetime,
    season_days: list[dict[str, Any]],
    season_settings: dict[str, Any],
    condition_evaluator: Callable[..., Awaitable[tuple[bool, str]]],
    automations: list[dict[str, Any]] | None = None,
    condition_visibility: Callable[..., Awaitable[tuple[bool | None, bool]]] | None = None,
) -> list[dict[str, Any]]:
    """Return merged armed intervals intersecting [start, end).

    Legacy schedules use ScheduleEngine.due_for_day for recurrence, exclusions,
    annual dates, schedule-level seasons and their exact execution time.
    Event automations use trigger weekdays and execution.time_window to expose
    their continuous armed periods. Both use the same condition evaluator as
    actual automation dispatch.
    """
    from homeassistant.util import dt as dt_util

    start, end = dt_util.as_local(start), dt_util.as_local(end)
    if start >= end:
        return []
    tz = start.tzinfo or ZoneInfo(hass.config.time_zone)
    automations = automations or []

    owners: list[dict[str, Any]] = []
    for schedule in schedules:
        if schedule.get("enabled", True):
            owners.append({
                "id": schedule["id"],
                "name": schedule.get("name", "ZeitPlan"),
                "condition": schedule.get("condition"),
                "execution": schedule.get("execution") or {},
                "kind": "schedule",
                "calendar_type": "time",
                "schedule": schedule,
            })
    for automation in automations:
        if automation.get("enabled", True) and automation.get("type") == "event":
            weekdays = _automation_trigger_weekdays(automation)
            if weekdays:
                owners.append({
                    "id": automation["id"],
                    "name": automation.get("name", "ZeitPlan"),
                    "condition": automation.get("conditions"),
                    "execution": automation.get("execution") or {},
                    "kind": "event",
                    "weekdays": weekdays,
                    "excluded_dates": automation.get("excluded_dates", []),
                    "start_date": automation.get("start_date"),
                    "calendar_type": _automation_calendar_type(automation),
                })

    calendar_ids: set[str] = set()
    for owner in owners:
        calendar_ids.update(_calendar_ids(owner["condition"]))

    calendar_cache: dict[str, list[dict[str, Any]]] = {}
    unavailable_calendars: set[str] = set()
    for entity_id in sorted(calendar_ids):
        state = hass.states.get(entity_id)
        if state is None or state.state in ("unknown", "unavailable"):
            unavailable_calendars.add(entity_id)
            continue
        try:
            response = await hass.services.async_call(
                "calendar", "get_events",
                {"entity_id": entity_id, "start_date_time": start, "end_date_time": end},
                blocking=True, return_response=True,
            )
            payload = (response or {}).get(entity_id, {})
            calendar_cache[entity_id] = payload.get("events", []) if isinstance(payload, dict) else []
        except Exception:
            unavailable_calendars.add(entity_id)

    first_day = start.date() - timedelta(days=1)
    last_day = end.date()
    day_count = (last_day - first_day).days + 1
    result: list[dict[str, Any]] = []

    for owner in owners:
        condition = owner["condition"]
        owner_calendars = _calendar_ids(condition)
        if owner_calendars.intersection(unavailable_calendars):
            # Do not advertise an automation as armed if a required calendar
            # condition cannot be evaluated.
            continue

        candidate_windows: list[tuple[datetime, datetime]] = []
        if owner["kind"] == "schedule":
            # Weekly recurrence metadata can skip most days before invoking
            # the full scheduler. The scheduler remains authoritative for
            # exclusions, seasons, solar times and DST.
            candidate_days = calendar_candidate_days(
                owner["schedule"], first_day, day_count
            )
        else:
            candidate_days = [
                first_day + timedelta(days=offset)
                for offset in range(day_count)
                if (first_day + timedelta(days=offset)).weekday() in owner["weekdays"]
            ]
        for day in candidate_days:
            if owner["kind"] == "schedule":
                # Legacy time schedules represent one execution occurrence,
                # not an all-day armed interval. Keep the actual due time in
                # the calendar, matching ScheduleEngine and the former view.
                if day.isoformat() in owner["schedule"].get("excluded_dates", []):
                    continue
                due = engine.due_for_day(owner["schedule"], day)
                if due is None:
                    continue
                window = (due, due + timedelta(minutes=1))
            else:
                if owner.get("start_date") and day.isoformat() < owner["start_date"]:
                    continue
                if day.isoformat() in owner.get("excluded_dates", []):
                    continue
                window = _window_for_day(day, owner["execution"], tz)
            if window is None:
                continue
            left, right = max(window[0], start), min(window[1], end)
            if left < right:
                candidate_windows.append((left, right))

        active_intervals: list[tuple[datetime, datetime]] = []
        for window_start, window_end in candidate_windows:
            boundaries = {window_start, window_end}
            cursor = window_start.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
            while cursor < window_end:
                boundaries.add(cursor)
                cursor += timedelta(days=1)

            for entity_id in owner_calendars:
                for event in calendar_cache.get(entity_id, []):
                    if not isinstance(event, dict):
                        continue
                    event_start = _event_datetime(event.get("start"), tz)
                    event_end = _event_datetime(event.get("end"), tz)
                    if event_start and window_start < event_start < window_end:
                        boundaries.add(event_start)
                    if event_end and window_start < event_end < window_end:
                        boundaries.add(event_end)

            ordered = sorted(boundaries)
            for left, right in zip(ordered, ordered[1:]):
                if left >= right:
                    continue
                midpoint = left + (right - left) / 2
                if condition_visibility is not None:
                    _actual, should_show = await condition_visibility(
                        condition,
                        evaluation_at=midpoint,
                        calendar_cache=calendar_cache,
                        calendar_range=(start, end),
                        season_days=season_days,
                        season_settings=season_settings,
                    )
                else:
                    matched, _detail = await condition_evaluator(
                        hass,
                        condition,
                        evaluation_at=midpoint,
                        calendar_cache=calendar_cache,
                        calendar_range=(start, end),
                        season_days=season_days,
                        season_settings=season_settings,
                    )
                    should_show = matched
                if should_show:
                    active_intervals.append((left, right))

        active_intervals.sort(key=lambda item: item[0])
        merged: list[list[datetime]] = []
        for interval_start, interval_end in active_intervals:
            if merged and interval_start <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], interval_end)
            else:
                merged.append([interval_start, interval_end])

        for interval_start, interval_end in merged:
            duration = interval_end - interval_start
            result.append({
                "schedule_id": owner["id"],
                "owner_kind": "schedule" if owner["kind"] == "schedule" else "automation",
                "name": owner["name"],
                "start": interval_start.isoformat(),
                "end": interval_end.isoformat(),
                "all_day": (
                    interval_start.time() == time.min
                    and interval_end.time() == time.min
                    and duration.total_seconds() >= 86400
                    and duration.total_seconds() % 86400 == 0
                ),
                "automation_type": owner["calendar_type"],
                "condition_snapshot": _has_dynamic_condition(condition),
            })

    return sorted(result, key=lambda item: (item["start"], item["schedule_id"]))
