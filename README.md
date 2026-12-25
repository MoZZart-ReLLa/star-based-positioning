# Position

Eine bewusst **leere**, installierbare Offline-Web-App für iPhone und andere Browser. Der sichtbare Body enthält nur ein leeres `<main id="app">`-Element. Name und Home-Bildschirm-Symbol sind auf **Position** beziehungsweise ein **Fernglas mit gelbem Stern rechts oben** eingestellt.

Die App besteht aus statischen Dateien, benötigt keinen Build-Schritt und lädt keine externen Ressourcen.

## Funktionen

- Vollständig leere Oberfläche ohne Demo-Inhalte
- App-Name **Position** im Manifest, HTML-Titel und für iOS
- Fernglas-Stern-Icon als SVG sowie PNG in 180, 192 und 512 Pixeln
- Installation über **Zum Home-Bildschirm** und Anzeige im Vollbild (`standalone`)
- Offline-App-Shell über einen Service Worker
- Keine lokale Datenspeicherung, Cloud oder Tracking

## Lokal ausführen

Voraussetzung ist Python 3. Alternativ funktioniert jeder andere statische Webserver.

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Danach <http://127.0.0.1:8000> öffnen. Die Datei nicht direkt per `file://` öffnen: Service Worker benötigen **HTTPS oder localhost**.

Ein Aufruf über die lokale Netzwerk-IP mit normalen HTTP reicht auf dem iPhone nicht aus. Für ein echtes iPhone-Testgerät die Dateien auf einem HTTPS-fähigen statischen Hosting veröffentlichen oder einen HTTPS-Tunnel mit vertrauenswürdigem Zertifikat verwenden.

## Auf dem iPhone installieren

1. Den Ordner mit allen Dateien auf einem statischen Hosting mit HTTPS bereitstellen. GitHub Pages, Cloudflare Pages, Netlify und ein eigener Webserver sind geeignet.
2. Die HTTPS-Adresse in **Safari** öffnen und einige Sekunden warten, damit der Service Worker alle Dateien zwischenspeichern kann.
3. In Safari **Teilen → Zum Home-Bildschirm → Hinzufügen** wählen.
4. Die App über das Symbol **Position** starten. Nach dem ersten vollständigen Laden funktioniert die leere App auch ohne Internet.

Alle Pfade sind relativ. Die App kann daher auch in einem Unterverzeichnis des Hostings liegen.

Falls nach einer Aktualisierung noch das alte Icon oder der alte Name angezeigt wird, das vorhandene Home-Bildschirm-Symbol entfernen und die aktualisierte Seite erneut hinzufügen. iOS kann Web-App-Symbole zwischenspeichern.

## Offline-Verhalten

`sw.js` speichert beim Installieren alle Dateien der App-Shell im Cache `position-v1`:

- Seitenaufrufe verwenden online das Netz und offline die zwischengespeicherte `index.html`.
- Lokale statische Dateien werden bevorzugt aus dem Cache geladen.
- Alte Caches der früheren Notiz-Vorlage werden bei der Aktivierung entfernt.
- Es werden keine Drittanbieter- oder Cross-Origin-Anfragen zwischengespeichert.

Wenn sich eine zwischengespeicherte Datei ändert, `CACHE_NAME` in `sw.js` erhöhen, beispielsweise von `position-v1` auf `position-v2`. Dadurch erhält die installierte App beim nächsten Online-Besuch die neue Version.

## Anpassen

- **Leerer Ausgangspunkt:** `<main id="app">` in `index.html`
- **Hintergrund und Layout:** `styles.css`
- **Fachlogik:** `app.js` – derzeit wird dort nur der Service Worker registriert
- **Offline-Strategie:** `sw.js`
- **Name:** `index.html` und `manifest.webmanifest`
- **App-Symbol:** Dateien in `icons/` sowie Einträge im Manifest

## Projektstruktur

```text
.
├── index.html
├── styles.css
├── app.js
├── sw.js
├── manifest.webmanifest
├── icons/
│   ├── favicon.svg
│   ├── icon-192.png
│   ├── icon-512.png
│   └── apple-touch-icon.png
└── tests/
    ├── test_pwa.py
    └── browser_smoke.py
```

## Prüfungen

Statische und HTTP-Prüfungen:

```bash
python3 -m unittest discover -s tests -v
```

Die neun Tests prüfen unter anderem den Namen **Position**, die vollständig leere App, iPhone-Meta-Tags, Icon-Größen, lokale Referenzen, die vollständige App-Shell und deren Auslieferung durch einen lokalen HTTP-Server.

Zusätzlich gibt es einen echten Browsertest mit Firefox und ohne Python-Zusatzpakete:

```bash
python3 tests/browser_smoke.py
```

Dieser Test verwendet ein temporäres Firefox-Profil. Er prüft die leere App, lädt sie neu, stoppt den Webserver und kontrolliert anschließend, ob **Position**, zentrale Dateien und die neuen Icons weiterhin offline aus dem Service-Worker-Cache kommen. Der Test ersetzt nicht den abschließenden Installationstest in Safari auf einem physischen iPhone.
