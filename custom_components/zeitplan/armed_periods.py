"""Calculate ZeitPlan's effective armed intervals for calendar rendering.

Intervals are derived from the same recurrence engine used for execution. Calendar
conditions are evaluated at their actual event boundaries; season conditions are
evaluated per local day. Dynamic entity conditions use their current HA state and
are therefore explicitly marked as a snapshot.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any, Awaitable, Callable
from zoneinfo import ZoneInfo


def _calendar_ids(node: Any) -> set[str]:
    if not isinstance(node, dict):
        return set()
    if node.get("operator") in ("and", "or"):
        result: set[str] = set()
        for child in node.get("children", []):
            result.update(_calendar_ids(child))
        return result
    entity_id = node.get("calendar_entity_id")
    return {entity_id} if node.get("type") == "calendar" and isinstance(entity_id, str) and entity_id.startswith("calendar.") else set()


def _event_datetime(value: Any, tz: Any, *, end: bool = False) -> datetime | None:
    from homeassistant.util import dt as dt_util

    if not isinstance(value, str):
        return None
    parsed = dt_util.parse_datetime(value)
    if parsed is not None:
        return dt_util.as_local(parsed) if parsed.tzinfo else parsed.replace(tzinfo=tz)
    parsed_date = dt_util.parse_date(value)
    if parsed_date is None:
        return None
    return datetime.combine(parsed_date, time.min, tzinfo=tz)


def _window_for_day(day: date, schedule: dict[str, Any], tz: Any) -> tuple[datetime, datetime] | None:
    """Return a daily execution window; missing window means the full local day."""
    execution = schedule.get("execution") or {}
    window = execution.get("time_window") if isinstance(execution, dict) else None
    if not isinstance(window, dict):
        start_time, end_time = time.min, time.min
        start = datetime.combine(day, start_time, tzinfo=tz)
        return start, start + timedelta(days=1)
    try:
        start_time = time.fromisoformat(window["start"])
        end_time = time.fromisoformat(window["end"])
    except (KeyError, TypeError, ValueError):
        return None
    start = datetime.combine(day, start_time, tzinfo=tz)
    end_day = day + timedelta(days=1) if end_time <= start_time else day
    end = datetime.combine(end_day, end_time, tzinfo=tz)
    return (start, end) if end > start else None


async def calculate_armed_periods(
    hass: Any,
    schedules: list[dict[str, Any]],
    engine: Any,
    start: datetime,
    end: datetime,
    season_days: list[dict[str, Any]],
    season_settings: dict[str, Any],
    condition_evaluator: Callable[..., Awaitable[tuple[bool, str]]],
) -> list[dict[str, Any]]:
    """Return merged armed intervals intersecting [start, end).

    Calendar events are fetched once per referenced calendar for the whole
    requested range. Their starts/ends, local midnights and execution-window
    edges form the exact evaluation boundaries (no minute-by-minute polling).
    """
    from homeassistant.util import dt as dt_util

    start, end = dt_util.as_local(start), dt_util.as_local(end)
    tz = start.tzinfo or ZoneInfo(hass.config.time_zone)
    calendar_ids: set[str] = set()
    for schedule in schedules:
        if schedule.get("enabled", True):
            calendar_ids.update(_calendar_ids(schedule.get("condition")))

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

    result: list[dict[str, Any]] = []
    first_day = start.date() - timedelta(days=1)
    last_day = end.date()
    day_count = (last_day - first_day).days + 1

    for schedule in schedules:
        if not schedule.get("enabled", True):
            continue
        condition_calendars = _calendar_ids(schedule.get("condition"))
        if condition_calendars.intersection(unavailable_calendars):
            # Fail closed: never advertise a period as armed when its calendar
            # condition could not be read.
            continue
        schedule_intervals: list[tuple[datetime, datetime]] = []
        for offset in range(day_count):
            day = first_day + timedelta(days=offset)
            if engine.due_for_day(schedule, day) is None:
                continue
            window = _window_for_day(day, schedule, tz)
            if window is None:
                continue
            window_start, window_end = window
            clip_start, clip_end = max(window_start, start), min(window_end, end)
            if clip_start >= clip_end:
                continue

            boundaries = {clip_start, clip_end}
            cursor = clip_start.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
            while cursor < clip_end:
                boundaries.add(cursor)
                cursor += timedelta(days=1)

            for entity_id in condition_calendars:
                for event in calendar_cache.get(entity_id, []):
                    if not isinstance(event, dict):
                        continue
                    event_start = _event_datetime(event.get("start"), tz)
                    event_end = _event_datetime(event.get("end"), tz, end=True)
                    if event_start and clip_start < event_start < clip_end:
                        boundaries.add(event_start)
                    if event_end and clip_start < event_end < clip_end:
                        boundaries.add(event_end)

            ordered = sorted(boundaries)
            for left, right in zip(ordered, ordered[1:]):
                if left >= right:
                    continue
                midpoint = left + (right - left) / 2
                matched, _detail = await condition_evaluator(
                    hass,
                    schedule.get("condition"),
                    evaluation_at=midpoint,
                    calendar_cache=calendar_cache,
                    calendar_range=(start, end),
                    season_days=season_days,
                    season_settings=season_settings,
                )
                if matched:
                    schedule_intervals.append((left, right))

        schedule_intervals.sort(key=lambda item: item[0])
        merged: list[list[datetime]] = []
        for interval_start, interval_end in schedule_intervals:
            if merged and interval_start <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], interval_end)
            else:
                merged.append([interval_start, interval_end])
        for interval_start, interval_end in merged:
            result.append({
                "schedule_id": schedule["id"],
                "name": schedule.get("name", "ZeitPlan"),
                "start": interval_start.isoformat(),
                "end": interval_end.isoformat(),
                "all_day": (
                    interval_start.time() == time.min
                    and interval_end == interval_start.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
                ),
                "condition_snapshot": bool(schedule.get("condition")),
            })

    return sorted(result, key=lambda item: (item["start"], item["schedule_id"]))
