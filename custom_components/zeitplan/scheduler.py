"""Reliable, single-timer scheduler for Zeitplan.

The scheduler never replays occurrences missed while Home Assistant was stopped.
A small runtime grace window handles event-loop delays while HA is running.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Awaitable, Callable

from homeassistant.core import HomeAssistant
from homeassistant.helpers.event import async_track_point_in_time
from astral import sun as astral_sun
from homeassistant.helpers.sun import get_astral_observer
from homeassistant.util import dt as dt_util

from .model import season_matches

_LOGGER = logging.getLogger(__name__)


class ScheduleEngine:
    def __init__(
        self,
        hass: HomeAssistant,
        schedules: Callable[[], list[dict[str, Any]]],
        execute: Callable[[dict[str, Any], datetime], Awaitable[None]],
        log: Callable[[dict[str, Any], str, str, datetime | None], None],
        persist: Callable[[], Awaitable[None]],
        *,
        scan_days: int = 400,
        runtime_grace_seconds: int = 120,
        max_consecutive_failures: int = 3,
        initial_safety_state: dict[str, Any] | None = None,
        safety_changed: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ) -> None:
        self.hass = hass
        self._schedules = schedules
        self._execute = execute
        self._log = log
        self._persist = persist
        self._scan_days = scan_days
        self._runtime_grace = runtime_grace_seconds
        self._cancel: Callable[[], None] | None = None
        self._generation = 0
        self._run_lock = asyncio.Lock()
        self._stopped = False
        self._max_consecutive_failures = max(1, max_consecutive_failures)
        self._safety_changed = safety_changed
        restored = initial_safety_state or {}
        self._paused = bool(restored.get("paused", False))
        self._pause_reason = str(restored.get("reason", ""))[:500]
        self._paused_at = restored.get("since")
        self._consecutive_failures = int(restored.get("consecutive_failures", 0) or 0)
        self._last_error = str(restored.get("last_error", ""))[:500]
        self._next_run = None

    @property
    def next_run(self) -> datetime | None:
        return self._next_run

    _next_run: datetime | None = None

    @property
    def safety_status(self) -> dict[str, Any]:
        """Return a serializable snapshot of the engine safety state."""
        return {
            "paused": self._paused,
            "reason": self._pause_reason,
            "since": self._paused_at,
            "consecutive_failures": self._consecutive_failures,
            "last_error": self._last_error,
            "max_consecutive_failures": self._max_consecutive_failures,
        }

    async def _publish_safety_state(self) -> None:
        if self._safety_changed is None:
            return
        try:
            await self._safety_changed(self.safety_status)
        except Exception:
            _LOGGER.exception("Could not persist Zeitplan safety state")

    async def _trip_safety(self, reason: str, error: Exception | None = None) -> None:
        """Stop only this engine; Home Assistant and other integrations keep running."""
        if self._paused or self._stopped:
            return
        self._paused = True
        self._pause_reason = str(reason)[:500]
        self._last_error = f"{type(error).__name__}: {error}"[:500] if error else self._last_error
        self._paused_at = dt_util.now().isoformat()
        self._generation += 1
        if self._cancel:
            self._cancel()
            self._cancel = None
        self._next_run = None
        _LOGGER.critical("Zeitplan-Sicherheitsmodus aktiviert; Engine angehalten: %s", self._pause_reason)
        await self._publish_safety_state()

    async def async_resume(self) -> bool:
        """Manually resume after an operator has reviewed the recorded failure."""
        if self._stopped:
            return False
        self._paused = False
        self._pause_reason = ""
        self._paused_at = None
        self._consecutive_failures = 0
        self._last_error = ""
        await self._publish_safety_state()
        self.reschedule()
        _LOGGER.warning("Zeitplan-Engine wurde manuell aus dem Sicherheitsmodus wiederhergestellt")
        return not self._paused

    def due_for_day(self, schedule: dict[str, Any], day: date, *, include_excluded: bool = False) -> datetime | None:
        """Return the local occurrence on a date, or None if not applicable."""
        try:
            start = date.fromisoformat(schedule["start_date"])
            end = date.fromisoformat(schedule["end_date"]) if schedule.get("end_date") else None
            repeat_type = schedule.get("repeat_type", "weekly")
            weekdays = {int(value) for value in schedule.get("weekdays", [])}
            interval = int(schedule.get("interval_weeks", 1))
        except (KeyError, TypeError, ValueError):
            _LOGGER.exception("Invalid schedule date/repetition data: %s", schedule.get("id"))
            return None

        if not include_excluded and day.isoformat() in schedule.get("excluded_dates", []):
            return None
        if not season_matches(schedule.get("season"), day):
            return None
        if repeat_type == "once":
            if day != start:
                return None
        else:
            if day < start or (end and day > end) or day.weekday() not in weekdays:
                return None
            anchor_monday = start - timedelta(days=start.weekday())
            week_number = (day - anchor_monday).days // 7
            if week_number % interval:
                return None

        tz = dt_util.get_time_zone(self.hass.config.time_zone) or dt_util.now().tzinfo
        time_type = schedule.get("time_type", "fixed")
        if time_type == "fixed":
            try:
                clock = time.fromisoformat(schedule.get("time", "07:00"))
            except (TypeError, ValueError):
                return None
            naive = datetime.combine(day, clock)
            candidate = naive.replace(tzinfo=tz, fold=0)
            # Nonexistent local times during the spring DST transition are skipped.
            roundtrip = candidate.astimezone(timezone.utc).astimezone(tz).replace(tzinfo=None)
            if roundtrip != naive:
                return None
            return candidate

        if time_type in ("sunrise", "sunset"):
            try:
                observer = get_astral_observer(self.hass)
                calculator = astral_sun.sunrise if time_type == "sunrise" else astral_sun.sunset
                event_utc = calculator(observer, date=day, tzinfo=timezone.utc)
                event_local = event_utc.astimezone(tz)
            except (ValueError, TypeError, OverflowError):
                _LOGGER.debug("Sun event %s unavailable on %s", time_type, day, exc_info=True)
                return None
            offset = int(schedule.get("offset", 0))
            return event_local + timedelta(minutes=offset)
        return None

    def occurrences(self, start: datetime, days: int) -> list[tuple[datetime, dict[str, Any]]]:
        """Build upcoming occurrences without mutating schedule state."""
        result: list[tuple[datetime, dict[str, Any]]] = []
        first_day = start.date()
        for schedule in self._schedules():
            if not schedule.get("enabled", True):
                continue
            for offset in range(max(1, days)):
                due = self.due_for_day(schedule, first_day + timedelta(days=offset))
                if due is not None and due >= start:
                    result.append((due, schedule))
        return sorted(result, key=lambda item: item[0])

    def reschedule(self) -> None:
        """Cancel the old timer and schedule exactly one next wake-up."""
        if self._stopped or self._paused:
            return
        self._generation += 1
        generation = self._generation
        if self._cancel:
            self._cancel()
            self._cancel = None
        self._next_run = None

        try:
            now = dt_util.now()
            candidates: list[tuple[datetime, dict[str, Any]]] = []
            for schedule in self._schedules():
                if not schedule.get("enabled", True):
                    continue
                for offset in range(self._scan_days + 1):
                    day = now.date() + timedelta(days=offset)
                    due = self.due_for_day(schedule, day)
                    if due is not None and due > now:
                        candidates.append((due, schedule))
                        break
        except Exception as err:
            _LOGGER.exception("Zeitplan-Scheduler konnte keinen nächsten Termin berechnen")
            self.hass.async_create_task(self._trip_safety("Fehler bei der Terminberechnung", err))
            return

        if not candidates:
            wake_at = now + timedelta(hours=12)
            self._next_run = wake_at
            def wake_callback(fired_at: datetime) -> None:
                self.hass.add_job(self._on_timer, generation, fired_at, [])
            try:
                self._cancel = async_track_point_in_time(self.hass, wake_callback, wake_at)
            except Exception as err:
                self._next_run = None
                _LOGGER.exception("Zeitplan-Scheduler konnte den Wartetimer nicht registrieren")
                self.hass.async_create_task(self._trip_safety("Fehler beim Registrieren des Scheduler-Timers", err))
            return

        next_due = min(item[0] for item in candidates)
        due_schedules = [s for due, s in candidates if abs((due - next_due).total_seconds()) < 1]
        self._next_run = next_due
        def due_callback(fired_at: datetime) -> None:
            self.hass.add_job(self._on_timer, generation, fired_at, due_schedules, next_due)
        try:
            self._cancel = async_track_point_in_time(self.hass, due_callback, next_due)
        except Exception as err:
            self._next_run = None
            _LOGGER.exception("Zeitplan-Scheduler konnte den nächsten Termin nicht registrieren")
            self.hass.async_create_task(self._trip_safety("Fehler beim Registrieren des Scheduler-Timers", err))

    async def _on_timer(
        self,
        generation: int,
        fired_at: datetime,
        schedules: list[dict[str, Any]],
        scheduled_for: datetime | None = None,
    ) -> None:
        if self._stopped or self._paused or generation != self._generation:
            return
        self._cancel = None
        now = dt_util.now()
        if scheduled_for is not None:
            lateness = max(0.0, (now - scheduled_for).total_seconds())
            async with self._run_lock:
                if lateness > self._runtime_grace:
                    try:
                        for schedule in schedules:
                            self._log(schedule, "skipped", f"Schaltzeit während des Betriebs verpasst ({int(lateness)} s Verspätung)", scheduled_for)
                        await self._persist()
                    except Exception as err:
                        _LOGGER.exception("Fehler beim Protokollieren eines verpassten Zeitplans")
                        await self._trip_safety("Fehler beim Speichern des Ausführungsprotokolls", err)
                else:
                    for schedule in schedules:
                        if generation != self._generation or self._stopped or self._paused:
                            break
                        try:
                            await self._execute(schedule, scheduled_for)
                            had_failures = self._consecutive_failures > 0
                            self._consecutive_failures = 0
                            self._last_error = ""
                            if had_failures:
                                await self._publish_safety_state()
                        except Exception as err:
                            self._consecutive_failures += 1
                            self._last_error = f"{type(err).__name__}: {err}"[:500]
                            _LOGGER.exception("Unerwarteter Zeitplanfehler (%s/%s)", self._consecutive_failures, self._max_consecutive_failures)
                            try:
                                self._log(schedule, "error", f"Unerwarteter Engine-Fehler: {self._last_error}", scheduled_for)
                                await self._persist()
                            except Exception:
                                _LOGGER.exception("Fehler beim Speichern des Engine-Fehlers")
                            if self._consecutive_failures >= self._max_consecutive_failures:
                                await self._trip_safety(
                                    f"{self._consecutive_failures} aufeinanderfolgende kritische Ausführungsfehler", err
                                )
                                break
                            await self._publish_safety_state()
        if not self._paused:
            self.reschedule()

    def stop(self) -> None:
        self._stopped = True
        self._generation += 1
        if self._cancel:
            self._cancel()
            self._cancel = None
        self._next_run = None
