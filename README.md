# Zeitplan für Home Assistant – 0.3.2 (Testversion)

Eigenständige lokale Home-Assistant-Custom-Integration. Sie greift nicht in vorhandene Automationen ein. Diese Version ist für einen kontrollierten Funktionstest gedacht, noch nicht für einen unbeaufsichtigten Produktivbetrieb.

## Installieren über HACS

1. Vorher ein vollständiges Home-Assistant-Backup erstellen.
2. In HACS die drei Punkte oben rechts → **Benutzerdefinierte Repositories** öffnen.
3. Repository-URL `https://github.com/legospieler/ha-zeitplan` eintragen.
4. Kategorie **Integration** auswählen und hinzufügen.
5. In HACS nach **Zeitplan** suchen und herunterladen.
6. Home Assistant neu starten.
7. Einstellungen → Geräte & Dienste → **Integration hinzufügen** → **Zeitplan**.
8. Dashboard-Ressource hinzufügen:
   - URL: `/zeitplan/zeitplan-card.js`
   - Ressourcentyp: **JavaScript-Modul**
9. Eine manuelle Karte hinzufügen:
```yaml
type: custom:zeitplan-card
title: Zeitsteuerung
```

Alternativ kann die Integration manuell installiert werden: Den Ordner `custom_components/zeitplan` nach `/config/custom_components/zeitplan` kopieren. In deiner Docker-Installation ist das üblicherweise `/srv/docker/homeassistant/config/custom_components/zeitplan`. Danach Home Assistant neu starten.

## In dieser Testversion enthalten

- Speichern von Zeitplänen im Home-Assistant-Storage.
- Einzelne Zielaktionen mit festen Uhrzeiten, Sonnenaufgang oder Sonnenuntergang.
- Wiederholung jede 1.–4. Woche und Wochentagsauswahl.
- Start- und optionales Enddatum.
- Mehrere Zielaktionen in einem Zeitplan.
- Ein zentraler Scheduler-Timer; nach einem HA-Neustart werden verpasste Ereignisse nicht nachgeholt.
- Ausführungsprotokoll, Status und Entitätssperren im Backend.
- Grundlegende Lovelace-Karte zum Anlegen, Anzeigen, Bearbeiten, Kopieren und Löschen.

## Noch nicht vollständig

- Die Karte hat noch keinen vollständigen visuellen Editor für verschachtelte Anwesenheits-/Zonenbedingungen.
- Keine vollständige dynamische Auswahl aller HA-Dienste und ihrer jeweiligen Service-Schemata.
- Die gewünschte Kalender-Wochen-/Monatsansicht und die vollständige Entitätsdetailansicht sind in dieser Testoberfläche noch nicht umgesetzt.
- Ein echter Laufzeittest auf deiner Home-Assistant-Instanz ist noch nicht erfolgt.

## Sicherer erster Test

Zunächst nur einen ungefährlichen Testzeitplan mit einer unkritischen Test-Entität und einer Uhrzeit einige Minuten in der Zukunft anlegen. Prüfen:
1. Wird der Zeitplan nach Speichern angezeigt?
2. Wird der nächste Termin korrekt angezeigt?
3. Wird die Aktion einmal ausgeführt?
4. Erscheint das Ergebnis im Protokoll?
5. Bleiben bestehende HA-Automationen unverändert?

Keine Rollläden, Heizungen oder anderen sicherheits-/komfortkritischen Geräte für den ersten Test verwenden.

## Entwicklerprüfungen

```bash
python -m unittest discover -s tests -v
python -m compileall -q custom_components/zeitplan
node --check custom_components/zeitplan/www/zeitplan-card.js
```

Die Unit-Tests mit HA-Stubs ersetzen keinen Test mit Home Assistant Core.
