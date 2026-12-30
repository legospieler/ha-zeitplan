from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any
from uuid import uuid4


class ScheduleError(ValueError):
    """Invalid schedule configuration."""


ALLOWED_TIME_TYPES = {"fixed", "sunrise", "sunset"}
# Only entity-scoped generic services are permitted in schedule targets.
ALLOWED_HOMEASSISTANT_SERVICES = {"homeassistant.turn_on", "homeassistant.turn_off"}
MAX_CONDITION_DEPTH = 8
MAX_CONDITION_CHILDREN = 20


def _validate_zone_entity_reuse(node: Any) -> None:
    """An entity may repeat only when every occurrence excludes its zone."""
    occurrences: dict[str, list[bool]] = {}

    def visit(item: Any) -> None:
        if not isinstance(item, dict):
            return
        if item.get("operator") in ("and", "or"):
            for child in item.get("children", []):
                visit(child)
            return
        if item.get("type") == "zone":
            entity_id = item.get("entity_id")
            if isinstance(entity_id, str):
                occurrences.setdefault(entity_id, []).append(bool(item.get("invert", False)))

    visit(node)
    for entity_id, inversions in occurrences.items():
        if len(inversions) > 1 and not all(inversions):
            raise ScheduleError(
                f"{entity_id} darf bei „Muss in der Zone sein“ nur einmal vorkommen. "
                "Mehrfachverwendung ist nur bei „Darf nicht in der Zone sein“ erlaubt."
            )


def _validate_condition(node: Any, depth: int = 0, season_day_ids: set[str] | None = None) -> None:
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
            _validate_condition(child, depth + 1, season_day_ids)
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
    if kind == "season":
        season = node.get("season")
        if not isinstance(season, dict):
            raise ScheduleError("Bitte einen saisonalen Zeitraum konfigurieren")
        for side in ("start", "end"):
            anchor = season.get(f"{side}_anchor")
            if not isinstance(anchor, str) or not anchor or len(anchor) > 80 or not all(char.islower() or char.isdigit() or char == "_" for char in anchor):
                raise ScheduleError("Ungültiger saisonaler Bezugstag")
            if anchor != "fixed" and season_day_ids is not None and anchor not in season_day_ids:
                raise ScheduleError(f"Saisonaler Bezugstag {anchor} ist nicht vorhanden")
            if anchor == "fixed":
                raw_date = season.get(f"{side}_date")
                try:
                    month, day = (int(part) for part in str(raw_date).split("-", 1))
                    if not 1 <= month <= 12 or not 1 <= day <= 31:
                        raise ValueError
                    date(2000, month, day)
                except (TypeError, ValueError):
                    raise ScheduleError("Ungültiges festes Saison-Datum")
            else:
                try:
                    offset = int(season.get(f"{side}_offset_days", 0))
                except (TypeError, ValueError):
                    raise ScheduleError("Ungültiger saisonaler Tagesversatz")
                if not -366 <= offset <= 366:
                    raise ScheduleError("Saisonaler Tagesversatz muss zwischen -366 und 366 liegen")
        return
    if kind not in ("home", "away", "zone", "state", "vacation", "binary"):
        raise ScheduleError("Unbekannter Bedingungstyp")
    if kind == "vacation":
        if node.get("vacation_mode", "during") not in ("during", "outside"):
            raise ScheduleError("Ungültige Bedingung zum Urlaubsmodus")
        return
    entity_id = node.get("entity_id")
    if not isinstance(entity_id, str) or "." not in entity_id:
        raise ScheduleError("Für eine Bedingung muss eine Entität ausgewählt sein")
    if kind == "binary":
        domain = entity_id.split(".", 1)[0]
        if domain not in ("input_boolean", "binary_sensor"):
            raise ScheduleError("Für die Binärbedingung ist eine Bedingungsentität vom Typ input_boolean oder binary_sensor erforderlich")
        if node.get("state", "on") not in ("on", "off"):
            raise ScheduleError("Binärbedingungen erlauben nur Ein oder Aus")
    if kind == "zone":
        zone_ids = node.get("zone_entity_ids")
        if zone_ids is None:
            zone_ids = [node.get("zone_entity_id")]
        if not isinstance(zone_ids, list) or not zone_ids or len(zone_ids) > 50 or any(not isinstance(zone_id, str) or not zone_id.startswith("zone.") for zone_id in zone_ids) or len(set(zone_ids)) != len(zone_ids):
            raise ScheduleError("Bitte mindestens eine gültige Home-Assistant-Zone auswählen")
    if kind == "state" and not isinstance(node.get("state"), str):
        raise ScheduleError("Bitte einen Vergleichszustand angeben")



