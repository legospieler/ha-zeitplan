# ZeitPlan für Home Assistant

<div align="center">

**Zeitpläne für dein Zuhause – flexibel, übersichtlich und direkt in Home Assistant.**

[![Im Home-Assistant-Marketplace öffnen](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=legospieler&repository=ha-zeitplan&category=integration)

Mit ZeitPlan legst du fest, **wann** Home Assistant etwas tun soll und **unter welchen Bedingungen**. Zum Beispiel: Rollläden werktags morgens öffnen, aber nur, wenn niemand im Urlaub ist.

</div>

---

## Was ist ZeitPlan?

ZeitPlan ist eine eigenständige Home-Assistant-Integration. Du erstellst damit Zeitpläne direkt in Home Assistant und verknüpfst sie mit deinen vorhandenen Geräten und Entitäten.

Du kannst zum Beispiel:

- Lampen zu einer bestimmten Uhrzeit einschalten.
- Rollläden an bestimmten Wochentagen öffnen oder schließen.
- Aktionen an Sonnenaufgang oder Sonnenuntergang ausrichten.
- Eine Aktion nur ausführen, wenn jemand zu Hause ist.
- Zeitpläne vom Urlaubsmodus oder einem Kalendereintrag abhängig machen.
- Wiederkehrende Termine als **Serie** verwalten und einzelne Termine daraus aussetzen.

Deine vorhandenen Home-Assistant-Automationen bleiben davon unberührt. ZeitPlan ersetzt sie nicht.

## Schnellstart

Wenn ZeitPlan installiert ist, kannst du in wenigen Schritten deinen ersten Zeitplan erstellen:

Beim Erstellen eines Zeitplans führt dich der Editor schrittweise durch Auslöser, Aktionen und Ausführungstage:

![Dialog zum Erstellen eines Zeitplans](docs/screenshots/df147cd6-71bf-4b39-97c1-602c880586f3.jpeg)

1. Öffne dein Home-Assistant-Dashboard und füge die Karte **Zeitplan – Kalender** hinzu.
2. Wähle **Zeitplan erstellen**.
3. Vergib einen Namen, zum Beispiel „Wohnzimmerlicht am Abend“.
4. Lege fest, wann der Zeitplan ausgeführt werden soll.
5. Wähle die Zielentität und die gewünschte Aktion aus.
6. Speichere den Zeitplan.

Beginne am besten mit einer unkritischen Lampe und einer einfachen Uhrzeit. Wenn das funktioniert, kannst du Wiederholungen und Bedingungen ergänzen.

## Was kann ich planen?

### Einmalige Termine und Serien

Ein Zeitplan kann einmalig, wöchentlich oder jährlich wiederkehren. Bei einer Serie legst du fest, an welchen Wochentagen und in welchem Abstand sie stattfinden soll. Für jährliche Termine kannst du ein festes Datum oder einen saisonalen Kalendertag verwenden. Du kannst außerdem einen Gültigkeitszeitraum mit Start- und Enddatum festlegen.

Einzelne Termine einer Serie lassen sich aussetzen und später mit **Wieder aktivieren** wieder in die Serie aufnehmen. Die übrigen Termine bleiben davon unberührt.

### Uhrzeit oder Sonnenstand

Als Ausführungszeit kannst du eine feste Uhrzeit oder Sonnenaufgang bzw. Sonnenuntergang wählen. Bei Sonnenereignissen lässt sich eine Verschiebung einstellen – beispielsweise 20 Minuten vor Sonnenuntergang.

Die Berechnung verwendet den Standort und die Zeitzone, die in Home Assistant hinterlegt sind.

### Mehrere Aktionen

Ein Zeitplan kann mehrere Aktionen nacheinander ausführen. Für jede Aktion wählst du eine Zielentität und den dazugehörigen Home-Assistant-Dienst mit den benötigten Angaben.

Du kannst einzelne Aktionen deaktivieren. Außerdem lässt sich festlegen, ob nach einem Fehler mit den weiteren Aktionen fortgefahren werden soll.

## Bedingungen einfach erklärt

Erweiterte Bedingungen wie Anwesenheit, Urlaubsmodus, Binärzustand, Kalender und Saison lassen sich gezielt ergänzen:

![Auswahl der erweiterten Bedingungen](docs/screenshots/df65d900-e367-45a0-b388-3c0fd98749fc.jpeg)

Mit Bedingungen bestimmst du, **ob ein Zeitplan zum geplanten Zeitpunkt ausgeführt werden darf**. Du kannst mehrere Bedingungen miteinander kombinieren.

| Bedingung | Beispiel |
|---|---|
| Anwesenheit | Nur ausführen, wenn eine Person zu Hause ist. |
| Abwesenheit | Nur ausführen, wenn niemand zu Hause ist. |
| Zone | Nur ausführen, wenn sich eine Person in einer bestimmten Zone befindet – oder gerade nicht dort ist. |
| Binärer Zustand | Nur ausführen, wenn ein Schalter oder Sensor EIN bzw. AUS meldet. |
| Entitätszustand | Nur ausführen, wenn eine Entität einen bestimmten Zustand hat. |
| Urlaubsmodus | Während des Urlaubs Zeitpläne erlauben oder unterdrücken. |
| Kalender | Nur ausführen, wenn zum geplanten Zeitpunkt ein passender Kalendereintrag vorliegt. |
| Saisonaler Zeitraum | Nur innerhalb oder außerhalb eines festgelegten Zeitraums ausführen. |

### Bedingungen kombinieren

Bedingungen können mit **UND** und **ODER** verbunden und verschachtelt werden.

Die Detailansicht eines Zeitplans zeigt die konfigurierten Bedingungen und – sofern verfügbar – die aktuelle Prüfung:

![Zeitplandetails mit Zielentitäten und aktueller Bedingungsprüfung](docs/screenshots/IMG_6763.png)

Beispiel: Die Außenbeleuchtung soll eingeschaltet werden, wenn es dunkel ist und mindestens eine Person zu Hause ist.

- Es ist nach Sonnenuntergang.
- **UND**
  - Person A ist zu Hause.
  - **ODER** Person B ist zu Hause.

Die Bedingungen werden zum Ausführungszeitpunkt geprüft. Ist eine notwendige Bedingung nicht erfüllt, wird die Aktion nicht ausgeführt.

## Die Karten im Dashboard

ZeitPlan stellt eigene Lovelace-Karten bereit. Du kannst die Karten einzeln zu deinen Dashboards hinzufügen.

### Kalenderansicht

Die Kalenderkarte zeigt deine Zeitpläne in einer übersichtlichen Kalenderansicht. Du kannst zwischen Tages-, Wochen- und Monatsansicht wechseln.

![Monatsansicht des ZeitPlan-Kalenders](docs/screenshots/dec4361e-78a8-48fc-9858-1968ff1ba6dd.jpeg)

| Karte | Wofür ist sie da? |
|---|---|
| **Zeitplan – Kalender** | Zentrale Kalenderansicht. Hier siehst du Termine und kannst Zeitpläne erstellen und verwalten. |
| **Zeitplan – Übersicht – Alle Zeitpläne** | Zeigt deine Zeitpläne. Hier kannst du suchen, filtern, bearbeiten, kopieren, aktivieren und löschen. |
| **Zeitplan – Übersicht – Verwendete Zielentitäten** | Zeigt Geräte und Entitäten, die in Zeitplänen verwendet werden, zusammen mit den zugehörigen Serien. |
| **Zeitplan – Übersicht – Ausführungsprotokoll** | Zeigt, was ausgeführt wurde und was dabei passiert ist. Auch Änderungen und Löschungen werden nachvollziehbar dokumentiert. |
| **Zeitplan – Verwaltung – Saisonale Tage** | Verwaltet saisonale Kalendertage und eigene Einträge. |
| **Zeitplan – Verwaltung – Rollen und Benutzer** | Verwaltet Benutzerrollen und Berechtigungen. |
| **Zeitplan – Verwaltung – Gruppen** | Erstellt Gruppen und ordnet Home-Assistant-Entitäten zu. |

Die Karten verwenden die Farben und Gestaltungsvorgaben des aktiven Home-Assistant-Themes. Ein zusätzliches Theme oder eine weitere Lovelace-Erweiterung ist dafür nicht erforderlich.

### Kalender in Home Assistant

Zusätzlich zur Lovelace-Karte kann ZeitPlan eine native, schreibgeschützte Kalender-Entität bereitstellen: `calendar.ha_zeitplan`.

Damit kannst du deine Zeitplan-Termine auch in Home-Assistant-Ansichten verwenden, die Kalender-Entitäten unterstützen. Die Termine lassen sich dort ansehen, aber nicht bearbeiten. Änderungen nimmst du weiterhin in ZeitPlan vor. Einen öffentlich erreichbaren iCal- oder ICS-Feed stellt ZeitPlan nicht bereit.

In den Integrationseinstellungen kannst du die Kalender-Entität ein- oder ausschalten. Dort kannst du auch für jede Bedingungsart festlegen, wie Termine angezeigt werden, wenn die Bedingung aktuell nicht erfüllt ist:

- **Anzeigen:** Der Termin bleibt sichtbar und wird als deaktiviert gekennzeichnet.
- **Nicht anzeigen:** Der Termin wird im Kalender ausgeblendet.

Diese Einstellungen verändern ausschließlich die Kalenderanzeige. Sie ändern nicht, ob eine Aktion tatsächlich ausgeführt wird. Die Bedingungen werden bei der Ausführung weiterhin geprüft.

## Installation

### Über den Home-Assistant-Marketplace

1. Öffne in Home Assistant **Einstellungen → Marketplace**.
2. Wähle **Über Link hinzufügen**.
3. Trage als Repository-Adresse ein: `https://github.com/legospieler/ha-zeitplan`
4. Füge das Repository als **Integration** hinzu.
5. Öffne **ZeitPlan**, wähle **Installieren** und bestätige die angezeigte Version.
6. Starte anschließend die Einrichtung der Integration.

Wenn der Einrichtungsdialog geschlossen wurde, kannst du ZeitPlan später über **Einstellungen → Geräte & Dienste → Integration hinzufügen** einrichten.

[Repository im Home-Assistant-Marketplace öffnen](https://my.home-assistant.io/redirect/marketplace_repository/?owner=legospieler&repository=ha-zeitplan&category=integration)

### Manuelle Installation

1. Erstelle zunächst ein Backup deiner Home-Assistant-Installation.
2. Lade das Repository als ZIP-Datei herunter: [ZeitPlan auf GitHub](https://github.com/legospieler/ha-zeitplan).
3. Entpacke die ZIP-Datei.
4. Kopiere den Ordner `custom_components/zeitplan` in den Ordner `config/custom_components/` deiner Home-Assistant-Installation.
5. Starte Home Assistant neu.
6. Füge ZeitPlan über **Einstellungen → Geräte & Dienste → Integration hinzufügen** hinzu.

Nach der Einrichtung registriert ZeitPlan die Lovelace-Karten automatisch als Dashboard-Ressource. Du findest sie beim Hinzufügen einer Karte unter den benutzerdefinierten Karten mit dem Namen **Zeitplan**. Bei YAML-verwalteten Ressourcen (`lovelace: resource_mode: yaml`) muss die URL `/zeitplan/zeitplan-card-0.7.0-beta.120.js` mit `type: module` zusätzlich in `lovelace: resources` eingetragen werden.

## Einrichtung und Einstellungen

Nach dem Hinzufügen findest du die Einstellungen unter **Einstellungen → Geräte & Dienste → ZeitPlan → Konfigurieren**.

Dort kannst du insbesondere die native Kalender-Entität aktivieren oder deaktivieren und festlegen, wie Termine mit aktuell nicht erfüllten Bedingungen im Kalender angezeigt werden.

Der Urlaubsmodus wird als Home-Assistant-Schalter bereitgestellt: `switch.zeitplan_urlaub`. Du kannst ihn wie andere Schalter in Home Assistant verwenden, zum Beispiel auch in deinem Dashboard.

## Rollen und Berechtigungen

Die rollenbasierte Zugriffsbeschränkung ist bei einer neuen Installation zunächst ausgeschaltet. Solange sie ausgeschaltet ist, können Benutzer die Zeitpläne grundsätzlich gemeinsam verwenden.

Wenn du die Funktion aktivierst, kannst du Benutzern Rollen zuweisen und festlegen, was sie dürfen – zum Beispiel Zeitpläne nur ansehen, erstellen, bearbeiten, löschen oder aktivieren. Der Zugriff kann zusätzlich auf bestimmte Gruppen, Bereiche, Etagen oder Entitätstypen begrenzt werden.

Home-Assistant-Administratoren behalten den vollständigen Zugriff.

## Ausführungsprotokoll und Sicherheit

Im Ausführungsprotokoll kannst du nachvollziehen, ob eine Aktion erfolgreich war oder ob ein Fehler aufgetreten ist. Auch das Anlegen, Ändern und Löschen von Zeitplänen wird dokumentiert.

Wenn im zentralen Ausführungspfad wiederholt unerwartete Fehler auftreten, kann ZeitPlan die Ausführung vorsorglich anhalten. Der Status wird als **Ausführung angehalten** angezeigt. Prüfe in diesem Fall zuerst das Protokoll und die Ursache. Ein Administrator kann die Ausführung anschließend manuell wieder aktivieren.

Termine, die während eines Home-Assistant-Ausfalls oder Neustarts verpasst werden, werden nicht nachträglich ausgeführt.

## Häufige Fragen

### Muss ich HACS oder eine andere Lovelace-Erweiterung installieren?

Nein. ZeitPlan bringt die benötigten Karten selbst mit. Für die Darstellung ist keine zusätzliche HACS-Karten-Erweiterung erforderlich.

### Werden meine bestehenden Automationen verändert?

Nein. ZeitPlan verwaltet seine eigenen Zeitpläne. Bestehende Home-Assistant-Automationen bleiben unverändert.

### Kann ich Termine im Home-Assistant-Kalender bearbeiten?

Nein. Die Kalender-Entität ist schreibgeschützt. Erstellen und ändern kannst du Zeitpläne in den ZeitPlan-Karten.

### Wird ein Termin nachgeholt, wenn Home Assistant zur geplanten Zeit ausgeschaltet war?

Nein. Verpasste Termine werden nicht nachträglich ausgeführt.

### Was ist der Unterschied zwischen einem ausgeblendeten und einem deaktivierten Kalendereintrag?

Ein ausgeblendeter Eintrag erscheint nicht im nativen Kalender. Ein deaktivierter Eintrag bleibt sichtbar und wird entsprechend gekennzeichnet. Beides betrifft nur die Anzeige im Kalender, nicht die Ausführungsprüfung.

## Fehler melden und Hilfe erhalten

Wenn etwas nicht wie erwartet funktioniert:

1. Prüfe zuerst das **Ausführungsprotokoll**.
2. Notiere, welche Version von ZeitPlan und Home Assistant du verwendest.
3. Beschreibe die Schritte, mit denen sich das Problem nachvollziehen lässt.
4. Öffne bei Bedarf einen [Fehlerbericht auf GitHub](https://github.com/legospieler/ha-zeitplan/issues).

Bitte veröffentliche keine Passwörter, Zugriffstoken oder andere vertrauliche Daten in einem Fehlerbericht.

## Lizenz

ZeitPlan wird unter **GNU Affero General Public License v3.0 only (AGPL-3.0-only)** veröffentlicht. Die Lizenzbedingungen stehen in der Datei [LICENSE](LICENSE).

---

**Projekt:** [github.com/legospieler/ha-zeitplan](https://github.com/legospieler/ha-zeitplan)
