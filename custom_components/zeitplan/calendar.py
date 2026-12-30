"""Read-only native Home Assistant calendar for Zeitplan schedules."""
from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta, timezone
from typing import Any

from homeassistant.components.calendar import CalendarEntity, CalendarEvent
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util
from homeassistant.helpers.event import async_track_state_change_event, async_track_time_change

from .const import DOMAIN
from .armed_periods import calculate_armed_periods
from .model import async_condition_matches

EVENT_CALENDAR_UPDATED = "zeitplan_calendar_updated"
_EXECUTION_STATUSES = {"executed", "error", "skipped"}
_EVENT_DURATION = timedelta(minutes=1)


def _utc(value: datetime) -> datetime:
    """Compare aware datetimes on the timeline, including DST folds."""
    return value.astimezone(timezone.utc)


def _calendar_boundary(value: datetime | date) -> datetime:
    """Normalize native HA calendar date/datetime boundaries for comparisons."""
    if isinstance(value, datetime):
        return dt_util.as_local(value)
    return datetime.combine(value, datetime.min.time(), tzinfo=dt_util.now().tzinfo)


def _local_datetime(value: Any) -> datetime | None:
    """Parse a stored timestamp and normalize it to Home Assistant local time."""
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str):
        parsed = dt_util.parse_datetime(value)
    else:
        return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt_util.now().tzinfo)
    return dt_util.as_local(parsed)


def _occurrence_history(
    history: list[dict[str, Any]], schedule_id: str, due: datetime
) -> list[dict[str, Any]]:
    """Return execution records for exactly one occurrence, excluding audit entries."""
    matches = []
    for item in history:
        if item.get("schedule_id") != schedule_id:
            continue
        if item.get("status") not in _EXECUTION_STATUSES:
            continue
        if item.get("event_type", "execution") == "audit":
            continue
        recorded_at = _local_datetime(item.get("at"))
        if recorded_at is not None and _utc(recorded_at) == _utc(due):
            matches.append(item)
    return matches


def _occurrence_history_index(
    history: list[dict[str, Any]],
) -> dict[tuple[str, datetime], list[dict[str, Any]]]:
    """Index execution records once instead of rescanning history per occurrence."""
    indexed: dict[tuple[str, datetime], list[dict[str, Any]]] = {}
    for item in history:
        schedule_id = item.get("schedule_id")
        if not isinstance(schedule_id, str) or not schedule_id:
            continue
        if item.get("status") not in _EXECUTION_STATUSES:
            continue
        if item.get("event_type", "execution") == "audit":
            continue
        recorded_at = _local_datetime(item.get("at"))
        if recorded_at is None:
            continue
        indexed.setdefault((schedule_id, _utc(recorded_at)), []).append(item)
    return indexed


def _execution_label(records: list[dict[str, Any]], *, past: bool) -> str:
    """Summarize execution records without treating missing evidence as failure."""
    if not past:
        return "Geplant – Bedingungen werden zum Ausführungszeitpunkt geprüft."
    if not records:
        return (
            "Kein Ausführungsnachweis vorhanden. Das bedeutet nicht zwingend, "
            "dass der Termin nicht ausgeführt wurde; beispielsweise kann Home "
            "Assistant nicht verfügbar gewesen sein oder der Protokolleintrag "
            "bereits gemäß Aufbewahrung gelöscht worden sein."
        )

    statuses = [item.get("status") for item in records]
    executed = statuses.count("executed")
    skipped = statuses.count("skipped")
    errors = statuses.count("error")
    if executed and (skipped or errors):
        result = "Teilweise ausgeführt"
    elif executed:
        result = "Ausgeführt"
    elif errors:
        result = "Fehler"
    else:
        result = "Nicht ausgeführt"

    messages = [str(item.get("message", "")).strip() for item in records]
    details = "; ".join(message for message in messages if message)
    return f"{result}. " + (details if details else "Details im Ausführungsprotokoll.")


