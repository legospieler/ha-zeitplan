# Zeitplan für Home Assistant – 0.3.3 (Testversion)

Eigenständige lokale Home-Assistant-Custom-Integration. Sie greift nicht in vorhandene Automationen ein. Diese Version ist für einen kontrollierten Funktionstest gedacht, noch nicht für einen unbeaufsichtigten Produktivbetrieb.

## Installation aus dem privaten GitHub-Repository

Da dieses Repository privat ist, installiere die Dateien manuell:

1. Vorher ein vollständiges Home-Assistant-Backup erstellen.
2. In GitHub angemeldet das Repository öffnen: https://github.com/legospieler/ha-zeitplan
3. **Code → Download ZIP** wählen und das ZIP entpacken.
4. Den Ordner `custom_components/zeitplan` aus dem entpackten Repository nach `/config/custom_components/zeitplan` kopieren. Der Zielordner muss anschließend direkt `manifest.json`, `__init__.py`, `config_flow.py` usw. enthalten.
5. In deiner Docker-Installation liegt der Config-Pfad üblicherweise unter `/srv/docker/homeassistant/config`; der vollständige Zielpfad ist dann `/srv/docker/homeassistant/config/custom_components/zeitplan`.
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

**HACS-Hinweis:** HACS kann ein privates Repository normalerweise nicht wie ein öffentliches Custom Repository installieren. Ich habe die Repository-Sichtbarkeit nicht geändert.

## In dieser Testversion enthalten

- Speichern von Zeitplänen im Home-Assistant-Storage.
- Einzelne Zielaktionen mit festen Uhrzeiten, Sonnenaufgang oder Sonnenuntergang.
- Wiederholung jede 1.–4. Woche und Wochentagsauswahl.
- Start- und optionales Enddatum.
- Mehrere Zielaktionen in einem Zeitplan.
- Ein zentraler Scheduler-Timer; nach einem HA-Neustart werden verpasste Ereignisse nicht nachgeholt.
- Ausführungsprotokoll, Status und Entitätssperren im Backend.
- Sicherheitsmodus: drei aufeinanderfolgende unerwartete Engine-Fehler stoppen nur die Zeitplan-Engine; Home Assistant und andere Integrationen bleiben unberührt.
- Der Sicherheitsstopp wird gespeichert und bleibt auch nach einem HA-Neustart aktiv. Die Lovelace-Karte zeigt den Fehler und bietet eine bewusste manuelle Wiederherstellung.
- Fehler einzelner Service-Aktionen werden separat protokolliert; weitere Aktionen laufen gemäß `continue_on_error` weiter.
- Grundlegende Lovelace-Karte zum Anlegen, Anzeigen, Bearbeiten, Kopieren und Löschen.

## Sicherheitsmodus und Wiederherstellung

Wenn drei aufeinanderfolgende, unerwartete Fehler im Engine-Ausführungspfad auftreten, wird der Scheduler angehalten. Es werden keine weiteren Zeitpläne ausgeführt. HA wird nicht neu gestartet und andere Integrationen werden nicht beeinflusst. Home Assistant zeigt zusätzlich eine persistente Benachrichtigung.

Die Engine bleibt auch nach einem Neustart angehalten. Erst nach Prüfung des Ausführungsprotokolls kann sie über **„Nach Prüfung wiederherstellen“** in der Zeitplan-Karte manuell fortgesetzt werden. Verpasste Ausführungen werden dabei nicht nachgeholt.

Normale Fehler einzelner HA-Dienstaufrufe lösen nicht automatisch den globalen Sicherheitsstopp aus: Sie werden je Aktion protokolliert und isoliert behandelt.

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

Ein GitHub-Actions-Workflow für diese Prüfungen ist vorhanden. Die Unit-Tests mit HA-Stubs ersetzen keinen Test mit Home Assistant Core.
