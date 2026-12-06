from __future__ import annotations

from datetime import date, time, timedelta
from typing import Any
from uuid import uuid4


class ScheduleError(ValueError):
    """Invalid schedule configuration."""


ALLOWED_TIME_TYPES = {"fixed", "sunrise", "sunset"}
MAX_CONDITION_DEPTH = 8
MAX_CONDITION_CHILDREN = 20


def _validate_condition(node: Any, depth: int = 0) -> None:
    if node is None:
        return
    if depth > MAX_CONDITION_DEPTH or not isinstance(node, dict):
        raise ScheduleError("Bedingung ist ungültig oder zu tief verschachtelt (max. 8 Ebenen)")
    op = node.get("operator")
    if op in ("and", "or"):
        children = node.get("children")
        if not isinstance(children, list) or not 1 <= len(children) <= MAX_CONDITION_CHILDREN:
            raise ScheduleError("UND-/ODER-Gruppen benötigen 1 bis 20 Bedingungen")
        for child in children:
            _validate_condition(child, depth + 1)
        return
    kind = node.get("type")
    if kind == "calendar":
        calendar_entity_id = node.get("calendar_entity_id")
        if not isinstance(calendar_entity_id, str) or not calendar_entity_id.startswith("calendar."):
            raise ScheduleError("Bitte eine Kalender-Entität auswählen")
        if node.get("calendar_match", "any") not in ("any", "title"):
            raise ScheduleError("Ungültige Kalender-Suche")
        if node.get("calendar_match") == "title" and not str(node.get("calendar_title", "")).strip():
            raise ScheduleError("Bitte einen Suchtext für den Kalendertermin eingeben")
        return
    if kind not in ("home", "away", "zone", "state"):
        raise ScheduleError("Unbekannter Bedingungstyp")
    entity_id = node.get("entity_id")
    if not isinstance(entity_id, str) or "." not in entity_id:
        raise ScheduleError("Für eine Bedingung muss eine Entität ausgewählt sein")
    if kind == "zone" and not isinstance(node.get("zone_entity_id"), str):
        raise ScheduleError("Bitte eine Home-Assistant-Zone auswählen")
    if kind == "state" and not isinstance(node.get("state"), str):
        raise ScheduleError("Bitte einen Vergleichszustand angeben")



SEASON_ANCHORS = {
    "fixed", "first_advent", "good_friday", "easter_sunday",
    "easter_monday", "ascension_day", "pentecost_sunday", "pentecost_monday",
    "corpus_christi", "penitence_day", "christmas_eve", "new_year", "epiphany",
}