def _condition_lines(
    hass: HomeAssistant, node: Any, depth: int = 0
) -> list[str]:
    """Describe configured conditions without reading or exposing live states."""
    indent = " " * depth
    if not isinstance(node, dict):
        return [f"{indent}Ungültige Bedingung"]

    operator = node.get("operator")
    if operator in ("and", "or"):
        children = node.get("children")
        if not isinstance(children, list) or not children:
            return [f"{indent}Leere {'UND' if operator == 'and' else 'ODER'}-Gruppe"]
        lines = [f"{indent}{'UND' if operator == 'and' else 'ODER'}:"]
        for child in children:
            lines.extend(_condition_lines(hass, child, depth + 2))
        return lines

    def entity_name(entity_id: Any) -> str:
        if not isinstance(entity_id, str) or not entity_id:
            return "Unbekannte Entität"
        state = hass.states.get(entity_id)
        if state is not None:
            friendly_name = state.attributes.get("friendly_name")
            if isinstance(friendly_name, str) and friendly_name.strip():
                return friendly_name.strip()
        object_id = entity_id.split(".", 1)[-1]
        return object_id.replace("_", " ").strip().capitalize() or entity_id

    kind = node.get("type")
    if kind == "vacation":
        requirement = (
            "muss aktiv sein"
            if node.get("vacation_mode", "during") == "during"
            else "darf nicht aktiv sein"
        )
        label = f"Urlaubsmodus {requirement}"
    elif kind == "binary":
        entity_id = node.get("entity_id")
        inverted = bool(node.get("invert", False)) or node.get("state", "on") == "off"
        expected = "ausgeschaltet" if inverted else "eingeschaltet"
        label = f"{entity_name(entity_id)} muss {expected} sein"
    elif kind in ("home", "away"):
        entity_id = node.get("entity_id")
        expected = "zu Hause" if kind == "home" else "abwesend"
        label = f"{entity_name(entity_id)} muss {expected} sein"
    elif kind == "zone":
        entity_id = node.get("entity_id")
        zone_ids = node.get("zone_entity_ids")
        if zone_ids is None:
            zone_ids = [node.get("zone_entity_id", "")]
        if not isinstance(zone_ids, list):
            zone_ids = []
        zone_names = ", ".join(entity_name(zone_id) for zone_id in zone_ids)
        if node.get("invert", False):
            label = f"{entity_name(entity_id)} darf sich in keiner dieser Zonen befinden: {zone_names}"
        else:
            label = f"{entity_name(entity_id)} muss sich in mindestens einer dieser Zonen befinden: {zone_names}"
    elif kind == "state":
        entity_id = node.get("entity_id")
        expected = str(node.get("state", ""))
        label = f"{entity_name(entity_id)} muss den Zustand „{expected}“ haben"
    elif kind == "calendar":
        calendar_id = node.get("calendar_entity_id")
        calendar_name = entity_name(calendar_id)
        if node.get("calendar_match", "any") == "title":
            search = str(node.get("calendar_title", "")).strip()
            label = (
                f"Kalender {calendar_name} darf keinen Termin mit „{search}“ im Titel enthalten"
                if node.get("invert", False)
                else f"Kalender {calendar_name} muss einen Termin mit „{search}“ im Titel enthalten"
            )
        else:
            label = (
                f"Kalender {calendar_name} darf zum Ausführungszeitpunkt keinen Termin enthalten"
                if node.get("invert", False)
                else f"Kalender {calendar_name} muss zum Ausführungszeitpunkt einen Termin enthalten"
            )
    else:
        label = f"Unbekannter Bedingungstyp ({kind or 'nicht angegeben'})"

    return [f"{indent}• {label}"]


