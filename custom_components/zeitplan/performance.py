"""Small, dependency-free helpers for dashboard read-path performance."""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any


def calendar_candidate_days(
    schedule: dict[str, Any], first_day: date, day_count: int
) -> list[date]:
    """Return dates worth passing to due_for_day for calendar rendering.

    Weekly schedules are filtered by their recurrence metadata first. The
    scheduler remains the source of truth for exclusions, seasons, DST, and
    sunrise/sunset calculations. Non-weekly or malformed legacy schedules
    retain the original full scan.
    """
    all_days = [first_day + timedelta(days=offset) for offset in range(day_count)]
    if schedule.get("repeat_type", "weekly") != "weekly":
        return all_days

    try:
        schedule_start = date.fromisoformat(schedule["start_date"])
        schedule_end = date.fromisoformat(schedule["end_date"]) if schedule.get("end_date") else None
        weekdays = {int(value) for value in schedule.get("weekdays", [])}
        interval = int(schedule.get("interval_weeks", 1))
        if interval < 1:
            return all_days
        anchor_monday = schedule_start - timedelta(days=schedule_start.weekday())
    except (KeyError, TypeError, ValueError):
        return all_days

    candidates = []
    for day in all_days:
        if day < schedule_start or (schedule_end is not None and day > schedule_end):
            continue
        if day.weekday() not in weekdays:
            continue
        if ((day - anchor_monday).days // 7) % interval:
            continue
        candidates.append(day)
    return candidates
