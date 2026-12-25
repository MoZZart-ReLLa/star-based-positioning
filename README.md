# Offline-Notizen – PWA-Vorlage

Eine kleine, installierbare Web-App für iPhone und andere Browser. Sie besteht aus statischen Dateien, benötigt keinen Build-Schritt und lädt keine externen Ressourcen. Die enthaltene Notizfunktion demonstriert die lokale Datenspeicherung.

## Funktionen

- Mobil optimierte Oberfläche mit Safe-Area-Unterstützung für das iPhone
- Installation über **Zum Home-Bildschirm** und Anzeige im Vollbild (`standalone`)
- Offline-App-Shell über einen Service Worker
- Notizen lokal in `localStorage`, ohne Cloud oder Tracking
- Online-/Offline-Anzeige und sichtbarer Status des Offline-Modus
- Helles und dunkles Farbschema nach Systemeinstellung

## Lokal ausführen

Voraussetzung ist Python 3. Alternativ funktioniert jeder andere statische Webserver.

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Danach <http://127.0.0.1:8000> öffnen. Die Datei nicht direkt per `file://` öffnen: Service Worker benötigen **HTTPS oder localhost**.

Ein Aufruf über die lokale Netzwerk-IP mit normalen HTTP reicht auf dem iPhone nicht aus. Für ein echtes iPhone-Testgerät die Dateien auf einem HTTPS-fähigen statischen Hosting veröffentlichen oder einen HTTPS-Tunnel mit vertrauenswürdigem Zertifikat verwenden.

## Auf dem iPhone installieren

1. Den Ordner mit allen Dateien auf einem statischen Hosting mit HTTPS bereitstellen. GitHub Pages, Cloudflare Pages, Netlify und ein eigener Webserver sind geeignet.
2. Die HTTPS-Adresse in **Safari** öffnen.
3. Warten, bis im technischen Status **„Bereit · App-Shell ist offline verfügbar“** steht.
4. In Safari **Teilen → Zum Home-Bildschirm → Hinzufügen** wählen.
5. Die App über ihr neues Symbol starten. Nach dem ersten vollständigen Laden funktionieren Oberfläche und Notizen ohne Internet.

Alle Pfade sind relativ. Die App kann daher auch in einem Unterverzeichnis des Hostings liegen.

## Offline-Verhalten

`sw.js` speichert beim Installieren alle Dateien der App-Shell im Cache:

- Seitenaufrufe verwenden online das Netz und offline die zwischengespeicherte `index.html`.
- Lokale statische Dateien werden bevorzugt aus dem Cache geladen.
- Es werden keine Drittanbieter- oder Cross-Origin-Anfragen zwischengespeichert.

Wenn sich eine zwischengespeicherte Datei ändert, `CACHE_NAME` in `sw.js` erhöhen, beispielsweise von `offline-notes-v1` auf `offline-notes-v2`. Dadurch erhält die installierte App beim nächsten Online-Besuch die neue Version.

## Daten und Grenzen

Die Notizen liegen origin-bezogen im `localStorage` des jeweiligen Browsers. Sie werden nicht synchronisiert. Das Löschen von Website-Daten, der private Modus oder ein Wechsel des Browsers beziehungsweise der HTTPS-Adresse kann den Zugriff auf die Daten verhindern. Für produktive bzw. wichtige Daten sollte die Vorlage um Export und Backup ergänzt werden.

## Anpassen

- **Name und Texte:** `index.html` und `manifest.webmanifest`
- **Farben und Layout:** `styles.css`
- **Fachlogik und Speicherung:** `app.js`
- **Offline-Strategie:** `sw.js`
- **App-Symbole:** Dateien in `icons/` sowie Einträge im Manifest

Die Notizfunktion kann durch die gewünschte Fachlogik ersetzt werden. Manifest, Service Worker und die lokale Speicherung bleiben als Grundlage erhalten.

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

Die acht Tests prüfen unter anderem Manifest-Angaben, iPhone-Meta-Tags, Icon-Größen, lokale Referenzen, die vollständige App-Shell und deren Auslieferung durch einen lokalen HTTP-Server.

Zusätzlich gibt es einen echten Browsertest mit Firefox und ohne Python-Zusatzpakete:

```bash
python3 tests/browser_smoke.py
```

Dieser Test verwendet ein temporäres Firefox-Profil. Er speichert eine Notiz über das Formular, lädt die Seite neu, stoppt den Webserver und prüft anschließend, ob App, Notiz und zentrale Dateien weiterhin offline aus dem Service-Worker-Cache kommen. Ein Screenshot wird unter `offline-pwa-firefox.png` im temporären Systemverzeichnis abgelegt. Der Test ersetzt nicht den abschließenden Installationstest in Safari auf einem physischen iPhone.