class ZeitplanCalendar(CalendarEntity):
    """Expose Zeitplan occurrences without calendar write capabilities."""

    _attr_name = "HA-Zeitplan"
    _attr_unique_id = "ha_zeitplan_calendar"
    _attr_icon = "mdi:calendar-clock"
    _attr_supported_features = 0

    def __init__(self, entry: ConfigEntry) -> None:
        super().__init__()
        self._entry_id = entry.entry_id
        self._visible_events: list[CalendarEvent] = []
        self._visibility_initialized = False
        # Reuse the 400-day occurrence snapshot when only condition states change.
        # Schedule/history changes invalidate it through EVENT_CALENDAR_UPDATED.
        self._state_events_cache: list[CalendarEvent] | None = None
        self._state_events_cache_date = None
        self._state_events_generation = 0
        self._state_refresh_lock = asyncio.Lock()
        self._condition_state_unsub = None
        self._condition_listener_entities: set[str] = set()

    def _condition_entities(self) -> set[str]:
        """Collect entities whose state can change calendar visibility."""
        result: set[str] = set()

        def visit(node: Any) -> None:
            if not isinstance(node, dict):
                return
            operator = node.get("operator")
            if operator in ("and", "or"):
                for child in node.get("children", []):
                    visit(child)
                return
            kind = node.get("type")
            if kind == "vacation":
                result.add("switch.zeitplan_urlaub")
            elif kind == "calendar":
                entity_id = node.get("calendar_entity_id")
                if isinstance(entity_id, str):
                    result.add(entity_id)
            else:
                entity_id = node.get("entity_id")
                if isinstance(entity_id, str):
                    result.add(entity_id)
                if kind in ("home", "away", "zone"):
                    result.add("zone.home")
                if kind == "zone":
                    zone_ids = node.get("zone_entity_ids")
                    if zone_ids is None:
                        zone_ids = [node.get("zone_entity_id")]
                    result.update(item for item in zone_ids if isinstance(item, str))

        for schedule in self._data.get("schedules", []):
            visit(schedule.get("condition"))
        for automation in self._data.get("automations", []):
            raw = automation.to_dict() if hasattr(automation, "to_dict") else automation
            if isinstance(raw, dict):
                visit(raw.get("conditions"))
        return result

    async def _condition_visibility(
        self,
        node: Any,
        evaluation_at: datetime,
        calendar_cache: dict[str, list[dict[str, Any]]],
        calendar_range: tuple[datetime, datetime],
        season_days: list[dict[str, Any]] | None = None,
        season_settings: dict[str, Any] | None = None,
    ) -> tuple[bool | None, bool]:
        """Return (actual condition result, whether its event should be shown)."""
        if not isinstance(node, dict):
            return True, True

        operator = node.get("operator")
        if operator in ("and", "or"):
            children = node.get("children")
            if not isinstance(children, list) or not children:
                return False, False
            results = [
                await self._condition_visibility(
                    child, evaluation_at, calendar_cache, calendar_range,
                    season_days, season_settings,
                )
                for child in children
            ]
            actual_values = [item[0] for item in results]
            visible_values = [item[1] for item in results]
            if operator == "and":
                if False in actual_values:
                    actual = False
                elif all(value is True for value in actual_values):
                    actual = True
                else:
                    actual = None
                visible = all(visible_values)
            else:
                if True in actual_values:
                    actual = True
                elif all(value is False for value in actual_values):
                    actual = False
                else:
                    actual = None
                visible = any(visible_values)
            return actual, visible

        from .model import async_condition_matches

        matched, detail = await async_condition_matches(
            self.hass,
            node,
            evaluation_at=evaluation_at,
            calendar_cache=calendar_cache,
            calendar_range=calendar_range,
            season_days=season_days,
            season_settings=season_settings,
        )
        detail_lower = detail.casefold()
        if any(
            marker in detail_lower
            for marker in (
                "nicht verfügbar",
                "unbekannt",
                "konnte nicht abgefragt werden",
                "kein gültiger binärer zustand",
            )
        ):
            # Unknown states are not treated as false: keep the event visible.
            return None, True
        if matched:
            return True, True

        kind = node.get("type")
        defaults = {
            "vacation": False,
            "home": True,
            "away": True,
            "zone": True,
            "binary": True,
            "state": True,
            "calendar": False,
        }
        show_when_false = self._entry_options.get(
            f"calendar_show_{kind}_when_false", defaults.get(kind, True)
        )
        return False, bool(show_when_false)

    @property
    def _entry_options(self) -> dict[str, Any]:
        """Return integration options without coupling calendar data to storage."""
        entry = self.hass.config_entries.async_get_entry(self._entry_id)
        return dict(entry.options) if entry is not None else {}
    
    async def _filter_visible_events(
        self,
        events: list[CalendarEvent],
        start_date: datetime,
        end_date: datetime,
    ) -> list[CalendarEvent]:
        """Apply per-condition visibility preferences while preserving AND/OR logic."""
        schedules = {
            str(item.get("id")): item
            for item in self._data.get("schedules", [])
            if item.get("id")
        }
        calendar_cache: dict[str, list[dict[str, Any]]] = {}
        visible: list[CalendarEvent] = []
        for event in events:
            # Historical entries are immutable records: never re-evaluate them
            # against today's live condition states.
            if _utc(event.end_datetime_local) <= _utc(dt_util.now()):
                visible.append(event)
                continue
            uid_parts = str(event.uid or "").split(":", 2)
            schedule = schedules.get(uid_parts[1]) if len(uid_parts) > 1 else None
            condition = schedule.get("condition") if schedule else None
            if not condition:
                visible.append(event)
                continue
            actual, should_show = await self._condition_visibility(
                condition,
                event.start_datetime_local,
                calendar_cache,
                (start_date, end_date),
            )
            if not should_show:
                continue
            if actual is False:
                visible.append(
                    CalendarEvent(
                        start=event.start,
                        end=event.end,
                        summary=f"{event.summary} (deaktiviert)",
                        description=(
                            "Termin ist deaktiviert, da mindestens eine Bedingung "
                            "nicht erfüllt ist.\n" + (event.description or "")
                        ),
                        location=event.location,
                        uid=event.uid,
                        recurrence_id=event.recurrence_id,
                        rrule=event.rrule,
                        status=event.status,
                    )
                )
            elif actual is None:
                visible.append(
                    CalendarEvent(
                        start=event.start,
                        end=event.end,
                        summary=event.summary,
                        description=(
                            "Bedingungen konnten nicht vollständig geprüft werden; "
                            "der Termin bleibt sichtbar.\n" + (event.description or "")
                        ),
                        location=event.location,
                        uid=event.uid,
                        recurrence_id=event.recurrence_id,
                        rrule=event.rrule,
                        status=event.status,
                    )
                )
            else:
                visible.append(event)
        return visible

    def _subscribe_condition_state_changes(self) -> None:
        """Track the currently configured condition entities, refreshing after edits."""
        entity_ids = self._condition_entities()
        if entity_ids == self._condition_listener_entities:
            return
        if self._condition_state_unsub is not None:
            self._condition_state_unsub()
            self._condition_state_unsub = None
        self._condition_listener_entities = entity_ids
        if entity_ids:
            self._condition_state_unsub = async_track_state_change_event(
                self.hass, entity_ids, self._handle_condition_state_change
            )

    def _unsubscribe_condition_state_changes(self) -> None:
        """Stop listening to condition entities when the calendar is unloaded."""
        if self._condition_state_unsub is not None:
            self._condition_state_unsub()
            self._condition_state_unsub = None
        self._condition_listener_entities = set()

    @callback
    def _invalidate_state_events_cache(self) -> None:
        """Invalidate the native snapshot and supersede any calculation in flight."""
        self._state_events_generation += 1
        self._state_events_cache = None
        self._state_events_cache_date = None

    @callback
    def _handle_condition_state_change(self, _event: Any) -> None:
        # Only entities referenced by live conditions are subscribed here.
        self._invalidate_state_events_cache()
        self.hass.async_create_task(self._async_refresh_event_state())

    @callback
    def _handle_midnight(self, _now: datetime | None = None) -> None:
        """Rebuild the rolling 400-day snapshot at the start of each local day."""
        self._invalidate_state_events_cache()
        self.hass.async_create_task(self._async_refresh_event_state())

    async def _calculate_armed_calendar_events(
        self, start: datetime, end: datetime
    ) -> list[CalendarEvent]:
        """Build native HA calendar events from the same armed-period engine as the card."""
        data = self._data
        engine = data.get("engine")
        if engine is None:
            return []
        automations = [
            item.to_dict() if hasattr(item, "to_dict") else item
            for item in data.get("automations", [])
        ]
        async def calculate_periods():
            return await calculate_armed_periods(
                self.hass,
                data.get("schedules", []),
                engine,
                start,
                end,
                data.get("season_days", []),
                data.get("season_settings", {}),
                async_condition_matches,
                automations=automations,
                condition_visibility=self._condition_visibility,
            )

        cache = data.get("calendar_period_cache")
        if cache is None:
            periods = await calculate_periods()
        else:
            periods = await cache.async_get(
                ("native-calendar", start.isoformat(), end.isoformat()),
                calculate_periods,
            )
        events: list[CalendarEvent] = []
        for period in periods:
            period_start = _local_datetime(period.get("start"))
            period_end = _local_datetime(period.get("end"))
            if period_start is None or period_end is None or period_start >= period_end:
                continue
            kind = period.get("automation_type", "time")
            type_label = {
                "time": "Zeit",
                "presence": "Anwesenheit",
                "devices_sensors": "Geräte & Sensoren",
            }.get(kind, "Automation")
            description_lines = [
                f"Typ: {type_label}",
                "Scharf-Zeitraum: Die Automation ist in diesem Zeitraum aktiviert.",
            ]
            if period.get("condition_snapshot"):
                description_lines.append(
                    "Dynamische Bedingungen beruhen auf dem aktuell verfügbaren "
                    "Zustand und werden bei der tatsächlichen Ausführung erneut geprüft."
                )
            if period.get("all_day"):
                event_start, event_end = period_start.date(), period_end.date()
            else:
                event_start, event_end = period_start, period_end
            events.append(CalendarEvent(
                start=event_start,
                end=event_end,
                summary=str(period.get("name") or "ZeitPlan"),
                description="\\n".join(description_lines),
                uid=(
                    f"zeitplan:armed:{period.get('schedule_id')}:"
                    f"{period_start.isoformat()}:{period_end.isoformat()}"
                ),
            ))
        return sorted(events, key=lambda item: _utc(_calendar_boundary(item.start)))

    async def _async_refresh_event_state(self) -> None:
        """Refresh next-event state without duplicate or superseded calculations."""
        async with self._state_refresh_lock:
            while True:
                now = dt_util.now()
                snapshot_date = now.date()
                if (
                    self._state_events_cache is None
                    or self._state_events_cache_date != snapshot_date
                ):
                    generation = self._state_events_generation
                    start = now - timedelta(days=1)
                    end = now + timedelta(days=400)
                    events = await self._calculate_armed_calendar_events(start, end)
                    # A condition/configuration change or midnight may have happened
                    # while calendar services were being queried. Discard stale work.
                    if generation != self._state_events_generation:
                        continue
                    self._state_events_cache = events
                    self._state_events_cache_date = snapshot_date
                self._visible_events = list(self._state_events_cache or [])
                self._visibility_initialized = True
                self.async_write_ha_state()
                return

    @property
    def _data(self) -> dict[str, Any]:
        return self.hass.data.get(DOMAIN, {}).get(self._entry_id, {})

    def _event_description(
        self, schedule: dict[str, Any], records: list[dict[str, Any]], *, past: bool
    ) -> str:
        """Build a useful description from the schedule and its configured targets."""
        lines = [_execution_label(records, past=past)]
        description = schedule.get("description")
        if isinstance(description, str) and description.strip():
            lines.append(description.strip())

        targets = []
        for target in schedule.get("targets", []):
            if not isinstance(target, dict):
                continue
            entity_id = target.get("entity_id")
            label_id = target.get("label_id")
            if isinstance(entity_id, str) and entity_id:
                state = self.hass.states.get(entity_id)
                friendly_name = (
                    state.attributes.get("friendly_name", entity_id)
                    if state is not None else entity_id
                )
                targets.append(str(friendly_name))
            elif isinstance(label_id, str) and label_id:
                targets.append(f"Label: {label_id}")
        if targets:
            lines.append("Ziele: " + ", ".join(dict.fromkeys(targets)))

        condition = schedule.get("condition")
        if condition:
            lines.append("Bedingungen:")
            lines.extend(_condition_lines(self.hass, condition))
            lines.append("Für die Kalenderanzeige werden die aktuell verfügbaren Zustände verwendet; Kalenderbedingungen werden für den jeweiligen Terminzeitpunkt ausgewertet. Bei der Ausführung werden alle Bedingungen zum tatsächlichen Ausführungszeitpunkt erneut geprüft.")
        if records:
            lines.append(
                "Ausführungsdetails und Benutzerinformationen stehen "
                "im HA-Zeitplan-Ausführungsprotokoll."
            )
        return "\n".join(lines)

    def _calendar_events(
        self, start_date: datetime, end_date: datetime
    ) -> list[CalendarEvent]:
        """Build calendar events from the existing 0.6.0 schedule and history data."""
        data = self._data
        engine = data.get("engine")
        if engine is None:
            return []

        start = dt_util.as_local(start_date)
        end = dt_util.as_local(end_date)
        if _utc(end) <= _utc(start):
            return []

        schedules = data.get("schedules", [])
        history = data.get("history", [])
        history_index = _occurrence_history_index(history)
        now = dt_util.now()
        range_start_utc, range_end_utc = _utc(start), _utc(end)
        events: dict[tuple[str, datetime], CalendarEvent] = {}
        active_ids = {str(item.get("id")) for item in schedules if item.get("id")}

        # A one-minute marker can only overlap the query from the preceding
        # local date. The scheduler resolves recurrence, annual dates, seasons,
        # solar times and DST using the same 0.6.0 model as actual execution.
        current_day = start.date() - timedelta(days=1)
        while current_day <= end.date():
            for schedule in schedules:
                schedule_id = str(schedule.get("id") or "")
                if not schedule_id:
                    continue
                # Excluded dates represent individually suspended occurrences.
                # They are not emitted as active calendar events.
                if current_day.isoformat() in schedule.get("excluded_dates", []):
                    continue
                due = engine.due_for_day(schedule, current_day)
                if due is None:
                    continue

                due_utc = _utc(due)
                event_end = (due_utc + _EVENT_DURATION).astimezone(due.tzinfo)
                event_end_utc = _utc(event_end)
                if due_utc >= range_end_utc or event_end_utc <= range_start_utc:
                    continue

                records = history_index.get((schedule_id, due_utc), [])
                past = due_utc < _utc(now)
                description = self._event_description(schedule, records, past=past)
                if not schedule.get("enabled", True):
                    description = "Zeitplan ist deaktiviert.\n" + description

                events[(schedule_id, due_utc)] = CalendarEvent(
                    start=due,
                    end=event_end,
                    summary=str(schedule.get("name") or "Zeitplan"),
                    description=description,
                    uid=f"zeitplan:{schedule_id}:{due.isoformat()}",
                )
            current_day += timedelta(days=1)

        # Deleted schedules can only be reconstructed from retained execution
        # records. The 0.6.0 history schema stores the name, occurrence timestamp,
        # status and affected entity IDs; no extra persistent data is introduced.
        deleted: dict[tuple[str, datetime], list[dict[str, Any]]] = {}
        for item in history:
            schedule_id = str(item.get("schedule_id") or "")
            if not schedule_id or schedule_id in active_ids:
                continue
            if item.get("status") not in _EXECUTION_STATUSES:
                continue
            if item.get("event_type", "execution") == "audit":
                continue
            due = _local_datetime(item.get("at"))
            if due is None:
                continue
            due_utc = _utc(due)
            if due_utc >= range_end_utc or due_utc > _utc(now):
                continue
            deleted.setdefault((schedule_id, due_utc), []).append(item)

        for (schedule_id, due_utc), records in deleted.items():
            due = _local_datetime(records[0].get("at"))
            if due is None:
                continue
            event_end = (due_utc + _EVENT_DURATION).astimezone(due.tzinfo)
            if _utc(event_end) <= range_start_utc:
                continue
            first = records[0]
            description = "Zeitplan wurde gelöscht. " + _execution_label(records, past=True)
            entity_ids = sorted({
                entity_id
                for record in records
                for entity_id in (
                    record.get("entity_ids", [])
                    if isinstance(record.get("entity_ids", []), list)
                    else []
                )
                if isinstance(entity_id, str)
            })
            if entity_ids:
                description += "\nZiele: " + ", ".join(entity_ids)
            events[(schedule_id, due_utc)] = CalendarEvent(
                start=due,
                end=event_end,
                summary=f"{first.get('name') or 'Zeitplan'} (gelöscht)",
                description=description,
                uid=f"zeitplan:{schedule_id}:{due.isoformat()}",
            )

        return sorted(events.values(), key=lambda event: _utc(event.start_datetime_local))

    @property
    def event(self) -> CalendarEvent | None:
        """Return the next upcoming or currently active occurrence."""
        now = dt_util.now()
        if self._visibility_initialized:
            events = self._visible_events
        else:
            events = self._calendar_events(now - timedelta(days=1), now + timedelta(days=400))
        return next(
            (event for event in events if _utc(_calendar_boundary(event.end)) > _utc(now)),
            None,
        )

    async def async_get_events(
        self,
        hass: HomeAssistant,
        start_date: datetime,
        end_date: datetime,
    ) -> list[CalendarEvent]:
        """Return armed intervals for the requested calendar range."""
        return await self._calculate_armed_calendar_events(start_date, end_date)

    async def async_added_to_hass(self) -> None:
        """Refresh calendar subscribers when schedules or condition entities change."""
        await super().async_added_to_hass()

        @callback
        def handle_update(_event: Any) -> None:
            self._invalidate_state_events_cache()
            self._subscribe_condition_state_changes()
            self.hass.async_create_task(self._async_refresh_event_state())

        self.async_on_remove(self.hass.bus.async_listen(EVENT_CALENDAR_UPDATED, handle_update))
        self.async_on_remove(self._unsubscribe_condition_state_changes)
        self.async_on_remove(
            async_track_time_change(
                self.hass, self._handle_midnight, hour=0, minute=0, second=5
            )
        )
        self._subscribe_condition_state_changes()
        self.hass.async_create_task(self._async_refresh_event_state())


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the read-only Zeitplan calendar entity."""
    async_add_entities([ZeitplanCalendar(entry)])
