(() => {
  'use strict';

  // Eigenstaendiges Modul fuer die Gyroskop-Kalibrierung.
  // Oeffentliche Schnittstelle: window.PositionCalibration (siehe Ende).
  // Benoetigt das DOM-Element #calib-last-value aus app.js fuer die
  // Anzeige des letzten Kalibrierzeitpunkts.

  // Cookie-Zugriff (gekapselt, nur fuer gyroCal)
  function getCookie(name) {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  }

  // Kalibrierstatus (intern)
  let gyroCalibrated = false;

  // Lokale Schwere [m/s²] — Vorgabewert fuer den Ausgleich und die
  // Umrechnung ohne Kalibrierung. An den eigenen Standort anpassen.
  const G_LOKAL = 9.81;

  // ---------------------------------------------------------------------------
  // Gyroskop-Kalibrierung: 6 Seiten, Beschleunigungssensoren.
  // Der Ausgleich liegt in computeCalibration(measurements) (Gauß-Helmert
  // nach Hobiger Abschn. 29, mit fehlerbehafteten Stuetzstellen).
  // Dessen Ergebnis wird im Cookie
  // gespeichert; applyCalibration() wendet es auf Rohwerte an:
  // korrigiert = matrix * roh + vector.
  // ---------------------------------------------------------------------------

  // Symbol: drei Pfeile um die (nicht dargestellten) Drehachsen
  const CALIBRATION_ICON =
    '<svg class="calibration-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<g transform="rotate(0 12 12)">' +
        '<path d="M3.5 12a8.5 3.6 0 1 0 17 0" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
        '<polygon points="18.9,9.6 20.5,7.6 22.1,9.6" fill="currentColor"/>' +
      '</g>' +
      '<g transform="rotate(60 12 12)">' +
        '<path d="M3.5 12a8.5 3.6 0 1 0 17 0" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
        '<polygon points="18.9,9.6 20.5,7.6 22.1,9.6" fill="currentColor"/>' +
      '</g>' +
      '<g transform="rotate(120 12 12)">' +
        '<path d="M3.5 12a8.5 3.6 0 1 0 17 0" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
        '<polygon points="18.9,9.6 20.5,7.6 22.1,9.6" fill="currentColor"/>' +
      '</g>' +
    '</svg>';

  // Die ersten drei Lagen dienen als Referenz. Die Achsenzuordnung erfolgt
  // aus den gemessenen Werten (dominante Achse + Vorzeichen), nicht starr vorgeben.
  const CAL_SIDES = [
    { id: '+Z', label: 'Display nach oben', hint: 'Lege das Handy mit dem Display nach oben hin.' },
    { id: '-Y', label: 'Stehen', hint: 'Stelle das Handy aufrecht hin, auf der Unterseite.' },
    { id: '-X', label: 'Linke Seite', hint: 'Lege das Handy mit der linken Seite nach unten hin.' },
    { id: '+Y', label: 'Auf dem Kopf', hint: 'Stelle das Handy auf dem Kopf hin, auf der Oberseite.' },
    { id: '+X', label: 'Rechte Seite', hint: 'Lege das Handy mit der rechten Seite nach unten hin.' },
    { id: '-Z', label: 'Display nach unten', hint: 'Lege das Handy mit dem Display nach unten hin.' },
  ];

  const CAL_STATE = {
    index: 0, measurements: {}, lastMotion: null, samples: [], ready: false,
    timer: null, sensorReady: false, sensorError: null, stableSince: null,
    // Append-Modus (Plus-Knopf): Runde wird zum bestehenden Rohwert-Pool
    // hinzugefuegt statt eine Neukalibrierung zu ersetzen.
    appendMode: false,
    // Messliste der abgeschlossenen Runde, bis sie durch Speichern in den
    // Pool uebernommen oder durch Abbruch verworfen wird.
    pendingList: null,
    // Gelernte Zuordnung "angezeigte Seite -> erwartete dominante Achse"
    // (z. B. '+Z' -> '-Z'). Nur im Append-Modus gesetzt, wenn sie aus der
    // ersten gespeicherten Runde gelernt werden konnte; sonst null.
    expectedKeys: null,
  };

  // Gemeinsamer AudioContext. Wird bereits im Knopf-Klick (Nutzer Geste)
  // erzeugt, damit der Browser die automaticke Tonwiedergabe erlaubt.
  let CAL_AUDIO_CTX = null;

  function ensureAudioContext() {
    try {
      if (!CAL_AUDIO_CTX) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        CAL_AUDIO_CTX = new Ctx();
      }
      if (CAL_AUDIO_CTX.state === 'suspended') CAL_AUDIO_CTX.resume();
      return CAL_AUDIO_CTX;
    } catch (e) {
      return null;
    }
  }

  // Kurzer Signalton: zeigt an, dass weiter gedreht werden soll
  function calibrationBeep() {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.2);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch (e) { /* Ton nicht verfügbar */ }
  }

  function onDeviceMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (a && typeof a.x === 'number' && typeof a.y === 'number' && typeof a.z === 'number') {
      const sample = { x: a.x, y: a.y, z: a.z, t: Date.now() };
      CAL_STATE.lastMotion = sample;
      CAL_STATE.samples.push(sample);
      // Nur die letzten 2 Sekunden behalten
      const cutoff = Date.now() - 2000;
      CAL_STATE.samples = CAL_STATE.samples.filter((s) => s.t >= cutoff);
    }
  }

  // Prueft, ob das Handy auf der vorgesehenen Seite liegt und ruht:
  // - Beschleunigung liegt hauptsächlich auf einer Achse (|dominant| > 90 % des Betrags)
  // - im Append-Modus: die dominante Achse und ihr Vorzeichen passen zur
  //   vorgesehenen Seite (Zuordnung aus der ersten gespeicherten Runde
  //   gelernt, siehe learnExpectedKeys) — greif ab der ersten Messung
  // - die Messwerte aendern sich ueber 1 Sekunde nur minimal (Stabilitaet)
  function checkPosition() {
    if (CAL_STATE.sensorError) {
      return { ready: false, text: CAL_STATE.sensorError };
    }
    if (!CAL_STATE.sensorReady) {
      return { ready: false, text: 'Prüfe Zugriff auf Sensordaten …' };
    }
    const m = CAL_STATE.lastMotion;
    if (!m || (Date.now() - m.t) > 1000) {
      return { ready: false, text: 'Warte auf Sensordaten …' };
    }
    const recent = CAL_STATE.samples.filter((s) => s.t >= Date.now() - 1000);
    if (recent.length < 5) {
      return { ready: false, text: 'Messreihe wird gesammelt …' };
    }

    // Stabilitaet: minimale Aenderung der Komponenten ueber die letzten 1 s
    let stable = true;
    ['x', 'y', 'z'].forEach((k) => {
      const vals = recent.map((s) => s[k]);
      const range = Math.max.apply(null, vals) - Math.min.apply(null, vals);
      if (range > 0.2) stable = false;
    });
    if (!stable) {
      return { ready: false, text: 'Das Handy wie angegeben und ruhig positionieren.' };
    }

    // Dominante Achse (Erdbeschleunigung muss auf einer Achse liegen)
    const mag = Math.sqrt(m.x * m.x + m.y * m.y + m.z * m.z);
    if (mag < 9 || mag > 11) {
      return { ready: false, text: 'Beschleunigung nicht plausibel (' + mag.toFixed(1) + ' m/s²).' };
    }
    const comps = [
      { axis: 'X', value: m.x },
      { axis: 'Y', value: m.y },
      { axis: 'Z', value: m.z },
    ];
    comps.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const dominant = comps[0];
    if (Math.abs(dominant.value) < 0.9 * mag) {
      return { ready: false, text: 'Handy nicht auf einer Seite liegend (achsenfremd).' };
    }

    // Soll/Ist-Pruefung (nur Append-Modus mit gelernter Zuordnung):
    // Die gemessene dominante Achse muss zur angezeigten Seite passen.
    // Greift bereits ab der ersten Messung einer hinzugefuegten Runde,
    // vor Countdown und Messwertaufnahme: Liegt das Handy auf einer
    // falschen Seite, wird nicht gemessen, sondern die korrekte Lage
    // angefordert. Ohne gelernte Zuordnung (Neukalibrierung) entfaellt
    // die Pruefung und die Lage wird wie bisher aus den Messwerten
    // ermittelt (siehe finishCalibration).
    if (CAL_STATE.expectedKeys) {
      const side = CAL_SIDES[CAL_STATE.index];
      if (side) {
        const expected = CAL_STATE.expectedKeys[side.id];
        const actual = (dominant.value > 0 ? '+' : '-') + dominant.axis;
        if (expected && actual !== expected) {
          return { ready: false, text: 'Falsche Seite für diesen Schritt. ' + side.hint };
        }
      }
    }

    return { ready: true, text: 'Position stimmt, Handy ruht. Messwert wird automatisch aufgenommen.' };
  }

  const MIN_ROTATION_DEG = 25;

  function dominantKey(v) {
    const comps = [
      { axis: 'X', value: v.x },
      { axis: 'Y', value: v.y },
      { axis: 'Z', value: v.z },
    ];
    comps.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const dom = comps[0];
    return (dom.value > 0 ? '+' : '-') + dom.axis;
  }

  function angleDeg(a, b) {
    const la = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
    const lb = Math.sqrt(b.x * b.x + b.y * b.y + b.z * b.z);
    if (la === 0 || lb === 0) return 0;
    const cos = (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  }

  function currentAverage() {
    const recent = CAL_STATE.samples.filter((s) => s.t >= Date.now() - 1000);
    if (recent.length < 5) return null;
    const sum = recent.reduce(
      (acc, s) => ({ x: acc.x + s.x, y: acc.y + s.y, z: acc.z + s.z }),
      { x: 0, y: 0, z: 0 }
    );
    return { x: sum.x / recent.length, y: sum.y / recent.length, z: sum.z / recent.length };
  }

  // Mittelwert und Standardabweichung des Mittelwerts (Standardfehler
  // sigma/sqrt(n)) je Komponente ueber die letzte Sekunde der Messreihe.
  // Liefer { mean: {x,y,z}, std: {x,y,z}, n } oder null bei zu wenigen Samples.
  function currentStats() {
    const recent = CAL_STATE.samples.filter((s) => s.t >= Date.now() - 1000);
    const n = recent.length;
    if (n < 5) return null;
    const mean = { x: 0, y: 0, z: 0 };
    recent.forEach((s) => { mean.x += s.x; mean.y += s.y; mean.z += s.z; });
    mean.x /= n; mean.y /= n; mean.z /= n;
    const varSum = { x: 0, y: 0, z: 0 };
    recent.forEach((s) => {
      varSum.x += (s.x - mean.x) * (s.x - mean.x);
      varSum.y += (s.y - mean.y) * (s.y - mean.y);
      varSum.z += (s.z - mean.z) * (s.z - mean.z);
    });
    const std = {
      x: Math.sqrt(varSum.x / (n - 1) / n),
      y: Math.sqrt(varSum.y / (n - 1) / n),
      z: Math.sqrt(varSum.z / (n - 1) / n),
    };
    return { mean: mean, std: std, n: n };
  }

  // Sperre: neue Messung nur, wenn sie sich deutlich von allen bisherigen
  // Messwerten unterscheidet (minimum 25 Grad Drehung und neue Achsenrichtung)
  function rotationCheck(avg) {
    if (!avg) return { ok: false, text: 'Messreihe wird gesammelt …' };
    const key = dominantKey(avg);
    const stepIds = Object.keys(CAL_STATE.measurements);
    for (let i = 0; i < stepIds.length; i++) {
      const prev = CAL_STATE.measurements[stepIds[i]];
      if (dominantKey(prev) === key) {
        return { ok: false, text: 'Diese Lage wurde schon gemessen. Bitte weiter drehen.' };
      }
    }
    return { ok: true };
  }

  const STABLE_HOLD_MS = 1500;

  function startCalibrationMonitor() {
    stopCalibrationMonitor();
    CAL_STATE.stableSince = null;
    CAL_STATE.timer = setInterval(() => {
      const result = checkPosition();
      CAL_STATE.ready = result.ready;
      const status = document.getElementById('calib-status');

      if (result.ready) {
        // Vor dem Countdown pruefen, ob diese Lage fuer den aktuellen
        // Schritt ueberhaupt zugelassen ist (noch nicht gemessen und
        // gegenueber allen bisherigen Messwerten genug gedreht).
        // So startet kein Countdown, der anschliessend doch abgebrochen
        // werden muesste (z. B. weil das Geraet nicht weiter gedreht wurde).
        const check = rotationCheck(currentAverage());
        if (!check.ok) {
          CAL_STATE.stableSince = null;
          if (status) status.textContent = check.text;
          return;
        }
        if (CAL_STATE.stableSince === null) CAL_STATE.stableSince = Date.now();
        const heldFor = Date.now() - CAL_STATE.stableSince;
        if (status) {
          const remaining = Math.max(0, (STABLE_HOLD_MS - heldFor) / 1000).toFixed(1);
          status.textContent = 'Position stimmt. Automatische Messung in ' + remaining + ' s …';
        }
        // Lange genug ruhig und korrekt liegend: Mittelwert aufnehmen
        if (heldFor >= STABLE_HOLD_MS) {
          captureMeasurement();
        }
      } else {
        CAL_STATE.stableSince = null;
        if (status) status.textContent = result.text;
      }
    }, 100);
  }

  function stopCalibrationMonitor() {
    if (CAL_STATE.timer) {
      clearInterval(CAL_STATE.timer);
      CAL_STATE.timer = null;
    }
    CAL_STATE.ready = false;
    CAL_STATE.stableSince = null;
  }

  // Prueft automatisch, ob Zugriff auf die Sensordaten verfuegbar ist,
  // und fragt bei Bedarf (iOS) direkt die Berechtigung ab.
  // Wird synchron aus dem Knopf-Klick aufgerufen (noetige Nutzer Geste).
  function initSensorAccess() {
    CAL_STATE.sensorReady = false;
    CAL_STATE.sensorError = null;

    if (typeof DeviceMotionEvent === 'undefined') {
      CAL_STATE.sensorError = 'Keine Beschleunigungssensoren auf diesem Geraet gefunden.';
      return;
    }

    const activate = function () {
      window.removeEventListener('devicemotion', onDeviceMotion);
      window.addEventListener('devicemotion', onDeviceMotion);
      CAL_STATE.sensorReady = true;
    };

    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      DeviceMotionEvent.requestPermission().then(function (res) {
        if (res === 'granted') {
          activate();
        } else {
          CAL_STATE.sensorError = 'Sensorzugriff wurde nicht erlaubt.';
        }
      }).catch(function () {
        CAL_STATE.sensorError = 'Sensorzugriff konnte nicht geprueft werden.';
      });
    } else {
      activate();
    }
  }

  // Piktogramm: Handy mit markierter Seite, die nach unten gelegt werden soll
  function pictogramSvg(sideId) {
    let highlight = '';
    if (sideId === '+Z') highlight = '<rect x="37" y="17" width="46" height="86" rx="6" fill="#175cd3"/>';
    else if (sideId === '-Z') highlight = '<rect x="37" y="17" width="46" height="86" rx="6" fill="#9ca3af"/>';
    else if (sideId === '+X') highlight = '<rect x="80" y="17" width="6" height="86" fill="#dc2626"/>';
    else if (sideId === '-X') highlight = '<rect x="34" y="17" width="6" height="86" fill="#dc2626"/>';
    else if (sideId === '+Y') highlight = '<rect x="37" y="17" width="46" height="6" fill="#dc2626"/>';
    else if (sideId === '-Y') highlight = '<rect x="37" y="97" width="46" height="6" fill="#dc2626"/>';
    return '<svg class="calib-picto" viewBox="0 0 120 120" role="img" aria-label="Seite: ' +
      sideId + '">' +
      '<rect x="35" y="15" width="50" height="90" rx="8" fill="#f3f6fb" stroke="#1a2332" stroke-width="2"/>' +
      highlight +
      '<circle cx="60" cy="98" r="2.5" fill="#1a2332"/>' +
      '</svg>';
  }

  function getLastCalibration() {
    try {
      const raw = getCookie('gyroCal');
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  // Rohwert-Pool: alle Messwerte aller gespeicherten Runden (Cookie
  // 'gyroCalRaw'). Grundlage fuer den gepoolten Ausgleich beim
  // Wiederholen von Messungen (Plus-Knopf). Hint: Cookies sind auf
  // ca. 4 KB begrenzt — bei sehr vielen Runden auf IndexedDB umstellen.
  function getRawPool() {
    try {
      const raw = getCookie('gyroCalRaw');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function setRawPool(list) {
    document.cookie = 'gyroCalRaw=' + encodeURIComponent(JSON.stringify(list)) +
      ';path=/;max-age=31536000;samesite=lax';
  }

  function updateLastCalibration() {
    const el = document.getElementById('calib-last-value');
    const accEl = document.getElementById('calib-accuracy-value');
    const accBox = document.getElementById('calib-accuracy');
    const data = getLastCalibration();
    const hasAccuracy = !!(data && typeof data.dirSigmaRad === 'number');
    if (data && data.timestamp) {
      if (el) {
        el.textContent = new Date(data.timestamp).toLocaleString('de-DE', {
          day: '2-digit', month: '2-digit', year: 'numeric',
          hour: '2-digit', minute: '2-digit',
        });
      }
    } else if (el) {
      el.textContent = '\u2013';
    }
    if (accEl) {
      accEl.textContent = hasAccuracy
        ? (data.dirSigmaRad * 180 / Math.PI).toFixed(4).replace('.', ',') + '°'
        : '';
    }
    // Genauigkeitsblock nur zeigen, wenn eine Genauigkeit vorliegt
    if (accBox) accBox.style.display = hasAccuracy ? 'flex' : 'none';
  }

  function createCalibrationButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'calibration-btn' + (gyroCalibrated ? ' calibrated' : '');
    btn.setAttribute('aria-label', 'Kalibrierung des Gyroskops');
    btn.title = 'Kalibrierung des Gyroskops';
    btn.innerHTML = CALIBRATION_ICON;
    btn.addEventListener('click', () => {
      // AudioContext in der Nutzer Geste freischalten (Autoplay-Richtlinie)
      ensureAudioContext();
      // Die bisherige Kalibrierung bleibt gültig, bis eine neue Messung
      // erfolgreich abgeschlossen und gespeichert wurde (finishCalibration).
      // Bei Abbruch bleibt die alte Kalibrierung daher weiter bestehen.
      startCalibration();
    });
    return btn;
  }

  // Lernt im Append-Modus die geraetespezifische Zuordnung zwischen
  // angezeigter Seite (CAL_SIDES) und gemessener dominanter Achse aus der
  // ersten gespeicherten Runde des Rohwert-Pools. Der Pool besteht aus
  // 6er-Bloecken in CAL_SIDES-Reihenfolge: captureMeasurement fuegt in
  // Schritt-Reihenfolge ein, finishCalibration liest Object.keys in
  // Einfuege-Reihenfolge, saveCalibration haengt Runden an. So wird keine
  // feste Vorzeichen-Konvention verdrahtet, die auf einem Geraet mit
  // anderer Zaehlrichtung saemtliche Messungen blockieren wuerde.
  // Liefert null, wenn keine gueltige Zuordnung gelernt werden kann
  // (dann entfaellt die Soll/Ist-Pruefung, z. B. bei erster Kalibrierung).
  function learnExpectedKeys(append) {
    if (!append) return null;
    const pool = getRawPool();
    if (pool.length < CAL_SIDES.length) return null;
    const learned = {};
    for (let i = 0; i < CAL_SIDES.length; i++) {
      const entry = pool[i];
      if (!entry || !entry.lage) return null;
      learned[CAL_SIDES[i].id] = entry.lage;
    }
    // Plausibilitaet: Die erste Runde muss alle sechs Richtungen
    // eindeutig abgedeckt haben (finishCalibration erzwingt das beim
    // Speichern). Bei korrupten Daten keine Pruefung durchfuehren.
    const distinct = {};
    Object.keys(learned).forEach((k) => { distinct[learned[k]] = true; });
    if (Object.keys(distinct).length !== CAL_SIDES.length) return null;
    return learned;
  }

  function startCalibration(append) {
    CAL_STATE.index = 0;
    CAL_STATE.measurements = {};
    CAL_STATE.lastMotion = null;
    CAL_STATE.appendMode = !!append;
    CAL_STATE.pendingList = null;
    CAL_STATE.expectedKeys = learnExpectedKeys(CAL_STATE.appendMode);
    window.removeEventListener('devicemotion', onDeviceMotion);
    openCalibrationModal();
    renderCalibrationStep();
    initSensorAccess();
  }

  // Plus-Knopf: Messrunde wiederholen und zum bestehenden Ausgleich
  // hinzufuegen (gepoolter Ausgleich ueber alle gespeicherten Runden).
  const ADD_ICON =
    '<svg class="add-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
    '</svg>';

  function createAddMeasurementButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'add-measurement-btn';
    btn.setAttribute('aria-label', 'Messung wiederholen und zur Kalibrierung hinzufügen');
    btn.title = 'Messung wiederholen und zur Kalibrierung hinzufügen';
    btn.innerHTML = ADD_ICON;
    btn.addEventListener('click', () => {
      ensureAudioContext();
      startCalibration(true);
    });
    return btn;
  }

  function openCalibrationModal() {
    closeCalibrationModal();

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'calibration-modal';

    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Kalibrierung');
    modal.innerHTML =
      '<div class="modal-header">' +
        '<h2 class="modal-title">' + (CAL_STATE.appendMode ? 'Kalibrierung verbessern' : 'Neue Kalibrierung') + '</h2>' +
        '<button type="button" class="modal-close" aria-label="Schließen">&times;</button>' +
      '</div>' +
      '<div class="modal-body" id="calib-body"></div>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const closeBtn = modal.querySelector('.modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeCalibrationModal);
  }

  function closeCalibrationModal() {
    const existing = document.getElementById('calibration-modal');
    if (existing) existing.remove();
    window.removeEventListener('devicemotion', onDeviceMotion);
    stopCalibrationMonitor();
  }

  function renderCalibrationStep() {
    const body = document.getElementById('calib-body');
    if (!body) return;
    const side = CAL_SIDES[CAL_STATE.index];

    body.innerHTML =
      '<div class="calib-step">Messwert ' + (CAL_STATE.index + 1) + ' von 6</div>' +
      pictogramSvg(side.id) +
      '<p class="calib-hint">' + side.hint + '</p>' +
      '<p class="calib-status" id="calib-status">Prüfe Position …</p>' +
      '<p class="calib-hint small">Die Messung erfolgt automatisch, sobald das Handy lange genug ruhig auf der richtigen Seite liegt.</p>' +
      '<p class="calib-msg" id="calib-msg"></p>';

    CAL_STATE.ready = false;
    CAL_STATE.samples = [];
    startCalibrationMonitor();
  }

  // Automatische Messung: Mittelwert über die stabile Messreihe (letzte 1 s)
  function captureMeasurement() {
    const stats = currentStats();
    if (!stats) return;
    const avg = stats.mean;

    const side = CAL_SIDES[CAL_STATE.index];
    // Mittelwert zusammen mit der Standardabweichung des Mittelwerts
    // (Standardfehler je Komponente) und der Sample-Anzahl ablegen.
    CAL_STATE.measurements[side.id] = {
      x: avg.x, y: avg.y, z: avg.z,
      std: stats.std,
      n: stats.n,
    };
    CAL_STATE.samples = [];
    CAL_STATE.stableSince = null;
    calibrationBeep(); // Signalton: weiter drehen
    CAL_STATE.index++;

    if (CAL_STATE.index < CAL_SIDES.length) {
      renderCalibrationStep();
    } else {
      finishCalibration();
    }
  }

  // ---------------------------------------------------------------------------
  // Gauß-Helmert-Ausgleich der Lagen-Kalibrierung nach Hobiger, Kap. VI,
  // Abschn. 29 (Gl. 29.1-29.19), Konvention A:
  //   y_i = M a_i + b,  M untere Dreiecksmatrix mit positiver Diagonale
  // Unbekannte (9):  xi = [mxx, myx, myy, mzx, mzy, mzz, bx, by, bz]
  // Beobachtungen: je Messung 3 Sensorwerte y [m/s²] + 3 Stuetzstellen a [g]
  // Bedingungen:  je Messung 3,  f_i = y_i - e_y_i - (M (a_i - e_a_i) + b) = 0
  // Freiheitsgrade: 3N - 9 (N = Anzahl Messungen, bei 6 Lagen also 9)
  //
  // Eingabe: messliste — Array mit allen Messungen (auch mehrere Runden):
  //   [{ lage: '+X', x, y, z, std: { x, y, z }, n }, ...]
  //   lage: dominante Achse + Vorzeichen ('+X','-X','+Y','-Y','+Z','-Z')
  //   x/y/z: Mittelwerte in m/s²; std: Standardfehler des Mittelwerts je
  //   Kanal, dient als sigma_s; n: Sample-Anzahl.
  //   Mehrere Messungen derselben Lage sind erlaubt (Wiederholmessungen
  //   gehen als zusaetzliche Bedingungen in den Ausgleich ein).
  //
  // Rueckgabe: { matrix: C, vector: d, sigma0, xiStd, iterations,
  //              dirSigmaRad, dirSigma95Rad, SUMaDiag, gMeasured, count: N }
  //   C = M^-1 (3x3, zeilenweise), d = -C b, so dass applyCalibration()
  //   korrigiert = C * roh + d rechnet (Ergebnis in g-Einheiten, Laenge ~1).
  //   null bricht die Kalibrierung mit Hinweis ab.
  // ---------------------------------------------------------------------------
  function computeCalibration(messliste) {
    // --- Vorgabewerte (an die lokalen Gegebenheiten anpassen) ---
    // Ausrichtgenauigkeit je Lage [g]: Lagen ohne hervorstehende Kamera
    // oder Knoepfe liegen eben und genau (klein); Lagen auf der Kamera
    // (Display oben) oder auf den Seitenknoepfen kippen staerker (gross).
    const sigma_aGenau = 0.005;  // 5 mrad: -Z Display unten, +Y Kopf, -Y Stehen
    const sigma_aGross = 0.04;   // 40 mrad: +Z Display oben, -X/+X Seiten
    const SIGMA_A = {
      '+Z': sigma_aGross, '-X': sigma_aGross, '+X': sigma_aGross,
      '-Z': sigma_aGenau, '+Y': sigma_aGenau, '-Y': sigma_aGenau,
    };
    const sigma_sDefault = 0.098; // Sensorrauschen [m/s²], falls std fehlt (10 mg)

    // Nominal-Stuetzstellen der sechs Lagen (Einheitsvektoren in g)
    const REF = {
      '+X': [1, 0, 0], '-X': [-1, 0, 0],
      '+Y': [0, 1, 0], '-Y': [0, -1, 0],
      '+Z': [0, 0, 1], '-Z': [0, 0, -1],
    };

    // N Messungen -> 3N Sensorwerte + 3N Stuetzstellen = 6N Beobachtungen
    const N = messliste.length;
    const M3 = 3 * N;   // Skalare pro Beobachtungsgruppe (y bzw. a)
    if (N < 6) return null;
    if (!messliste.every((m) => m && REF[m.lage])) return null;

    // Beobachtungsvektoren y, a (je 3N) und Varianzen qS, qA (je 3N)
    const y = [], a = [], qS = [], qA = [];
    messliste.forEach((m) => {
      const ref = REF[m.lage];
      ['x', 'y', 'z'].forEach((c, j) => {
        y.push(m[c]);
        a.push(ref[j]);
        const s = m.std ? Math.abs(m.std[c]) : 0;
        const sigma = s > 0 ? s : sigma_sDefault;
        qS.push(sigma * sigma);
        qA.push(SIGMA_A[m.lage] * SIGMA_A[m.lage]);
      });
    });

    // --- Matrix-Hilfsfunktionen ---
    // invert: Gauss-Jordan mit Spaltenpivotisierung; null bei Singularitaet
    function invert(A) {
      const n = A.length;
      const M = A.map((row, i) => row.slice().concat(
        Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))));
      for (let col = 0; col < n; col++) {
        let piv = col;
        for (let r = col + 1; r < n; r++) {
          if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
        }
        if (Math.abs(M[piv][col]) < 1e-12) return null;
        const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
        const d = M[col][col];
        for (let j = 0; j < 2 * n; j++) M[col][j] /= d;
        for (let r = 0; r < n; r++) {
          if (r === col) continue;
          const f = M[r][col];
          for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[col][j];
        }
      }
      return M.map((row) => row.slice(n));
    }
    function transpose(A) {
      return A[0].map((_, j) => A.map((row) => row[j]));
    }
    function multiply(A, B) {
      const n = A.length, m = B[0].length, p = B.length;
      const C = Array.from({ length: n }, () => new Array(m).fill(0));
      for (let i = 0; i < n; i++)
        for (let j = 0; j < m; j++)
          for (let k = 0; k < p; k++) C[i][j] += A[i][k] * B[k][j];
      return C;
    }
    function matVec(A, v) {
      return A.map((row) => row.reduce((acc, val, j) => acc + val * v[j], 0));
    }

    // --- Iteration nach Abschn. 10 ---
    let xi = [G_LOKAL, 0, G_LOKAL, 0, 0, G_LOKAL, 0, 0, 0]; // idealer Sensor
    let e0 = new Array(2 * M3).fill(0);                     // [e_y; e_a]
    let Ninv = null, eHat = e0, iterations = 0;

    for (let iter = 0; iter < 20; iter++) {
      iterations = iter + 1;
      const M0 = [
        [xi[0], 0, 0],
        [xi[1], xi[2], 0],
        [xi[3], xi[4], xi[5]],
      ];
      const b0 = [xi[6], xi[7], xi[8]];

      // A (3N x 9) nach Gl. (29.6) und Widerspruch w nach Gl. (29.5)
      const A = Array.from({ length: M3 }, () => new Array(9).fill(0));
      const w = new Array(M3).fill(0);
      for (let i = 0; i < N; i++) {
        const aBar = [0, 1, 2].map((j) => a[3 * i + j] - e0[M3 + 3 * i + j]);
        A[3 * i][0] = -aBar[0]; A[3 * i][6] = -1;
        A[3 * i + 1][1] = -aBar[0]; A[3 * i + 1][2] = -aBar[1]; A[3 * i + 1][7] = -1;
        A[3 * i + 2][3] = -aBar[0]; A[3 * i + 2][4] = -aBar[1];
        A[3 * i + 2][5] = -aBar[2]; A[3 * i + 2][8] = -1;
        const pred = matVec(M0, [a[3 * i], a[3 * i + 1], a[3 * i + 2]]);
        for (let j = 0; j < 3; j++) w[3 * i + j] = y[3 * i + j] - (pred[j] + b0[j]);
      }

      // M̄ = B Q B' = diag(qS) + blockdiag(qA_i * M0 M0')
      // (B = [I | -kron(I_N,M0)] nach Gl. 29.4)
      const M0M0t = multiply(M0, transpose(M0));
      const BQB = Array.from({ length: M3 }, () => new Array(M3).fill(0));
      for (let r = 0; r < M3; r++) BQB[r][r] = qS[r];
      for (let i = 0; i < N; i++) {
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            BQB[3 * i + r][3 * i + c] += qA[3 * i] * M0M0t[r][c];
          }
        }
      }
      const BQBI = invert(BQB);
      if (!BQBI) return null;

      // Loesung Gl. (29.17)-(29.19)
      const AtBQBI = multiply(transpose(A), BQBI);
      const Nmat = multiply(AtBQBI, A);          // A' M̄^-1 A (9x9)
      Ninv = invert(Nmat);
      if (!Ninv) return null;
      const dxi = matVec(Ninv, matVec(AtBQBI, w)).map((v) => -v);
      const Adxi = matVec(A, dxi);
      const lambda = matVec(BQBI, w.map((v, r) => v + Adxi[r]));

      // e_hat = Q B' lambda  mit  B' lambda = [lambda; -blockdiag(M0') lambda]
      const eHatNew = new Array(2 * M3).fill(0);
      for (let r = 0; r < M3; r++) eHatNew[r] = qS[r] * lambda[r];   // e_y
      const M0t = transpose(M0);
      for (let i = 0; i < N; i++) {
        const mtLam = matVec(M0t, [lambda[3 * i], lambda[3 * i + 1], lambda[3 * i + 2]]);
        for (let j = 0; j < 3; j++) {
          eHatNew[M3 + 3 * i + j] = qA[3 * i + j] * (-mtLam[j]);     // e_a
        }
      }

      // Aktualisieren und Abbruch pruefen (Abschn. 10, Schritt 3/4)
      const normDxi = Math.sqrt(dxi.reduce((acc, v) => acc + v * v, 0));
      const normDe = Math.sqrt(eHatNew.reduce(
        (acc, v, j) => acc + (v - e0[j]) * (v - e0[j]), 0));
      xi = xi.map((v, j) => v + dxi[j]);
      e0 = eHatNew;
      eHat = eHatNew;
      if (normDxi < 1e-10 && normDe < 1e-10) break;
    }

    // --- Ergebnis: Parameter und Korrekturtransformation ---
    const M = [
      [xi[0], 0, 0],
      [xi[1], xi[2], 0],
      [xi[3], xi[4], xi[5]],
    ];
    const b = [xi[6], xi[7], xi[8]];
    const C = invert(M);
    if (!C) return null;
    const d = C.map((row) => -(row[0] * b[0] + row[1] * b[1] + row[2] * b[2]));

    // Guete nach Abschn. 11: sigma0 a posteriori und Parametergenauigkeiten
    const f = M3 - 9; // Freiheitsgrade: 3N Bedingungen - 9 Unbekannte
    let ePe = 0;
    for (let j = 0; j < M3; j++) ePe += (eHat[j] * eHat[j]) / qS[j];
    for (let j = 0; j < M3; j++) ePe += (eHat[M3 + j] * eHat[M3 + j]) / qA[j];
    const sigma0 = Math.sqrt(ePe / f);
    const xiStd = Ninv
      ? Ninv.map((row, j) => sigma0 * Math.sqrt(Math.abs(row[j])))
      : null;

    // --- Fehlerfortpflanzung: Richtungsgenauigkeit einer Einzelmessung ---
    // Arbeitspunkt: Schwere vertikal, a0 = (0,0,1) in g-Einheiten (|a| = 1).
    // Kovarianz des korrigierten Vektors a = C (y - b):
    //   SUM_a = C SUM_y C'  +  J SUM_xi J'
    //   SUM_y:  Messrauschen (mittlere Kanalvarianzen aller Messungen)
    //   SUM_xi: Parameterkovarianz = sigma0^2 * Q_xi_xi (Q_xi_xi = Ninv)
    //   J = da/dxi mit da/dm_jk = -a_k * (j-te Spalte von C), da/db = -C
    // Am Arbeitspunkt a0 = (0,0,1) tragen nur mzz sowie bx, by, bz bei.
    const sigmaY2 = [0, 1, 2].map((c) => {
      const comp = ['x', 'y', 'z'][c];
      const variances = messliste.map((m) => {
        const s = m.std ? Math.abs(m.std[comp]) : 0;
        const sigma = s > 0 ? s : sigma_sDefault;
        return sigma * sigma;
      });
      return variances.reduce((acc, v) => acc + v, 0) / variances.length;
    });
    const SUMy = [
      [sigmaY2[0], 0, 0],
      [0, sigmaY2[1], 0],
      [0, 0, sigmaY2[2]],
    ];
    const Ct = transpose(C); // Ct[j] = j-te Spalte von C
    const SUMaMess = multiply(multiply(C, SUMy), Ct);

    const J = [0, 1, 2].map((row) => [
      0, 0, 0, 0, 0,
      -Ct[2][row], // mzz (a_z = 1)
      -Ct[0][row], // bx
      -Ct[1][row], // by
      -Ct[2][row], // bz
    ]);
    const SUMxi = Ninv.map((row) => row.map((v) => v * sigma0 * sigma0));
    const SUMaKal = multiply(multiply(J, SUMxi), transpose(J));
    const SUMa = SUMaMess.map((row, r) => row.map((v, c) => v + SUMaKal[r][c]));

    // Kippwinkel: theta_y ~ a_x / a_z, theta_x ~ -a_y / a_z; bei |a| = 1
    // ist die Winkelvarianz in rad^2 gleich der transversalen Varianz in g^2.
    // Repräsentativ: mittlere transversale Varianz beider Kippachsen.
    const dirSigmaRad = Math.sqrt(Math.max((SUMa[0][0] + SUMa[1][1]) / 2, 0));

    // Aus dem Ausgleich geschaetzte Schwere: Mittel der Diagonale von M
    // (m/s² bei dimensionslosen Stuetzstellen in g). Enthält neben der
    // wahren Schwere auch die Skalenfehler der drei Kanaele.
    const gMeasured = (xi[0] + xi[2] + xi[5]) / 3;

    return {
      matrix: C, vector: d, sigma0: sigma0, xiStd: xiStd, iterations: iterations,
      dirSigmaRad: dirSigmaRad,
      dirSigma95Rad: 2.45 * dirSigmaRad, // 95 %-Richtungsfehler (Rayleigh, chi2_2 = 5.99)
      SUMaDiag: [SUMa[0][0], SUMa[1][1], SUMa[2][2]],
      gMeasured: gMeasured,
      count: N,
    };
  }

  function finishCalibration() {
    // Gegenrichtungs-Pruefung: Die letzten drei Messwerte muessen die
    // negative Richtung der ersten drei bestaetigen (Paare 1<->6, 2<->4, 3<->5).
    const stepIds = Object.keys(CAL_STATE.measurements);
    const PAIRS = [[0, 5], [1, 3], [2, 4]];
    for (const pair of PAIRS) {
      const a = CAL_STATE.measurements[stepIds[pair[0]]];
      const b = CAL_STATE.measurements[stepIds[pair[1]]];
      if (!a || !b) continue;
      const angle = angleDeg(a, b);
      if (angle < 150) {
        renderCalibrationError('Messwert ' + (pair[1] + 1) + ' bestaetigt nicht die Gegenrichtung von Messwert ' +
          (pair[0] + 1) + ' (Winkel ' + angle.toFixed(0) + '°, erwartet ca. 180°). ' +
          'Bitte Kalibrierung neu starten und die Lagen sauber ablegen.');
        return;
      }
    }

    // Messliste der aktuellen Runde mit Lage-Zuordnung aufbauen
    // (Lage = dominante Achse + Vorzeichen aus den Messwerten)
    const messliste = Object.keys(CAL_STATE.measurements).map((stepId) => {
      const v = CAL_STATE.measurements[stepId];
      return { lage: dominantKey(v), x: v.x, y: v.y, z: v.z, std: v.std, n: v.n };
    });

    const required = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];
    const vorhanden = new Set(messliste.map((m) => m.lage));
    const missing = required.filter((k) => !vorhanden.has(k));
    if (missing.length > 0) {
      renderCalibrationError('Die sechs Achsenrichtungen konnte nicht eindeutig zugeordnet werden (' +
        missing.join(', ') + ' fehlt). Bitte Kalibrierung neu starten und die sechs Lagen deutlich ablegen.');
      return;
    }

    // Ausgleich ueber die Messliste. Im Append-Modus (Plus-Knopf) gehen
    // alle bisher gespeicherten Runden mit ein (gepoolter Ausgleich),
    // sonst nur die aktuelle Runde (Neukalibrierung ersetzt die alte).
    // Die Runde wird vorgemerkt und erst durch den Speichern-Button in
    // den Rohwert-Pool uebernommen (saveCalibration).
    CAL_STATE.pendingList = messliste;
    const ausgleichsListe = CAL_STATE.appendMode
      ? getRawPool().concat(messliste)
      : messliste;
    const result = computeCalibration(ausgleichsListe);
    if (!result) {
      renderCalibrationError('Der Ausgleich konnte nicht durchgefuehrt werden (siehe computeCalibration).');
      return;
    }
    result.timestamp = Date.now();

    CAL_STATE.index = 0;
    CAL_STATE.measurements = {};
    window.removeEventListener('devicemotion', onDeviceMotion);
    stopCalibrationMonitor();
    renderCalibrationResult(result);
  }

  function renderCalibrationError(text) {
    const body = document.getElementById('calib-body');
    if (!body) return;
    body.innerHTML =
      '<p class="calib-msg" style="font-size:14px">' + text + '</p>' +
      '<button type="button" class="calib-action primary" id="calib-retry">Kalibrierung neu starten</button>';
    document.getElementById('calib-retry').addEventListener('click', () => {
      ensureAudioContext();
      // Alte Kalibrierung bleibt bis zum erfolgreichen Abschluss gültig.
      startCalibration();
    });
  }

  function renderCalibrationResult(result) {
    const body = document.getElementById('calib-body');
    if (!body) return;
    body.innerHTML =
      '<p class="calib-hint"><strong>Kalibrierung abgeschlossen</strong></p>' +
      (result.dirSigmaRad !== undefined
        ? '<div class="calib-axis">Genauigkeit (1σ): ' +
          (result.dirSigmaRad * 180 / Math.PI).toFixed(4).replace('.', ',') + '°</div>'
        : '') +
      (result.gMeasured !== undefined
        ? '<div class="calib-axis">Schwere: ' +
          result.gMeasured.toFixed(4).replace('.', ',') + ' m/s²</div>'
        : '') +
      '<button type="button" class="calib-action primary" id="calib-done">Speichern</button>';
    document.getElementById('calib-done').addEventListener('click', () => {
      saveCalibration(result);
      closeCalibrationModal();
    });
  }

  // Speichert das Kalibrierergebnis im Cookie und aktualisiert den Status.
  // Wird erst durch den Fertig-Button nach erfolgreichem Ausgleich
  // ausgeloest; bei Abbruch davor bleibt die alte Kalibrierung gueltig.
  function saveCalibration(result) {
    // Rohwerte der abgeschlossenen Runde in den Pool uebernehmen:
    // Append-Modus haengt an, Neukalibrierung ersetzt den Pool. So ent-
    // spricht der Pool genau den Messungen des gespeicherten Ergebnisses.
    // Bei Abbruch vor dem Speichern bleibt der Pool unveraendert.
    const runde = CAL_STATE.pendingList || [];
    setRawPool(CAL_STATE.appendMode ? getRawPool().concat(runde) : runde);
    CAL_STATE.pendingList = null;

    document.cookie = 'gyroCal=' + encodeURIComponent(JSON.stringify(result)) +
      ';path=/;max-age=31536000;samesite=lax';
    gyroCalibrated = true;
    const btn = document.querySelector('.calibration-btn');
    if (btn) btn.classList.add('calibrated');
    updateLastCalibration();
  }

  // Korrigiert eine Beschleunigungsmessung mit den Kalibrierwerten:
  // korrigiert = matrix * roh + vector (affine Transformation, matrix
  // zeilenweise). Oeffentlich ueber window.PositionCalibration
  // aufrufbar, auch aus anderen Files:
  //   PositionCalibration.applyCalibration({ x, y, z })
  // Ergebnis immer in g-Einheiten (Schwere hat Laenge ~1).
  // Ohne gueltige Kalibrierung wird ein perfekter Sensor angenommen:
  // Dieser misst 1 g als G_LOKAL m/s², also M = G_LOKAL * I und b = 0.
  // Die Korrektur ist dann C = M^-1 = I / G_LOKAL, d = 0, d. h. der
  // Rohwert wird lediglich durch G_LOKAL geteilt (m/s² -> g).
  function applyCalibration(raw) {
    const cal = getLastCalibration();
    const valid = !!(cal && cal.matrix && cal.vector &&
      cal.matrix.length === 3 && cal.vector.length === 3);
    const C = valid ? cal.matrix : [
      [1 / G_LOKAL, 0, 0],
      [0, 1 / G_LOKAL, 0],
      [0, 0, 1 / G_LOKAL],
    ];
    const d = valid ? cal.vector : [0, 0, 0];
    const out = [];
    for (let i = 0; i < 3; i++) {
      out.push(C[i][0] * raw.x + C[i][1] * raw.y + C[i][2] * raw.z + d[i]);
    }
    return { x: out[0], y: out[1], z: out[2] };
  }

  // ---------------------------------------------------------------------------
  // Initialisierung: Nur Kalibrierungen im aktuellen Format (3x3-Matrix +
  // 3x1-Vektor) gelten als gueltig; aeltere Formate werden verworfen.
  // ---------------------------------------------------------------------------
  const savedCal = getLastCalibration();
  gyroCalibrated = !!(savedCal && savedCal.matrix && savedCal.vector);
  if (getCookie('gyroCal') && !gyroCalibrated) {
    document.cookie = 'gyroCal=;path=/;max-age=0';
  }

  // Oeffentliche Schnittstelle fuer app.js
  window.PositionCalibration = {
    createCalibrationButton: createCalibrationButton,
    createAddMeasurementButton: createAddMeasurementButton,
    updateLastCalibration: updateLastCalibration,
    getLastCalibration: getLastCalibration,
    applyCalibration: applyCalibration,
    isCalibrated: function () { return gyroCalibrated; },
    getRawPool: getRawPool,
  };
})();