SEASON_ANCHORS = {
    "fixed", "first_advent", "good_friday", "easter_sunday",
    "easter_monday", "ascension_day", "pentecost_sunday", "pentecost_monday",
    "corpus_christi", "penitence_day", "christmas_eve", "new_year", "epiphany",
    "maundy_thursday", "ash_wednesday", "rose_monday", "weiberfastnacht",
    "second_advent", "third_advent", "fourth_advent", "volkstrauertag",
    "totensonntag", "mothers_day", "dst_summer", "dst_winter",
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


def season_matches(season: dict[str, Any] | None, day: date, season_days: list[dict[str, Any]] | None = None, season_settings: dict[str, Any] | None = None) -> bool:
    """Check a recurring annual date window, including windows crossing New Year."""
    if not season or not season.get("enabled", True):
        return True
    try:
        start_anchor = str(season["start_anchor"])
        end_anchor = str(season["end_anchor"])
        start_offset = 0 if start_anchor == "fixed" else int(season.get("start_offset_days", 0))
        end_offset = 0 if end_anchor == "fixed" else int(season.get("end_offset_days", 0))
        try:
            from .season_days import DEFAULT_SEASON_DAYS, season_day_date
        except ImportError:
            import importlib.util
            from pathlib import Path
            module_path = Path(__file__).with_name("season_days.py")
            spec = importlib.util.spec_from_file_location("zeitplan_season_days", module_path)
            if spec is None or spec.loader is None:
                raise
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            DEFAULT_SEASON_DAYS = module.DEFAULT_SEASON_DAYS
            season_day_date = module.season_day_date
        if season_days is None:
            season_days = DEFAULT_SEASON_DAYS
        catalogue = {item["id"]: item for item in season_days}
        valid_anchors = {"fixed"} | set(catalogue)
        if start_anchor not in valid_anchors or end_anchor not in valid_anchors:
            return False
        def anchor_date(anchor: str, year: int, fixed_date: str | None) -> date:
            if anchor == "fixed":
                return _season_anchor(anchor, year, fixed_date)
            return season_day_date(catalogue[anchor], year, season_settings)
        for start_year in (day.year - 1, day.year):
            start_raw = anchor_date(start_anchor, start_year, season.get("start_date"))
            end_year = start_year
            end_raw = anchor_date(end_anchor, end_year, season.get("end_date"))
            if end_raw < start_raw:
                end_year += 1
                end_raw = anchor_date(end_anchor, end_year, season.get("end_date"))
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


def validate_label_entity_overrides(target: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize per-entity label exclusions and action overrides."""
    excluded = target.get("excluded_entity_ids", [])
    if not isinstance(excluded, list) or len(excluded) > 500 or any(
        not isinstance(item, str) or item.count(".") != 1
        or len(item) > 255 or any(not part for part in item.split(".", 1))
        for item in excluded
    ) or len(set(excluded)) != len(excluded):
        raise ScheduleError("Label-Ausnahmen müssen eine eindeutige Liste gültiger Entitäten sein (maximal 500)")

    overrides = target.get("entity_overrides", {})
    if not isinstance(overrides, dict) or len(overrides) > 500:
        raise ScheduleError("Individuelle Label-Aktionen müssen ein Objekt mit höchstens 500 Entitäten sein")

    forbidden = {"entity_id", "device_id", "area_id", "floor_id", "target"}
    clean_overrides: dict[str, dict[str, Any]] = {}
    for override_entity, override in overrides.items():
        if (
            not isinstance(override_entity, str) or override_entity.count(".") != 1
            or len(override_entity) > 255
            or any(not part for part in override_entity.split(".", 1))
            or not isinstance(override, dict)
        ):
            raise ScheduleError("Ungültige individuelle Label-Ausnahme")
        mode = override.get("mode")
        if mode == "skip":
            clean_overrides[override_entity] = {"mode": "skip"}
            continue
        if mode != "custom":
            raise ScheduleError("Individuelle Label-Aktionen benötigen den Modus skip oder custom")
        entity_domain = override_entity.split(".", 1)[0]
        action_service = override.get("service")
        if (
            not isinstance(action_service, str) or action_service.count(".") != 1
            or any(not part for part in action_service.split(".", 1))
        ):
            raise ScheduleError(f"Für {override_entity} muss ein gültiger Dienst ausgewählt sein")
        service_domain = action_service.split(".", 1)[0]
        if service_domain != entity_domain and not (
            service_domain == "homeassistant" and action_service in ALLOWED_HOMEASSISTANT_SERVICES
        ):
            raise ScheduleError(f"Der Dienst {action_service} passt nicht zur Entität {override_entity}")
        if service_domain == "homeassistant" and action_service not in ALLOWED_HOMEASSISTANT_SERVICES:
            raise ScheduleError(f"Der allgemeine Home-Assistant-Dienst {action_service} ist nicht freigegeben")
        action_data = override.get("service_data", {})
        if not isinstance(action_data, dict) or not _json_safe(action_data):
            raise ScheduleError(f"Ungültige Aktionsdaten für {override_entity}")
        if forbidden.intersection(action_data):
            raise ScheduleError("Zielauswahl darf nur über die ausgewählte Entität erfolgen")
        clean_overrides[override_entity] = {
            "mode": "custom",
            "service": action_service,
            "service_data": dict(action_data),
            "value_label": str(override.get("value_label", action_service))[:100],
        }
    return {"excluded_entity_ids": list(excluded), "entity_overrides": clean_overrides}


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
        entity_id, label_id = target.get("entity_id"), target.get("label_id")
        service = target.get("service", "homeassistant.turn_on")
        if label_id is not None:
            if entity_id is not None or not isinstance(label_id, str) or not label_id or len(label_id) > 64:
                raise ScheduleError("Eine Label-Zielaktion benötigt ausschließlich eine gültige Label-ID")
            label_actions = target.get("label_actions")
            if label_actions is not None:
                if not isinstance(label_actions, dict) or len(label_actions) > 32:
                    raise ScheduleError("Typabhängige Label-Aktionen müssen ein Objekt mit höchstens 32 Entitätstypen sein")
                clean_label_actions = {}
                for domain, action in label_actions.items():
                    if not isinstance(domain, str) or not domain or len(domain) > 64 or not domain.replace("_", "").isalnum() or domain.lower() != domain:
                        raise ScheduleError("Ungültiger Entitätstyp in den Label-Aktionen")
                    if action == "none" or (isinstance(action, dict) and action.get("action") == "none"):
                        clean_label_actions[domain] = {"action": "none"}
                        continue
                    if not isinstance(action, dict):
                        raise ScheduleError(f"Aktion für {domain} ist ungültig")
                    action_service = action.get("service")
                    if not isinstance(action_service, str) or action_service.count(".") != 1:
                        raise ScheduleError(f"Für {domain} muss ein gültiger Dienst ausgewählt sein")
                    service_domain, _service_name = action_service.split(".", 1)
                    if service_domain != domain and not (
                        service_domain == "homeassistant"
                        and action_service in ALLOWED_HOMEASSISTANT_SERVICES
                    ):
                        raise ScheduleError(f"Der Dienst {action_service} passt nicht zum Entitätstyp {domain}")
                    if service_domain == "homeassistant" and action_service not in ALLOWED_HOMEASSISTANT_SERVICES:
                        raise ScheduleError(f"Der allgemeine Home-Assistant-Dienst {action_service} ist nicht freigegeben")
                    action_data = action.get("service_data", {})
                    if not isinstance(action_data, dict) or not _json_safe(action_data):
                        raise ScheduleError(f"Ungültige Aktionsdaten für {domain}")
                    forbidden = {"entity_id", "device_id", "area_id", "floor_id", "target"}
                    if forbidden.intersection(action_data):
                        raise ScheduleError("Zielauswahl darf nur über die ausgewählte Entität erfolgen")
                    clean_label_actions[domain] = {
                        "service": action_service,
                        "service_data": dict(action_data),
                        "value_label": str(action.get("value_label", action_service))[:100],
                    }
            else:
                if not isinstance(service, str) or service not in ALLOWED_HOMEASSISTANT_SERVICES:
                    raise ScheduleError("Alte Label-Ziele unterstützen nur Einschalten und Ausschalten")
                clean_label_actions = None
        else:
            if not isinstance(entity_id, str) or "." not in entity_id:
                raise ScheduleError("Jede Zielaktion benötigt eine Entität oder ein Label")
            if not isinstance(service, str) or service.count(".") != 1:
                raise ScheduleError("Jede Zielaktion benötigt einen gültigen Dienst")
            domain = service.split(".", 1)[0]
            entity_domain = entity_id.split(".", 1)[0]
            if domain == "homeassistant" and service not in ALLOWED_HOMEASSISTANT_SERVICES:
                raise ScheduleError(
                    f"Der allgemeine Home-Assistant-Dienst {service} ist nicht freigegeben"
                )
            if domain not in (entity_domain, "homeassistant"):
                raise ScheduleError(f"Der Dienst {service} passt nicht zur Entität {entity_id}")
            clean_label_actions = None

        if label_id is not None and clean_label_actions is not None:
            # The legacy top-level service is only a storage placeholder for typed labels.
            service = "homeassistant.turn_on"

        service_data = target.get("service_data", {})
        if not isinstance(service_data, dict) or not _json_safe(service_data):
            raise ScheduleError("Ungültige Aktionsdaten (nur JSON-kompatible Werte erlaubt)")
        if label_id is not None and service_data:
            raise ScheduleError("Label-Zielaktionen verwenden ihre Aktionsdaten je Entitätstyp")
        forbidden = {"entity_id", "device_id", "area_id", "floor_id", "target"}
        if forbidden.intersection(service_data):
            raise ScheduleError("Zielauswahl darf nur über die ausgewählte Entität erfolgen")
        clean_target = {
            "service": service,
            "service_data": dict(service_data),
            "value_label": str(target.get("value_label", service))[:100],
            "continue_on_error": bool(target.get("continue_on_error", True)),
        }
        if label_id is not None:
            clean_target["label_id"] = label_id
            if clean_label_actions is not None:
                clean_target["label_actions"] = clean_label_actions
            clean_target.update(validate_label_entity_overrides(target))
        else:
            clean_target["entity_id"] = entity_id
        clean_targets.append(clean_target)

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
    if repeat_type not in ("weekly", "once", "annual"):
        raise ScheduleError("Ungültige Wiederholungsart")
    try:
        interval = int(s.get("interval_weeks", 1))
        weekdays = [int(day) for day in s.get("weekdays", [])]
        offset = int(s.get("offset", 0))
    except (TypeError, ValueError) as err:
        raise ScheduleError("Wiederholung oder Zeitverschiebung ist ungültig") from err
    if interval < 1 or interval > 52:
        raise ScheduleError("Intervall muss zwischen 1 und 52 Wochen liegen")
    if repeat_type == "weekly" and (not weekdays or any(day not in range(7) for day in weekdays)):
        raise ScheduleError("Mindestens ein gültiger Wochentag ist erforderlich")
    season_day_id = s.get("season_day_id")
    annual_mode = s.get("annual_mode", "season" if season_day_id else "fixed")
    annual_date = s.get("annual_date")
    if repeat_type == "annual":
        if annual_mode not in ("fixed", "season"):
            raise ScheduleError("Ungültige jährliche Datumsart")
        if annual_mode == "season":
            if not isinstance(season_day_id, str) or not season_day_id.strip() or len(season_day_id) > 80:
                raise ScheduleError("Bitte einen saisonalen Tag für die jährliche Wiederholung auswählen")
            annual_date = None
        else:
            if not isinstance(annual_date, str) or len(annual_date) != 5 or annual_date[2] != "-":
                raise ScheduleError("Bitte ein gültiges jährliches Datum im Format MM-TT auswählen")
            try:
                month, day = (int(part) for part in annual_date.split("-", 1))
                date(2024, month, day)
            except (TypeError, ValueError):
                raise ScheduleError("Bitte ein gültiges jährliches Datum im Format MM-TT auswählen")
            season_day_id = None
        weekdays = []
        interval = 1
    else:
        season_day_id = None
        annual_mode = None
        annual_date = None
    if repeat_type == "once":
        weekdays = []
        interval = 1
    if offset < -120 or offset > 120 or offset % 5:
        raise ScheduleError("Die Zeitverschiebung zum Sonnenaufgang oder Sonnenuntergang muss zwischen -120 und +120 Minuten in 5-Minuten-Schritten liegen")
    if time_type == "fixed" and offset != 0:
        s["offset"] = 0

    excluded_dates = s.get("excluded_dates", [])
    if not isinstance(excluded_dates, list) or len(excluded_dates) > 5000:
        raise ScheduleError("Ausgesetzte Termine sind ungültig")
    try:
        excluded_dates = sorted({date.fromisoformat(str(value)).isoformat() for value in excluded_dates})
    except (TypeError, ValueError) as err:
        raise ScheduleError("Ein ausgesetzter Termin ist ungültig") from err

    season = s.get("season")
    if season is not None:
        if not isinstance(season, dict):
            raise ScheduleError("Saison-Einstellung ist ungültig")
        start_anchor = season.get("start_anchor")
        end_anchor = season.get("end_anchor")
        import re
        valid_anchor = lambda value: isinstance(value, str) and (value in SEASON_ANCHORS or re.fullmatch(r"custom_[a-z0-9_]{1,41}", value))
        if not valid_anchor(start_anchor) or not valid_anchor(end_anchor):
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
            raise ScheduleError("Tagesverschiebungen müssen ganze Tage sein")
        if not -366 <= start_offset <= 366 or not -366 <= end_offset <= 366:
            raise ScheduleError("Tagesverschiebungen müssen zwischen -366 und +366 Tagen liegen")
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
    _validate_zone_entity_reuse(s.get("condition"))
    s["targets"] = clean_targets
    s["enabled"] = bool(s.get("enabled", True))
    s["entity_enabled"] = {str(k): bool(v) for k, v in (s.get("entity_enabled") or {}).items()}
    s["repeat_type"] = repeat_type
    if repeat_type == "annual":
        s["annual_mode"] = annual_mode
        if annual_mode == "season":
            s["season_day_id"] = season_day_id
            s.pop("annual_date", None)
        else:
            s["annual_date"] = annual_date
            s.pop("season_day_id", None)
    else:
        s.pop("season_day_id", None)
        s.pop("annual_mode", None)
        s.pop("annual_date", None)
    s["interval_weeks"] = interval
    s["weekdays"] = sorted(set(weekdays))
    s["offset"] = offset if time_type != "fixed" else 0
    s["time_type"] = time_type
    s["excluded_dates"] = excluded_dates
    s.setdefault("condition", None)
    return s


def resolve_label_target_action(target: dict[str, Any], entity_id: str) -> dict[str, Any]:
    """Resolve a label member using entity override, exclusion, then domain default."""
    label_id = target.get("label_id")
    base = {
        "entity_id": entity_id,
        "label_id": label_id,
        "continue_on_error": target.get("continue_on_error", True),
    }
    if entity_id in target.get("excluded_entity_ids", []):
        return {**base, "_no_action": True, "_skip_reason": "explizit ausgeschlossen"}
    override = target.get("entity_overrides", {}).get(entity_id)
    if isinstance(override, dict):
        if override.get("mode") == "skip":
            return {**base, "_no_action": True, "_skip_reason": "individuell deaktiviert"}
        if override.get("mode") == "custom":
            return {
                **base,
                "service": override["service"],
                "service_data": dict(override.get("service_data", {})),
                "value_label": override.get("value_label", override["service"]),
            }
    label_actions = target.get("label_actions")
    if not isinstance(label_actions, dict):
        return {**target, "entity_id": entity_id}
    action = label_actions.get(entity_id.split(".", 1)[0])
    if not isinstance(action, dict) or action.get("action") == "none":
        return {**base, "_no_action": True, "_skip_reason": "keine Typ-Aktion"}
    return {
        **base,
        **action,
        "entity_id": entity_id,
        "label_id": label_id,
    }


def _known_state(state_obj) -> bool:
    return state_obj is not None and state_obj.state not in ("unknown", "unavailable", "none", "")

def _entity_display_name(hass, entity_id: str) -> str:
    """Return Home Assistant's friendly entity name instead of its technical ID."""
    state_obj = hass.states.get(entity_id) if isinstance(entity_id, str) else None
    if state_obj is not None:
        friendly_name = state_obj.attributes.get("friendly_name")
        if isinstance(friendly_name, str) and friendly_name.strip():
            return friendly_name.strip()
    object_id = entity_id.split(".", 1)[-1] if isinstance(entity_id, str) else str(entity_id)
    return object_id.replace("_", " ").strip().capitalize() or "Unbekannte Entität"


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

    kind = node.get("type")
    if kind == "vacation":
        entity_id = "switch.zeitplan_urlaub"
        state_obj = hass.states.get(entity_id)
        if not _known_state(state_obj):
            return False, f"{_entity_display_name(hass, entity_id)}: Urlaubsmodus ist nicht verfügbar"
        is_on = state_obj.state.casefold() in ("on", "true")
        ok = is_on if node.get("vacation_mode", "during") == "during" else not is_on
        expected = "Urlaubsmodus aktiv" if node.get("vacation_mode", "during") == "during" else "Urlaubsmodus nicht aktiv"
        return ok, f"{_entity_display_name(hass, entity_id)}: {'muss im Urlaubsmodus sein' if node.get('vacation_mode', 'during') == 'during' else 'darf nicht im Urlaubsmodus sein'} (aktuell {'aktiv' if is_on else 'inaktiv'})"
    entity_id = node.get("entity_id", "")
    state_obj = hass.states.get(entity_id)
    if not _known_state(state_obj):
        return False, f"{_entity_display_name(hass, entity_id)}: Status/Standort ist unbekannt"
    actual = state_obj.state
    if kind == "binary":
        normalized = actual.casefold()
        if normalized not in ("on", "off", "true", "false"):
            return False, f"{_entity_display_name(hass, entity_id)}: kein gültiger binärer Zustand ({actual})"
        is_on = normalized in ("on", "true")
        # Always compare with ON. Inversion means "run while not ON".
        inverted = bool(node.get("invert", False)) or node.get("state", "on") == "off"
        ok = not is_on if inverted else is_on
        expected = "ausgeschaltet" if inverted else "eingeschaltet"
        current = "eingeschaltet" if is_on else "ausgeschaltet"
        return ok, f"{_entity_display_name(hass, entity_id)}: muss {expected} sein (aktuell {current})"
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
        zone_ids = node.get("zone_entity_ids")
        if zone_ids is None:
            zone_ids = [node.get("zone_entity_id", "")]
        if not isinstance(zone_ids, list) or not zone_ids:
            return False, "Keine Zone ausgewählt"
        matches = []
        zone_names = []
        unavailable = []
        for zone_entity_id in zone_ids:
            zone_state = hass.states.get(zone_entity_id) if isinstance(zone_entity_id, str) else None
            if not isinstance(zone_entity_id, str) or not zone_entity_id.startswith("zone.") or not _known_state(zone_state):
                unavailable.append(str(zone_entity_id))
                continue
            expected_state = zone_entity_id.split(".", 1)[1]
            coordinate_match = _coordinates_in_zone(state_obj, zone_state)
            if coordinate_match is not None:
                matches.append(coordinate_match)
            else:
                expected_name = str(zone_state.attributes.get("friendly_name", expected_state)).casefold()
                matches.append(actual.casefold() in {expected_state.casefold(), expected_name})
            zone_names.append(str(zone_state.attributes.get("friendly_name", expected_state)))
        inverted = bool(node.get("invert", False))
        if inverted and unavailable:
            return False, "Mindestens eine Ausschlusszone ist nicht verfügbar: " + ", ".join(_entity_display_name(hass, item) for item in unavailable)
        if not matches:
            return False, "Keine ausgewählte Zone ist verfügbar"
        in_any_zone = any(matches)
        ok = not in_any_zone if inverted else in_any_zone
        expected = ("in keiner der Zonen " if inverted else "in mindestens einer Zone ") + ", ".join(zone_names)
    else:
        ok = actual == str(node.get("state", ""))
        expected = f"Zustand {node.get('state')}"
    if kind in ("home", "away"):
        current = "zu Hause" if actual.casefold() == "home" else "abwesend"
        required = "zu Hause" if kind == "home" else "abwesend"
        return ok, f"{_entity_display_name(hass, entity_id)}: muss {required} sein (aktuell {current})"
    if kind == "zone":
        current = "in einer der ausgewählten Zonen" if in_any_zone else "in keiner der ausgewählten Zonen"
        required = "in keiner der ausgewählten Zonen" if inverted else "in einer der ausgewählten Zonen"
        return ok, f"{_entity_display_name(hass, entity_id)}: muss {required} sein (aktuell {current})"
    return ok, f"{_entity_display_name(hass, entity_id)}: muss {expected.removeprefix('Zustand ')} sein (aktuell {actual})"



async def async_condition_report(hass, node: dict[str, Any] | None, evaluation_at: datetime | None = None, calendar_cache: dict[str, list[dict[str, Any]]] | None = None, calendar_range: tuple[datetime, datetime] | None = None) -> tuple[bool, list[dict[str, Any]]]:
    """Return the current result and a read-only, human-readable breakdown."""
    if not node:
        return True, [{"ok": True, "label": "Keine zusätzlichen Bedingungen"}]
    op = node.get("operator")
    if op in ("and", "or"):
        child_results = [await async_condition_report(hass, child, evaluation_at, calendar_cache, calendar_range) for child in node.get("children", [])]
        if not child_results:
            return False, [{"ok": False, "label": "Leere Bedingungsgruppe"}]
        ok = all(result[0] for result in child_results) if op == "and" else any(result[0] for result in child_results)
        rows = []
        for _child_ok, child_rows in child_results:
            rows.extend(child_rows)
        # The detail view lists each actual condition exactly once.
        # Group results are reflected by the overall status, not as duplicate rows.
        return ok, rows
    ok, label = await async_condition_matches(hass, node, evaluation_at, calendar_cache, calendar_range)
    return ok, [{"ok": ok, "label": label}]


async def async_condition_matches(hass, node: dict[str, Any] | None, evaluation_at: datetime | None = None, calendar_cache: dict[str, list[dict[str, Any]]] | None = None, calendar_range: tuple[datetime, datetime] | None = None, season_days: list[dict[str, Any]] | None = None, season_settings: dict[str, Any] | None = None) -> tuple[bool, str]:
    """Evaluate nested conditions, including calendar queries, fail-safe."""
    if not node:
        return True, "Keine Bedingung"
    op = node.get("operator")
    if op in ("and", "or"):
        results = [await async_condition_matches(hass, child, evaluation_at, calendar_cache, calendar_range, season_days, season_settings) for child in node.get("children", [])]
        if not results:
            return False, "Leere Bedingungsgruppe"
        ok = all(result[0] for result in results) if op == "and" else any(result[0] for result in results)
        failed = [result[1] for result in results if not result[0]]
        return ok, ("Alle UND-Bedingungen erfüllt" if op == "and" else "Mindestens eine ODER-Bedingung erfüllt") if ok else "; ".join(failed)[:300]

    if node.get("type") == "season":
        from homeassistant.util import dt as dt_util

        target = dt_util.as_local(evaluation_at) if evaluation_at is not None else dt_util.now()
        matched = season_matches(node.get("season"), target.date(), season_days, season_settings)
        if node.get("invert", False):
            matched = not matched
        return matched, "Saisonaler Zeitraum erfüllt" if matched else "Außerhalb des saisonalen Zeitraums"

    if node.get("type") == "calendar":
        from homeassistant.util import dt as dt_util

        entity_id = node.get("calendar_entity_id", "")
        state = hass.states.get(entity_id)
        if state is None or state.state in ("unknown", "unavailable"):
            return False, f"Kalender {_entity_display_name(hass, entity_id)} ist nicht verfügbar"
        target = dt_util.as_local(evaluation_at) if evaluation_at is not None else dt_util.now()
        day_start = target.replace(hour=0, minute=0, second=0, microsecond=0)
        day_end = day_start + timedelta(days=1)
        events = calendar_cache.get(entity_id) if calendar_cache is not None else None
        if events is None:
            query_start, query_end = calendar_range or (day_start, day_end)
            try:
                response = await hass.services.async_call(
                    "calendar", "get_events",
                    {"entity_id": entity_id, "start_date_time": query_start, "end_date_time": query_end},
                    blocking=True, return_response=True,
                )
            except Exception as err:
                return False, f"Kalender {_entity_display_name(hass, entity_id)} konnte nicht abgefragt werden: {err}"
            calendar_data = (response or {}).get(entity_id, {})
            events = calendar_data.get("events", []) if isinstance(calendar_data, dict) else []
            if calendar_cache is not None:
                calendar_cache[entity_id] = events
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
                        event_start = dt_util.as_local(day_start.replace(year=event_date.year, month=event_date.month, day=event_date.day))
                if event_end is None:
                    event_date = dt_util.parse_date(end_value)
                    if event_date is not None:
                        event_end = dt_util.as_local(day_start.replace(year=event_date.year, month=event_date.month, day=event_date.day))
                if event_start is None or event_end is None:
                    continue
                if event_start.tzinfo is None:
                    event_start = event_start.replace(tzinfo=target.tzinfo)
                else:
                    event_start = dt_util.as_local(event_start)
                if event_end.tzinfo is None:
                    event_end = event_end.replace(tzinfo=target.tzinfo)
                else:
                    event_end = dt_util.as_local(event_end)
                if not (event_start <= target < event_end):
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
        description = "passender Termin am Zielzeitpunkt vorhanden" if matched else "kein passender Termin am Zielzeitpunkt"
        return matched, f"Kalender {_entity_display_name(hass, entity_id)}: {description}"

    return condition_matches(hass, node)
