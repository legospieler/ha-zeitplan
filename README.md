# Zeitplan für Home Assistant – Scheduler 0.3.1-testfix

Eigenständige lokale Home-Assistant-Custom-Integration mit Lovelace-Karte. Sie ersetzt oder verändert keine vorhandenen Home-Assistant-Automationen.

## Abnahmestatus
Die Python-Syntax, JavaScript-Syntax und 13 lokale Unit-Tests (Datenmodell, Bedingungen, Wochenrhythmus, Sommer-/Winterzeit und Sonnenzeitberechnung) wurden für dieses Paket als erfolgreich dokumentiert. Home Assistant Core war in der Build-Umgebung nicht installiert. Ein echter Start der Integration, WebSocket-Aufruf und Geräte-Service-Aufruf auf einer HA-Instanz sind daher nicht bestätigt. Zuerst in einer Testinstanz installieren.

## Scheduler
- Ein zentraler Timer für den jeweils nächsten Termin; kein Sekunden-Polling.
- Timer-Neuberechnung bei Änderungen; veraltete Callbacks werden per Generation-ID verworfen.
- Nach HA-Start werden nur zukünftige Termine eingeplant; verpasste Ereignisse werden nicht nachgeholt.
- Verspätete Callbacks haben ein Ausführungsfenster von 120 Sekunden; danach wird übersprungen.
- HA-Zeitzone, DST-Behandlung und Sonnenaufgang/-untergang mit Offset −120 bis +120 Minuten.
- Zeitpläne und ihre Aktionen werden sequenziell ausgeführt. Status, Entitätssperren und Verfügbarkeit werden vor Aktionen erneut geprüft.
- Fehler werden pro Aktion protokolliert; weitere Aktionen laufen standardmäßig weiter.
- Standortbedingungen unterstützen verschachtelte UND-/ODER-Gruppen, Home/Away, HA-Zonen und Zustände. Unknown/unavailable erfüllt keine Bedingung.
- HA-Zonen stammen aus zone.*; person.*, device_tracker.* und GPS-Koordinaten werden unterstützt.

## Datenmodell und UI
- Ein gemeinsamer Zeitplan kann mehrere Zielaktionen mit individuellen Werten enthalten.
- Feste Uhrzeit, Sonnenaufgang oder Sonnenuntergang.
- Wiederholung jede 1.–4. Woche, Wochentage, Startdatum als Anker und optionales Enddatum.
- Einzelne Zeitpläne und Entitätsziele sperrbar; zusätzliche globale Entitätssperre.
- Protokollierung geplanter, ausgeführter, übersprungener und fehlerhafter Aktionen.
- Kalender, 14-Tage-Vorschau, Wochen-/Monatsdarstellung und Entitätsfilter.

## Installation
1. HA-Backup erstellen.
2. `custom_components/zeitplan` nach `/config/custom_components/zeitplan` kopieren (bei deinem Docker-Setup entspricht das üblicherweise `/srv/docker/homeassistant/config/custom_components/zeitplan`).
3. Home Assistant neu starten.
4. Einstellungen → Geräte & Dienste → Integration hinzufügen → Zeitplan.
5. Dashboard-Ressource hinzufügen: `/zeitplan/zeitplan-card.js`, Typ JavaScript-Modul.
6. Karte:
```yaml
type: custom:zeitplan-card
title: Zeitsteuerung
```
Entitätsbutton:
```yaml
type: custom:zeitplan-button
entity: cover.rollladen_kueche
```

## Tests
```bash
python -m unittest discover -s tests -v
python -m compileall -q custom_components/zeitplan
node --check custom_components/zeitplan/www/zeitplan-card.js
```
Die Scheduler-Tests verwenden HA-Stubs und ersetzen keinen Laufzeittest.

## Grenzen
Die UI bietet noch keine dynamische vollständige Schema-Auswahl sämtlicher HA-Dienste. Ein echter HA-Laufzeittest ist vor Produktiveinsatz zwingend. Bereits an ein Gerät übergebene Service-Aufrufe lassen sich nicht zuverlässig zurücknehmen.
