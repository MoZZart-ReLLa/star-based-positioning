(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const LAT_MODES = [
    { id: 'geodaetisch', label: 'geodätisch' },
    { id: 'astronomisch', label: 'astronomisch' },
    { id: 'geozentrisch', label: 'geozentrisch' },
    { id: 'reduziert', label: 'reduziert' },
  ];

  const FORMATS = [
    { id: 'DD', label: 'DD' },
    { id: 'DMS', label: 'DMS' },
  ];

  // ---------------------------------------------------------------------------
  // Cookies: letzte Einstellungen der Dropdowns speichern
  // ---------------------------------------------------------------------------

  function getCookie(name) {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function setCookie(name, value) {
    document.cookie = name + '=' + encodeURIComponent(value) +
      ';path=/;max-age=31536000;samesite=lax';
  }

  const savedLatMode = getCookie('latMode');
  const savedFormat = getCookie('format');

  // Nur Kalibrierungen im aktuellen Format (Offset + Messmatrix + g) gelten
  // als gueltig. Aeltere Formate (orthonormale Basis ohne Offset) sind mit
  // dem neuen Ausgleich nicht kompatibel und werden beim Laden verworfen.
  const savedCal = getLastCalibration();
  const hasValidCal = !!(savedCal && savedCal.offset && savedCal.axes && savedCal.g);
  if (getCookie('gyroCal') && !hasValidCal) {
    document.cookie = 'gyroCal=;path=/;max-age=0';
  }

  const state = {
    latitude: 52.5200,   // Beispiel: Berlin
    longitude: 13.4050,
    latMode: (LAT_MODES.some((m) => m.id === savedLatMode)) ? savedLatMode : 'geodaetisch',
    format: (FORMATS.some((f) => f.id === savedFormat)) ? savedFormat : 'DD',
    gyroCalibrated: hasValidCal,
  };

  // ---------------------------------------------------------------------------
  // Gyroskop-Kalibrierung: 6 Seiten, Beschleunigungssensoren.
  // Misst Offset, tatsaechliche Achsenrichtungen und Amplituden und
  // speichert die Kalibriermatrix M = S * g im Cookie. Anwendung ueber
  // applyCalibration(): korrigiert = M^-1 * (roh - offset), so dass der
  // Schwerkraftsvektor in jeder Orientierung naeherungsweise Laenge 1 hat.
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

  const CAL_STATE = { index: 0, measurements: {}, lastMotion: null, samples: [], ready: false, timer: null, sensorReady: false, sensorError: null, stableSince: null };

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
  // - die dominante Achse und ihr Vorzeichen passen zur vorgesehenen Seite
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

    // Referenz: dominante Achse und Vorzeichen werden aus den Messwerten
    // ermittelt (siehe finishCalibration), keine starre Vorgabe.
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

  function updateLastCalibration() {
    const el = document.getElementById('calib-last-value');
    if (!el) return;
    const data = getLastCalibration();
    if (data && data.timestamp) {
      el.textContent = new Date(data.timestamp).toLocaleString('de-DE', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit',
      });
    } else {
      el.textContent = '\u2013';
    }
  }

  function createCalibrationButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'calibration-btn' + (state.gyroCalibrated ? ' calibrated' : '');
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

  function startCalibration() {
    CAL_STATE.index = 0;
    CAL_STATE.measurements = {};
    CAL_STATE.lastMotion = null;
    window.removeEventListener('devicemotion', onDeviceMotion);
    openCalibrationModal();
    renderCalibrationStep();
    initSensorAccess();
  }

  function openCalibrationModal() {
    closeCalibrationModal();

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'calibration-modal';
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeCalibrationModal();
    });

    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Kalibrierung');
    modal.innerHTML =
      '<div class="modal-header">' +
        '<h2 class="modal-title">Kalibrierung</h2>' +
        '<button type="button" class="modal-close" aria-label="Schließen">&times;</button>' +
      '</div>' +
      '<div class="modal-body" id="calib-body"></div>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const closeBtn = modal.querySelector('.modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeCalibrationModal);
    document.addEventListener('keydown', onCalibrationEsc);
  }

  function closeCalibrationModal() {
    const existing = document.getElementById('calibration-modal');
    if (existing) existing.remove();
    document.removeEventListener('keydown', onCalibrationEsc);
    window.removeEventListener('devicemotion', onDeviceMotion);
    stopCalibrationMonitor();
  }

  function onCalibrationEsc(e) {
    if (e.key === 'Escape') closeCalibrationModal();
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
    const avg = currentAverage();
    if (!avg) return;

    const side = CAL_SIDES[CAL_STATE.index];
    CAL_STATE.measurements[side.id] = avg;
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

  // Kleinste Quadrate: für jede Achse k gilt m_k = (a(+k) - a(-k)) / 2,
  // danach Stärke der Erdbeschleunigung und orthonormalisierte Achsen.
  function finishCalibration() {
    function len(v) { return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z); }
    function scale(a, s) { return { x: a.x * s, y: a.y * s, z: a.z * s }; }
    function round6(v) { return Math.round(v * 1e6) / 1e6; }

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

    // Dominante Achse + Vorzeichen jeder Messung als Referenz auswerten
    const byKey = {};
    Object.keys(CAL_STATE.measurements).forEach((stepId) => {
      const v = CAL_STATE.measurements[stepId];
      byKey[dominantKey(v)] = v;
    });

    const required = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];
    const missing = required.filter((k) => !byKey[k]);
    if (missing.length > 0) {
      renderCalibrationError('Die sechs Achsenrichtungen konnte nicht eindeutig zugeordnet werden (' +
        missing.join(', ') + ' fehlt). Bitte Kalibrierung neu starten und die sechs Lagen deutlich ablegen.');
      return;
    }

    function axis(k) {
      const ap = byKey['+' + k];
      const am = byKey['-' + k];
      return { x: (ap.x - am.x) / 2, y: (ap.y - am.y) / 2, z: (ap.z - am.z) / 2 };
    }

    const mx = axis('X');
    const my = axis('Y');
    const mz = axis('Z');

    // Offset (Nullpunktfehler) b: Mittelwert aller sechs Messungen.
    // Die wahren Schwerkraftsvektoren der sechs Lagen summieren sich zu
    // null, daher bleibt im Mittel nur der Offset uebrig.
    const all = Object.keys(CAL_STATE.measurements).map((k) => CAL_STATE.measurements[k]);
    const sum = all.reduce(
      (acc, v) => ({ x: acc.x + v.x, y: acc.y + v.y, z: acc.z + v.z }),
      { x: 0, y: 0, z: 0 }
    );
    const offset = scale(sum, 1 / all.length);

    // Die Achsenvektoren m_k sind die Spalten der Kalibriermatrix M = S * g.
    // Sie werden NICHT orthogonalisiert: Richtung und Laenge jeder Spalte
    // messen die tatsaechliche Achsenfehlstellung bzw. Amplitudenabweichung.
    // Anwendung: korrigiert = M^-1 * (roh - offset). Dann besitzt der
    // Schwerkraftsvektor in jeder Orientierung naeherungsweise Laenge 1
    // (in Einheiten von g). Siehe applyCalibration().
    const g = (len(mx) + len(my) + len(mz)) / 3;

    const result = {
      timestamp: Date.now(),
      g: round6(g),
      offset: [round6(offset.x), round6(offset.y), round6(offset.z)],
      axes: [
        [round6(mx.x), round6(mx.y), round6(mx.z)],
        [round6(my.x), round6(my.y), round6(my.z)],
        [round6(mz.x), round6(mz.y), round6(mz.z)],
      ],
      amplitudes: {
        x: round6(len(mx)),
        y: round6(len(my)),
        z: round6(len(mz)),
      },
      angles: {
        xy: round6(angleDeg(mx, my)),
        xz: round6(angleDeg(mx, mz)),
        yz: round6(angleDeg(my, mz)),
      },
    };

    document.cookie = 'gyroCal=' + encodeURIComponent(JSON.stringify(result)) +
      ';path=/;max-age=31536000;samesite=lax';

    state.gyroCalibrated = true;
    const btn = document.querySelector('.calibration-btn');
    if (btn) btn.classList.add('calibrated');
    updateLastCalibration();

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

    // Gemessene Amplituden je Achse mit Abweichung vom Mittel g
    let ampHtml = '';
    ['x', 'y', 'z'].forEach((k) => {
      const amp = result.amplitudes[k];
      const dev = (amp - result.g) / result.g * 100;
      ampHtml += '<div class="calib-axis">Achse ' + k.toUpperCase() + ': ' +
        amp.toFixed(3) + ' m/s² (' + (dev >= 0 ? '+' : '') + dev.toFixed(1) + ' %)</div>';
    });

    // Gemessene Winkel zwischen den tatsaechlichen Achsen (Ideal: 90°)
    let angleHtml = '';
    [['xy', 'X–Y'], ['xz', 'X–Z'], ['yz', 'Y–Z']].forEach((p) => {
      const a = result.angles[p[0]];
      const dev = a - 90;
      angleHtml += '<div class="calib-axis">Winkel ' + p[1] + ': ' +
        a.toFixed(1) + '° (' + (dev >= 0 ? '+' : '') + dev.toFixed(1) + '°)</div>';
    });

    body.innerHTML =
      '<p class="calib-hint"><strong>Kalibrierung abgeschlossen.</strong></p>' +
      '<div class="calib-g">Erdbeschleunigung: ' + result.g + ' m/s²</div>' +
      '<div class="calib-axis">Offset: [' + result.offset.join(', ') + '] m/s²</div>' +
      ampHtml +
      angleHtml +
      '<button type="button" class="calib-action primary" id="calib-done">Fertig</button>';
    document.getElementById('calib-done').addEventListener('click', closeCalibrationModal);
  }

  // Wendet die gespeicherte Kalibrierung auf einen Rohmesswert an:
  // korrigiert = M^-1 * (roh - offset), mit M = [mx | my | mz] aus den
  // gespeicherten Achsen (Spalten, nicht orthogonalisiert).
  // Der korrigierte Schwerkraftsvektor besitzt dann in jeder Orientierung
  // naeherungsweise die Laenge 1 (in Einheiten von g).
  // Gibt null zurueck, wenn keine gueltige Kalibrierung vorliegt.
  function applyCalibration(raw) {
    const cal = getLastCalibration();
    if (!cal || !cal.offset || !cal.axes || cal.axes.length !== 3) return null;
    const c1 = { x: cal.axes[0][0], y: cal.axes[0][1], z: cal.axes[0][2] };
    const c2 = { x: cal.axes[1][0], y: cal.axes[1][1], z: cal.axes[1][2] };
    const c3 = { x: cal.axes[2][0], y: cal.axes[2][1], z: cal.axes[2][2] };
    function cross(a, b) {
      return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x,
      };
    }
    function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
    // Zeilen von M^-1 sind (c2 x c3)/det, (c3 x c1)/det, (c1 x c2)/det
    const r1 = cross(c2, c3);
    const det = dot(c1, r1);
    if (Math.abs(det) < 1e-9) return null;
    const v = {
      x: raw.x - cal.offset[0],
      y: raw.y - cal.offset[1],
      z: raw.z - cal.offset[2],
    };
    return {
      x: dot(r1, v) / det,
      y: dot(cross(c3, c1), v) / det,
      z: dot(cross(c1, c2), v) / det,
    };
  }

  // ---------------------------------------------------------------------------
  // Koordinaten formatieren
  // ---------------------------------------------------------------------------

  function formatCoordinate(value, isLatitude) {
    const absValue = Math.abs(value);
    let direction;
    if (isLatitude) {
      direction = value >= 0 ? 'N' : 'S';
    } else {
      direction = value >= 0 ? 'O' : 'W';
    }

    if (state.format === 'DD') {
      const [intPart, decPart] = absValue.toFixed(5).split('.');
      return {
        html:
          `<span class="coord-group">` +
          `<span class="coord-int">${intPart}</span>` +
          `<span class="coord-dec">.${decPart}</span>` +
          `<span class="coord-unit">°</span>` +
          `</span>` +
          `<span class="direction">${direction}</span>`,
      };
    }

    // DMS: Grad, Minuten, Sekunden
    const degrees = Math.floor(absValue);
    const minutesFloat = (absValue - degrees) * 60;
    const minutes = Math.floor(minutesFloat);
    const seconds = (minutesFloat - minutes) * 60;

    // Fuehrende Nullen: Minuten zweistellig, Sekunden zweistellig mit einer Dezimalstelle
    const minStr = String(minutes).padStart(2, '0');
    const secStr = seconds.toFixed(1).padStart(4, '0');

    return {
      html:
        `<span class="coord-group">` +
        `<span class="coord-int">${degrees}</span>` +
        `<span class="coord-unit">°</span>` +
        `</span>` +
        `<span class="coord-group">` +
        `<span class="coord-min">${minStr}</span>` +
        `<span class="coord-unit">′</span>` +
        `</span>` +
        `<span class="coord-group">` +
        `<span class="coord-sec">${secStr}</span>` +
        `<span class="coord-unit">″</span>` +
        `</span>` +
        `<span class="direction">${direction}</span>`,
    };
  }

  // ---------------------------------------------------------------------------
  // Dropdown-Komponente
  // ---------------------------------------------------------------------------

  function createDropdown({ id, options, currentValue, onChange, alignRight }) {
    const wrapper = document.createElement('div');
    wrapper.className = 'dropdown';
    wrapper.dataset.dropdownId = id;

    const currentOption = options.find((o) => o.id === currentValue) || options[0];

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'dropdown-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = `
      <span class="dropdown-label">${currentOption.label}</span>
      <svg class="chevron" viewBox="0 0 10 6" fill="none" aria-hidden="true">
        <path d="M1 1L5 5L9 1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    const menu = document.createElement('div');
    menu.className = 'dropdown-menu' + (alignRight ? ' right' : '');
    menu.setAttribute('role', 'listbox');

    options.forEach((option) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'dropdown-item' + (option.id === currentValue ? ' active' : '');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', option.id === currentValue ? 'true' : 'false');
      item.dataset.value = option.id;
      item.textContent = option.label;
      item.addEventListener('click', () => {
        onChange(option.id);
        closeDropdown(wrapper);
      });
      menu.appendChild(item);
    });

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = wrapper.classList.contains('open');
      closeAllDropdowns();
      if (!isOpen) {
        wrapper.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
      }
    });

    wrapper.appendChild(trigger);
    wrapper.appendChild(menu);
    return wrapper;
  }

  function closeDropdown(wrapper) {
    wrapper.classList.remove('open');
    const trigger = wrapper.querySelector('.dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }

  function closeAllDropdowns() {
    document.querySelectorAll('.dropdown.open').forEach(closeDropdown);
  }

  // ---------------------------------------------------------------------------
  // GUI aufbauen
  // ---------------------------------------------------------------------------

  function buildGui() {
    const app = document.getElementById('app');
    if (!app) return;

    app.innerHTML = '';

    const card = document.createElement('section');
    card.className = 'coord-card';
    card.setAttribute('aria-label', 'Koordinatenanzeige');

    // --- Toolbar mit Dropdowns ---
    const toolbar = document.createElement('div');
    toolbar.className = 'coord-toolbar';

    const modeDropdown = createDropdown({
      id: 'lat-mode',
      options: LAT_MODES,
      currentValue: state.latMode,
      alignRight: false,
      onChange: (value) => {
        state.latMode = value;
        setCookie('latMode', value);
        updateDropdownLabel(modeDropdown, LAT_MODES, value);
        updateCoordDisplay();
      },
    });

    const formatDropdown = createDropdown({
      id: 'format',
      options: FORMATS,
      currentValue: state.format,
      alignRight: true,
      onChange: (value) => {
        state.format = value;
        setCookie('format', value);
        updateDropdownLabel(formatDropdown, FORMATS, value);
        updateDropdownActive(formatDropdown, value);
        updateCoordDisplay();
      },
    });

    toolbar.appendChild(modeDropdown);
    toolbar.appendChild(formatDropdown);

    // --- Koordinatenanzeige ---
    const display = document.createElement('div');
    display.className = 'coord-display';

    const latRow = document.createElement('div');
    latRow.className = 'coord-row';
    latRow.innerHTML = `
      <span class="coord-label">Breite</span>
      <span class="coord-value" id="coord-lat"></span>
    `;

    const lonRow = document.createElement('div');
    lonRow.className = 'coord-row';
    lonRow.innerHTML = `
      <span class="coord-label">Länge</span>
      <span class="coord-value" id="coord-lon"></span>
    `;

    display.appendChild(latRow);
    display.appendChild(lonRow);

    card.appendChild(toolbar);
    card.appendChild(display);
    app.appendChild(card);

    // Kalibrierungsknopf unterhalb der Koordinatenkarte
    const calibRow = document.createElement('div');
    calibRow.className = 'calibration-row';
    calibRow.appendChild(createCalibrationButton());

    const lastCalib = document.createElement('div');
    lastCalib.className = 'calib-last';
    lastCalib.innerHTML =
      '<span class="calib-last-label">Letzte Kalibrierung:</span>' +
      '<span class="calib-last-value" id="calib-last-value"></span>';
    calibRow.appendChild(lastCalib);
    app.appendChild(calibRow);
    updateLastCalibration();

    // Initiale Anzeige
    updateCoordDisplay();

    // Klick außerhalb schließt Dropdowns
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.dropdown')) {
        closeAllDropdowns();
      }
    });
  }

  function updateDropdownLabel(dropdownEl, options, value) {
    const option = options.find((o) => o.id === value);
    const label = dropdownEl.querySelector('.dropdown-label');
    if (label && option) label.textContent = option.label;
    updateDropdownActive(dropdownEl, value);
  }

  function updateDropdownActive(dropdownEl, value) {
    dropdownEl.querySelectorAll('.dropdown-item').forEach((item) => {
      const isActive = item.dataset.value === value;
      item.classList.toggle('active', isActive);
      item.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
  }

  function updateCoordDisplay() {
    const latEl = document.getElementById('coord-lat');
    const lonEl = document.getElementById('coord-lon');
    if (!latEl || !lonEl) return;

    latEl.innerHTML = formatCoordinate(state.latitude, true).html;
    lonEl.innerHTML = formatCoordinate(state.longitude, false).html;
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildGui);
  } else {
    buildGui();
  }

  // Service Worker registrieren
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').catch((error) => {
      console.error('Service Worker konnte nicht registriert werden:', error);
    });
  }
})();
