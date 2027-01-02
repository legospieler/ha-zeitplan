import json
from pathlib import Path

WWW = Path(__file__).parents[1] / "custom_components/zeitplan/www"
KEYS = ['detail.partial', 'detail.check_unavailable', 'detail.all_met_now', 'detail.not_met_now', 'detail.schedule_disabled', 'detail.all_met', 'detail.not_met', 'detail.past', 'detail.exec_status', 'detail.logged_at', 'detail.no_info', 'detail.entry_preview_note', 'detail.refresh_card', 'detail.active', 'detail.inactive', 'detail.this_occurrence', 'detail.skipped', 'detail.repeat_card', 'detail.every_weeks', 'detail.validity_card', 'detail.from', 'detail.conditions', 'detail.season', 'detail.outside', 'detail.inside', 'detail.targets', 'detail.read_only']


def test_detail_keys_exist_and_are_used():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    for lang in ("de", "en"):
        data = json.loads((WWW / f"translations/{lang}.json").read_text(encoding="utf-8"))
        assert all(data.get(key) for key in KEYS)
    assert all(f"'{key}'" in card for key in KEYS)


def test_detail_texts_are_not_hardcoded():
    card = (WWW / "zeitplan-card.js").read_text(encoding="utf-8")
    for text in ("Vergangener Termin", "Dieser Termin</b>", "Alle erfüllt", "Zielaktionen</b>", "nur Leserechte"):
        assert text not in card, text