def _easter_sunday(year: int) -> date:
    """Gregorian Easter Sunday (Meeus/Jones/Butcher algorithm)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = (h + l - 7 * m + 114) % 31 + 1
    return date(year, month, day)


def _season_anchor(anchor: str, year: int, month_day: str | None = None) -> date:
    if anchor == "fixed":
        month, day = (int(part) for part in str(month_day or "").split("-", 1))
        return date(year, month, day)
    easter = _easter_sunday(year)
    if anchor == "first_advent":
        return date(year, 12, 3) - timedelta(days=(date(year, 12, 3).weekday() + 1) % 7)
    if anchor == "good_friday":
        return easter - timedelta(days=2)
    if anchor == "easter_sunday":
        return easter
    if anchor == "easter_monday":
        return easter + timedelta(days=1)
    if anchor == "ascension_day":
        return easter + timedelta(days=39)
    if anchor == "pentecost_sunday":
        return easter + timedelta(days=49)
    if anchor == "pentecost_monday":
        return easter + timedelta(days=50)
    if anchor == "corpus_christi":
        return easter + timedelta(days=60)
    if anchor == "penitence_day":
        nov_23 = date(year, 11, 23)
        return nov_23 - timedelta(days=(nov_23.weekday() - 2) % 7)
    if anchor == "christmas_eve":
        return date(year, 12, 24)
    if anchor == "new_year":
        return date(year, 1, 1)
    if anchor == "epiphany":
        return date(year, 1, 6)
    raise ValueError(f"Unknown season anchor: {anchor}")


def season_matches(season: dict[str, Any] | None, day: date) -> bool:
    """Check a recurring annual date window, including windows crossing New Year."""
    if not season or not season.get("enabled", True):
        return True
    try:
        start_anchor = str(season["start_anchor"])
        end_anchor = str(season["end_anchor"])
        start_offset = 0 if start_anchor == "fixed" else int(season.get("start_offset_days", 0))
        end_offset = 0 if end_anchor == "fixed" else int(season.get("end_offset_days", 0))
        if start_anchor not in SEASON_ANCHORS or end_anchor not in SEASON_ANCHORS:
            return False
        for start_year in (day.year - 1, day.year):
            start_raw = _season_anchor(start_anchor, start_year, season.get("start_date"))
            end_year = start_year
            end_raw = _season_anchor(end_anchor, end_year, season.get("end_date"))
            if end_raw < start_raw:
                end_year += 1
                end_raw = _season_anchor(end_anchor, end_year, season.get("end_date"))
            start = start_raw + timedelta(days=start_offset)
            end = end_raw + timedelta(days=end_offset)
            if start <= day <= end:
                return not bool(season.get("invert", False))
        return bool(season.get("invert", False))
    except (KeyError, TypeError, ValueError, OverflowError):
        return False


def _json_safe(value: Any, depth: int = 0) -> bool:
    if depth > 8:
        return False
    if value is None or isinstance(value, (str, int, float, bool)):
        return True
    if isinstance(value, list):
        return len(value) <= 100 and all(_json_safe(item, depth + 1) for item in value)
    if isinstance(value, dict):
        return len(value) <= 100 and all(isinstance(k, str) and _json_safe(v, depth + 1) for k, v in value.items())
    return False


def validate_schedule(data: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise ScheduleError("Zeitplan muss ein Objekt sein")
    s = dict(data)
    s.setdefault("id", str(uuid4()))
    if not isinstance(s.get("name"), str) or not s["name"].strip():
        raise ScheduleError("Name fehlt")
    s["name"] = s["name"].strip()[:100]

    targets = s.get("targets")
    if not isinstance(targets, list) or not 1 <= len(targets) <= 50:
        raise ScheduleError("Ein Zeitplan benötigt 1 bis 50 Zielaktionen")
    clean_targets = []
    for target in targets:
        if not isinstance(target, dict):
            raise ScheduleError("Ungültige Zielaktion")
        entity_id, service = target.get("entity_id"), target.get("service")
        if not isinstance(entity_id, str) or "." not in entity_id or not isinstance(service, str) or "." not in service:
            raise ScheduleError("Jede Zielaktion benötigt eine Entität und einen Dienst im Format domain.service")
        domain = service.split(".", 1)[0]
        entity_domain = entity_id.split(".", 1)[0]
        if domain not in (entity_domain, "homeassistant"):
            raise ScheduleError(f"Der Dienst {service} passt nicht zur Entität {entity_id}")
        service_data = target.get("service_data", {})
        if not isinstance(service_data, dict) or not _json_safe(service_data):
            raise ScheduleError("Ungültige Aktionsdaten (nur JSON-kompatible Werte erlaubt)")
        forbidden = {"entity_id", "device_id", "area_id", "floor_id", "target"}
        if forbidden.intersection(service_data):
            raise ScheduleError("Zielauswahl darf nur über die ausgewählte Entität erfolgen")
        clean_targets.append({
            "entity_id": entity_id,
            "service": service,
            "service_data": dict(service_data),
            "value_label": str(target.get("value_label", service))[:100],
            "continue_on_error": bool(target.get("continue_on_error", True)),
        })

    time_type = s.get("time_type", "fixed")
    if time_type not in ALLOWED_TIME_TYPES:
        raise ScheduleError("Ungültiger Zeittyp")
    try:
        clock = time.fromisoformat(s.get("time", "07:00"))
        if clock.tzinfo is not None:
            raise ValueError("Timezone not allowed in local wall time")
        start = date.fromisoformat(s["start_date"])
        end = date.fromisoformat(s["end_date"]) if s.get("end_date") else None
    except (ValueError, KeyError, TypeError) as err:
        raise ScheduleError("Ungültige Uhrzeit oder Datumsangabe") from err
    if end and end < start:
        raise ScheduleError("Enddatum darf nicht vor dem Startdatum liegen")

    repeat_type = s.get("repeat_type", "weekly")
    if repeat_type not in ("weekly", "once"):
        raise ScheduleError("Ungültige Wiederholungsart")
    try:
        interval = int(s.get("interval_weeks", 1))
        weekdays = [int(day) for day in s.get("weekdays", [])]
        offset = int(s.get("offset", 0))
    except (TypeError, ValueError) as err:
        raise ScheduleError("Wiederholung oder Offset ist ungültig") from err
    if interval not in (1, 2, 3, 4):
        raise ScheduleError("Intervall muss 1 bis 4 Wochen betragen")
    if repeat_type == "weekly" and (not weekdays or any(day not in range(7) for day in weekdays)):
        raise ScheduleError("Mindestens ein gültiger Wochentag ist erforderlich")
    if repeat_type == "once":
        weekdays = []
        interval = 1
    if offset < -120 or offset > 120 or offset % 5:
        raise ScheduleError("Sonnenzeit-Offset muss zwischen -120 und +120 Minuten in 5-Minuten-Schritten liegen")
    if time_type == "fixed" and offset != 0:
        s["offset"] = 0

    excluded_dates = s.get("excluded_dates", [])
    if not isinstance(excluded_dates, list) or len(excluded_dates) > 5000:
        raise ScheduleError("Ausgenommene Kalendertage sind ungültig")
    try:
        excluded_dates = sorted({date.fromisoformat(str(value)).isoformat() for value in excluded_dates})
    except (TypeError, ValueError) as err:
        raise ScheduleError("Ein ausgenommener Kalendertag ist ungültig") from err

    season = s.get("season")
    if season is not None:
        if not isinstance(season, dict):
            raise ScheduleError("Saison-Einstellung ist ungültig")
        start_anchor = season.get("start_anchor")
        end_anchor = season.get("end_anchor")
        if start_anchor not in SEASON_ANCHORS or end_anchor not in SEASON_ANCHORS:
            raise ScheduleError("Bitte gültige Saison-Anfangs- und Endtage auswählen")
        for key in ("start_date", "end_date"):
            if season.get(key) is not None:
                try:
                    month, day = (int(part) for part in str(season[key]).split("-", 1))
                    date(2024, month, day)
                except (TypeError, ValueError):
                    raise ScheduleError("Saison-Daten müssen im Format MM-TT angegeben werden")
        if start_anchor == "fixed" and not season.get("start_date"):
            raise ScheduleError("Bitte ein Startdatum für die Saison angeben")
        if end_anchor == "fixed" and not season.get("end_date"):
            raise ScheduleError("Bitte ein Enddatum für die Saison angeben")
        try:
            start_offset = int(season.get("start_offset_days", 0))
            end_offset = int(season.get("end_offset_days", 0))
        except (TypeError, ValueError):
            raise ScheduleError("Saison-Offsets müssen ganze Tage sein")
        if not -366 <= start_offset <= 366 or not -366 <= end_offset <= 366:
            raise ScheduleError("Saison-Offsets müssen zwischen -366 und +366 Tagen liegen")
        s["season"] = {
            "enabled": True,
            "start_anchor": start_anchor,
            "start_date": season.get("start_date") if start_anchor == "fixed" else None,
            "start_offset_days": start_offset,
            "end_anchor": end_anchor,
            "end_date": season.get("end_date") if end_anchor == "fixed" else None,
            "end_offset_days": end_offset,
            "invert": bool(season.get("invert", False)),
        }

    _validate_condition(s.get("condition"))
    s["targets"] = clean_targets
    s["enabled"] = bool(s.get("enabled", True))
    s["entity_enabled"] = {str(k): bool(v) for k, v in (s.get("entity_enabled") or {}).items()}
    s["repeat_type"] = repeat_type
    s["interval_weeks"] = interval
    s["weekdays"] = sorted(set(weekdays))
    s["offset"] = offset if time_type != "fixed" else 0
    s["time_type"] = time_type
    s["excluded_dates"] = excluded_dates
    s.setdefault("condition", None)
    return s


def _known_state(state_obj) -> bool:
    return state_obj is not None and state_obj.state not in ("unknown", "unavailable", "none", "")


def _coordinates_in_zone(state_obj, zone_state) -> bool | None:
    """Return coordinate membership when the source exposes lat/lon attributes."""
    try:
        lat = float(state_obj.attributes.get("latitude"))
        lon = float(state_obj.attributes.get("longitude"))
        zlat = float(zone_state.attributes["latitude"])
        zlon = float(zone_state.attributes["longitude"])
        radius = float(zone_state.attributes.get("radius", 100))
    except (TypeError, ValueError, KeyError):
        return None
    from math import asin, cos, radians, sin, sqrt
    earth_radius = 6_371_000
    dlat = radians(zlat - lat)
    dlon = radians(zlon - lon)
    a = sin(dlat / 2) ** 2 + cos(radians(lat)) * cos(radians(zlat)) * sin(dlon / 2) ** 2
    distance = 2 * earth_radius * asin(sqrt(min(1.0, a)))
    return distance <= radius


def condition_matches(hass, node: dict[str, Any] | None) -> tuple[bool, str]:
    """Evaluate nested conditions fail-safe; unknown/unavailable is never true."""
    if not node:
        return True, "Keine Standortbedingung"
    op = node.get("operator")
    if op in ("and", "or"):
        results = [condition_matches(hass, child) for child in node.get("children", [])]
        if not results:
            return False, "Leere Bedingungsgruppe"
        ok = all(result[0] for result in results) if op == "and" else any(result[0] for result in results)
        failed = [result[1] for result in results if not result[0]]
        return ok, ("Alle UND-Bedingungen erfüllt" if op == "and" else "Mindestens eine ODER-Bedingung erfüllt") if ok else "; ".join(failed)[:300]

    entity_id = node.get("entity_id", "")
    state_obj = hass.states.get(entity_id)
    if not _known_state(state_obj):
        return False, f"Status/Standort von {entity_id} ist unbekannt"
    actual = state_obj.state
    kind = node.get("type")
    if kind == "home":
        home_zone = hass.states.get("zone.home")
        coordinate_match = _coordinates_in_zone(state_obj, home_zone) if home_zone is not None else None
        ok = coordinate_match if coordinate_match is not None else actual.casefold() == "home"
        expected = "zu Hause"
    elif kind == "away":
        home_zone = hass.states.get("zone.home")
        coordinate_match = _coordinates_in_zone(state_obj, home_zone) if home_zone is not None else None
        ok = (not coordinate_match) if coordinate_match is not None else actual.casefold() != "home"
        expected = "nicht zu Hause"
    elif kind == "zone":
        zone_entity_id = node.get("zone_entity_id", "")
        zone_state = hass.states.get(zone_entity_id)
        if not zone_entity_id.startswith("zone.") or not _known_state(zone_state):
            return False, f"Zone {zone_entity_id} ist nicht verfügbar"
        expected_state = zone_entity_id.split(".", 1)[1]
        coordinate_match = _coordinates_in_zone(state_obj, zone_state)
        if coordinate_match is not None:
            ok = coordinate_match
        else:
            expected_name = str(zone_state.attributes.get("friendly_name", expected_state)).casefold()
            ok = actual.casefold() in {expected_state.casefold(), expected_name}
        expected = f"Zone {zone_state.attributes.get('friendly_name', expected_state)}"
    else:
        ok = actual == str(node.get("state", ""))
        expected = f"Zustand {node.get('state')}"
    return ok, f"{entity_id}: {'erfüllt' if ok else f'{actual} statt {expected}'}"



async def async_condition_matches(hass, node: dict[str, Any] | None) -> tuple[bool, str]:
    """Evaluate nested conditions, including calendar queries, fail-safe."""
    if not node:
        return True, "Keine Bedingung"
    op = node.get("operator")
    if op in ("and", "or"):
        results = [await async_condition_matches(hass, child) for child in node.get("children", [])]
        if not results:
            return False, "Leere Bedingungsgruppe"
        ok = all(result[0] for result in results) if op == "and" else any(result[0] for result in results)
        failed = [result[1] for result in results if not result[0]]
        return ok, ("Alle UND-Bedingungen erfüllt" if op == "and" else "Mindestens eine ODER-Bedingung erfüllt") if ok else "; ".join(failed)[:300]

    if node.get("type") == "calendar":
        from datetime import timedelta
        from homeassistant.util import dt as dt_util

        entity_id = node.get("calendar_entity_id", "")
        state = hass.states.get(entity_id)
        if state is None or state.state in ("unknown", "unavailable"):
            return False, f"Kalender {entity_id} ist nicht verfügbar"
        now = dt_util.now()
        start = now
        end = now + timedelta(seconds=1)
        try:
            response = await hass.services.async_call(
                "calendar",
                "get_events",
                {
                    "entity_id": entity_id,
                    "start_date_time": start,
                    "end_date_time": end,
                },
                blocking=True,
                return_response=True,
            )
        except Exception as err:
            return False, f"Kalender {entity_id} konnte nicht abgefragt werden: {err}"
        calendar_data = (response or {}).get(entity_id, {})
        events = calendar_data.get("events", []) if isinstance(calendar_data, dict) else []
        search = str(node.get("calendar_title", "")).strip().casefold()
        matched = False
        for event in events:
            if not isinstance(event, dict):
                continue
            try:
                start_value = str(event.get("start", ""))
                end_value = str(event.get("end", ""))
                event_start = dt_util.parse_datetime(start_value)
                event_end = dt_util.parse_datetime(end_value)
                if event_start is None:
                    event_date = dt_util.parse_date(start_value)
                    if event_date is not None:
                        event_start = now.replace(year=event_date.year, month=event_date.month, day=event_date.day, hour=0, minute=0, second=0, microsecond=0)
                if event_end is None:
                    event_date = dt_util.parse_date(end_value)
                    if event_date is not None:
                        event_end = now.replace(year=event_date.year, month=event_date.month, day=event_date.day, hour=0, minute=0, second=0, microsecond=0)
                if event_start is None or event_end is None:
                    continue
                if event_start.tzinfo is None:
                    event_start = event_start.replace(tzinfo=now.tzinfo)
                if event_end.tzinfo is None:
                    event_end = event_end.replace(tzinfo=now.tzinfo)
                if not (event_start <= now < event_end):
                    continue
            except (TypeError, ValueError):
                continue
            if node.get("calendar_match", "any") == "title":
                summary = str(event.get("summary", "")).casefold()
                if search not in summary:
                    continue
            matched = True
            break
        if bool(node.get("invert", False)):
            matched = not matched
        description = "passender Termin vorhanden" if matched else "kein passender Termin vorhanden"
        return matched, f"Kalender {entity_id}: {description}"

    return condition_matches(hass, node)
