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

  const state = {
    latitude: 52.5200,   // Beispiel: Berlin
    longitude: 13.4050,
    latMode: (LAT_MODES.some((m) => m.id === savedLatMode)) ? savedLatMode : 'geodaetisch',
    format: (FORMATS.some((f) => f.id === savedFormat)) ? savedFormat : 'DD',
    gyroCalibrated: false,
  };

  // ---------------------------------------------------------------------------
  // Gyroskop-Kalibrierung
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

  function createCalibrationButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'calibration-btn' + (state.gyroCalibrated ? ' calibrated' : '');
    btn.setAttribute('aria-label', 'Kalibrierung des Gyroskops');
    btn.title = 'Kalibrierung des Gyroskops';
    btn.innerHTML = CALIBRATION_ICON;
    btn.addEventListener('click', () => {
      openCalibrationModal();
      // Platzhalter bis die echte Kalibrierroutine implementiert ist:
      // das Öffnen des Fensters markiert die Kalibrierung als durchgeführt.
      if (!state.gyroCalibrated) {
        state.gyroCalibrated = true;
        btn.classList.add('calibrated');
      }
    });
    return btn;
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
      '<div class="modal-body"></div>';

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
  }

  function onCalibrationEsc(e) {
    if (e.key === 'Escape') closeCalibrationModal();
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

    // Führende Nullen: Minuten zweistellig, Sekunden zweistellig mit einer Dezimalstelle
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
    app.appendChild(calibRow);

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
